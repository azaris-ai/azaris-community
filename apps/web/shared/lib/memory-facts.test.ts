import { describe, expect, it } from "vitest";

import type { Conclusion } from "./learned-facts";
import {
  changeStands,
  changeText,
  changeVerb,
  dayOf,
  daySections,
  factTokens,
  foldFacts,
  foldNote,
  foldsUnder,
  groupMatches,
  inTimeFilter,
  notePresentIn,
  noteStillPresent,
  oldestOf,
} from "./memory-facts";

function fact(id: string, content: string, minutesAgo: number, now = new Date("2026-09-28T12:00:00Z")): Conclusion {
  return {
    id,
    content,
    created_at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(),
    agent_name: "Atlas",
  };
}

describe("time filter", () => {
  const now = new Date("2026-09-28T15:30:00");
  it("Today is since local midnight, This week the last seven days", () => {
    expect(inTimeFilter(new Date("2026-09-28T00:00:01").toISOString(), "today", now)).toBe(true);
    expect(inTimeFilter(new Date("2026-09-27T23:59:00").toISOString(), "today", now)).toBe(false);
    expect(inTimeFilter(new Date("2026-09-22T16:00:00").toISOString(), "week", now)).toBe(true);
    expect(inTimeFilter(new Date("2026-09-20T12:00:00").toISOString(), "week", now)).toBe(false);
    expect(inTimeFilter("2020-01-01T00:00:00Z", "all", now)).toBe(true);
  });
  it("an unreadable date never matches a narrowed filter", () => {
    expect(inTimeFilter("not a date", "today", now)).toBe(false);
    expect(inTimeFilter("not a date", "all", now)).toBe(true);
  });
});

describe("folding versions of the same fact", () => {
  it("compares the words that carry meaning, with ids and function words dropped", () => {
    expect([...factTokens("user-0123456789ab has a Meta Ads account.")]).toEqual(["meta", "ads", "account"]);
    // The views owner record says who, not what, like user- ids.
    expect([...factTokens("owner-5f0c1a2b3c4d has a Meta Ads account.")]).toEqual(["meta", "ads", "account"]);
    // A contact's id stays: facts about two colleagues never fold together.
    expect(
      foldsUnder(
        factTokens("contact-5f0c1a2b3c4d-U01 prefers morning calls."),
        factTokens("contact-5f0c1a2b3c4d-U02 prefers morning calls."),
      ),
    ).toBe(false);
    expect(factTokens("Fernway Plus costs $7.99 per month or $59 per year.").has("$7.99")).toBe(true);
  });

  it("folds an older fact under a newer row only when the row already says all of it", () => {
    // One pricing fact that grew over 40 minutes.
    const facts = [
      fact("d", "The owner has a journaling app called Fernway. It offers a free tier and Fernway Plus at $7.99/month or $59/year.", 52),
      fact("g", "user-0123456789ab owns or operates Fernway, a journaling app.", 41),
      fact("c", "Fernway has a free tier.", 43),
      fact("b", "Fernway Plus costs $7.99 per month or $59 per year.", 41),
      fact("a", "Fernway has a free tier and a paid Fernway Plus plan priced at $7.99 per month or $59 per year.", 2),
      fact("e", "user-0123456789ab has a journaling app called Fernway.", 2),
      fact("m", "user-0123456789ab has a Meta Ads account.", 2),
      fact("f", "user-0123456789ab set a budget of $500 per week for the spring campaign.", 2),
    ];
    const groups = foldFacts(facts);
    const pricing = groups.find((g) => g.newest.id === "a");
    // "Fernway has a free tier." says nothing the newer row doesn't; "costs"
    // is a word the newer row lacks, so that version stays visible.
    expect(pricing?.others.map((c) => c.id)).toEqual(["c"]);
    expect(oldestOf(pricing!).id).toBe("c");
    // "owns or operates" and the mirrored notebook line each say something
    // the newest wording doesn't, so they stay their own rows.
    expect(groups.map((g) => g.newest.id).sort()).toEqual(["a", "b", "d", "e", "f", "g", "m"]);
  });

  it("never folds two facts that differ by one detail", () => {
    const pairs: [string, string][] = [
      ["Works with Harbor Foods.", "Works with Harbor Freight."],
      ["Uses Asana.", "Uses Asana for marketing and Trello for operations."],
      ["Sam's daughter Emma plays soccer.", "Sam's daughter Emma plays violin."],
      ["Prefers calls on Tuesdays.", "Prefers calls on Thursdays."],
      ["Supplier is Acme Packaging in Denver.", "Supplier is Acme Packaging in Austin."],
    ];
    for (const [older, newer] of pairs) {
      expect(foldFacts([fact("old", older, 60), fact("new", newer, 1)]), `${older} / ${newer}`).toHaveLength(2);
      expect(foldFacts([fact("old", newer, 60), fact("new", older, 1)]), `${newer} / ${older}`).toHaveLength(2);
    }
  });

  it("still folds real duplicates", () => {
    // the same sentence twice
    expect(foldFacts([fact("a", "Sam has a Meta Ads account.", 1), fact("b", "Sam has a Meta Ads account.", 60)])).toHaveLength(1);
    // the same fact by id and by name
    expect(foldFacts([
      fact("a", "Sam uses Trello to track client tasks; the main board is called Ops.", 1),
      fact("b", "user-0123456789ab uses Trello to track client tasks; the main board is called Ops.", 60),
    ])).toHaveLength(1);
    // a shorter older fact under the newer one that grew
    const grown = foldFacts([
      fact("a", "Fernway has a free tier and a paid Fernway Plus plan priced at $7.99 per month or $59 per year.", 1),
      fact("b", "Fernway has a free tier.", 60),
    ]);
    expect(grown).toHaveLength(1);
    expect(grown[0].newest.id).toBe("a");
    // but never the other way round: a newer, shorter fact can't hide the details of an older, fuller one
    expect(foldFacts([
      fact("a", "Fernway has a free tier.", 1),
      fact("b", "Fernway has a free tier and a paid Fernway Plus plan priced at $7.99 per month or $59 per year.", 60),
    ])).toHaveLength(2);
  });

  it("foldsUnder needs three shared content words and nothing extra in the older fact", () => {
    expect(foldsUnder(factTokens("Uses Asana."), factTokens("Uses Asana for marketing."))).toBe(false);
    expect(foldsUnder(factTokens("Fernway has a free tier."), factTokens("Fernway has a free tier and a paid plan."))).toBe(true);
    expect(foldsUnder(factTokens("Prefers calls on Tuesdays."), factTokens("Prefers calls on Thursdays."))).toBe(false);
  });

  it("a group shows in search when any version matches", () => {
    const groups = foldFacts([
      fact("a", "Fernway has a free tier and a paid Fernway Plus plan priced at $7.99 per month.", 2),
      fact("b", "Fernway Plus is priced at $7.99 per month.", 41),
    ]);
    expect(groups).toHaveLength(1);
    const render = (c: Conclusion) => c.content;
    expect(groupMatches(groups[0], "$7.99", render)).toBe(true);
    expect(groupMatches(groups[0], "Trello", render)).toBe(false);
    expect(groupMatches(groups[0], "", render)).toBe(true);
  });
});

describe("the notebook change card's words", () => {
  it("drops the runtime's prefix and quotes, keeping the text", () => {
    expect(changeText("Saved user profile: “The owner has a journaling app called Fernway.”", "x")).toBe(
      "The owner has a journaling app called Fernway.",
    );
    expect(changeText("Saved memory: “For Atlas only: address the owner as Captain.”", "x")).toBe(
      "For Atlas only: address the owner as Captain.",
    );
    expect(changeText("Saved user profile: “It offers a free tier and Fernway Plus at $7.…”", "x")).toBe(
      "It offers a free tier and Fernway Plus at $7.…",
    );
    expect(changeText(undefined, "Updated USER.md")).toBe("Updated USER.md");
    expect(changeText("Rewrote the whole file", "x")).toBe("Rewrote the whole file");
  });

  it("says what the agent did by the file it wrote", () => {
    expect(changeVerb("Identity/USER.md")).toBe("noted about you");
    expect(changeVerb("Memory/MEMORY.md")).toBe("wrote a note");
    expect(changeVerb("Skills/todo.md")).toBe("updated Skills/todo.md");
  });
});

describe("whether a change card's note is still in the notebook", () => {
  const notes = [
    "User prefers to be addressed as captain.",
    "For Atlas only: Address the owner as \"Captain\" in conversation.",
  ];
  it("finds the note, ignoring quotes, case and spacing", () => {
    expect(noteStillPresent("user prefers to be addressed as Captain.", notes)).toBe(true);
    expect(noteStillPresent("For Atlas only: Address the owner as “Captain” in conversation.", notes)).toBe(true);
  });
  it("matches a summary the runtime cut short", () => {
    expect(noteStillPresent("User prefers to be addressed as…", notes)).toBe(true);
    expect(noteStillPresent("User prefers to be addressed as...", notes)).toBe(true);
  });
  it("says gone when the notebook no longer holds it, and present when there is nothing to check", () => {
    expect(noteStillPresent("User's sister Dana runs the Saturday market stall.", notes)).toBe(false);
    expect(noteStillPresent("User's sister Dana runs the Saturday market stall.", [])).toBe(false);
    expect(noteStillPresent("", [])).toBe(true);
  });
});

describe("a change card is judged only against the file it wrote to", () => {
  const files = {
    user: ["User prefers to be addressed as captain."],
    memory: ["For Atlas only: Address the owner as \"Captain\" in conversation."],
  };
  const saved = (t: string) => `Saved user profile: “${t}”`;
  const savedMem = (t: string) => `Saved memory: “${t}”`;
  it("looks in USER.md for a profile note and in MEMORY.md for a memory note", () => {
    expect(notePresentIn("Identity/USER.md", saved("User prefers to be addressed as captain."), files)).toBe(true);
    expect(notePresentIn("Identity/USER.md", saved("User's sister Dana runs the market stall."), files)).toBe(false);
    expect(notePresentIn("Memory/MEMORY.md", savedMem("For Atlas only: Address the owner as “Captain” in conversation."), files)).toBe(true);
    // a memory note is not looked for in USER.md, and vice versa
    expect(notePresentIn("Memory/MEMORY.md", savedMem("User prefers to be addressed as captain."), files)).toBe(false);
  });
  it("judges only cards that name one saved note; every other summary keeps its Undo", () => {
    // The other summary kinds, none of which names one live note
    for (const summary of [
      "Removed memory: “Something that was here.”",
      "Removed 2 entries",
      "Updated memory (+1 −1): “Something reworded.”",
      "Saved 3 entries: “Ships on Fridays” and 2 more",
      "Agent changed Memory/MEMORY.md",
    ]) {
      expect(notePresentIn("Memory/MEMORY.md", summary, files), summary).toBe(true);
      expect(notePresentIn("Identity/USER.md", summary, files), summary).toBe(true);
    }
    expect(notePresentIn("Identity/USER.md", undefined, files)).toBe(true);
    expect(notePresentIn("Identity/USER.md", "", files)).toBe(true);
  });
  it("case 1: the profile copy stood in (nothing read live), so every note counts as present", () => {
    const unread = { user: null, memory: null };
    expect(notePresentIn("Identity/USER.md", saved("User's sister Dana runs the market stall."), unread)).toBe(true);
    expect(notePresentIn("Memory/MEMORY.md", savedMem("A note the copy hasn't synced yet."), unread)).toBe(true);
  });
  it("case 2: one live read failed, so only the other file's notes are judged", () => {
    const partial = { user: null, memory: files.memory };
    expect(notePresentIn("Identity/USER.md", saved("User's sister Dana runs the market stall."), partial)).toBe(true);
    expect(notePresentIn("Memory/MEMORY.md", savedMem("Something never written."), partial)).toBe(false);
  });
  it("case 3: the notebook query errored, so nothing is judged", () => {
    expect(notePresentIn("Identity/USER.md", saved("User's sister Dana runs the market stall."), null)).toBe(true);
  });
  it("a file the page doesn't know counts as present", () => {
    expect(notePresentIn("Skills/todo.md", savedMem("Anything"), files)).toBe(true);
  });
});

describe("a change whose notes are known", () => {
  const files = { user: ["Likes coffee"], memory: null };
  const change = (extra: object) =>
    ({ id: "1", display_path: "USER.md", source: "agent", new_revision_id: "", status: "needs_review", created_at: "", ...extra }) as const;
  it("can be undone while a note it added is there, or when it took one out", () => {
    expect(changeStands(change({ added: ["Likes coffee"] }), files)).toBe(true);
    expect(changeStands(change({ added: ["Likes tea"] }), files)).toBe(false);
    expect(changeStands(change({ added: ["Likes tea"], removed: ["Likes milk"] }), files)).toBe(true);
    expect(changeStands(change({ added: ["Likes tea"], display_path: "MEMORY.md" }), files)).toBe(true);
    expect(changeStands(change({ summary: "Saved user profile: “Likes tea”" }), files)).toBe(false);
  });
});

describe("day headers", () => {
  const now = new Date("2026-09-28T15:30:00");
  const at = (iso: string) => new Date(iso).toISOString();

  it("cuts at local midnight and seven days, the same cuts as the time filter", () => {
    expect(dayOf(at("2026-09-28T00:00:00"), now)).toBe("today");
    expect(dayOf(at("2026-09-27T23:59:59"), now)).toBe("week");
    expect(dayOf(at("2026-09-21T15:31:00"), now)).toBe("week");
    expect(dayOf(at("2026-09-21T15:29:00"), now)).toBe("earlier");
    expect(dayOf("2020-01-01T00:00:00Z", now)).toBe("earlier");
  });

  it("an unreadable date can't claim to be recent", () => {
    expect(dayOf("not a date", now)).toBe("earlier");
  });

  it("puts each row under its newest version's day, in order, keeping the rows' order, and leaves out empty days", () => {
    const groups = foldFacts([
      fact("a", "Sam has a Meta Ads account.", 2, now),
      fact("b", "Sam has a Meta Ads account for Fernway.", 60 * 24 * 3, now),
      fact("c", "Fernway for Teams costs $4 per seat.", 60 * 24 * 2, now),
      fact("d", "Sam is vegetarian.", 60 * 24 * 12, now),
      fact("e", "Sam uses Trello for tasks.", 5, now),
    ]);
    const sections = daySections(groups, now);
    expect(sections.map((s) => [s.key, s.label, s.groups.map((g) => g.newest.id)])).toEqual([
      ["today", "Today", ["a", "e"]],
      ["week", "This week", ["c", "b"]],
      ["earlier", "Earlier", ["d"]],
    ]);
  });

  it("has no header for a day with no rows", () => {
    const sections = daySections(foldFacts([fact("a", "Sam is vegetarian.", 60 * 24 * 12, now)]), now);
    expect(sections.map((s) => s.key)).toEqual(["earlier"]);
    expect(daySections([], now)).toEqual([]);
  });

  it("a folded row sits under its newest wording's day, not its oldest's", () => {
    const groups = foldFacts([
      fact("old", "Fernway has a free tier.", 60 * 24 * 10, now),
      fact("new", "Fernway has a free tier and a paid Fernway Plus plan.", 3, now),
    ]);
    expect(groups).toHaveLength(1);
    expect(daySections(groups, now).map((s) => s.key)).toEqual(["today"]);
  });
});

describe("the fold line under a row", () => {
  const when = (iso: string) => `@${iso.slice(11, 16)}`;
  it("counts the older ways and dates the oldest", () => {
    const now = new Date("2026-09-28T12:00:00Z");
    const [group] = foldFacts([
      fact("c", "Fernway has a free tier.", 52, now),
      fact("b", "Fernway has a free tier and a paid Fernway Plus plan.", 41, now),
      fact("a", "Fernway has a free tier and a paid Fernway Plus plan priced at $7.99 per month.", 2, now),
    ]);
    expect(group.others.map((c) => c.id)).toEqual(["b", "c"]);
    expect(foldNote(group, when)).toBe("Said 2 other ways since @11:08");
  });
  it("says way, not ways, for one", () => {
    const [group] = foldFacts([fact("c", "Fernway has a free tier.", 52), fact("a", "Fernway has a free tier and a Plus plan.", 2)]);
    expect(foldNote(group, when)).toMatch(/^Said 1 other way since /);
  });
  it("is nothing for a row said once", () => {
    const [group] = foldFacts([fact("a", "Sam is vegetarian.", 2)]);
    expect(foldNote(group, when)).toBeNull();
  });
});
