import { describe, expect, it } from "vitest";

import { readingAge, shortReset, tightest, timeLeft, type PlanWindow } from "./usage-plans";

const now = Date.now();
const limit = (used: number, hours: number, model?: string): PlanWindow => ({
  label: "Weekly",
  used,
  model,
  minutes: 100 * 60,
  reset: new Date(now + hours * 3_600_000).toISOString(),
});

describe("a plan's limits", () => {
  it("say when they are full again, in a few letters", () => {
    expect([70, 96, 0.5, -3].map((hours) => shortReset(limit(1, hours), now))).toEqual(["2d 22h", "4d", "30m", "now"]);
    expect(shortReset({ label: "Weekly", used: 1 }, now)).toBe("");
  });

  it("know how much of their time is left, when they say how long they last", () => {
    expect([timeLeft(limit(1, 50), now), timeLeft(limit(1, -3), now), timeLeft({ label: "Weekly", used: 5 }, now)]).toEqual([0.5, 0, undefined]);
  });

  it("name the one a chat meets first, for its model", () => {
    const plan = { provider: "claude-plan", usage: { windows: [limit(20, 9), limit(60, 9), limit(90, 9, "Fable")], banked: 0, checked: now } };
    expect(["Claude Fable 5.2", "Claude Opus 5.6"].map((model) => tightest(plan, model)!.used)).toEqual([90, 60]);
    expect(tightest({ ...plan, expired: true }, "Claude Opus 5.6")).toBeUndefined();
  });

  it("say how old a reading is", () => {
    expect([0, 14, 60, 180, 1440, 2880].map((min) => readingAge(now - min * 60_000, now))).toEqual([
      "just now",
      "14 min ago",
      "1 hour ago",
      "3 hours ago",
      "1 day ago",
      "2 days ago",
    ]);
  });
});
