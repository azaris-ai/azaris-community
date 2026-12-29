// local_screen_*: screenshots of the main
// display, the running apps, and clicks/typing/keys/app launches through
// native/azaris-helper. Every input asks the owner first ("always for this
// app" where that's safe), and the target is checked again after they answer:
// the screen may have changed while the approval was up.
//
// Coordinates the agent sends are pixels in the screenshot, which is the main
// display scaled to fit 1568 px (so 1:1 with screen points on a laptop).

import type { ContentBlock } from "../access/protocol";
import { ToolError } from "../access/protocol";
import type { AlwaysClass, ToolApprovalRequest, ToolContext, ToolExecutor } from "../access/toolContext";
import { asksEveryTime, NOTIFICATION_CENTER, OUR_BUNDLES, SCREEN_TOOLS } from "../access/tools";
import type { HelperRunner } from "./helper";
import { fitLongEdge, type DecodedImage } from "./images";
import { isSystemShortcut, parseKeyCombo } from "./keys";

export const SCREEN_MAX_EDGE = 1568;
const JPEG_QUALITY = 80;
const MAX_TYPE = 2000;

export const SCREEN_RECORDING_OFF =
  "Screen Recording is off for Azaris, so you can't see the screen. Ask the owner to turn it on in Azaris: Settings → Your computer → Screen control.";
export const ACCESSIBILITY_OFF =
  "Accessibility is off for Azaris, so you can't click or type. Ask the owner to turn it on in Azaris: Settings → Your computer → Screen control.";
export const SELF_REFUSED = "That's Azaris's own window; agents can't click or type in it. Ask the owner.";
export const SECURITY_REFUSED = "That's a macOS password or security prompt; agents can't use those. Ask the owner.";

/** System prompts agents never touch (password sheets, Touch ID, the login window). */
const REFUSED_BUNDLES = new Set([
  "com.apple.SecurityAgent",
  "com.apple.loginwindow",
  "com.apple.LocalAuthentication.UIAgent",
  "com.apple.coreautha",
  "com.apple.ScreenSaver.Engine",
]);

export interface AppRef {
  pid: number;
  name: string;
  bundle?: string;
}

export interface HelperWindow {
  pid: number;
  owner: string;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  title?: string;
  bundle?: string;
}

export interface ScreenInfo {
  screen: { width: number; height: number };
  accessibility: boolean;
  screenRecording: boolean;
  secureInput: boolean;
  frontmost?: AppRef;
  /** Whose field has the keyboard: a panel like Spotlight takes it while another app stays in front. */
  focused?: AppRef;
}

export interface ScreenDeps {
  helper: HelperRunner;
  /** The main display as an image (screencapture), at full resolution. */
  capture(signal: AbortSignal): Promise<DecodedImage>;
  /** This app's pid: its windows (approvals, Settings) are never targets. */
  selfPid: number;
  /** Shows "<agent> is using your screen"; `at` is a point the banner must not cover. */
  acting?(agentName: string, at?: { x: number; y: number }): void;
  /** Hides the banner if it's over `at`, so it isn't what a click hits. */
  uncover?(at: { x: number; y: number }): Promise<void>;
  /** Marks a pending click while the owner decides. */
  marker?: { show(x: number, y: number): void; hide(): void };
  /** Whether an approval waits for the owner: its notification's buttons aren't the agent's to click. */
  approvalOpen?(): boolean;
  /** Moves Azaris's own window out of the way when it's in front (stepAside.ts). */
  stepAside?: { before(signal: AbortSignal): Promise<boolean>; after(): void };
  sleep?(ms: number): Promise<void>;
}

// ---------- geometry ----------

/** The screenshot's size for a screen of `w`×`h` points. */
export function shotSize(screen: { width: number; height: number }): { width: number; height: number } {
  return fitLongEdge(screen.width, screen.height, SCREEN_MAX_EDGE);
}

/** Screenshot pixels → screen points, refusing points outside the image. */
export function toScreenPoint(x: number, y: number, screen: { width: number; height: number }): { x: number; y: number } {
  const img = shotSize(screen);
  if (!(x >= 0 && y >= 0 && x < img.width && y < img.height)) {
    throw new ToolError("invalid", `x and y must be inside the screenshot: 0–${img.width - 1} across, 0–${img.height - 1} down.`);
  }
  return { x: Math.round(((x + 0.5) * screen.width) / img.width), y: Math.round(((y + 0.5) * screen.height) / img.height) };
}

function toImage(v: number, screenLen: number, imgLen: number): number {
  return Math.round((v * imgLen) / screenLen);
}

// ---------- parsing helper output ----------

function asApp(v: unknown): AppRef | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.pid !== "number") return undefined;
  return { pid: o.pid, name: typeof o.name === "string" && o.name ? o.name : "an app", ...(typeof o.bundle === "string" ? { bundle: o.bundle } : {}) };
}

function asWindow(v: unknown): HelperWindow | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const n = (k: string) => (typeof o[k] === "number" ? (o[k] as number) : 0);
  return {
    pid: n("pid"),
    owner: typeof o.owner === "string" ? o.owner : "",
    layer: n("layer"),
    x: n("x"),
    y: n("y"),
    width: n("width"),
    height: n("height"),
    ...(typeof o.title === "string" ? { title: o.title } : {}),
    ...(typeof o.bundle === "string" ? { bundle: o.bundle } : {}),
  };
}

export function parseInfo(o: Record<string, unknown>): ScreenInfo {
  const s = (o.screen ?? {}) as Record<string, unknown>;
  const width = typeof s.width === "number" && s.width > 0 ? s.width : 0;
  const height = typeof s.height === "number" && s.height > 0 ? s.height : 0;
  if (!width || !height) throw new ToolError("internal", "Couldn't read the screen size.");
  const front = asApp(o.frontmost);
  const focused = asApp(o.focused);
  return {
    screen: { width, height },
    accessibility: o.accessibility === true,
    screenRecording: o.screenRecording === true,
    secureInput: o.secureInput === true,
    ...(front ? { frontmost: front } : {}),
    ...(focused ? { focused } : {}),
  };
}

// ---------- targets ----------

export type Target = { app: AppRef } | { refused: string };

/**
 * What a click at a point lands in, from the helper's window stack (front to
 * back). Our own windows anywhere above the target refuse; high overlays
 * (layer ≥ 1000, usually click-through) and the Dock's screen-sized window are
 * looked through; the menu bar belongs to the frontmost app.
 */
export function pickTarget(stack: readonly HelperWindow[], selfPid: number, frontmost: AppRef | undefined): Target {
  let dock: HelperWindow | undefined;
  for (const w of stack) {
    if (w.pid === selfPid) return { refused: SELF_REFUSED };
    if (w.layer >= 1000) continue;
    if (w.bundle === "com.apple.dock") {
      dock ??= w;
      continue;
    }
    if (w.owner === "Window Server") return frontmost ? checkApp(frontmost, selfPid) : { refused: "Nothing is in front to click." };
    return checkApp({ pid: w.pid, name: w.owner || "an app", ...(w.bundle ? { bundle: w.bundle } : {}) }, selfPid);
  }
  if (dock) return { app: { pid: dock.pid, name: "the Dock", bundle: "com.apple.dock" } };
  return { app: { pid: 0, name: "the desktop", bundle: "com.apple.finder" } };
}

/** Refuses our own app and macOS security prompts. */
export function checkApp(app: AppRef, selfPid: number): Target {
  if (app.pid === selfPid) return { refused: SELF_REFUSED };
  if (app.bundle && REFUSED_BUNDLES.has(app.bundle)) return { refused: SECURITY_REFUSED };
  return { app };
}

function sameApp(a: AppRef, b: AppRef): boolean {
  return a.bundle && b.bundle ? a.bundle === b.bundle : a.pid === b.pid;
}

/** "Always allow <agent> to control <app>", unless the app asks every time. */
export function alwaysFor(app: AppRef): ToolApprovalRequest["always"] {
  const b = app.bundle;
  if (!b || asksEveryTime(b)) return undefined;
  return { class: "screen" satisfies AlwaysClass, scope: b, label: `to control ${app.name}` };
}

// ---------- args ----------

function num(args: Record<string, unknown>, k: string): number {
  const v = args[k];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ToolError("invalid", `${k} must be a number.`);
  return v;
}

function oneOf<T extends string>(args: Record<string, unknown>, k: string, allowed: readonly T[], dflt?: T): T {
  const v = args[k];
  if (v === undefined && dflt !== undefined) return dflt;
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) throw new ToolError("invalid", `${k} must be one of ${allowed.join(", ")}.`);
  return v as T;
}

function settle(outcome: "allow" | "deny" | "timeout"): void {
  if (outcome === "deny") throw new ToolError("denied", "The owner declined on their Mac.");
  if (outcome === "timeout") throw new ToolError("timeout", "The owner didn't answer on their Mac within 2 minutes.");
}

/** What will be typed, all of it, with each Return and Tab showing as a key. */
function keystrokes(text: string): string {
  return text.replace(/\r?\n/g, "⏎\n").replace(/\t/g, "⇥\t");
}

// ---------- executors ----------

export function screenExecutors(deps: ScreenDeps): Record<(typeof SCREEN_TOOLS)[number], ToolExecutor> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const info = async (signal: AbortSignal) => parseInfo(await deps.helper("info", {}, { signal }));

  const needAccessibility = (i: ScreenInfo) => {
    if (!i.accessibility) throw new ToolError("denied", ACCESSIBILITY_OFF);
  };

  async function shot(i: ScreenInfo, signal: AbortSignal, lead?: string): Promise<ContentBlock[]> {
    if (!i.screenRecording) {
      if (lead) return [{ type: "text", text: `${lead} (No screenshot: Screen Recording is off for Azaris.)` }];
      throw new ToolError("denied", SCREEN_RECORDING_OFF);
    }
    const img = await deps.capture(signal);
    const size = shotSize(i.screen);
    const scaled = img.width === size.width && img.height === size.height ? img : img.resize(size.width, size.height);
    const front = i.frontmost ? ` Frontmost app: ${i.frontmost.name}.` : "";
    const text =
      `${lead ? `${lead}\n` : ""}The main display, ${size.width}×${size.height}. ` +
      `Coordinates for local_screen_click and local_screen_scroll are pixels in this image (0,0 is the top left).${front}`;
    return [
      { type: "text", text },
      { type: "image", data: scaled.toJPEG(JPEG_QUALITY).toString("base64"), mimeType: "image/jpeg" },
    ];
  }

  /** A fresh screenshot after an action, once the screen has settled. */
  async function after(lead: string, waitMs: number, signal: AbortSignal): Promise<ContentBlock[]> {
    await sleep(waitMs);
    return shot(await info(signal), signal, lead);
  }

  async function targetAt(p: { x: number; y: number }, signal: AbortSignal): Promise<AppRef> {
    const o = await deps.helper("hit", p, { signal });
    const stack = Array.isArray(o.stack) ? o.stack.map(asWindow).filter((w): w is HelperWindow => w !== null) : [];
    const t = pickTarget(stack, deps.selfPid, asApp(o.frontmost));
    if ("refused" in t) throw new ToolError("denied", t.refused);
    if (t.app.bundle === NOTIFICATION_CENTER && deps.approvalOpen?.()) throw new ToolError("denied", SELF_REFUSED);
    return t.app;
  }

  /** The app typing and keys really go to: the one in front, or the panel over it that has the keyboard. */
  function keyboardApp(i: ScreenInfo): { app: AppRef; panel?: AppRef } {
    const app = front(i);
    if (!i.focused || sameApp(i.focused, app)) return { app };
    const t = checkApp(i.focused, deps.selfPid);
    if ("refused" in t) throw new ToolError("denied", t.refused);
    return { app, panel: t.app };
  }

  /** The frontmost app. */
  function front(i: ScreenInfo): AppRef {
    if (!i.frontmost) throw new ToolError("invalid", "No app is in front. Open one with local_screen_open_app first.");
    const t = checkApp(i.frontmost, deps.selfPid);
    if ("refused" in t) {
      throw new ToolError("denied", t.refused === SELF_REFUSED ? "Azaris is in front. Bring the app you want forward first (local_screen_open_app or a click)." : t.refused);
    }
    return t.app;
  }

  /**
   * The owner answering an approval brings Azaris to the front: give
   * the front back to the app that had it, as the agent's screenshot showed.
   */
  async function restoreFront(before: AppRef | undefined, signal: AbortSignal): Promise<void> {
    if (!before || before.pid === deps.selfPid) return;
    const now = await info(signal);
    if (now.frontmost?.pid !== deps.selfPid) return;
    await deps.helper("activate", { pid: before.pid }, { signal }).catch(() => undefined);
  }

  /**
   * After an approval, put `app` back in front. Refuses if it's gone, or if
   * the keys would now go somewhere else than the owner was told: another
   * panel, or a window of ours (Return there could answer an approval).
   */
  async function refocus(app: AppRef, panel: AppRef | undefined, signal: AbortSignal): Promise<void> {
    let now = await info(signal);
    if (!now.frontmost || !sameApp(now.frontmost, app) || now.focused?.pid === deps.selfPid) {
      const f = asApp((await deps.helper("activate", { pid: app.pid }, { signal })).frontmost);
      if (!f || !sameApp(f, app)) throw new ToolError("invalid", `Couldn't bring ${app.name} back to the front. Take a new screenshot and try again.`);
      now = await info(signal);
      // Our approval window can hold the keyboard a moment longer.
      for (let i = 0; i < 5 && now.focused?.pid === deps.selfPid; i++) {
        await sleep(100);
        now = await info(signal);
      }
    }
    const keys = now.focused ?? app;
    if (!sameApp(keys, panel ?? app)) throw new ToolError("invalid", `The screen changed while the owner was deciding (the keyboard is now in ${keys.name}). Take a new screenshot and try again.`);
  }

  async function ask(ctx: ToolContext, req: ToolApprovalRequest): Promise<void> {
    settle(await ctx.approve(req));
  }

  /** Every tool that looks at or acts on the screen steps around our own window first. */
  const aside =
    (fn: ToolExecutor): ToolExecutor =>
    async (args, ctx) => {
      // Our window just went: the banner says why (a screenshot shows none otherwise).
      if (await deps.stepAside?.before(ctx.signal)) deps.acting?.(ctx.agentName);
      try {
        return await fn(args, ctx);
      } finally {
        deps.stepAside?.after();
      }
    };

  return {
    local_screen_screenshot: aside(async (_args, ctx) => shot(await info(ctx.signal), ctx.signal)),

    local_screen_apps: async (_args, ctx) => {
      const o = await deps.helper("apps", {}, { signal: ctx.signal });
      const i = await info(ctx.signal);
      const img = shotSize(i.screen);
      const apps = (Array.isArray(o.apps) ? o.apps : []) as Record<string, unknown>[];
      const lines = [`Frontmost: ${i.frontmost ? `${i.frontmost.name}${i.frontmost.bundle ? ` (${i.frontmost.bundle})` : ""}` : "none"}`, "", "Running apps (name, bundle id, state):"];
      for (const a of apps) {
        const state = a.active === true ? "frontmost" : a.hidden === true ? "hidden" : "open";
        lines.push(`${String(a.name ?? "")}\t${String(a.bundle ?? "-")}\t${state}`);
      }
      const wins = (Array.isArray(o.windows) ? o.windows : []).map(asWindow).filter((w): w is HelperWindow => w !== null && w.pid !== deps.selfPid);
      lines.push("", "Windows, front to back (app, title, x, y, width, height in screenshot pixels):");
      for (const w of wins.slice(0, 40)) {
        const r = [toImage(w.x, i.screen.width, img.width), toImage(w.y, i.screen.height, img.height), toImage(w.width, i.screen.width, img.width), toImage(w.height, i.screen.height, img.height)];
        lines.push(`${w.owner}\t${w.title ?? ""}\t${r.join("\t")}`);
      }
      if (wins.length > 40) lines.push(`(${wins.length - 40} more windows)`);
      return [{ type: "text", text: lines.join("\n") }];
    },

    local_screen_scroll: aside(async (args, ctx) => {
      const direction = oneOf(args, "direction", ["up", "down", "left", "right"] as const);
      const amount = args.amount === undefined ? 400 : Math.min(3000, Math.max(1, Math.round(num(args, "amount"))));
      const i = await info(ctx.signal);
      needAccessibility(i);
      const p = toScreenPoint(num(args, "x"), num(args, "y"), i.screen);
      await deps.uncover?.(p);
      const app = await targetAt(p, ctx.signal);
      const pts = Math.round((amount * i.screen.height) / shotSize(i.screen).height);
      const dy = direction === "up" ? pts : direction === "down" ? -pts : 0;
      const dx = direction === "left" ? pts : direction === "right" ? -pts : 0;
      deps.acting?.(ctx.agentName, p);
      await deps.helper("scroll", { ...p, dx, dy }, { signal: ctx.signal });
      return after(`Scrolled ${direction} in ${app.name}.`, 300, ctx.signal);
    }),

    local_screen_click: aside(async (args, ctx) => {
      const button = oneOf(args, "button", ["left", "right"] as const, "left");
      const double = args.double === true;
      const i = await info(ctx.signal);
      needAccessibility(i);
      const p = toScreenPoint(num(args, "x"), num(args, "y"), i.screen);
      await deps.uncover?.(p);
      const app = await targetAt(p, ctx.signal);
      const verb = button === "right" ? "Right-click" : double ? "Double-click" : "Click";
      const always = alwaysFor(app);
      deps.marker?.show(p.x, p.y);
      try {
        await ask(ctx, { action: `${verb} on your screen`, summary: `In ${app.name}, at the red circle`, ...(always ? { always } : {}) });
      } finally {
        deps.marker?.hide();
      }
      // Let the approval window and the marker leave the screen first.
      await sleep(200);
      await restoreFront(i.frontmost, ctx.signal);
      const now = await targetAt(p, ctx.signal);
      if (!sameApp(now, app)) throw new ToolError("invalid", `The screen changed while the owner was deciding (that spot is now ${now.name}). Take a new screenshot and try again.`);
      deps.acting?.(ctx.agentName, p);
      await deps.helper("click", { ...p, button, count: double ? 2 : 1 }, { signal: ctx.signal });
      return after(`${verb}ed in ${app.name}.`, 500, ctx.signal);
    }),

    local_screen_type: aside(async (args, ctx) => {
      const text = args.text;
      if (typeof text !== "string" || text === "") throw new ToolError("invalid", "text is required.");
      if (text.length > MAX_TYPE) throw new ToolError("invalid", `text is limited to ${MAX_TYPE} characters per call.`);
      const submit = args.submit === true;
      const i = await info(ctx.signal);
      needAccessibility(i);
      const { app, panel } = keyboardApp(i);
      // Secure input is on while a password field has focus: never show the
      // text, never "always".
      const always = i.secureInput ? undefined : alwaysFor(panel ?? app);
      await ask(ctx, {
        action: "Type on your screen",
        summary: `In ${panel ? `${panel.name}, over ${app.name}` : app.name}${i.secureInput ? " (a password field)" : ""}${submit ? ", then press Return" : ""}`,
        detail: i.secureInput ? "•".repeat(Math.min(text.length, 12)) : keystrokes(text),
        ...(always ? { always } : {}),
      });
      await refocus(app, panel, ctx.signal);
      deps.acting?.(ctx.agentName);
      await deps.helper("type", { text }, { signal: ctx.signal, timeoutMs: 60_000 });
      if (submit) await deps.helper("key", { code: 36 }, { signal: ctx.signal });
      return after(`Typed ${text.length} characters in ${app.name}${submit ? " and pressed Return" : ""}.`, 400, ctx.signal);
    }),

    local_screen_key: aside(async (args, ctx) => {
      const combo = parseKeyCombo(args.keys);
      const i = await info(ctx.signal);
      needAccessibility(i);
      const { app, panel } = keyboardApp(i);
      const wide = isSystemShortcut(combo);
      const always = alwaysFor(panel ?? app);
      const where = wide ? `${combo.label}, a shortcut that can reach the whole Mac, not only ${app.name}` : `${combo.label} in ${panel ? `${panel.name}, over ${app.name}` : app.name}`;
      await ask(ctx, { action: "Press keys on your screen", summary: where, ...(always ? { always } : {}) });
      await refocus(app, panel, ctx.signal);
      deps.acting?.(ctx.agentName);
      const { code, cmd, shift, alt, ctrl, fn } = combo;
      await deps.helper("key", { code, cmd, shift, alt, ctrl, fn }, { signal: ctx.signal });
      return after(`Pressed ${combo.label} in ${app.name}.`, 400, ctx.signal);
    }),

    local_screen_open_app: aside(async (args, ctx) => {
      const q = args.app;
      if (typeof q !== "string" || q.trim() === "" || q.length > 200) throw new ToolError("invalid", "app is required: an app name (\"Notes\") or bundle id (\"com.apple.Notes\").");
      // Names and bundle ids only; a path could point anywhere.
      if (q.includes("/")) throw new ToolError("invalid", "Pass the app's name or bundle id, not a path.");
      const o = await deps.helper("resolve", { app: q.trim() }, { signal: ctx.signal });
      const path = typeof o.path === "string" ? o.path : "";
      const app: AppRef = { pid: -1, name: typeof o.name === "string" ? o.name : q, ...(typeof o.bundle === "string" ? { bundle: o.bundle } : {}) };
      if (!path) throw new ToolError("not_found", `There's no app called “${q}” on this Mac.`);
      if (app.bundle && OUR_BUNDLES.has(app.bundle)) throw new ToolError("denied", SELF_REFUSED);
      if (app.bundle && REFUSED_BUNDLES.has(app.bundle)) throw new ToolError("denied", SECURITY_REFUSED);
      const always = alwaysFor(app);
      const standard = /^\/(System\/)?Applications\//.test(path) || path.startsWith("/System/Library/CoreServices/");
      await ask(ctx, {
        action: "Open an app",
        summary: app.name,
        ...(standard ? {} : { detail: path }),
        ...(always ? { always } : {}),
      });
      deps.acting?.(ctx.agentName);
      await deps.helper("open", { app: path }, { signal: ctx.signal, timeoutMs: 30_000 });
      return after(`Opened ${app.name}.`, 1200, ctx.signal);
    }),
  };
}
