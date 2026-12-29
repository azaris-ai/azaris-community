// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The owner pastes a bot token and nothing else: the server reads the bot and
// its app. Every other field is under Advanced.

const calls = vi.hoisted(() => ({
  list: [] as Array<{ path: string; init?: RequestInit }>,
  next: null as unknown,
  // Answers by path suffix, ahead of next.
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
    return calls.next ?? {};
  }),
}));
vi.mock("@/lib/analytics", () => ({ track: () => {}, AnalyticsEvent: { IntegrationConnected: "integration_connected" } }));

import { ChannelCard, type ChannelRecord } from "@/app/app/integrations/channel-card";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.list = [];
  calls.next = null;
  calls.routes = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const DISCORD = { id: "discord" as const, name: "Discord", description: "Talk to your agent from Discord." };
const connected = (extra: Record<string, unknown> = {}): ChannelRecord => ({
  provider: "discord",
  slug: "discord",
  status: "connected",
  configured: true,
  config: {
    discord_app_id: "222",
    discord_bot_name: "Atlas",
    invite_url: "https://discord.com/oauth2/authorize?client_id=222&permissions=309237763136&scope=bot%20applications.commands",
    discord_intents_url: "https://discord.com/developers/applications/222/bot",
    discord_message_content: "on",
    owner_user_id: "333333333333333333",
    discord_owner_name: "sam",
    ...extra,
  },
});

async function render(record: ChannelRecord | undefined, onChanged = vi.fn(), onRefresh = vi.fn()) {
  await act(async () =>
    root.render(createElement(ChannelCard, { agentId: "a1", agentName: "Atlas", provider: DISCORD, record, onChanged, onRefresh })),
  );
  return { onChanged, onRefresh };
}
const text = () => container.textContent ?? "";
const button = (label: RegExp) => Array.from(container.querySelectorAll("button")).find((b) => label.test(b.textContent ?? ""))!;
const labels = () => Array.from(container.querySelectorAll("label")).map((l) => l.textContent ?? "");
const setInput = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("asks only for the token, with a guide to the one Developer Portal visit", async () => {
  await render(undefined);
  expect(text()).toContain("How to make your agent's Discord bot");
  const portal = Array.from(container.querySelectorAll("a")).find((a) => /Developer Portal/.test(a.textContent ?? ""))!;
  expect(portal.getAttribute("href")).toBe("https://discord.com/developers/applications?new_application=true");
  expect(labels().some((l) => /Application ID/.test(l))).toBe(false);
  expect(labels().some((l) => /Bot token/.test(l))).toBe(true);
  // The IDs are under Advanced, collapsed.
  expect(labels().some((l) => /Allowed role IDs|Home channel/.test(l))).toBe(false);

  await setInput(container.querySelector('input[type="password"]') as HTMLInputElement, "the-token");
  await act(async () => button(/Connect/).click());
  const put = calls.list.find((c) => c.path.endsWith("/integrations/discord/runtime"))!;
  const body = JSON.parse(String(put.init?.body));
  expect(body.bot_token).toBe("the-token");
  expect(body.owner_user_id).toBeUndefined();
  expect(text()).not.toContain("Add at least one allowed");
});

it("shows who else it answers without opening Advanced once the bot is connected", async () => {
  await render(connected());
  expect(labels().some((l) => l.startsWith("Other people who can talk to it"))).toBe(true);
  expect(text()).toContain("it answers only you until you add someone");
  expect(labels().some((l) => /Allowed role IDs/.test(l))).toBe(false);

  const field = Array.from(container.querySelectorAll("input")).find((i) => i.placeholder === "123…, 456…")!;
  await setInput(field, "444, 555");
  await act(async () => button(/^Save/).click());
  const put = calls.list.find((c) => c.path.endsWith("/integrations/discord/runtime"))!;
  expect(JSON.parse(String(put.init?.body)).allowed_users).toBe("444, 555");

  // Advanced doesn't repeat it.
  await act(async () => button(/Advanced/).click());
  expect(labels().filter((l) => l.startsWith("Other people who can talk to it"))).toHaveLength(1);
});

it("keeps every existing option under Advanced, with raw IDs still accepted", async () => {
  await render(connected({ allowed_users: "444", allowed_roles: "555", allowed_channels: "666", home_channel: "777", home_channel_name: "general", home_channel_thread_id: "888" }));
  await act(async () => button(/Advanced/).click());
  for (const label of [
    "Other people who can talk to it", "Allowed role IDs", "Allowed channel IDs",
    "When to respond", "On @mention", "Reply style", "Home channel thread ID",
  ]) {
    expect(labels().some((l) => l.startsWith(label)), label).toBe(true);
  }
  expect(text()).toContain("@everyone / @here");
  expect(text()).toContain("Ping replied-to user");
  const values = Array.from(container.querySelectorAll("input")).map((i) => i.value);
  expect(values).toEqual(expect.arrayContaining(["444", "555", "666", "888"]));
});

const CHANNELS = {
  channels: [
    { id: "702", name: "general", guild_id: "700", guild_name: "Garden Club" },
    { id: "703", name: "jobs", guild_id: "700", guild_name: "Garden Club" },
  ],
  selected: "702",
};
const homeSelect = () =>
  Array.from(container.querySelectorAll("select")).find((s) => Array.from(s.options).some((o) => o.text === "#jobs"))!;

it("shows where routines post, outside Advanced, and saves a chosen channel", async () => {
  calls.routes["/integrations/discord/channels"] = CHANNELS;
  await render(connected({ home_channel: "702", home_channel_name: "general" }));
  expect(calls.list.some((c) => c.path === "/api/agents/a1/integrations/discord/channels")).toBe(true);
  expect(labels().some((l) => l.startsWith("Routines post in"))).toBe(true);
  const select = homeSelect();
  expect(select.value).toBe("702");
  expect(Array.from(select.options).filter((o) => o.value).map((o) => o.text)).toEqual(["#general", "#jobs"]);
  // No raw ID fields to fill.
  await act(async () => button(/Advanced/).click());
  expect(labels().some((l) => /^Home channel (ID|name)/.test(l))).toBe(false);

  await act(async () => {
    select.value = "703";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button(/^Save/).click());
  const put = calls.list.find((c) => c.path.endsWith("/integrations/discord/runtime"))!;
  const body = JSON.parse(String(put.init?.body));
  expect(body.home_channel).toBe("703");
  expect(body.home_channel_name).toBe("jobs");
});

it("shows the channel the platform will pick when none is chosen yet, and saves that one", async () => {
  calls.routes["/integrations/discord/channels"] = CHANNELS;
  await render(connected());
  expect(homeSelect().value).toBe("702");
  await act(async () => button(/^Save/).click());
  const put = calls.list.find((c) => c.path.endsWith("/integrations/discord/runtime"))!;
  const body = JSON.parse(String(put.init?.body));
  expect(body.home_channel).toBe("702");
  expect(body.home_channel_name).toBe("general");
});

it("drops the old channel's thread when another channel is chosen", async () => {
  calls.routes["/integrations/discord/channels"] = CHANNELS;
  await render(connected({ home_channel: "702", home_channel_name: "general", home_channel_thread_id: "888" }));
  await act(async () => {
    const select = homeSelect();
    select.value = "703";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button(/^Save/).click());
  const put = calls.list.find((c) => c.path.endsWith("/integrations/discord/runtime"))!;
  const body = JSON.parse(String(put.init?.body));
  expect(body.home_channel).toBe("703");
  expect(body.home_channel_thread_id).toBe("");
});

it("saves no channel while the list hasn't answered and none is stored", async () => {
  calls.routes["/integrations/discord/channels"] = new Error("We couldn't reach Discord");
  await render(connected());
  await act(async () => button(/^Save/).click());
  const put = calls.list.find((c) => c.path.endsWith("/integrations/discord/runtime"))!;
  expect(JSON.parse(String(put.init?.body)).home_channel).toBe("");
});

it("says to add the bot to a server when it can't post anywhere yet", async () => {
  calls.routes["/integrations/discord/channels"] = { channels: [], selected: "" };
  await render(connected());
  expect(text()).toContain("Your bot can't post in a server yet");
});

it("keeps showing the saved channel when Discord can't be reached", async () => {
  calls.routes["/integrations/discord/channels"] = new Error("We couldn't reach Discord");
  await render(connected({ home_channel: "702", home_channel_name: "general" }));
  expect(text()).toContain("#general. Couldn't list your channels");
});

it("shows the bot, the invite and who it recognises, and saves a changed owner", async () => {
  await render(connected());
  const invite = Array.from(container.querySelectorAll("a")).find((a) => /Add to your server/.test(a.textContent ?? ""))!;
  expect(invite.getAttribute("href")).toContain("client_id=222&permissions=309237763136");
  expect(invite.getAttribute("target")).toBe("_blank");
  expect(text()).toContain("@Atlas");
  expect(text()).toContain("You'll be recognised as @sam");
  expect(text()).not.toMatch(/Restart the runtime/);

  await act(async () => button(/^Change$/).click());
  await setInput(container.querySelector("#discord-owner") as HTMLInputElement, "999999999999999999");
  await act(async () => button(/Save changes/).click());
  const put = calls.list.find((c) => c.path.endsWith("/runtime"))!;
  expect(JSON.parse(String(put.init?.body)).owner_user_id).toBe("999999999999999999");
  expect(text()).toContain("Saved.");
});

it("offers the portal page and Check again when Message Content is still off, and applies it once on", async () => {
  const { onChanged, onRefresh } = await render(connected({ discord_message_content: "off" }));
  expect(text()).toContain("Discord didn't let us switch on Message Content");
  const page = Array.from(container.querySelectorAll("a")).find((a) => /Open the Bot page/.test(a.textContent ?? ""))!;
  expect(page.getAttribute("href")).toBe("https://discord.com/developers/applications/222/bot");
  calls.next = connected();
  await act(async () => button(/Check again/).click());
  expect(calls.list.some((c) => c.path.endsWith("/integrations/discord/check") && c.init?.method === "POST")).toBe(true);
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(onRefresh).not.toHaveBeenCalled();
});

it("warns that a code-grant bot's invite won't work", async () => {
  await render(connected({ discord_code_grant: "true" }));
  expect(text()).toContain("Requires OAuth2 Code Grant");
});

it("reads a bot connected before the check once, quietly, without restarting it", async () => {
  const { onChanged, onRefresh } = await render({ provider: "discord", slug: "discord", status: "connected", configured: true, config: { allowed_users: "123" } });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(calls.list.filter((c) => c.path.endsWith("/integrations/discord/check"))).toHaveLength(1);
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(onChanged).not.toHaveBeenCalled();
});
