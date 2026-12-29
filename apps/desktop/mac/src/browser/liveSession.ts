// One owner's live view of Agent Chrome (hostChrome.ts): screencast frames
// of the tab the agent is working in go out over the websocket; the owner's
// clicks, keys, scrolls and typing come back in and are dispatched into that
// tab, so they can watch an agent work and take over to sign in.
//
// It follows the agent: a view opens on the tab used last (Chrome's
// /json/list order), and a tab the agent opens becomes the one shown, unless
// the owner took over: picked a tab, opened one, or clicked or typed in the
// one shown. Then it stays put, across reloads and reopened panels too
// (ViewMemory, kept per Chrome in hostChrome.ts), until they choose "Follow
// agent" or close that tab. A popup the shown tab opens (a sign-in window)
// is shown either way.
//
// Chrome paints nothing for a window macOS reports as hidden, and on a Mac
// with no display attached (a Mac mini hosting agents) that is every window:
// the screencast then sends no frames at all. Screenshots still work there
// (Chrome renders one on request, and clicks and typing still land), so
// while no screencast frame has come for STILL_AFTER the view sends a
// screenshot every STILL_EVERY instead, and one right after the owner's
// input, so they can still sign in.
//
// A tab whose page hangs still answers what Chrome itself handles (attach,
// activate, the screencast) but never what needs the page (Page.enable,
// layout, a screenshot), and on Your Chrome the extension gives up on those
// only after 2 minutes. So every command here has a deadline, a tab switch
// as a whole has one, and nothing waits on the page to show a tab: a hung tab
// can't hold up the tab picker, Follow agent or the toolbar. When the page
// doesn't answer (or it crashed) the viewer says so and offers Reload tab and
// Close tab; the view keeps asking it one cheap question every PROBE_EVERY
// and carries on once it answers. Nothing is reloaded for the owner: that
// would lose a half-filled form.
//
// While a view shows a tab, the page has no passkeys (noPasskeys.ts): Chrome's
// passkey sheet opens on the Mac's own screen, out of the view's sight, so a
// site is told to offer its other ways to sign in instead.
//
// Wire format, JSON both ways:
//   out  {type:"frame", data, width, height}  a JPEG (base64) of the tab at
//                                             width × height CSS pixels
//        {type:"tabs", tabs:[{id,title,url,active}], following}
//        {type:"health", state:"ok"|"unresponsive"|"crashed"}  the shown tab's page
//        {type:"error", message}
//        {type:"select", options:[{label,disabled}], index}  a dropdown to draw
//                     (only of a Chrome without a screen, which draws none)
//   in   {type:"mouse", event, x, y, button?, clickCount?, deltaX?, deltaY?, modifiers?}
//                     x, y in 0..1 of the frame
//        {type:"key", event, key, code, text?, keyCode?, modifiers?, commands?}
//        {type:"text", text}                  pasted or typed on a phone
//        {type:"nav", action:"back"|"forward"|"reload"|"go", url?}
//        {type:"tab", id} | {type:"follow"}
//        {type:"new", url?}                   opens a tab and shows it
//        {type:"close", id}
//        {type:"select", index}               the choice in that dropdown

import { randomUUID } from "node:crypto";
import { CdpTimeout, type CdpPeer } from "./cdpPeer";
import { noPasskeysSource, releaseSource } from "./noPasskeys";

/** What a view talks to: a WebSocket, or a stand-in for one. */
export interface ViewSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  on(event: "message", cb: (raw: unknown) => void): unknown;
  on(event: "close", cb: () => void): unknown;
  send(text: string): void;
  close(): void;
}

/** WebSocket.OPEN */
export const OPEN = 1;

/** A connection of the view's own to the Chrome it shows. */
export interface ShownChrome {
  conn: Pick<CdpPeer, "send" | "on" | "onClosed" | "close">;
  /** For the toolbar: the owner's own Chrome, or Agent Chrome. */
  yours: boolean;
  /** It has no screen: a dropdown's list, a window of its own, shows nowhere. */
  headless?: boolean;
  /** Tab ids, the one used last first; empty when it can't be told. */
  recent(): Promise<string[]>;
  /** Reloads a hung page too, where that takes more than Page.reload. False: it didn't. */
  reload?(targetId: string): Promise<boolean>;
}

export interface ChromeToShow {
  /** Opens Chrome if needed. */
  open(): Promise<ShownChrome>;
}

/** What the live views of one Chrome remember between them (hostChrome.ts keeps one per Chrome). */
export interface ViewMemory {
  /** The tab the owner took over. */
  get(): string | null;
  set(targetId: string | null): void;
  /**
   * The tab a view last brought forward, and the order of use just before
   * it did: a view showing a tab isn't the agent using it.
   */
  shown: { id: string; before: string[] } | null;
}

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  title: string;
  openerId?: string;
}

const MOUSE_EVENTS = new Set(["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"]);
const KEY_EVENTS = new Set(["keyDown", "keyUp", "rawKeyDown", "char"]);
const BUTTONS = new Set(["none", "left", "middle", "right"]);
/** Editing commands a Mac shortcut stands for (Input.dispatchKeyEvent commands). */
const COMMANDS = new Set(["selectAll", "undo", "redo", "cut", "copy", "paste"]);
/** Frames wait for the viewer once this much is unsent (a slow uplink). */
const BACKLOG = 512 * 1024;
/** No screencast frame for this long: Chrome isn't painting the tab, so send screenshots. */
export const STILL_AFTER = 1500;
/** How often a screenshot goes out while Chrome isn't painting. */
export const STILL_EVERY = 400;
/** How soon after the owner's input the next screenshot goes out. */
const STILL_AFTER_INPUT = 120;
/** How long one command may take (most are Chrome's own and answer at once). */
export const STEP_MS = 5000;
/** How long a screenshot may take: a hidden tab on a busy Mac mini can take seconds. */
export const SHOT_MS = 10_000;
/** How long a whole tab switch may hold up the next one. */
export const SWITCH_MS = 10_000;
/** How often a page that stopped answering is asked again. */
export const PROBE_EVERY = 5000;
/** How long giving a tab its passkeys back may hold up a switch or closing. */
const RELEASE_MS = 1000;

/** How long a press waits to hear whether it's on a dropdown. */
const DROPDOWN_MS = 1000;
const OPTIONS = `function () {
  if (this.disabled || this.multiple || this.size > 1) return null;
  return { index: this.selectedIndex, options: Array.prototype.slice.call(this.options, 0, 1000).map(function (o) {
    return { label: String(o.label).slice(0, 200), disabled: o.disabled };
  }) };
}`;
const CHOOSE = `function (index) {
  if (!this.options[index] || this.options[index].disabled) return;
  this.focus();
  if (this.selectedIndex === index) return;
  this.selectedIndex = index;
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
}`;

type Health = "ok" | "unresponsive" | "crashed";

function isPage(t: TargetInfo): boolean {
  return t.type === "page" && !/^(chrome|devtools|chrome-extension|chrome-untrusted):/.test(t.url);
}

/** A typed web address as a URL Chrome may open: http(s) only, never chrome:// or file://. */
function webURL(url: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

const num = (v: unknown, lo: number, hi: number, dflt = 0) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
const str = (v: unknown, max = 64) => (typeof v === "string" ? v.slice(0, max) : undefined);

const HEADLESS_FRAME_MS = 50;

export class LiveSession {
  private shown: ShownChrome | null = null;
  private ackedAt = 0;
  private target: string | null = null;
  private session: string | null = null;
  private offFrame: (() => void) | null = null;
  private following = true;
  /** The tabs open when the view started have all been reported. */
  private discovered = false;
  /** Whether the viewer drew a dropdown for the latest press, instead of the page. */
  private taken: Promise<boolean> = Promise.resolve(false);
  private dropdown: { session: string; objectId: string } | null = null;
  private width = 0;
  private height = 0;
  private closed = false;
  private tabsTimer: NodeJS.Timeout | null = null;
  private tabsPoll: NodeJS.Timeout | null = null;
  private lastTabs = "";
  private switching: Promise<void> = Promise.resolve();
  /** The tab the latest switch is for: an older one still queued is skipped. */
  private want: string | null = null;
  /** Counts attaches: one overtaken by a newer one (past SWITCH_MS) stops where it is. */
  private gen = 0;
  /** Whether the shown tab's page answers (see the file comment). */
  private health: Health = "ok";
  /** Who opened each tab created while this view is open (popups). */
  private readonly openers = new Map<string, string>();
  /** When the shown tab's last screencast frame came (0: none yet). */
  private lastFrameAt = 0;
  /** When the shown tab was attached. */
  private shownAt = 0;
  private stillTimer: NodeJS.Timeout | null = null;
  private stillDue = 0;
  /** The session a screenshot is being taken in (one at a time per tab). */
  private stillFor: string | null = null;
  /**
   * The shown tab's no-passkeys script (noPasskeys.ts): its session, this
   * showing's mark in the page (one per showing, so a late release of the
   * last one can't undo the next), and its id once Chrome answers.
   */
  private guard: { session: string; token: string; id: Promise<string | null> } | null = null;
  /** Releases still under way (a switch's), which closing waits for. */
  private releasing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly ws: ViewSocket,
    private readonly chrome: ChromeToShow,
    private readonly log: (msg: string) => void,
    private readonly memory: ViewMemory = viewMemory(),
  ) {}

  async start(): Promise<void> {
    this.ws.on("message", (raw) => this.onClient(String(raw)));
    this.ws.on("close", () => this.close());
    try {
      this.shown = await this.chrome.open();
    } catch (err) {
      this.fail(`Couldn't open Chrome on this Mac: ${(err as Error).message}`);
      return;
    }
    const conn = this.shown.conn;
    if (this.closed) {
      conn.close();
      return;
    }
    this.send({ type: "chrome", yours: this.shown.yours });
    conn.onClosed(() => this.fail("Chrome on this Mac closed. It opens again when the agent next browses."));
    conn.on("Target.targetCreated", (p) => {
      const t = (p as { targetInfo: TargetInfo }).targetInfo;
      if (t && isPage(t)) {
        if (t.openerId) this.openers.set(t.targetId, t.openerId);
        if (!this.discovered) {
          // A tab that was already open: showAny picks which one to show.
        } else if (t.openerId && t.openerId === this.target) {
          // The shown tab's popup (a sign-in window): it's where the owner works next.
          if (!this.following) this.memory.set(t.targetId);
          this.show(t.targetId);
        } else if (this.following) {
          this.show(t.targetId);
        }
      }
      this.tabsSoon();
    });
    conn.on("Target.targetDestroyed", (p) => {
      const id = (p as { targetId?: string }).targetId;
      if (id && id === this.memory.get()) {
        // The tab they took over is gone: back to its opener, else follow the agent.
        const opener = this.openers.get(id) ?? null;
        this.memory.set(opener);
        if (!opener) this.following = true;
      }
      if (id === this.target) {
        this.target = this.session = null;
        // On Your Chrome a tab that left the Azaris group is "destroyed" but
        // still open, maybe in the owner's hands: give it its passkeys back.
        void this.release();
        this.offFrame?.();
        void this.showAny();
      }
      if (id) this.openers.delete(id);
      this.tabsSoon();
    });
    conn.on("Target.targetInfoChanged", () => this.tabsSoon());
    // Chrome reports every open tab as created before it answers this.
    await this.call("Target.setDiscoverTargets", { discover: true }).catch(() => {});
    this.discovered = true;
    await this.showAny();
    // Chrome can drop a title change under load: look again now and then
    // (sent only when something changed).
    this.tabsPoll = setInterval(() => this.tabsSoon(0), 3000);
  }

  private get conn(): ShownChrome["conn"] | null {
    return this.shown?.conn ?? null;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.tabsTimer) clearTimeout(this.tabsTimer);
    if (this.stillTimer) clearTimeout(this.stillTimer);
    if (this.tabsPoll) clearInterval(this.tabsPoll);
    this.offFrame?.();
    // Detach only: the agent's tab and Chrome keep running, with passkeys again.
    const conn = this.conn;
    // A switch's release may still be under way: closing first would cut it off.
    void Promise.all([this.releasing, this.release()]).finally(() => conn?.close());
    if (this.ws.readyState === OPEN) this.ws.close();
  }

  /** Whether it shows the owner's everyday Chrome. */
  onYourChrome(): boolean {
    return this.shown?.yours ?? false;
  }

  /** Ends the view, saying why. */
  fail(message: string): void {
    this.send({ type: "error", message });
    this.close();
  }

  private send(msg: unknown): void {
    if (this.ws.readyState === OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** A command with a deadline (CdpTimeout past it). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private call(method: string, params: Record<string, unknown> = {}, session?: string, ms = STEP_MS): Promise<any> {
    if (!this.conn) return Promise.reject(new Error("Chrome isn't open."));
    return this.conn.send(method, params, session, ms);
  }

  private setHealth(state: Health): void {
    if (state === this.health) return;
    this.health = state;
    if (state !== "ok") this.log(`live view: the shown tab ${state === "crashed" ? "crashed" : "isn't responding"}`);
    this.send({ type: "health", state });
  }

  private async pages(): Promise<TargetInfo[]> {
    if (!this.conn) return [];
    const r = await this.call("Target.getTargets").catch(() => ({ targetInfos: [] }));
    return ((r?.targetInfos ?? []) as TargetInfo[]).filter(isPage);
  }

  /**
   * Tab ids, the one used last first: Chrome's /json/list is in order of
   * last activity (a tab brought to the front, opened or switched to), which
   * Target.getTargets isn't. A view bringing its tab forward counts too, so
   * while that's still the latest use, the order from before it stands.
   * Empty when it can't be read.
   */
  private async recent(): Promise<string[]> {
    const ids = (await this.shown?.recent()) ?? [];
    const shown = this.memory.shown;
    if (!shown || ids[0] !== shown.id) return ids;
    const open = new Set(ids);
    const before = shown.before.filter((id) => open.has(id));
    const known = new Set(before);
    return [...before, ...ids.filter((id) => !known.has(id))];
  }

  /**
   * Shows the tab the owner took over when it's still there, else the one
   * used last (the agent's, as a rule), or opens one when there's none.
   */
  private async showAny(): Promise<void> {
    const [pages, recent] = await Promise.all([this.pages(), this.recent()]);
    if (this.closed || !this.conn) return;
    if (pages.length === 0) {
      const r = await this.call("Target.createTarget", { url: "about:blank" }).catch(() => null);
      if (r?.targetId) this.show(String(r.targetId));
      return;
    }
    const open = new Set(pages.map((p) => p.targetId));
    const chosen = this.memory.get();
    if (chosen && open.has(chosen)) {
      this.following = false;
      this.show(chosen);
      return;
    }
    if (chosen) this.memory.set(null);
    this.following = true;
    this.show(recent.find((id) => open.has(id)) ?? pages[0]!.targetId);
  }

  /**
   * The owner is working in the shown tab: it stays shown (see the file
   * comment). Not a page that isn't answering: their input does nothing
   * there, and pinning it would bring every reopened view back to it.
   */
  private takeOver(): void {
    if (!this.target || this.health !== "ok") return;
    this.memory.set(this.target);
    if (this.following) {
      this.following = false;
      this.tabsSoon(0);
    }
  }

  /**
   * Switches the screencast to targetId; switches run one at a time, none
   * holds up the next for more than SWITCH_MS, and of several queued only
   * the latest happens.
   */
  private show(targetId: string): void {
    this.want = targetId;
    this.switching = this.switching.then(() => deadline(this.attach(targetId), SWITCH_MS, "showing a tab")).catch((err: Error) => this.log(`live view: couldn't show a tab: ${err.message}`));
  }

  private async attach(targetId: string): Promise<void> {
    const conn = this.conn;
    if (!conn || this.closed || this.target === targetId) return;
    if (this.want !== null && this.want !== targetId) return;
    const gen = ++this.gen;
    const stale = () => gen !== this.gen || this.closed;
    if (this.session) {
      const old = this.session;
      this.offFrame?.();
      this.offFrame = null;
      this.target = this.session = null;
      // A page that isn't answering mustn't hold up the switch: its release
      // goes on, but detaching may beat it.
      const released = this.release();
      await (this.health === "ok" ? released : deadline(released, RELEASE_MS, "releasing a tab").catch(() => {}));
      await this.call("Page.stopScreencast", {}, old).catch(() => {});
      await this.call("Target.detachFromTarget", { sessionId: old }).catch(() => {});
    }
    const r = await this.call("Target.attachToTarget", { targetId, flatten: true });
    const session = String(r.sessionId);
    if (stale()) {
      // Overtaken by a newer switch while Chrome took its time: let this one go.
      if (session !== this.session) void this.call("Target.detachFromTarget", { sessionId: session }).catch(() => {});
      return;
    }
    this.target = targetId;
    this.session = session;
    this.setHealth("ok");
    const offs = [
      conn.on("Page.screencastFrame", (p) => this.onFrame(p as Frame, session), session),
      conn.on("Inspector.targetCrashed", () => session === this.session && this.setHealth("crashed"), session),
      conn.on("Inspector.targetReloadedAfterCrash", () => session === this.session && this.setHealth("ok"), session),
    ];
    this.offFrame = () => offs.forEach((off) => off());
    void this.call("Inspector.enable", {}, session).catch(() => {});
    // Not awaited: it needs the page itself, which may never answer, and
    // nothing below needs its answer.
    void this.call("Page.enable", {}, session).catch(() => {});
    // No passkeys while it's shown (after Page.enable: a script added
    // before it never runs in a frame). Not awaited either.
    const token = randomUUID();
    const id = this.call("Page.addScriptToEvaluateOnNewDocument", { source: noPasskeysSource(token), runImmediately: true }, session).then(
      (r: { identifier?: unknown }) => (typeof r?.identifier === "string" ? r.identifier : null),
      () => null,
    );
    this.guard = { session, token, id };
    // Back/forward cache: a restored page runs no scripts and starts with no
    // views (noPasskeys.ts), so put this view's token back in it.
    offs.push(
      conn.on(
        "Page.frameNavigated",
        (p) => {
          const { frame, type } = p as { frame?: { parentId?: string }; type?: string };
          if (type === "BackForwardCacheRestore" && frame && !frame.parentId && session === this.session)
            void this.call("Runtime.evaluate", { expression: noPasskeysSource(token) }, session).catch(() => {});
        },
        session,
      ),
    );
    // Bring it forward in Chrome: a background tab paints no frames.
    const before = await this.recent();
    if (stale()) return;
    await this.call("Target.activateTarget", { targetId }).catch(() => {});
    if (stale()) return;
    this.memory.shown = { id: targetId, before };
    this.lastFrameAt = 0;
    this.shownAt = Date.now();
    await this.call("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1920, maxHeight: 1920, everyNthFrame: 1 }, session).catch((err: Error) =>
      this.log(`live view: no screencast (screenshots instead): ${err.message}`),
    );
    if (stale()) return;
    this.stillSoon(STILL_AFTER);
    this.tabsSoon(0);
  }

  /**
   * Gives the shown tab its passkeys back: takes this showing's mark out of the
   * page and removes its script. On Your Chrome both outlive the view's
   * session (the extension stays attached while the agent is), so this
   * can't be left to detaching, and it waits for the script's id however
   * late (within STEP_MS). Best effort on a session that's gone: a page
   * whose session Chrome ended (the owner cancelled the debugging bar)
   * keeps the mark until it next loads.
   */
  private release(): Promise<void> {
    const g = this.guard;
    this.guard = null;
    if (!g || !this.conn) return Promise.resolve();
    const done = Promise.all([
      this.call("Runtime.evaluate", { expression: releaseSource(g.token) }, g.session, RELEASE_MS).catch(() => {}),
      g.id.then((identifier) => identifier && this.call("Page.removeScriptToEvaluateOnNewDocument", { identifier }, g.session, RELEASE_MS)).catch(() => {}),
    ]).then(() => {});
    this.releasing = Promise.all([this.releasing, done]);
    return done;
  }

  /** Whether Chrome has sent no screencast frame lately (see the file comment). */
  private notPainting(): boolean {
    return Date.now() - Math.max(this.lastFrameAt, this.shownAt) >= STILL_AFTER;
  }

  /** The next screenshot check in delay ms (an earlier one already set stands, unless this is sooner). */
  private stillSoon(delay: number): void {
    if (this.closed) return;
    const due = Date.now() + delay;
    // A stream of mouse moves mustn't keep pushing the next one back.
    if (this.stillTimer && this.stillDue <= due) return;
    if (this.stillTimer) clearTimeout(this.stillTimer);
    this.stillDue = due;
    this.stillTimer = setTimeout(() => {
      this.stillTimer = null;
      void this.still();
    }, delay);
  }

  /**
   * Sends a screenshot of the shown tab while Chrome isn't painting it. A
   * page that stopped answering is asked one cheap question every
   * PROBE_EVERY instead (screenshots would only pile up behind it), painting
   * or not, until it answers.
   */
  private async still(): Promise<void> {
    const session = this.session;
    if (this.closed || !this.conn || !session) return;
    if (this.stillFor === session || this.ws.bufferedAmount >= BACKLOG || (this.health === "ok" && !this.notPainting())) {
      this.stillSoon(this.health === "ok" ? STILL_EVERY : PROBE_EVERY);
      return;
    }
    this.stillFor = session;
    let next = STILL_EVERY;
    const mine = () => session === this.session && !this.closed;
    try {
      if (this.health !== "ok") {
        next = PROBE_EVERY;
        const answer = await this.call("Runtime.evaluate", { expression: "1", returnByValue: true }, session).then(
          () => "yes",
          (err: unknown) => (err instanceof CdpTimeout ? "no" : "error"),
        );
        if (!mine()) return;
        // Any answer, even an error, is the page answering; a crashed one must say yes.
        if (answer === "no" || (answer === "error" && this.health === "crashed")) return;
        this.setHealth("ok");
        next = STILL_EVERY;
        if (!this.notPainting()) return;
      }
      const metrics = await this.call("Page.getLayoutMetrics", {}, session).catch((err: unknown) => err);
      if (metrics instanceof CdpTimeout) {
        if (mine()) this.setHealth("unresponsive");
        next = PROBE_EVERY;
        return;
      }
      const vp = (metrics?.cssVisualViewport ?? metrics?.cssLayoutViewport ?? metrics?.layoutViewport) as { clientWidth?: number; clientHeight?: number } | undefined;
      const shot = await this.call("Page.captureScreenshot", { format: "jpeg", quality: 60 }, session, SHOT_MS).catch((err: unknown) => err);
      if (shot instanceof CdpTimeout) {
        if (mine()) this.setHealth("unresponsive");
        next = PROBE_EVERY;
        return;
      }
      if (!mine() || !this.notPainting() || typeof shot?.data !== "string") return;
      if (vp?.clientWidth && vp.clientHeight) {
        this.width = Math.round(vp.clientWidth);
        this.height = Math.round(vp.clientHeight);
      }
      if (this.width && this.height) this.send({ type: "frame", data: shot.data, width: this.width, height: this.height });
    } finally {
      if (this.stillFor === session) this.stillFor = null;
      if (mine()) this.stillSoon(next);
    }
  }

  private onFrame(f: Frame, session: string): void {
    if (session !== this.session || !this.conn) return;
    this.lastFrameAt = Date.now();
    this.width = f.metadata?.deviceWidth ?? this.width;
    this.height = f.metadata?.deviceHeight ?? this.height;
    this.send({ type: "frame", data: f.data, width: this.width, height: this.height });
    const conn = this.conn;
    const ack = () => void conn.send("Page.screencastFrameAck", { sessionId: f.sessionId }, session, STEP_MS).catch(() => {});
    // Chrome sends the next frame only after an ack: holding it while the
    // viewer's link is backed up is the flow control.
    let waited = 0;
    const since = Date.now() - this.ackedAt;
    const tryAck = () => {
      if (this.closed) return;
      if (this.ws.bufferedAmount < BACKLOG || waited >= 2000) {
        this.ackedAt = Date.now();
        return ack();
      }
      waited += 50;
      setTimeout(tryAck, 50);
    };
    // Nobody's screen paces a headless one: a film would take the computer.
    if (this.shown?.headless && since < HEADLESS_FRAME_MS) setTimeout(tryAck, HEADLESS_FRAME_MS - since);
    else tryAck();
  }

  private tabsSoon(delay = 150): void {
    if (this.tabsTimer) return;
    this.tabsTimer = setTimeout(() => {
      this.tabsTimer = null;
      void this.pages().then((pages) => {
        const msg = JSON.stringify({
          type: "tabs",
          following: this.following,
          tabs: pages.map((t) => ({ id: t.targetId, title: t.title, url: t.url, active: t.targetId === this.target })),
        });
        if (msg === this.lastTabs || this.ws.readyState !== OPEN) return;
        this.lastTabs = msg;
        this.ws.send(msg);
      });
    }, delay);
  }

  private onClient(raw: string): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const conn = this.conn;
    if (!conn) return;
    // Picking, following, opening and closing tabs work with no tab shown
    // too (one that never attached); input needs one.
    const session = this.session;
    const input = (method: string, params: Record<string, unknown>, probe?: Promise<boolean>) => {
      if (!session) return;
      if (this.shown?.headless) {
        // In the order they came, and what belongs to a press the viewer took over goes nowhere.
        if (probe) this.taken = probe;
        const ends = params.type === "mouseReleased";
        void this.taken.then((taken) => (taken && (probe || ends) ? undefined : dispatch(method, params)));
        return;
      }
      dispatch(method, params);
    };
    const dispatch = (method: string, params: Record<string, unknown>) => {
      if (!session) return;
      // A deadline even so: a page that never answers mustn't pile up waiters.
      void this.call(method, params, session, SHOT_MS).catch((err: Error) => this.log(`live view: ${method} failed: ${err.message}`));
      // Not painting: show what the input did without waiting for the next screenshot.
      if (this.notPainting() && this.health === "ok") this.stillSoon(STILL_AFTER_INPUT);
    };
    switch (m.type) {
      case "mouse": {
        const event = str(m.event);
        if (!event || !MOUSE_EVENTS.has(event) || !this.width || !this.height) return;
        if (event === "mousePressed") this.takeOver();
        const button = str(m.button) ?? "none";
        const [x, y] = [num(m.x, 0, 1) * this.width, num(m.y, 0, 1) * this.height];
        const probe = this.shown?.headless && session && event === "mousePressed" && button === "left" ? this.dropdownAt(x, y, session) : undefined;
        input(
          "Input.dispatchMouseEvent",
          {
            type: event,
            x,
            y,
            button: BUTTONS.has(button) ? button : "none",
            buttons: button === "left" && event !== "mouseReleased" ? 1 : 0,
            clickCount: num(m.clickCount, 0, 3),
            deltaX: num(m.deltaX, -5000, 5000),
            deltaY: num(m.deltaY, -5000, 5000),
            modifiers: num(m.modifiers, 0, 15),
          },
          probe,
        );
        return;
      }
      case "select": {
        const list = this.dropdown;
        this.dropdown = null;
        if (list && list.session === session && Number.isInteger(m.index)) {
          this.takeOver();
          void this.call("Runtime.callFunctionOn", { objectId: list.objectId, functionDeclaration: CHOOSE, arguments: [{ value: m.index }] }, session).catch(() => {});
        }
        return;
      }
      case "key": {
        const event = str(m.event);
        if (!event || !KEY_EVENTS.has(event)) return;
        if (event !== "keyUp") this.takeOver();
        const text = str(m.text, 8);
        const keyCode = num(m.keyCode, 0, 255);
        const commands = Array.isArray(m.commands) ? m.commands.filter((c): c is string => typeof c === "string" && COMMANDS.has(c)) : [];
        input("Input.dispatchKeyEvent", {
          type: event,
          key: str(m.key) ?? "",
          code: str(m.code) ?? "",
          ...(text ? { text, unmodifiedText: text } : {}),
          windowsVirtualKeyCode: keyCode,
          nativeVirtualKeyCode: keyCode,
          modifiers: num(m.modifiers, 0, 15),
          ...(commands.length ? { commands } : {}),
        });
        return;
      }
      case "text": {
        const text = str(m.text, 10_000);
        if (!text) return;
        this.takeOver();
        input("Input.insertText", { text });
        return;
      }
      case "nav":
        this.takeOver();
        void this.nav(str(m.action), str(m.url, 4096));
        return;
      case "tab": {
        const id = str(m.id, 128);
        if (!id) return;
        void this.pages().then((pages) => {
          if (!pages.some((p) => p.targetId === id)) return;
          this.following = false;
          this.memory.set(id);
          this.show(id);
        });
        return;
      }
      case "follow":
        this.memory.set(null);
        void this.showAny();
        return;
      case "new":
        this.newTab(str(m.url, 4096));
        return;
      case "close": {
        const id = str(m.id, 128);
        if (!id) return;
        void this.pages().then((pages) => {
          if (pages.some((p) => p.targetId === id)) void this.call("Target.closeTarget", { targetId: id }).catch(() => {});
        });
        return;
      }
    }
  }

  /** Has the viewer draw the dropdown at x, y. False when there is none. */
  private async dropdownAt(x: number, y: number, session: string): Promise<boolean> {
    const ask = (method: string, params: Record<string, unknown>) => this.call(method, params, session, DROPDOWN_MS);
    try {
      const { backendNodeId } = await ask("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) });
      const { node } = await ask("DOM.describeNode", { backendNodeId });
      if (node?.nodeName !== "SELECT") return false;
      const { object } = await ask("DOM.resolveNode", { backendNodeId });
      const { result } = await ask("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: OPTIONS, returnByValue: true });
      if (!result?.value) return false;
      this.dropdown = { session, objectId: String(object.objectId) };
      this.send({ type: "select", ...result.value });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Opens a tab (blank, or at a web address) and shows it as the owner's
   * choice. Queued with the tab switches, so an address typed right after
   * goes to the new tab (nav waits for them).
   */
  private newTab(url?: string): void {
    const conn = this.conn;
    const href = url ? webURL(url) : "about:blank";
    if (!conn || !href) return;
    // Before it exists: its targetCreated mustn't count as the agent's.
    this.following = false;
    this.switching = this.switching
      .then(async () => {
        const r = await this.call("Target.createTarget", { url: href });
        if (this.closed) return;
        const id = String(r.targetId);
        this.memory.set(id);
        this.want = id;
        await deadline(this.attach(id), SWITCH_MS, "showing the new tab");
      })
      .catch((err: Error) => this.log(`live view: couldn't open a tab: ${err.message}`));
  }

  private async nav(action?: string, url?: string): Promise<void> {
    await this.switching;
    const session = this.session;
    if (!this.conn || !session) return;
    if (action === "reload") {
      await this.reload();
      return;
    }
    if (action === "go" && url) {
      // Only web pages: a typed chrome:// or file:// URL stays out.
      const href = webURL(url);
      if (href) await this.call("Page.navigate", { url: href }, session).catch(() => {});
      return;
    }
    if (action === "back" || action === "forward") {
      const h = await this.call("Page.getNavigationHistory", {}, session).catch(() => null);
      const entries = (h?.entries ?? []) as { id: number }[];
      const i = Number(h?.currentIndex ?? -1) + (action === "back" ? -1 : 1);
      const entry = entries[i];
      if (entry) await this.call("Page.navigateToHistoryEntry", { entryId: entry.id }, session).catch(() => {});
    }
  }

  /**
   * Reloads the shown tab, a hung page too: on Your Chrome the extension
   * does it with chrome.tabs.reload (Azaris.reloadTab, extensionCdp.ts),
   * which needs nothing from the page; else, and with an extension from
   * before it could, Page.reload.
   */
  private async reload(): Promise<void> {
    const target = this.target;
    const session = this.session;
    if (!target || !session) return;
    if (await this.shown?.reload?.(target)) return;
    await this.call("Page.reload", {}, session).catch(() => {});
  }
}

/** p, or a rejection once ms have passed (p carries on, unawaited). */
function deadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took over ${ms / 1000} s`)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** A memory of this view's own (tests, and callers that don't share one). */
export function viewMemory(): ViewMemory {
  let id: string | null = null;
  return { get: () => id, set: (v) => void (id = v), shown: null };
}

interface Frame {
  data: string;
  sessionId: number;
  metadata?: { deviceWidth?: number; deviceHeight?: number };
}
