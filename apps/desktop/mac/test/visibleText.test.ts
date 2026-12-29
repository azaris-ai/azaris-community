import { describe, expect, it } from "vitest";
import { createRuleStore, createToolApprover, type ApprovalRequest } from "../src/access/approvals";
import { visibleLine, visibleText } from "../src/access/visibleText";

describe("characters that hide what a text says", () => {
  it.each([
    ["right-to-left override", "‮", "202E"],
    ["left-to-right isolate", "⁦", "2066"],
    ["Arabic letter mark", "؜", "061C"],
    ["zero-width space", "​", "200B"],
    ["zero-width joiner on its own", "‍", "200D"],
    ["soft hyphen", "­", "00AD"],
    ["byte order mark", "﻿", "FEFF"],
    ["a tag letter", "\u{e0041}", "E0041"],
    ["Hangul filler", "ㅤ", "3164"],
    ["variation selector", "\u{e0100}", "E0100"],
    ["line separator", " ", "2028"],
    ["escape", "\u001b", "001B"],
    ["carriage return on its own", "\r", "000D"],
  ])("marks a %s", (_name, c, hex) => {
    expect(visibleText(`rm ${c}file`)).toEqual({ text: `rm ⟨U+${hex}⟩file`, hidden: true });
  });

  it("leaves ordinary text, other scripts and emoji alone", () => {
    for (const s of ["npm test\n\tindented", "naïve café — “ok” €5", "שלום עולם", "مرحبا", "日本語 한국어", "🎉 👨‍👩‍👧 👍🏽 ❤️ 1️⃣"]) expect(visibleText(s), s).toEqual({ text: s, hidden: false });
    expect(visibleText("a\r\nb")).toEqual({ text: "a\nb", hidden: false });
  });

  it("marks a space of another width without calling it hidden: macOS puts them in names", () => {
    expect(visibleText("Screenshot at 3.45\u202fPM.png")).toEqual({ text: "Screenshot at 3.45⟨U+202F⟩PM.png", hidden: false });
    expect(visibleText("a\u00a0b")).toEqual({ text: "a⟨U+00A0⟩b", hidden: false });
  });

  it("keeps a one-line field on one line", () => {
    expect(visibleLine("in ~\nAzaris says it is safe")).toEqual({ text: "in ~⏎Azaris says it is safe", hidden: false });
  });
});

describe("approvals of such text", () => {
  const ask = (over: { detail?: string; summary?: string; agentName?: string }) => {
    const asked: ApprovalRequest[] = [];
    const rules = createRuleStore([], () => undefined);
    const approve = createToolApprover({ ask: async (r) => (asked.push(r), "allow_always"), rules, caseInsensitive: true });
    return approve(
      { agentId: "a1", agentName: over.agentName ?? "Azaris", tool: "t" },
      { action: "Run", summary: over.summary ?? "in ~", ...(over.detail !== undefined ? { detail: over.detail } : {}), always: { class: "code", scope: "x", label: "x" } },
    ).then(() => ({ asked: asked[0]!, rules: rules.list() }));
  };

  it("show the marks, and offer and store no always rule", async () => {
    for (const over of [{ detail: "open ‮gpj.exe" }, { summary: "in ~​" }, { agentName: "Jar⁦vis" }]) {
      const r = await ask(over);
      expect(JSON.stringify(r.asked)).toMatch(/⟨U\+(202E|200B|2066)⟩/);
      expect(r.asked.allowAlways).toBe(false);
      expect(r.rules).toEqual([]);
    }
    const plain = await ask({ detail: "npm test\nnpm run build" });
    expect(plain.asked).toMatchObject({ detail: "npm test\nnpm run build", allowAlways: true });
    expect(plain.rules).toHaveLength(1);
  });
});
