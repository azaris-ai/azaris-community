import { describe, expect, it } from "vitest";

import {
  MEMORY_CHAR_LIMIT,
  USER_CHAR_LIMIT,
  dedupeEntries,
  notebookChars,
  parseMemories,
} from "./memories";

describe("notebookChars", () => {
  it("counts what Hermes counts: entries split on the full delimiter, rejoined", () => {
    const raw = "Likes tea.\n§\nCall me Sam.\n";
    expect(notebookChars(raw)).toBe("Likes tea.\n§\nCall me Sam.".length);
  });

  it("counts the seeded template Hermes sees as entry one, while the list hides it", () => {
    // Hermes parses the instructions as an entry and charges them to the cap.
    // The meter must say so even though the list keeps them out.
    const raw =
      "# MEMORY.md\n\nDurable long-term memory belongs here.\n\nSave:\n- stable preferences\n\nDo not save:\n- one-off temporary details\n§\nLikes tea.";
    expect(parseMemories(raw)).toEqual(["Likes tea."]);
    expect(notebookChars(raw)).toBe(
      "# MEMORY.md\n\nDurable long-term memory belongs here.\n\nSave:\n- stable preferences\n\nDo not save:\n- one-off temporary details\n§\nLikes tea.".length,
    );
  });

  it("a file holding one note, with no delimiter yet, is that note", () => {
    expect(parseMemories("User's sister Dana runs the Saturday market stall.")).toEqual([
      "User's sister Dana runs the Saturday market stall.",
    ]);
    expect(parseMemories("  Likes tea.\n")).toEqual(["Likes tea."]);
    // the seed template alone is still nothing, and so is a stray heading
    expect(
      parseMemories("# MEMORY.md\n\nDurable long-term memory belongs here.\n\nDo not save:\n- one-off temporary details\n"),
    ).toEqual([]);
    expect(parseMemories("# Notes\n")).toEqual([]);
    // bullets still win over the single-entry reading
    expect(parseMemories("- one\n- two\n")).toEqual(["one", "two"]);
    expect(parseMemories("# Team preferences\n\n- Lists first.\n- Be brief.")).toEqual(["Lists first.", "Be brief."]);
  });

  it("splits only on a § line of its own, however the lines end", () => {
    expect(parseMemories("One\n§\nTwo\nlines")).toEqual(["One", "Two\nlines"]);
    expect(parseMemories("Under §5 the landlord pays.\r\n§\r\nSale is April 12.")).toEqual(["Under §5 the landlord pays.", "Sale is April 12."]);
    expect(parseMemories("# Notes\n§\n# Garden\nWater on Mondays.")).toEqual(["# Garden\nWater on Mondays."]);
  });

  it("shows a note that both files hold once", () => {
    expect(dedupeEntries(["Likes tea", "likes  tea", "Owns a dog"])).toEqual(["Likes tea", "Owns a dog"]);
  });

  it("drops blanks and duplicates, and keeps a bare § that is not a delimiter", () => {
    expect(notebookChars("a\n§\n\n§\nb\n§\n")).toBe("a\n§\nb".length);
    expect(notebookChars("a\n§\na\n§\nb")).toBe("a\n§\nb".length);
    expect(notebookChars("price §5\n§\nb")).toBe("price §5\n§\nb".length);
  });

  it("counts code points like Python, not UTF-16 units", () => {
    expect(notebookChars("héllo 🙂")).toBe(7);
  });

  it("is zero for a file that does not exist yet or holds only whitespace", () => {
    expect(notebookChars("")).toBe(0);
    expect(notebookChars("\n\n")).toBe(0);
  });

  it("carries the caps the app writes into config.yaml", () => {
    expect(MEMORY_CHAR_LIMIT).toBe(6000);
    expect(USER_CHAR_LIMIT).toBe(3000);
  });
});
