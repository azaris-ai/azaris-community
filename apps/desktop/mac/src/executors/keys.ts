// Key combos for local_screen_key ("cmd+shift+s", "Enter", "F5"): parsed to a
// macOS virtual key code (US layout, Carbon kVK_*) plus modifiers, which is
// what native/azaris-helper posts.
import { ToolError } from "../access/protocol";

export interface KeyCombo {
  code: number;
  cmd: boolean;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  fn: boolean;
  /** "⌘⇧S", "Return", "⌃F5", for approvals and results. */
  label: string;
}

const LETTERS: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
};
const DIGITS: Record<string, number> = { "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29 };
const PUNCT: Record<string, number> = { "=": 24, "-": 27, "]": 30, "[": 33, "'": 39, ";": 41, "\\": 42, ",": 43, "/": 44, ".": 47, "`": 50 };

/** Named keys → [code, label]. */
const NAMED: Record<string, [number, string]> = {
  enter: [36, "Return"], return: [36, "Return"], tab: [48, "Tab"], space: [49, "Space"],
  backspace: [51, "Delete"], delete: [51, "Delete"], forwarddelete: [117, "Forward Delete"], del: [117, "Forward Delete"],
  escape: [53, "Esc"], esc: [53, "Esc"],
  up: [126, "↑"], arrowup: [126, "↑"], down: [125, "↓"], arrowdown: [125, "↓"],
  left: [123, "←"], arrowleft: [123, "←"], right: [124, "→"], arrowright: [124, "→"],
  home: [115, "Home"], end: [119, "End"], pageup: [116, "Page Up"], pagedown: [121, "Page Down"],
  minus: [27, "-"], equal: [24, "="], comma: [43, ","], period: [47, "."], slash: [44, "/"], semicolon: [41, ";"],
  quote: [39, "'"], backslash: [42, "\\"], bracketleft: [33, "["], bracketright: [30, "]"], backquote: [50, "`"], grave: [50, "`"],
  f1: [122, "F1"], f2: [120, "F2"], f3: [99, "F3"], f4: [118, "F4"], f5: [96, "F5"], f6: [97, "F6"],
  f7: [98, "F7"], f8: [100, "F8"], f9: [101, "F9"], f10: [109, "F10"], f11: [103, "F11"], f12: [111, "F12"],
};

const MODS: Record<string, "cmd" | "shift" | "alt" | "ctrl" | "fn"> = {
  cmd: "cmd", command: "cmd", meta: "cmd", super: "cmd", "⌘": "cmd",
  shift: "shift", "⇧": "shift",
  alt: "alt", option: "alt", opt: "alt", "⌥": "alt",
  ctrl: "ctrl", control: "ctrl", "⌃": "ctrl",
  fn: "fn",
};

function keyOf(name: string): [number, string] | null {
  const k = name.toLowerCase();
  if (k in LETTERS) return [LETTERS[k]!, k.toUpperCase()];
  if (k in DIGITS) return [DIGITS[k]!, k];
  if (k in PUNCT) return [PUNCT[k]!, k];
  return NAMED[k] ?? null;
}

const BAD = 'Use a key name with optional modifiers joined by "+", e.g. "Enter", "Escape", "cmd+s", "cmd+shift+t", "ctrl+F5".';

export function parseKeyCombo(raw: unknown): KeyCombo {
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > 60) throw new ToolError("invalid", `keys is required. ${BAD}`);
  // "cmd++" isn't supported; "+" separates.
  const parts = raw.trim().split("+").map((p) => p.trim());
  if (parts.some((p) => p === "")) throw new ToolError("invalid", `“${raw}” isn't a key combo. ${BAD}`);
  const out: KeyCombo = { code: -1, cmd: false, shift: false, alt: false, ctrl: false, fn: false, label: "" };
  let key: [number, string] | null = null;
  for (const [i, p] of parts.entries()) {
    const mod = MODS[p.toLowerCase()];
    if (mod && i < parts.length - 1) {
      out[mod] = true;
      continue;
    }
    if (i !== parts.length - 1) throw new ToolError("invalid", `“${p}” isn't a modifier (cmd, shift, option, ctrl, fn). ${BAD}`);
    key = keyOf(p);
    if (!key) throw new ToolError("invalid", `Unknown key “${p}”. ${BAD}`);
  }
  if (!key) throw new ToolError("invalid", BAD);
  out.code = key[0];
  out.label = `${out.fn ? "fn " : ""}${out.ctrl ? "⌃" : ""}${out.alt ? "⌥" : ""}${out.shift ? "⇧" : ""}${out.cmd ? "⌘" : ""}${key[1]}`;
  return out;
}

const SPACE = 49;
const TAB = 48;
const ESC = 53;
const FUNCTION_KEYS = new Set(Object.entries(NAMED).filter(([k]) => /^f\d+$/.test(k)).map(([, [code]]) => code));
const ARROWS = new Set([123, 124, 125, 126]);

/**
 * True for combos macOS (or a launcher) takes before the app in front sees
 * them: Spotlight, the app switcher, Mission Control, the Dock and menu bar,
 * Force Quit, Lock and Log Out, screenshots, and any with fn or a function key.
 */
export function isSystemShortcut(k: KeyCombo): boolean {
  const digit = Object.values(DIGITS).includes(k.code);
  if (k.fn || FUNCTION_KEYS.has(k.code)) return true;
  if (k.code === SPACE) return k.cmd || k.alt || k.ctrl;
  if (k.code === TAB || k.code === ESC) return k.cmd || k.alt;
  if (k.ctrl && (ARROWS.has(k.code) || digit)) return true;
  if (k.cmd && k.shift && digit) return true;
  if (k.cmd && k.code === LETTERS.q) return k.shift || k.ctrl || k.alt;
  if (k.cmd && k.alt && k.code === LETTERS.d) return true;
  return k.ctrl && k.alt && k.cmd;
}
