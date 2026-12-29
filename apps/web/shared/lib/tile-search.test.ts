import { describe, expect, it } from "vitest";

import { GOOGLE_APP_TILES, GOOGLE_WORKSPACE_KEYWORDS, matchesQuery, opensGoogleWorkspace } from "@/lib/tile-search";

// Tiles as the grid lists them: name, hidden keywords, category.
const GOOGLE = ["Google Workspace", GOOGLE_WORKSPACE_KEYWORDS, "Work & docs"];
const HOME_ASSISTANT = [
  "Home Assistant",
  "home assistant homeassistant hass nabu casa smart home lights speakers blinds covers thermostat climate switches devices voice jarvis mcp",
  "Home & devices",
];
const TRADINGVIEW = ["TradingView", "trading view stocks stock market stock price charts", "Money & sales"];
const GOOGLE_ADS = ["Google Ads", "google ads adwords campaigns ppc advertising", "Money & sales"];
const GOOGLE_ANALYTICS = ["Google Analytics", "google analytics ga4 traffic audience", "Money & sales"];

describe("matchesQuery", () => {
  it("finds Google Workspace by any Google product's name, however it's typed", () => {
    for (const q of [
      "Google Calendar", "google docs", "Google Sheets", "google drive", "Google Slides",
      "google meet", "Google Forms", "gmail", "gcal", "gdrive", "google contacts",
      "gmail calendar", "google tasks", "gsuite", "G Suite", "google workspace",
    ]) {
      expect(matchesQuery(q, ...GOOGLE), q).toBe(true);
    }
  });

  it("needs every word, so another Google product finds its own tile, not Workspace", () => {
    expect(matchesQuery("google ads", ...GOOGLE)).toBe(false);
    expect(matchesQuery("google analytics", ...GOOGLE)).toBe(false);
    expect(matchesQuery("google ads", ...GOOGLE_ADS)).toBe(true);
    expect(matchesQuery("google analytics", ...GOOGLE_ANALYTICS)).toBe(true);
    expect(matchesQuery("google keep", ...GOOGLE)).toBe(false);
  });

  it("finds each Google product's own tile by its name, and keeps other Google searches off them", () => {
    const tile = (id: string) => {
      const t = GOOGLE_APP_TILES.find((g) => g.id === id)!;
      return [t.name, t.keywords, "Work & docs"];
    };
    expect(matchesQuery("google calendar", ...tile("google_calendar"))).toBe(true);
    expect(matchesQuery("gcal", ...tile("google_calendar"))).toBe(true);
    expect(matchesQuery("gmail", ...tile("gmail"))).toBe(true);
    expect(matchesQuery("google drive", ...tile("google_drive"))).toBe(true);
    expect(matchesQuery("google docs", ...tile("google_docs"))).toBe(true);
    expect(matchesQuery("google sheets", ...tile("google_sheets"))).toBe(true);
    for (const t of GOOGLE_APP_TILES) {
      for (const q of ["google ads", "google analytics", "google keep", "google classroom"]) {
        expect(matchesQuery(q, ...tile(t.id)), `${q} → ${t.name}`).toBe(false);
      }
    }
  });

  it("matches words in any order and across name, keywords and category", () => {
    expect(matchesQuery("home assistant", ...HOME_ASSISTANT)).toBe(true);
    expect(matchesQuery("assistant home", ...HOME_ASSISTANT)).toBe(true);
    expect(matchesQuery("trading view", ...TRADINGVIEW)).toBe(true);
    expect(matchesQuery("tradingview stock price", ...TRADINGVIEW)).toBe(true);
    expect(matchesQuery("sales tradingview", ...TRADINGVIEW)).toBe(true);
    expect(matchesQuery("home calendar", ...HOME_ASSISTANT)).toBe(false);
  });

  it("treats an empty or blank query, and stray spaces, as no filter", () => {
    expect(matchesQuery("", ...GOOGLE)).toBe(true);
    expect(matchesQuery("   ", ...GOOGLE)).toBe(true);
    expect(matchesQuery("  google   calendar ", ...GOOGLE)).toBe(true);
  });
});

describe("opensGoogleWorkspace", () => {
  it("is the Workspace tile and every Google product tile, nothing else", () => {
    expect(opensGoogleWorkspace("google_workspace")).toBe(true);
    for (const t of GOOGLE_APP_TILES) expect(opensGoogleWorkspace(t.id)).toBe(true);
    expect(opensGoogleWorkspace("google_ads")).toBe(false);
    expect(opensGoogleWorkspace("m365")).toBe(false);
  });
});
