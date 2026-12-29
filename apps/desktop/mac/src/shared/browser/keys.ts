// Key names the agent may press (local_browser_press), mapped onto
// Input.dispatchKeyEvent fields. Modifier prefixes: "Shift+Tab", "Control+a".

import { BrowserError } from "./cdp";

export interface KeySpec {
  key: string;
  code: string;
  keyCode: number;
  /** Text the key inserts (Enter → "\r", so it submits forms). */
  text?: string;
}

const NAMED: Record<string, KeySpec> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
};

/** CDP modifier bits. */
const MODIFIERS: Record<string, number> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };

export interface ParsedKey {
  spec: KeySpec;
  modifiers: number;
  /** Display form for approvals, e.g. "Shift+Tab". */
  label: string;
}

export function parseKey(raw: unknown): ParsedKey {
  if (typeof raw !== "string" || raw.trim() === "") throw new BrowserError("invalid", "key must be a non-empty string, e.g. Enter, Tab, Escape, ArrowDown.");
  const t = raw.trim();
  let parts: string[];
  let last: string;
  // "+" itself, or "Shift++".
  if (t === "+") {
    parts = [];
    last = "+";
  } else if (t.endsWith("++")) {
    parts = t.slice(0, -2).split("+");
    last = "+";
  } else {
    parts = t.split("+");
    last = parts.pop() ?? "";
  }
  let modifiers = 0;
  const labels: string[] = [];
  for (const p of parts) {
    const bit = MODIFIERS[p.trim().toLowerCase()];
    if (bit === undefined) throw new BrowserError("invalid", `Unknown modifier "${p}" in key "${raw}".`);
    modifiers |= bit;
    labels.push(p.trim());
  }
  let spec = NAMED[last.toLowerCase()];
  if (!spec) {
    if ([...last].length !== 1) throw new BrowserError("invalid", `Unknown key "${last}". Use Enter, Tab, Escape, Backspace, Delete, Space, Arrow keys, Home, End, PageUp, PageDown or a single character.`);
    const ch = last;
    const upper = ch.toUpperCase();
    const isLetter = /^[a-z]$/i.test(ch);
    const isDigit = /^[0-9]$/.test(ch);
    spec = {
      key: ch,
      code: isLetter ? `Key${upper}` : isDigit ? `Digit${ch}` : "",
      keyCode: isLetter ? upper.charCodeAt(0) : isDigit ? ch.charCodeAt(0) : 0,
      text: ch,
    };
  }
  // With Control/Meta held a key doesn't insert text.
  if (modifiers & (2 | 4) && spec.text !== undefined && spec.key !== "Enter") spec = { ...spec, text: undefined };
  labels.push(spec.key === " " ? "Space" : spec.key);
  return { spec, modifiers, label: labels.join("+") };
}
