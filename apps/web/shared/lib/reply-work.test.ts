import { describe, expect, it } from "vitest";

import type { Thought, ToolCall } from "@/lib/chat-types";
import { groupTrace, splitByToolCalls } from "./chat-segments";
import { briefWork, foldWork, formatElapsed, storedWorkSeconds, workSummary, type TraceItem } from "./reply-work";

const call = (id: string, tool: string, at: number): ToolCall => ({ id, tool, status: "completed", at });
const thought = (id: string, text: string, at: number): Thought => ({ id, text, at });

describe("foldWork", () => {
  it("lifts every step out and keeps all the text, in order", () => {
    const content = "Let me look. Your latest email is from Garden Supply.";
    const groups = groupTrace(
      splitByToolCalls(content, [call("a", "GOOGLESUPER_FETCH_EMAILS", 0), call("b", "execute_code", 12)], undefined, undefined, [
        thought("t", "Checking both inboxes", 0),
      ]),
    );
    const fold = foldWork(groups);
    expect(fold).not.toBeNull();
    expect(fold!.before).toEqual([]);
    expect(fold!.items.map((i) => i.kind)).toEqual(["tools", "thought", "tools"]);
    const texts = fold!.after.map((g) => (g.kind === "one" && g.segment.kind === "text" ? g.segment.text : g.kind));
    expect(texts).toEqual(["Let me look.", " Your latest email is from Garden Supply."]);
  });

  it("keeps what came before the first step above the line", () => {
    const groups = groupTrace(splitByToolCalls("Sure.", [call("a", "web_search", 5)]));
    const fold = foldWork(groups)!;
    expect(fold.before).toHaveLength(1);
    expect(fold.after).toEqual([]);
  });

  it("has nothing to fold without steps", () => {
    expect(foldWork(groupTrace(splitByToolCalls("Hi Fern.", [])))).toBeNull();
  });
});

describe("workSummary", () => {
  const tools = (...names: string[]): TraceItem => ({
    kind: "tools",
    calls: names.map((n, i) => call(`${n}-${i}`, n, 0)),
  });
  const think: TraceItem = { kind: "thought", thought: thought("t", "x", 0) };

  it("leads with the time, then names each kind of work once", () => {
    expect(
      workSummary([tools("GOOGLESUPER_FETCH_EMAILS", "GOOGLESUPER_FETCH_EMAILS"), think, tools("execute_code"), tools("read_file"), tools("terminal")], 42),
    ).toBe("Worked for 42s · checked your email, ran a command and read files");
  });

  it("names every call's work, not just a batch's last", () => {
    expect(workSummary([tools("GOOGLESUPER_FETCH_EMAILS", "execute_code")], 9)).toBe(
      "Worked for 9s · checked your email and ran a command",
    );
  });

  it("counts the rest past three", () => {
    expect(workSummary([tools("web_search"), tools("read_file"), tools("terminal"), tools("honcho_recall"), tools("write_file")], 75)).toBe(
      "Worked for 1m 15s · searched the web, read files and 3 more",
    );
  });

  it("says a turn only thought, with or without its time", () => {
    expect(workSummary([think], 17)).toBe("Thought for 17s");
    expect(workSummary([think])).toBe("Thought");
  });

  it("names the work when the time is unknown", () => {
    expect(workSummary([tools("web_search")])).toBe("Searched the web");
    expect(workSummary([tools("web_search"), tools("GOOGLECALENDAR_FIND_EVENT")], 0)).toBe(
      "Searched the web and checked your calendar",
    );
  });
});

describe("formatElapsed", () => {
  it("reads seconds, minutes and hours", () => {
    expect(formatElapsed(7)).toBe("7s");
    expect(formatElapsed(60)).toBe("1m");
    expect(formatElapsed(72)).toBe("1m 12s");
    expect(formatElapsed(3900)).toBe("1h 5m");
  });
});

describe("storedWorkSeconds", () => {
  it("is the gap between the question and the saved reply", () => {
    expect(storedWorkSeconds(1_000, 43_400)).toBe(42);
  });
  it("is unknown without a question, or for a gap no turn takes", () => {
    expect(storedWorkSeconds(undefined, 43_400)).toBeUndefined();
    expect(storedWorkSeconds(43_400, 1_000)).toBeUndefined();
    expect(storedWorkSeconds(0, 7 * 3600 * 1000)).toBeUndefined();
    expect(storedWorkSeconds(1, 1 + 7 * 3600 * 1000)).toBeUndefined();
  });
});

describe("briefWork", () => {
  const tools = (...calls: ToolCall[]): TraceItem => ({ kind: "tools", calls });
  const read = (n: number, extra: Partial<ToolCall> = {}): ToolCall => ({ ...call(`${n}`, "read_file", 0), ...extra });
  const many = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => read(from + i));

  it("keeps the latest four, and any other that runs or failed", () => {
    const { shown, hidden } = briefWork([tools(read(1), read(2, { failed: true }), read(3, { status: "running" }), ...many(4, 9))], true);
    expect([...hidden]).toEqual(["1", "4", "5"]);
    expect(shown).toHaveLength(1);
  });
  it("drops the batches and thoughts before them that are over", () => {
    const t = (id: string): TraceItem => ({ kind: "thought", thought: thought(id, id, 0) });
    const items = [t("a"), tools(...many(1, 3)), t("b"), tools(...many(4, 6)), t("c"), tools(read(7))];
    const { shown, hidden } = briefWork(items, true);
    expect([...hidden]).toEqual(["1", "2", "3"]);
    expect(shown).toEqual(items.slice(2));
  });
  it("leaves a short run alone, and everything once asked for", () => {
    const five = [tools(...many(1, 5))];
    expect(briefWork(five, true)).toEqual({ shown: five, hidden: new Set() });
    expect(briefWork([tools(...many(1, 9))], false).hidden.size).toBe(0);
  });
});
