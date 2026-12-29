import { describe, expect, it } from "vitest";
import { parseKeyCombo } from "../src/executors/keys";
import { ToolError } from "../src/access/protocol";

describe("parseKeyCombo", () => {
  it("reads named keys, letters and modifiers", () => {
    expect(parseKeyCombo("Enter")).toMatchObject({ code: 36, cmd: false, label: "Return" });
    expect(parseKeyCombo("cmd+s")).toMatchObject({ code: 1, cmd: true, shift: false, label: "⌘S" });
    expect(parseKeyCombo("Command+Shift+T")).toMatchObject({ code: 17, cmd: true, shift: true, label: "⇧⌘T" });
    expect(parseKeyCombo("ctrl+option+F5")).toMatchObject({ code: 96, ctrl: true, alt: true, label: "⌃⌥F5" });
    expect(parseKeyCombo("ArrowDown")).toMatchObject({ code: 125, label: "↓" });
    expect(parseKeyCombo("cmd+,")).toMatchObject({ code: 43, cmd: true });
    expect(parseKeyCombo("esc").code).toBe(53);
    expect(parseKeyCombo("5").code).toBe(23);
  });

  it("refuses junk with a usable message", () => {
    for (const bad of ["", "cmd+", "cmd++", "hyper+s", "cmd+shift", "s+cmd", "cmd+launchrockets", 5, undefined, "x".repeat(61)]) {
      expect(() => parseKeyCombo(bad), String(bad)).toThrow(ToolError);
    }
    expect(() => parseKeyCombo("cmd+banana")).toThrow(/Unknown key “banana”/);
  });
});
