import { describe, expect, it } from "vitest";
import type { PlanItem } from "@/lib/chat-types";
import { currentItem, planCount, planStart } from "@/lib/plan";
import { settledItems } from "@/lib/reply-work";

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

it("leaves out the step the agent is still on", () => {
  const call = (id: string, status: "running" | "completed") => ({ id, tool: "read_file", status });
  const thought = (id: string) => ({ kind: "thought" as const, thought: { id, text: id } });
  const items = [thought("a"), { kind: "tools" as const, calls: [call("1", "completed"), call("2", "running")] }, { kind: "tools" as const, calls: [call("3", "running")] }, thought("b")];
  const left = settledItems(items, { lastEvent: "reasoning", thoughts: [{ id: "a", text: "a" }, { id: "b", text: "b" }] });
  expect(left).toEqual([items[0], { kind: "tools", calls: [call("1", "completed")] }]);
});
