import { describe, expect, it } from "vitest";

import {
  slackAppTokensUrl,
  slackCreateAppUrl,
  slackManifest,
  slackManifestText,
  slackTokenProblem,
} from "./slack-app";

describe("slackCreateAppUrl", () => {
  it("opens Slack's create-from-manifest with this agent's whole app filled in", () => {
    const url = new URL(slackCreateAppUrl("Penny"));
    expect(url.origin + url.pathname).toBe("https://api.slack.com/apps");
    expect(url.searchParams.get("new_app")).toBe("1");
    const manifest = JSON.parse(url.searchParams.get("manifest_json") ?? "");
    expect(manifest).toEqual(slackManifest("Penny"));
    expect(manifest.display_information.name).toBe("Penny");
    expect(manifest.settings.socket_mode_enabled).toBe(true);
    expect(manifest.oauth_config.scopes.bot).toContain("users:read.email");
  });

  it("keeps each agent its own named app, within Slack's 35 characters", () => {
    const long = "An agent with a name far longer than Slack allows";
    const manifest = JSON.parse(new URL(slackCreateAppUrl(long)).searchParams.get("manifest_json") ?? "");
    expect(manifest.display_information.name).toBe(long.slice(0, 35));
    expect(manifest.features.bot_user.display_name).toBe(long.slice(0, 35));
    expect(slackManifest("  ").display_information.name).toBe("Azaris Agent");
  });

  it("stays a short link", () => {
    expect(slackCreateAppUrl("Penny").length).toBeLessThan(2500);
  });
});

describe("the hand-paste manifest", () => {
  it("is the same app as the link, still with every scope and event the channel uses", () => {
    const pasted = JSON.parse(slackManifestText("Penny"));
    expect(pasted).toEqual(slackManifest("Penny"));
    expect(pasted.oauth_config.scopes.bot).toEqual(expect.arrayContaining(["channels:history", "groups:history", "im:history", "chat:write"]));
    expect(pasted.oauth_config.scopes.user).toContain("search:read");
    expect(pasted.settings.event_subscriptions.bot_events).toEqual(
      expect.arrayContaining(["app_mention", "message.im", "message.channels"]),
    );
  });
});

describe("slackAppTokensUrl", () => {
  it("links straight to the app's Basic Information page", () => {
    expect(slackAppTokensUrl("A0APP")).toBe("https://api.slack.com/apps/A0APP/general");
  });
});

describe("slackTokenProblem", () => {
  it("accepts the field's own kind, and blank (keep the stored one)", () => {
    expect(slackTokenProblem("xoxb-1-2-abc", "bot")).toBeNull();
    expect(slackTokenProblem(" xapp-1-A0-abc ", "app")).toBeNull();
    expect(slackTokenProblem("xoxp-1-2-abc", "user")).toBeNull();
    expect(slackTokenProblem("", "bot")).toBeNull();
  });

  it("names the token that was pasted into the wrong field", () => {
    expect(slackTokenProblem("xapp-1-A0-abc", "bot")).toBe(
      "That's the app-level token (xapp-…). The bot token starts with xoxb-",
    );
    expect(slackTokenProblem("xoxb-1-2-abc", "app")).toMatch(/That's the bot token .* app-level token starts with xapp-/);
  });

  it("says what the token should look like otherwise", () => {
    expect(slackTokenProblem("U01ABC2DEF3", "bot")).toBe("A Slack bot token starts with xoxb-");
  });
});
