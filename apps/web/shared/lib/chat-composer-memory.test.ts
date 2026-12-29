import { describe, expect, it } from "vitest";

import {
  HISTORY_LIMIT,
  caretOnFirstLine,
  caretOnLastLine,
  parseHistory,
  pushHistory,
  stepHistory,
} from "./chat-composer-memory";

describe("pushHistory", () => {
  it("appends trimmed prompts and skips empties and immediate repeats", () => {
    let list: string[] = [];
    list = pushHistory(list, "  hello ");
    list = pushHistory(list, "hello");
    list = pushHistory(list, "   ");
    list = pushHistory(list, "world");
    list = pushHistory(list, "hello");
    expect(list).toEqual(["hello", "world", "hello"]);
  });
  it("caps at the limit from the old end", () => {
    let list: string[] = [];
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) list = pushHistory(list, `p${i}`);
    expect(list).toHaveLength(HISTORY_LIMIT);
    expect(list[0]).toBe("p5");
    expect(list[list.length - 1]).toBe(`p${HISTORY_LIMIT + 4}`);
  });
});

describe("parseHistory", () => {
  it("tolerates junk", () => {
    expect(parseHistory(null)).toEqual([]);
    expect(parseHistory("nope")).toEqual([]);
    expect(parseHistory(JSON.stringify(["a", 1, "", "b"]))).toEqual(["a", "b"]);
  });
});

describe("caret line checks", () => {
  it("knows the first and last lines", () => {
    expect(caretOnFirstLine("one\ntwo", 2)).toBe(true);
    expect(caretOnFirstLine("one\ntwo", 5)).toBe(false);
    expect(caretOnLastLine("one\ntwo", 5)).toBe(true);
    expect(caretOnLastLine("one\ntwo", 1)).toBe(false);
    expect(caretOnFirstLine("", 0)).toBe(true);
    expect(caretOnLastLine("", 0)).toBe(true);
  });
});

describe("stepHistory", () => {
  const history = ["oldest", "middle", "newest"];
  it("walks older from the live draft, newest first", () => {
    expect(stepHistory(history, -1, "older", "draft")).toEqual({ index: 0, text: "newest" });
    expect(stepHistory(history, 0, "older", "draft")).toEqual({ index: 1, text: "middle" });
    expect(stepHistory(history, 1, "older", "draft")).toEqual({ index: 2, text: "oldest" });
    expect(stepHistory(history, 2, "older", "draft")).toBeNull();
  });
  it("walks newer back to the stashed draft", () => {
    expect(stepHistory(history, 2, "newer", "draft")).toEqual({ index: 1, text: "middle" });
    expect(stepHistory(history, 0, "newer", "draft")).toEqual({ index: -1, text: "draft" });
    expect(stepHistory(history, -1, "newer", "draft")).toBeNull();
  });
  it("does nothing with no history", () => {
    expect(stepHistory([], -1, "older", "")).toBeNull();
  });
});
