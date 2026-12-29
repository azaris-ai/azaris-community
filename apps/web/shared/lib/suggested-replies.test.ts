// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import {
  cleanSuggestions,
  lastReplySuggestions,
  readSuggestedReplies,
  writeSuggestedReplies,
} from "@/lib/suggested-replies";

beforeEach(() => window.localStorage.clear());

describe("suggested replies preference", () => {
  it("is on until turned off", () => {
    expect(readSuggestedReplies()).toBe(true);
    writeSuggestedReplies(false);
    expect(readSuggestedReplies()).toBe(false);
    writeSuggestedReplies(true);
    expect(readSuggestedReplies()).toBe(true);
  });
});

describe("cleanSuggestions", () => {
  it("keeps up to three distinct short strings", () => {
    expect(cleanSuggestions([" Send it ", "", 4, "send it", "x".repeat(121), "Draft a reply", "Show me", "Fourth"])).toEqual([
      "Send it",
      "Draft a reply",
      "Show me",
    ]);
  });

  it("counts characters as the platform does, not UTF-16 units", () => {
    const wide = "𠀀".repeat(100);
    expect(cleanSuggestions([wide])).toEqual([wide]);
    expect(cleanSuggestions(["𠀀".repeat(121)])).toEqual([]);
  });

  it("drops slash commands, which a press would run", () => {
    expect(cleanSuggestions(["/restart", "/new chat", "Book it"])).toEqual(["Book it"]);
  });

  it("ignores anything but an array", () => {
    expect(cleanSuggestions(undefined)).toEqual([]);
    expect(cleanSuggestions("Send it")).toEqual([]);
  });
});

describe("lastReplySuggestions", () => {
  const reply = { role: "assistant", suggestions: ["Send it"] };

  it("offers the finished last reply's suggestions", () => {
    expect(lastReplySuggestions([{ role: "user" }, reply])).toEqual(["Send it"]);
  });

  it("offers none while streaming or once the owner has spoken", () => {
    expect(lastReplySuggestions([{ ...reply, streaming: true }])).toEqual([]);
    expect(lastReplySuggestions([reply, { role: "user" }])).toEqual([]);
    expect(lastReplySuggestions([])).toEqual([]);
  });
});
