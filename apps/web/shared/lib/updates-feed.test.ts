import { describe, expect, it } from "vitest";

import { feedDayOf, feedSections, feedWhen } from "./updates-feed";

const now = new Date("2026-09-30T15:30:00");
const at = (iso: string) => new Date(iso).toISOString();

describe("day sections", () => {
  it("cuts at local midnight, the day before, the week, then older", () => {
    expect(feedDayOf(at("2026-09-30T00:00:01"), now)).toBe("today");
    expect(feedDayOf(at("2026-09-29T23:59:00"), now)).toBe("yesterday");
    expect(feedDayOf(at("2026-09-29T00:00:00"), now)).toBe("yesterday");
    expect(feedDayOf(at("2026-09-28T23:00:00"), now)).toBe("week");
    expect(feedDayOf(at("2026-09-24T00:00:00"), now)).toBe("week");
    expect(feedDayOf(at("2026-09-23T23:00:00"), now)).toBe("older");
    expect(feedDayOf("not a date", now)).toBe("older");
  });

  it("groups in order, keeps the cards' order inside a day, and drops empty days", () => {
    const card = (id: string, iso: string) => ({ id, kind: "note" as const, title: "", body: "", at: at(iso), unread: false });
    const sections = feedSections(
      [card("a", "2026-09-30T09:00:00"), card("b", "2026-09-30T08:00:00"), card("c", "2026-09-27T09:00:00"), card("d", "2026-09-01T09:00:00")],
      now,
    );
    expect(sections.map((s) => [s.key, s.label, s.cards.map((c) => c.id)])).toEqual([
      ["today", "Today", ["a", "b"]],
      ["week", "Earlier this week", ["c"]],
      ["older", "Older", ["d"]],
    ]);
    expect(feedSections([], now)).toEqual([]);
  });

  it("shows the clock under Today and Yesterday, the weekday this week, the date before", () => {
    expect(feedWhen(at("2026-09-30T09:02:00"), now)).toMatch(/^9:02/);
    expect(feedWhen(at("2026-09-29T18:00:00"), now)).toMatch(/^6:00/);
    expect(feedWhen(at("2026-09-28T09:00:00"), now)).toMatch(/^Mon, 9:00/);
    expect(feedWhen(at("2026-09-01T09:00:00"), now)).toMatch(/^Sep 1$/);
    expect(feedWhen("not a date", now)).toBe("");
  });
});
