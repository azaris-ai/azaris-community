import { describe, expect, it } from "vitest";

import { groupTrace, splitByToolCalls } from "./chat-segments";

const call = (id: string, at?: number) => ({ id, tool: "t", status: "completed" as const, at });

describe("splitByToolCalls", () => {
  it("interleaves text and tool batches in order", () => {
    const content = "Checking first.\nDone, now the answer.";
    const segs = splitByToolCalls(content, [call("a", 15), call("b", 15), call("c", 16)]);
    expect(segs.map((s) => s.kind)).toEqual(["text", "tools", "text", "tools", "text"]);
    expect(segs[0]).toEqual({ kind: "text", text: "Checking first." });
    expect((segs[1] as { calls: unknown[] }).calls).toHaveLength(2);
    expect(segs[2]).toEqual({ kind: "text", text: "\n" });
    expect(segs[4]).toEqual({ kind: "text", text: "Done, now the answer." });
  });
  it("puts calls without a position at the top", () => {
    const segs = splitByToolCalls("Answer.", [call("a")]);
    expect(segs.map((s) => s.kind)).toEqual(["tools", "text"]);
  });
  it("handles no calls and no text", () => {
    expect(splitByToolCalls("Just text", undefined)).toEqual([{ kind: "text", text: "Just text" }]);
    expect(splitByToolCalls("", [call("a", 0)]).map((s) => s.kind)).toEqual(["tools"]);
  });
  it("clamps a position beyond the content", () => {
    const segs = splitByToolCalls("ab", [call("a", 99)]);
    expect(segs.map((s) => s.kind)).toEqual(["text", "tools"]);
  });
});

it("anchors an approval where the run paused, before text that streamed after it was answered", () => {
  const approval = {
    id: "ap1",
    runId: "run",
    command: "python3 -c …",
    description: "",
    choices: ["once", "deny"],
    status: "responded",
    choice: "once",
    at: 9,
  } as never;
  const segs = splitByToolCalls("Creating… Created the task.", [], [approval]);
  expect(segs.map((s) => s.kind)).toEqual(["text", "approval", "text"]);
  expect((segs[0] as { text: string }).text).toBe("Creating…");
  expect((segs[2] as { text: string }).text).toBe(" Created the task.");
});

it("keeps an approval without an anchor after everything (older transcripts)", () => {
  const approval = { id: "ap2", runId: "run", command: "", description: "", choices: [], status: "pending" } as never;
  const segs = splitByToolCalls("hello", [], [approval]);
  expect(segs.map((s) => s.kind)).toEqual(["text", "approval"]);
});

it("anchors a question where it was asked, ahead of later tool activity", () => {
  const question = { id: "q1", runId: "run", status: "responded", at: 5 } as never;
  const segs = splitByToolCalls("Hello then more text", [call("t1", 12)], [], [question]);
  expect(segs.map((s) => s.kind)).toEqual(["text", "question", "text", "tools", "text"]);
});

describe("thoughts", () => {
  it("interleaves thoughts with tool batches by arrival order at the same anchor", () => {
    const thoughts = [
      { id: "th1", text: "**Planning**", at: 0, seq: 1 },
      { id: "th2", text: "Reading the result", at: 0, seq: 3 },
    ];
    const calls = [{ id: "gmail", tool: "gmail", status: "completed" as const, at: 0, seq: 2 }];
    const segs = splitByToolCalls("All set.", calls, [], [], thoughts);
    expect(segs.map((s) => s.kind)).toEqual(["thought", "tools", "thought", "text"]);
    expect((segs[0] as { thought: { id: string } }).thought.id).toBe("th1");
    expect((segs[2] as { thought: { id: string } }).thought.id).toBe("th2");
  });
  it("keeps a thought before text that streamed after it", () => {
    const segs = splitByToolCalls("Here is the plan.", [], [], [], [{ id: "th", text: "Thinking it over", at: 0, seq: 1 }]);
    expect(segs.map((s) => s.kind)).toEqual(["thought", "text"]);
  });
});

describe("groupTrace", () => {
  it("runs consecutive thoughts and tool batches together and keeps text and questions apart", () => {
    const segs = splitByToolCalls(
      "Here is the answer.",
      [{ id: "t", tool: "terminal", status: "completed" as const, at: 0, seq: 2 }],
      [],
      [{ id: "q", runId: "r", questionId: "c", question: "?", options: [], multiSelect: false, status: "responded", at: 0, seq: 3 } as never],
      [
        { id: "th1", text: "one", at: 0, seq: 1 },
        { id: "th2", text: "two", at: 0, seq: 4 },
      ],
    );
    const groups = groupTrace(segs);
    expect(groups.map((g) => (g.kind === "trace" ? `trace:${g.items.map((i) => i.kind).join("+")}` : g.segment.kind))).toEqual([
      "trace:thought+tools",
      "question",
      "trace:thought",
      "text",
    ]);
  });
});
