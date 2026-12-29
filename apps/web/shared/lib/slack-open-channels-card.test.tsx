// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The Slack card's open channels: the channels the bot is in, as
// checkboxes next to "Other people who can talk to it". Anyone in a ticked
// channel can talk to the agent; commands and approvals stay with the owner
// and the people on the card.

const calls = vi.hoisted(() => ({
  list: [] as Array<{ path: string; init?: RequestInit }>,
  routes: {} as Record<string, unknown>,
}));
vi.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error {
    body: unknown;
    constructor(message: string, body?: unknown) {
      super(message);
      this.body = body;
    }
  },
  api: vi.fn(async (path: string, init?: RequestInit) => {
    calls.list.push({ path, init });
    const route = Object.keys(calls.routes).find((suffix) => path.endsWith(suffix));
    if (route) {
      const answer = calls.routes[route];
      if (answer instanceof Error) throw answer;
      return answer;
    }
    return {};
  }),
}));
vi.mock("@/lib/analytics", () => ({ track: () => {}, AnalyticsEvent: { IntegrationConnected: "integration_connected" } }));

import { ChannelCard, type ChannelRecord } from "@/app/app/integrations/channel-card";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.list = [];
  calls.routes = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const SLACK = { id: "slack" as const, name: "Slack", description: "Talk to your agent from Slack." };
const connected = (extra: Record<string, unknown> = {}): ChannelRecord => ({
  provider: "slack",
  slug: "slack",
  status: "connected",
  configured: true,
  config: { owner_user_id: "U0OWNER", allowed_users: "U0PARTNER", home_channel: "C0GEN", home_channel_name: "general", ...extra },
});
const INFO = {
  team: "Garden Club",
  team_id: "T01",
  bot_user_id: "U0BOT",
  bot_name: "penny",
  owner_user_id: "U0OWNER",
  owner_name: "victor",
  channels: [
    { id: "C0ANN", name: "announce" },
    { id: "C0GEN", name: "general" },
    { id: "G0SEC", name: "secret", private: true },
  ],
};

async function render(record: ChannelRecord) {
  await act(async () =>
    root.render(createElement(ChannelCard, { agentId: "a1", agentName: "Penny", provider: SLACK, record, onChanged: vi.fn(), onRefresh: vi.fn() })),
  );
  // The connected card asks Slack about its stored token on a zero timer.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const text = () => container.textContent ?? "";
const button = (label: RegExp) => Array.from(container.querySelectorAll("button")).find((b) => label.test(b.textContent ?? ""))!;
const box = (label: RegExp) =>
  Array.from(container.querySelectorAll("label"))
    .find((l) => label.test(l.textContent ?? "") && l.querySelector("input[type=checkbox]"))!
    .querySelector("input") as HTMLInputElement;
async function saved() {
  await act(async () => button(/^Save/).click());
  const put = calls.list.find((c) => c.path.endsWith("/integrations/slack/runtime"))!;
  return JSON.parse(String(put.init?.body));
}

it("lists the bot's channels next to the people field and saves the ticked ones", async () => {
  calls.routes["/integrations/slack/check"] = INFO;
  await render(connected({ open_channels: "C0GEN" }));
  expect(text()).toContain("Channels where anyone can talk to it");
  expect(box(/#general/).checked).toBe(true);
  expect(box(/#announce/).checked).toBe(false);
  expect(box(/#secret/).checked).toBe(false);
  // The warning shows once anything is open.
  expect(text()).toContain("guests and people from shared channels included");
  expect(text()).toMatch(/Only you (and the people above )?can approve/);

  await act(async () => box(/#secret/).click());
  await act(async () => box(/#general/).click());
  expect((await saved()).open_channels).toBe("G0SEC");
});

it("keeps a saved channel the bot has left, so it can be unticked", async () => {
  calls.routes["/integrations/slack/check"] = INFO;
  await render(connected({ open_channels: "C0GONE,C0ANN" }));
  expect(text()).toContain("isn't in this channel anymore");
  expect(box(/C0GONE/).checked).toBe(true);
  await act(async () => box(/C0GONE/).click());
  expect((await saved()).open_channels).toBe("C0ANN");
});

it("says to invite the bot when it isn't in a channel yet, and sends an empty list", async () => {
  calls.routes["/integrations/slack/check"] = { ...INFO, channels: undefined };
  await render(connected());
  expect(text()).toContain("@penny isn't in a channel yet");
  expect(text()).not.toContain("guests and people from shared channels included");
  expect((await saved()).open_channels).toBe("");
});

it("says private channels are missing on an install without groups:read", async () => {
  calls.routes["/integrations/slack/check"] = { ...INFO, channels: INFO.channels.slice(0, 2), channels_public_only: true };
  await render(connected());
  expect(text()).toContain("Only public channels are listed");
});

it("keeps the saved channels when Slack can't be reached", async () => {
  calls.routes["/integrations/slack/check"] = new Error("Couldn't reach Slack");
  await render(connected({ open_channels: "C0ANN,C0GEN" }));
  expect(text()).toContain("2 channels open");
  expect((await saved()).open_channels).toBe("C0ANN,C0GEN");
});

// An app without channels:read can't list any channel. That isn't "the
// bot is in no channel", and groups:read isn't the scope to blame.
it("says the app is missing channels:read when Slack refuses the listing", async () => {
  calls.routes["/integrations/slack/check"] = { ...INFO, channels: undefined, channels_error: "missing_scope" };
  await render(connected());
  expect(text()).toContain("missing the channels:read scope");
  expect(text()).not.toContain("isn't in a channel yet");
  expect(text()).not.toContain("Only public channels");
  expect((await saved()).open_channels).toBe("");
});

it("keeps saved channels, not marked as left, when the listing fails", async () => {
  calls.routes["/integrations/slack/check"] = { ...INFO, channels: undefined, channels_error: "unavailable" };
  await render(connected({ open_channels: "C0ANN,C0GEN" }));
  expect(text()).toContain("Couldn't list @penny's channels just now");
  expect(text()).not.toContain("isn't in this channel anymore");
  expect(box(/C0ANN/).checked).toBe(true);
  expect(box(/C0GEN/).checked).toBe(true);
  expect((await saved()).open_channels).toBe("C0ANN,C0GEN");
});
