import { describe, expect, it } from "vitest";

import type { ChannelRecord } from "@/app/app/integrations/channel-card";
import {
  accountName,
  isOpenToAll,
  accessLine,
  hasRestrictedAccess,
  accountLabel,
  applyAccessChange,
  isRestricted,
  sharedRecordsForTile,
  tileIdForRecord,
} from "@/lib/integration-access";

const ava = { id: "a", name: "Ava" };
const shop = { id: "s", name: "Shop Help" };
const scout = { id: "c", name: "Scout" };
const agents = [ava, shop, scout];

function row(slug: string, extra: Partial<ChannelRecord> = {}): ChannelRecord {
  return {
    provider: slug.replace(/-\d+$/, ""),
    slug,
    status: "connected",
    configured: true,
    access: { new_agents: true, agent_ids: ["a", "c", "s"] },
    ...extra,
  };
}

describe("per-agent access lines", () => {
  it("says nothing while every agent has the app", () => {
    expect(accessLine({ new_agents: true, agent_ids: ["a", "c", "s"] }, agents)).toBeNull();
    // Later agents switched off alone isn't worth a line on the tile.
    expect(accessLine({ new_agents: false, agent_ids: ["a", "c", "s"] }, agents)).toBeNull();
    expect(isRestricted({ new_agents: false, agent_ids: ["a", "c", "s"] }, agents)).toBe(true);
  });

  it("names one agent, counts several, and says when none can", () => {
    expect(accessLine({ new_agents: true, agent_ids: ["a"] }, agents)).toBe("Ava only");
    expect(accessLine({ new_agents: true, agent_ids: ["a", "c"] }, agents)).toBe("2 of 3 agents");
    expect(accessLine({ new_agents: true, agent_ids: [] }, agents)).toBe("No agents");
  });

  it("ignores an id for an agent that's gone", () => {
    expect(accessLine({ new_agents: true, agent_ids: ["a", "gone"] }, agents)).toBe("Ava only");
  });
});

describe("which connections a card holds", () => {
  it("puts every mailbox and sub-account behind its one card", () => {
    expect(tileIdForRecord(row("email-3", { provider: "email" }))).toBe("email");
    expect(tileIdForRecord(row("highlevel"))).toBe("gohighlevel");
    expect(tileIdForRecord(row("notion"))).toBe("notion");
  });

  it("takes only connected rows the server gave access to", () => {
    const rows = [
      row("notion"),
      row("notion-2"),
      row("stripe"),
      row("telegram", { access: undefined }),
      row("hubspot", { status: "pending" }),
    ];
    expect(sharedRecordsForTile("notion", rows).map((r) => r.slug)).toEqual(["notion", "notion-2"]);
    expect(sharedRecordsForTile("telegram", rows)).toEqual([]);
    expect(sharedRecordsForTile("hubspot", rows)).toEqual([]);
  });

  it("labels an account by its name and sign-in", () => {
    expect(accountLabel(row("email", { oauth_account: "jo@co.com", config: { account_label: "Work" } }))).toBe("Work · jo@co.com");
    expect(accountLabel(row("email", { oauth_account: "jo@co.com" }))).toBe("jo@co.com");
    expect(accountLabel(row("email", { oauth_account: "jo@co.com", config: { account_label: "JO@co.com" } }))).toBe("JO@co.com");
    // Two custom MCP servers signed in as the same person: their hosts tell them apart.
    expect(accountLabel(row("custom_mcp", { provider: "custom_mcp", oauth_account: "jo@co.com", config: { server_name: "tools.example.com" } }))).toBe("tools.example.com · jo@co.com");
    expect(accountName(row("custom_mcp-2", { provider: "custom_mcp", config: { server_name: "crm.example.com" } }))).toBe("crm.example.com");
    // Only a custom MCP server is named by its host.
    expect(accountName(row("notion-2", { config: { server_name: "x.example.com" } }))).toBe("Account 2");
    // A Motive fleet is named by its company, a label first.
    expect(accountName(row("motive-2", { provider: "motive", config: { company_name: "Garden Transport" } }))).toBe("Garden Transport");
    expect(accountName(row("motive-3", { provider: "motive", config: { company_name: "Garden Heavy Loads", account_label: "Heavy" } }))).toBe("Heavy");
    // A WooCommerce store is named by its site title, a label first.
    expect(accountName(row("woocommerce-2", { provider: "woocommerce", config: { store_name: "Pot Shop" } }))).toBe("Pot Shop");
    expect(accountName(row("woocommerce-3", { provider: "woocommerce", config: { store_name: "Seed Shop", account_label: "Seeds" } }))).toBe("Seeds");
  });
});

describe("an access change applied before the save lands", () => {
  it("switches the named agents and keeps the card's name", () => {
    const before = { new_agents: true, agent_ids: ["a", "s"], tile: "stripe", name: "Stripe" };
    expect(applyAccessChange(before, { agents: { s: false, c: true } })).toEqual({
      new_agents: true,
      agent_ids: ["a", "c"],
      tile: "stripe",
      name: "Stripe",
    });
    expect(applyAccessChange(before, { new_agents: false }).new_agents).toBe(false);
  });
});

describe("keeping the access editors reachable", () => {
  it("counts a narrowed app even when one agent is left", () => {
    expect(hasRestrictedAccess([row("stripe", { access: { new_agents: true, agent_ids: [] } })], [ava])).toBe(true);
    expect(hasRestrictedAccess([row("stripe", { access: { new_agents: true, agent_ids: ["a"] } })], [ava])).toBe(false);
    expect(hasRestrictedAccess(undefined, [ava])).toBe(false);
  });
});

describe("naming and ordering in the access lists", () => {
  it("names an account with no label or sign-in instead of showing its slug", () => {
    expect(accountName(row("notion-2"))).toBe("Account 2");
    expect(accountName(row("notion"))).toBe("Account 1");
    expect(accountName(row("email-2", { provider: "email", oauth_account: "jo@co.com" }))).toBe("jo@co.com");
  });

  it("calls an app open only when every agent and later ones have it", () => {
    expect(isOpenToAll({ new_agents: true, agent_ids: ["a", "c", "s"] }, agents)).toBe(true);
    expect(isOpenToAll({ new_agents: false, agent_ids: ["a", "c", "s"] }, agents)).toBe(false);
    expect(isOpenToAll({ new_agents: true, agent_ids: ["a"] }, agents)).toBe(false);
  });
});
