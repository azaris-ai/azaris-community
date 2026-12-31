import { describe, expect, it } from "vitest";
import type { PlanItem } from "@/lib/chat-types";
import { currentItem, planCount, planStart } from "@/lib/plan";

const words = { x: "completed", ">": "in_progress", " ": "pending", "-": "cancelled" } as const;
const plan = (marks: string): PlanItem[] => [...marks].map((m, i) => ({ text: `${i}`, status: words[m as keyof typeof words] }));

describe("the agent's task list", () => {
  it("knows where the agent is", () => {
    expect(["x> ", "x  ", "xx", "x-"].map((m) => currentItem(plan(m)))).toEqual([1, 1, -1, -1]);
  });
  it("counts what is done, without what was dropped", () => {
    expect(planCount(plan("xx->  "))).toEqual({ done: 2, total: 5 });
  });
  it("follows the agent down a long list", () => {
    expect(["x>     ", ">         ", "xxxxx>    ", "xxxxxxxxx>", "xxxxxxxxxx"].map((m) => planStart(plan(m)))).toEqual([0, 0, 3, 3, 3]);
  });
});
