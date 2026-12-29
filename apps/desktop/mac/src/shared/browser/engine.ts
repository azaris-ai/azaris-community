// One page's engine: snapshot + refs + actions over a CdpSession.
// No script execution except the single fixed <select> setter in select().

import { BrowserError, type CdpSession } from "./cdp";
import { parseKey } from "./keys";
import { formatSnapshot, isPasswordAttributes, nodeFactsFromDomSnapshot, normalizeRef, type AXNode, type RefEntry } from "./snapshot";
import { AZARIS_PAGE_MESSAGE, isAzarisUrl, isControllableUrl, originOf } from "./url";

export const LOAD_TIMEOUT_MS = 20_000;
export const MAX_SCREENSHOT_EDGE = 1568;
const FULL_PAGE_MAX_HEIGHT = 10_000;
/** How long after an action we look for a navigation it started. */
const NAV_START_GRACE_MS = 350;

/** The element an approval names: the action refuses anything else. */
export interface ElementPin {
  /** 0: nothing had the focus (press). */
  backendNodeId: number;
  /** The document it's in. */
  loaderId: string;
  role: string;
  name: string;
  isPassword: boolean;
}

export interface ElementInfo {
  url: string;
  origin: string;
  role: string;
  name: string;
  isPassword: boolean;
  pin: ElementPin;
}

const CHANGED = "The page changed while the owner was deciding, so nothing was done. Take a new snapshot and try again.";

export interface EngineOptions {
  sleep?: (ms: number) => Promise<void>;
  loadTimeoutMs?: number;
  navStartGraceMs?: number;
  /** Header "tab: N" in snapshots. */
  tabLabel?: number | string;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The only script the engine ever runs: set one <select>'s value and fire input/change. */
export const SELECT_FUNCTION = `function (wanted) {
  if (!(this instanceof HTMLSelectElement)) return { ok: false, reason: "not_select" };
  var opts = Array.prototype.slice.call(this.options);
  var w = String(wanted).trim();
  var o = opts.find(function (x) { return x.value === wanted; }) ||
    opts.find(function (x) { return x.label.trim() === w; }) ||
    opts.find(function (x) { return x.text.trim().toLowerCase() === w.toLowerCase(); });
  if (!o) return { ok: false, reason: "no_option", options: opts.slice(0, 50).map(function (x) { return x.label || x.value; }) };
  if (o.disabled || this.disabled) return { ok: false, reason: "disabled" };
  o.selected = true;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, label: o.label || o.value };
}`;

export class PageEngine {
  private refs = new Map<string, RefEntry>();
  private mainFrameId: string | null = null;
  private ready: Promise<void> | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly loadTimeoutMs: number;
  private readonly navGraceMs: number;
  private offs: (() => void)[] = [];

  constructor(
    private readonly s: CdpSession,
    private readonly opts: EngineOptions = {},
  ) {
    this.sleep = opts.sleep ?? defaultSleep;
    this.loadTimeoutMs = opts.loadTimeoutMs ?? LOAD_TIMEOUT_MS;
    this.navGraceMs = opts.navStartGraceMs ?? NAV_START_GRACE_MS;
  }

  /** Enables Page events and starts invalidating refs on main-frame navigation. Idempotent. */
  init(): Promise<void> {
    this.ready ??= (async () => {
      this.offs.push(
        this.s.on("Page.frameNavigated", (p: { frame?: { id?: string; parentId?: string } }) => {
          if (p?.frame && !p.frame.parentId) {
            this.mainFrameId = p.frame.id ?? this.mainFrameId;
            this.refs.clear();
          }
        }),
      );
      await this.s.send("Page.enable");
      try {
        const tree = await this.s.send("Page.getFrameTree");
        this.mainFrameId = tree?.frameTree?.frame?.id ?? null;
      } catch {
        /* optional */
      }
    })();
    return this.ready;
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs = [];
    this.refs.clear();
  }

  /** Number of refs from the last snapshot (tests/diagnostics). */
  refCount(): number {
    return this.refs.size;
  }

  async location(): Promise<{ url: string; title: string }> {
    await this.init();
    const h = await this.s.send("Page.getNavigationHistory");
    const e = h?.entries?.[h.currentIndex ?? -1];
    return { url: String(e?.url ?? ""), title: String(e?.title ?? "") };
  }

  /** Refuses pages the engine must not drive (chrome://, file://, the Web Store, …). */
  async assertControllable(): Promise<{ url: string; title: string }> {
    const loc = await this.location();
    if (isAzarisUrl(loc.url)) throw new BrowserError("denied", AZARIS_PAGE_MESSAGE);
    if (!isControllableUrl(loc.url)) {
      throw new BrowserError("unsupported", `Azaris can't control this page (${loc.url.split(/[?#]/)[0]}). Navigate to an http(s) page first.`);
    }
    return loc;
  }

  async snapshot(): Promise<string> {
    const loc = await this.assertControllable();
    const ax = await this.s.send("Accessibility.getFullAXTree");
    const nodes: AXNode[] = ax?.nodes ?? [];
    // No layout info (older Chrome, odd pages) → don't filter by size.
    const facts = await this.s.send("DOMSnapshot.captureSnapshot", { computedStyles: [] }).then(nodeFactsFromDomSnapshot, () => null);
    const title = loc.title || String(nodes[0]?.name?.value ?? "");
    const r = formatSnapshot(nodes, { url: loc.url, title, tab: this.opts.tabLabel, facts });
    this.refs = r.refs;
    return r.text;
  }

  private ref(raw: unknown): RefEntry {
    const ref = normalizeRef(raw);
    if (!ref) throw new BrowserError("invalid", `ref must look like "@e3" (got ${JSON.stringify(raw)}).`);
    const entry = this.refs.get(ref);
    if (!entry) throw new BrowserError("invalid", `Unknown ref @${ref} — refs expire when the page changes. Take a new snapshot and use a ref from it.`);
    return entry;
  }

  /** The node to act on: the approved one, still as approved, else the ref's. */
  private async node(rawRef: unknown, pin?: ElementPin): Promise<number> {
    if (!pin) return this.ref(rawRef).backendNodeId;
    if (pin.backendNodeId === 0) throw new BrowserError("invalid", CHANGED);
    await this.checkPin(pin, await this.facts(pin.backendNodeId).catch(() => null));
    return pin.backendNodeId;
  }

  private async checkPin(pin: ElementPin, now: Omit<ElementPin, "loaderId"> | null): Promise<void> {
    const same =
      now !== null && now.backendNodeId === pin.backendNodeId && now.role === pin.role && now.name === pin.name && now.isPassword === pin.isPassword && (await this.loaderId()) === pin.loaderId;
    if (!same) throw new BrowserError("denied", CHANGED);
  }

  private async loaderId(): Promise<string> {
    const tree = await this.s.send("Page.getFrameTree");
    return String(tree?.frameTree?.frame?.loaderId ?? "");
  }

  /** An element's role, name and password-ness as they are now. */
  private async facts(backendNodeId: number): Promise<Omit<ElementPin, "loaderId">> {
    let isPassword: boolean;
    try {
      const d = await this.s.send("DOM.describeNode", { backendNodeId });
      isPassword = isPasswordAttributes((d?.node?.attributes as string[] | undefined) ?? []);
    } catch {
      throw new BrowserError("invalid", "That element is gone from the page. Take a new snapshot.");
    }
    const ax = await this.s.send("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: false });
    const n: AXNode | undefined = ax?.nodes?.[0];
    return {
      backendNodeId,
      role: String(n?.role?.value ?? ""),
      name: String(n?.name?.value ?? "")
        .replace(/\s+/g, " ")
        .trim(),
      isPassword,
    };
  }

  /**
   * What has the focus. A field that can't be looked at (one in a frame of
   * another site) counts as a password field.
   */
  private async focused(): Promise<Omit<ElementPin, "loaderId">> {
    const ax = await this.s.send("Accessibility.getFullAXTree");
    const nodes: AXNode[] = ax?.nodes ?? [];
    const n = nodes.find((n) => !n.ignored && n.role?.value !== "RootWebArea" && n.properties?.some((p) => p.name === "focused" && p.value?.value === true));
    if (!n) return { backendNodeId: 0, role: "", name: "", isPassword: false };
    const shown = { role: String(n.role?.value ?? ""), name: String(n.name?.value ?? "") };
    if (n.backendDOMNodeId === undefined || /^iframe/i.test(shown.role)) return { backendNodeId: n.backendDOMNodeId ?? 0, ...shown, isPassword: true };
    return this.facts(n.backendDOMNodeId).catch(() => ({ backendNodeId: n.backendDOMNodeId!, ...shown, isPassword: true }));
  }

  /** Element facts for the approval text. With no ref: the focused element (for press). */
  async describe(rawRef?: unknown): Promise<ElementInfo> {
    const loc = await this.assertControllable();
    const wanted = rawRef !== undefined && rawRef !== null && rawRef !== "";
    // Read first: a page that changes from here on doesn't match the pin.
    const loaderId = await this.loaderId();
    const e = wanted ? this.ref(rawRef) : null;
    const f = e ? await this.facts(e.backendNodeId) : await this.focused();
    return { url: loc.url, origin: originOf(loc.url), role: f.role, name: f.name, isPassword: f.isPassword || e?.isPassword === true, pin: { ...f, loaderId } };
  }

  /**
   * Resolves when the main frame finishes loading — load event, the main
   * frame stopping, or a back/forward-cache restore (which fires no load
   * event) — or the timeout passes. Never rejects.
   */
  private waitForLoad(timeoutMs: number): { done: Promise<boolean>; cancel(): void } {
    const offs: (() => void)[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: (v: boolean) => void = () => {};
    const isMain = (frameId: unknown) => !this.mainFrameId || frameId === this.mainFrameId;
    const done = new Promise<boolean>((resolve) => {
      settle = resolve;
      offs.push(this.s.on("Page.loadEventFired", () => resolve(true)));
      offs.push(this.s.on("Page.frameStoppedLoading", (p: { frameId?: string }) => isMain(p?.frameId) && resolve(true)));
      offs.push(
        this.s.on("Page.frameNavigated", (p: { frame?: { parentId?: string }; type?: string }) => {
          if (p?.type === "BackForwardCacheRestore" && !p.frame?.parentId) resolve(true);
        }),
      );
      timer = setTimeout(() => resolve(false), timeoutMs);
    }).finally(() => {
      for (const off of offs) off();
      clearTimeout(timer);
    });
    return { done, cancel: () => settle(false) };
  }

  /** Runs an action; if it started a main-frame navigation, waits for load (≤20 s). */
  private async settle(action: () => Promise<void>): Promise<void> {
    let started = false;
    const off1 = this.s.on("Page.frameStartedLoading", (p: { frameId?: string }) => {
      if (!this.mainFrameId || p?.frameId === this.mainFrameId) started = true;
    });
    const off2 = this.s.on("Page.frameRequestedNavigation", (p: { frameId?: string }) => {
      if (!this.mainFrameId || p?.frameId === this.mainFrameId) started = true;
    });
    const load = this.waitForLoad(this.loadTimeoutMs);
    try {
      await action();
      await this.sleep(this.navGraceMs);
      if (started) await load.done;
    } finally {
      off1();
      off2();
      load.cancel();
    }
  }

  async navigate(url: string): Promise<void> {
    await this.init();
    const load = this.waitForLoad(this.loadTimeoutMs);
    try {
      const r = await this.s.send("Page.navigate", { url });
      if (r?.errorText) throw new BrowserError("not_found", `Couldn't open ${url}: ${r.errorText}`);
      // No loaderId = same-document navigation (hash change): no load event follows.
      if (r?.loaderId) await load.done;
    } finally {
      load.cancel();
    }
  }

  async back(): Promise<void> {
    await this.assertControllable();
    const h = await this.s.send("Page.getNavigationHistory");
    const idx: number = h?.currentIndex ?? 0;
    const prev = h?.entries?.[idx - 1];
    if (idx <= 0 || !prev) throw new BrowserError("invalid", "There's no previous page in this tab.");
    if (!isControllableUrl(String(prev.url ?? ""))) throw new BrowserError("unsupported", "The previous page isn't an http(s) page.");
    await this.settle(async () => {
      await this.s.send("Page.navigateToHistoryEntry", { entryId: prev.id });
    });
  }

  private async centre(backendNodeId: number): Promise<{ x: number; y: number } | null> {
    try {
      await this.s.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
    } catch {
      /* not scrollable / detached — box lookup below decides */
    }
    let quads: number[][] = await this.s.send("DOM.getContentQuads", { backendNodeId }).then(
      (q) => q?.quads ?? [],
      () => [],
    );
    if (quads.length === 0) {
      try {
        const b = await this.s.send("DOM.getBoxModel", { backendNodeId });
        if (b?.model?.content) quads = [b.model.content];
      } catch {
        return null;
      }
    }
    for (const q of quads) {
      if (q.length < 8) continue;
      const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
      const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      if (w < 1 || h < 1) continue;
      return { x: xs.reduce((a, b) => a + b) / 4, y: ys.reduce((a, b) => a + b) / 4 };
    }
    return null;
  }

  private async key(type: "keyDown" | "keyUp" | "rawKeyDown", spec: { key: string; code: string; keyCode: number; text?: string }, modifiers = 0, commands?: string[]): Promise<void> {
    await this.s.send("Input.dispatchKeyEvent", {
      type: type === "keyDown" && spec.text === undefined ? "rawKeyDown" : type,
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.keyCode,
      nativeVirtualKeyCode: spec.keyCode,
      modifiers,
      ...(type !== "keyUp" && spec.text !== undefined ? { text: spec.text, unmodifiedText: spec.text } : {}),
      ...(commands ? { commands } : {}),
    });
  }

  private async pressSpec(spec: { key: string; code: string; keyCode: number; text?: string }, modifiers = 0): Promise<void> {
    await this.key("keyDown", spec, modifiers);
    await this.key("keyUp", spec, modifiers);
  }

  async click(rawRef: unknown, pin?: ElementPin): Promise<void> {
    await this.assertControllable();
    const backendNodeId = await this.node(rawRef, pin);
    await this.settle(async () => {
      const p = await this.centre(backendNodeId);
      if (!p) {
        // Zero-size / off-layout (e.g. a visually hidden input behind a label): focus + Enter.
        try {
          await this.s.send("DOM.focus", { backendNodeId });
        } catch {
          throw new BrowserError("invalid", `@${normalizeRef(rawRef)} can't be clicked (it has no size and can't take focus). Take a new snapshot.`);
        }
        await this.pressSpec({ key: "Enter", code: "Enter", keyCode: 13, text: "\r" });
        return;
      }
      await this.s.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "none" });
      await this.s.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", buttons: 1, clickCount: 1 });
      await this.s.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", buttons: 0, clickCount: 1 });
    });
  }

  async type(rawRef: unknown, text: string, submit: boolean, pin?: ElementPin): Promise<void> {
    await this.assertControllable();
    const backendNodeId = await this.node(rawRef, pin);
    await this.settle(async () => {
      try {
        await this.s.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
      } catch {
        /* focus decides */
      }
      try {
        await this.s.send("DOM.focus", { backendNodeId });
      } catch {
        throw new BrowserError("invalid", `@${normalizeRef(rawRef)} can't take keyboard focus — is it a text field?`);
      }
      // Select-all via the editing command (not a page-visible shortcut), then delete.
      await this.key("rawKeyDown", { key: "a", code: "KeyA", keyCode: 65 }, 4, ["selectAll"]);
      await this.key("keyUp", { key: "a", code: "KeyA", keyCode: 65 }, 4);
      await this.pressSpec({ key: "Backspace", code: "Backspace", keyCode: 8 });
      if (text !== "") await this.s.send("Input.insertText", { text });
      if (submit) await this.pressSpec({ key: "Enter", code: "Enter", keyCode: 13, text: "\r" });
    });
  }

  async press(rawKey: unknown, pin?: ElementPin): Promise<string> {
    await this.assertControllable();
    const k = parseKey(rawKey);
    if (pin) await this.checkPin(pin, await this.focused());
    await this.settle(async () => {
      await this.pressSpec(k.spec, k.modifiers);
    });
    return k.label;
  }

  /** Puts files in a file field, or in the window a button opens for one. */
  async upload(rawRef: unknown, files: string[]): Promise<void> {
    await this.assertControllable();
    let backendNodeId = this.ref(rawRef).backendNodeId;
    const d = await this.s.send("DOM.describeNode", { backendNodeId }).catch(() => null);
    const attrs: string[] = d?.node?.attributes ?? [];
    const isField = d?.node?.nodeName === "INPUT" && attrs.some((v, i) => i % 2 === 0 && v === "type" && attrs[i + 1]?.toLowerCase() === "file");
    if (!isField) {
      let off = () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      await this.s.send("Page.setInterceptFileChooserDialog", { enabled: true });
      try {
        const chooser = new Promise<number | null>((resolve) => {
          off = this.s.on("Page.fileChooserOpened", (p: { backendNodeId?: number }) => resolve(p?.backendNodeId ?? null));
          timer = setTimeout(() => resolve(null), 5_000);
        });
        await this.click(rawRef);
        const field = await chooser;
        if (field === null) throw new BrowserError("invalid", "That element doesn't ask for a file. Use the file field, or the button that opens it.");
        backendNodeId = field;
      } finally {
        off();
        clearTimeout(timer);
        await this.s.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
      }
    }
    await this.settle(async () => {
      await this.s.send("DOM.setFileInputFiles", { files, backendNodeId });
    });
  }

  async select(rawRef: unknown, value: string, pin?: ElementPin): Promise<string> {
    await this.assertControllable();
    const backendNodeId = await this.node(rawRef, pin);
    let objectId: string | undefined;
    try {
      const r = await this.s.send("DOM.resolveNode", { backendNodeId });
      objectId = r?.object?.objectId;
    } catch {
      objectId = undefined;
    }
    if (!objectId) throw new BrowserError("invalid", "That element is gone from the page. Take a new snapshot.");
    let label = "";
    try {
      await this.settle(async () => {
        const r = await this.s.send("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: SELECT_FUNCTION,
          arguments: [{ value }],
          returnByValue: true,
          awaitPromise: false,
        });
        const v = r?.result?.value as { ok?: boolean; reason?: string; label?: string; options?: string[] } | undefined;
        if (!v?.ok) {
          if (v?.reason === "not_select") throw new BrowserError("invalid", "That element isn't a dropdown (<select>). Click it, then click the option you want.");
          if (v?.reason === "disabled") throw new BrowserError("invalid", "That option (or the dropdown) is disabled.");
          if (v?.reason === "no_option") throw new BrowserError("invalid", `No option matches ${JSON.stringify(value)}. Options: ${(v.options ?? []).map((o) => JSON.stringify(o)).join(", ")}`);
          throw new BrowserError("internal", "Couldn't change the dropdown.");
        }
        label = v.label ?? value;
      });
    } finally {
      this.s.send("Runtime.releaseObject", { objectId }).catch(() => {});
    }
    return label;
  }

  async scroll(direction: unknown, amount: unknown): Promise<void> {
    await this.assertControllable();
    if (direction !== "up" && direction !== "down") throw new BrowserError("invalid", `direction must be "up" or "down".`);
    const m = await this.s.send("Page.getLayoutMetrics");
    const vp = m?.cssLayoutViewport ?? m?.layoutViewport ?? { clientWidth: 1200, clientHeight: 800 };
    let px = typeof amount === "number" && Number.isFinite(amount) && amount > 0 ? amount : Math.round((vp.clientHeight ?? 800) * 0.8);
    px = Math.min(px, 20_000);
    const x = Math.round((vp.clientWidth ?? 1200) / 2);
    const y = Math.round((vp.clientHeight ?? 800) / 2);
    await this.s.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: direction === "down" ? px : -px });
    await this.sleep(400); // smooth scrolling + lazy content
  }

  async screenshot(fullPage: boolean): Promise<{ data: string; mimeType: string }> {
    await this.assertControllable();
    const m = await this.s.send("Page.getLayoutMetrics");
    const vv = m?.cssVisualViewport ?? m?.visualViewport ?? {};
    const cs = m?.cssContentSize ?? m?.contentSize ?? {};
    const clip = fullPage
      ? { x: 0, y: 0, width: Math.max(1, Math.ceil(cs.width ?? vv.clientWidth ?? 1)), height: Math.max(1, Math.min(FULL_PAGE_MAX_HEIGHT, Math.ceil(cs.height ?? vv.clientHeight ?? 1))) }
      : { x: vv.pageX ?? 0, y: vv.pageY ?? 0, width: Math.max(1, Math.round(vv.clientWidth ?? 1)), height: Math.max(1, Math.round(vv.clientHeight ?? 1)) };
    const longEdge = Math.max(clip.width, clip.height);
    let scale = Math.min(1, MAX_SCREENSHOT_EDGE / longEdge);
    const capture = (sc: number) =>
      this.s.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 80,
        clip: { ...clip, scale: sc },
        captureBeyondViewport: fullPage,
        fromSurface: true,
      });
    let shot = await capture(scale);
    // A HiDPI screen renders at devicePixelRatio × scale: measure and redo once.
    const size = jpegSize(String(shot?.data ?? ""));
    if (size && Math.max(size.width, size.height) > MAX_SCREENSHOT_EDGE) {
      scale = (scale * MAX_SCREENSHOT_EDGE) / Math.max(size.width, size.height);
      shot = await capture(scale * 0.999);
    }
    if (!shot?.data) throw new BrowserError("internal", "Chrome returned an empty screenshot.");
    return { data: String(shot.data), mimeType: "image/jpeg" };
  }
}

function decodeBase64(b64: string, maxBytes: number): Uint8Array {
  // Only the header is needed; decode a prefix (multiple of 4 chars).
  const prefix = b64.slice(0, Math.ceil((maxBytes * 4) / 3 / 4) * 4);
  const bin = atob(prefix);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Reads a JPEG's pixel size from its SOF marker. Null if it isn't a parseable JPEG. */
export function jpegSize(b64: string): { width: number; height: number } | null {
  let b: Uint8Array;
  try {
    b = decodeBase64(b64, 256 * 1024);
  } catch {
    return null;
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
    }
    i += 2 + len;
  }
  return null;
}
