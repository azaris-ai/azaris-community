// The extension's TabHost: the agent works only in the "Azaris"
// tab group, attaches chrome.debugger (CDP 1.3) to a tab on demand, and
// detaches after 5 minutes idle. While attached, Chrome shows its own
// "Azaris started debugging this browser" bar — that's the banner. If the
// owner cancels it, the tab is marked stopped and every call on it is denied.

import { BrowserError, PageEngine, STOPPED_MESSAGE, type CdpSession, type TabHost, type TabId, type TabSummary } from "../../desktop/mac/src/shared/browser";

export const GROUP_TITLE = "Azaris";
export const GROUP_COLOR = "purple";
export const IDLE_DETACH_MS = 5 * 60_000;
export const PROTOCOL_VERSION = "1.3";
const GROUP_KEY = "azarisGroupId";

type Chrome = typeof chrome;
type Listener = (params: unknown) => void;

/** Why Chrome detached us, as the error the in-flight call gets. */
export function detachError(reason: string): BrowserError {
  if (reason === "canceled_by_user") return new BrowserError("denied", STOPPED_MESSAGE);
  if (reason === "target_closed") return new BrowserError("not_found", "The tab was closed.");
  return new BrowserError("unsupported", "Chrome stopped Azaris's control of this tab.");
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** chrome.debugger for one tab, as a CdpSession. */
export class DebuggerSession implements CdpSession {
  private listeners = new Map<string, Set<Listener>>();
  detachedReason: string | null = null;

  constructor(
    private readonly c: Chrome,
    readonly tabId: number,
    private readonly touch: () => void,
  ) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async send(method: string, params?: Record<string, unknown>): Promise<any> {
    if (this.detachedReason) throw detachError(this.detachedReason);
    this.touch();
    try {
      return await this.c.debugger.sendCommand({ tabId: this.tabId }, method, params);
    } catch (err) {
      // onDetach may land just after the failed command: give it a tick.
      await new Promise((r) => setTimeout(r, 0));
      if (this.detachedReason) throw detachError(this.detachedReason);
      throw new Error(`${method}: ${errMessage(err)}`, { cause: err });
    }
  }

  on(event: string, cb: Listener): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  }

  dispatch(method: string, params: unknown): void {
    const set = this.listeners.get(method);
    if (set) for (const cb of [...set]) cb(params);
  }
}

interface Attached {
  session: DebuggerSession;
  engine: PageEngine;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface ChromeTabHostOptions {
  idleMs?: number;
}

type StopListener = (tabId: number, reason: string) => void;

export class ChromeTabHost implements TabHost {
  private groupId: number | null = null;
  private attached = new Map<number, Attached>();
  private stopped = new Set<number>();
  private cancelled = false;
  private lastTab: number | null = null;
  private stopListeners = new Set<StopListener>();
  private readonly idleMs: number;
  /** Raw CDP (rawCdp.ts) already holding a tab attached: reuse it, don't attach again. */
  private rawHolds: (tabId: number) => boolean = () => false;

  constructor(
    private readonly c: Chrome,
    opts: ChromeTabHostOptions = {},
  ) {
    this.idleMs = opts.idleMs ?? IDLE_DETACH_MS;
  }

  /** Registers chrome.* listeners. Call once, synchronously, at service-worker start. */
  install(): void {
    this.c.debugger.onEvent.addListener((source, method, params) => {
      if (source.tabId !== undefined) this.attached.get(source.tabId)?.session.dispatch(method, params ?? {});
    });
    this.c.debugger.onDetach.addListener((source, reason) => {
      if (source.tabId === undefined) return;
      this.onDetached(source.tabId, String(reason));
    });
    this.c.tabs.onRemoved.addListener((tabId) => {
      this.onDetached(tabId, "target_closed");
      this.stopped.delete(tabId);
      if (this.lastTab === tabId) this.lastTab = null;
    });
  }

  private onDetached(tabId: number, reason: string): void {
    const a = this.attached.get(tabId);
    if (a) {
      a.session.detachedReason = reason;
      if (a.timer) clearTimeout(a.timer);
      a.engine.dispose();
      this.attached.delete(tabId);
    }
    if (reason === "canceled_by_user") {
      this.stopped.add(tabId);
      this.cancelled = true;
    }
    for (const l of this.stopListeners) l(tabId, reason);
  }

  onStop(cb: StopListener): () => void {
    this.stopListeners.add(cb);
    return () => this.stopListeners.delete(cb);
  }

  attachedCount(): number {
    return this.attached.size;
  }

  /** The tool engine holds tabId attached. */
  isAttached(tabId: number): boolean {
    return this.attached.has(tabId);
  }

  /** Tells the engine which tabs raw CDP holds attached. */
  setRawHolder(fn: (tabId: number) => boolean): void {
    this.rawHolds = fn;
  }

  /** The tabs in the Azaris group. */
  async groupTabIds(): Promise<number[]> {
    return (await this.groupTabs()).ours.map((t) => t.id!);
  }

  stoppedCount(): number {
    return this.stopped.size;
  }

  /**
   * The owner clicked Cancel on Chrome's bar. Raw CDP does nothing from then
   * on, in any tab: its agents ask nobody before they open a new one.
   */
  isCancelled(): boolean {
    return this.cancelled;
  }

  /** Popup: "Let Azaris use them again". */
  clearStopped(): void {
    this.stopped.clear();
    this.cancelled = false;
  }

  private async group(): Promise<number | null> {
    if (this.groupId === null) {
      try {
        const stored = await this.c.storage.session.get(GROUP_KEY);
        const v = stored?.[GROUP_KEY];
        if (typeof v === "number") this.groupId = v;
      } catch {
        /* storage.session unavailable */
      }
    }
    if (this.groupId !== null) {
      try {
        await this.c.tabGroups.get(this.groupId);
        return this.groupId;
      } catch {
        this.groupId = null; // closed/ungrouped
      }
    }
    const found = await this.c.tabGroups.query({ title: GROUP_TITLE });
    const g = found[0];
    if (g) await this.remember(g.id);
    return this.groupId;
  }

  private async remember(id: number): Promise<void> {
    this.groupId = id;
    try {
      await this.c.storage.session.set({ [GROUP_KEY]: id });
    } catch {
      /* best effort */
    }
  }

  private async groupTabs(): Promise<{ ours: chrome.tabs.Tab[]; all: chrome.tabs.Tab[] }> {
    const [gid, all] = await Promise.all([this.group(), this.c.tabs.query({})]);
    const ours = gid === null ? [] : all.filter((t) => t.groupId === gid && t.id !== undefined);
    return { ours, all };
  }

  private pickDefault(ours: chrome.tabs.Tab[]): number | null {
    if (this.lastTab !== null && ours.some((t) => t.id === this.lastTab)) return this.lastTab;
    return (ours.find((t) => t.active) ?? ours[0])?.id ?? null;
  }

  async listTabs(): Promise<{ tabs: TabSummary[]; others: number }> {
    // Addresses and titles come from the debugger's target list: without the
    // "tabs" permission, which this extension doesn't ask for, tabs.query
    // leaves url and title out.
    const [{ ours, all }, targets] = await Promise.all([this.groupTabs(), this.c.debugger.getTargets()]);
    const page = new Map<number, chrome.debugger.TargetInfo>();
    for (const t of targets) if (t.tabId !== undefined && t.type === "page") page.set(t.tabId, t);
    const def = this.pickDefault(ours);
    return {
      tabs: ours.map((t) => ({ id: t.id!, active: t.id === def, url: page.get(t.id!)?.url ?? "", title: page.get(t.id!)?.title ?? "" })),
      others: all.length - ours.length,
    };
  }

  async defaultTab(): Promise<TabId> {
    const { ours } = await this.groupTabs();
    const id = this.pickDefault(ours);
    if (id === null) throw new BrowserError("not_found", "No Azaris tabs are open — use local_browser_open first.");
    return id;
  }

  async createTab(): Promise<TabId> {
    const gid = await this.group();
    let tab: chrome.tabs.Tab;
    if (gid !== null) {
      const g = await this.c.tabGroups.get(gid);
      tab = await this.c.tabs.create({ windowId: g.windowId, url: "about:blank", active: true });
      await this.c.tabs.group({ groupId: gid, tabIds: [tab.id!] });
    } else {
      // Never Chrome's "current window": a service worker often has none
      // (every window closed or minimised, Chrome in the background), and
      // tabs.create without a window then fails "No current window".
      const windowId = await this.lastNormalWindow();
      if (windowId !== null) {
        tab = await this.c.tabs.create({ windowId, url: "about:blank", active: true });
      } else {
        const w = await this.c.windows.create({ url: "about:blank", focused: false });
        const first = w?.tabs?.[0];
        if (w?.id === undefined || first?.id === undefined) throw new Error("The Azaris window didn't open.");
        tab = first;
      }
      const newGid = await this.c.tabs.group({ tabIds: [tab.id!], createProperties: { windowId: tab.windowId } });
      await this.c.tabGroups.update(newGid, { title: GROUP_TITLE, color: GROUP_COLOR });
      await this.remember(newGid);
    }
    this.lastTab = tab.id!;
    return tab.id!;
  }

  /**
   * "Your Chrome" (raw CDP): a new tab in front of the Azaris window. Agents'
   * tabs there live in a window of their own — Chrome draws only a window's
   * front tab, and the live view needs it drawn — never among the owner's.
   */
  async createTabInOwnWindow(url: string): Promise<TabId> {
    const gid = await this.group();
    if (gid === null) {
      const w = await this.c.windows.create({ url, focused: false });
      const tab = w?.tabs?.[0]?.id;
      if (w?.id === undefined || tab === undefined) throw new Error("The Azaris window didn't open.");
      const newGid = await this.c.tabs.group({ tabIds: [tab], createProperties: { windowId: w.id } });
      await this.c.tabGroups.update(newGid, { title: GROUP_TITLE, color: GROUP_COLOR });
      await this.remember(newGid);
      this.lastTab = tab;
      return tab;
    }
    const own = await this.ownWindow(gid);
    const tab = await this.c.tabs.create({ windowId: own.windowId, url, active: true });
    await this.c.tabs.group({ groupId: own.gid, tabIds: [tab.id!] });
    this.lastTab = tab.id!;
    return tab.id!;
  }

  /** "Your Chrome": brings a group tab to the front of the Azaris window. */
  async activateInOwnWindow(tab: TabId): Promise<void> {
    const gid = await this.group();
    if (gid !== null) await this.ownWindow(gid);
    await this.c.tabs.update(tab, { active: true });
  }

  /** The owner's last-used normal window, or null when Chrome has none. */
  private async lastNormalWindow(): Promise<number | null> {
    try {
      const w = await this.c.windows.getLastFocused({ windowTypes: ["normal"] });
      return w?.id ?? null;
    } catch {
      return null;
    }
  }

  /** The group's window, after moving the group out of a window it shares with the owner's tabs. */
  private async ownWindow(gid: number): Promise<{ gid: number; windowId: number }> {
    const g = await this.c.tabGroups.get(gid);
    const shared = (await this.c.tabs.query({ windowId: g.windowId })).some((t) => t.groupId !== gid);
    if (!shared) return { gid, windowId: g.windowId };
    const w = await this.c.windows.create({ focused: false });
    if (w?.id === undefined) throw new Error("The Azaris window didn't open.");
    const blank = (w.tabs ?? []).flatMap((t) => (t.id === undefined ? [] : [t.id]));
    const moved = await this.c.tabGroups.move(gid, { windowId: w.id, index: -1 });
    const id = moved?.id ?? gid;
    if (id !== gid) await this.remember(id);
    if (blank.length > 0) await this.c.tabs.remove(blank);
    return { gid: id, windowId: w.id };
  }

  async engine(tab: TabId): Promise<PageEngine> {
    if (this.stopped.has(tab)) throw new BrowserError("denied", STOPPED_MESSAGE);
    let t: chrome.tabs.Tab;
    try {
      t = await this.c.tabs.get(tab);
    } catch {
      throw new BrowserError("not_found", `Tab ${tab} isn't open. Use local_browser_tabs to list the Azaris tabs.`);
    }
    const gid = await this.group();
    if (gid === null || t.groupId !== gid) throw new BrowserError("not_found", `Tab ${tab} isn't in the Azaris tab group. Use local_browser_tabs, or local_browser_open for a new tab.`);

    let a = this.attached.get(tab);
    if (!a) {
      try {
        if (!this.rawHolds(tab)) await this.c.debugger.attach({ tabId: tab }, PROTOCOL_VERSION);
      } catch (err) {
        const m = errMessage(err);
        if (/already attached/i.test(m)) throw new BrowserError("unsupported", "Another debugger (DevTools or another extension) is attached to that tab. Close it and try again.");
        throw new BrowserError("unsupported", `Azaris can't control that tab: ${m}`);
      }
      const session: DebuggerSession = new DebuggerSession(this.c, tab, () => this.touch(tab));
      a = { session, engine: new PageEngine(session, { tabLabel: tab }), timer: null };
      this.attached.set(tab, a);
    }
    this.touch(tab);
    await a.engine.init();
    this.lastTab = tab;
    return a.engine;
  }

  private touch(tab: number): void {
    const a = this.attached.get(tab);
    if (!a) return;
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(() => void this.detach(tab), this.idleMs);
  }

  async detach(tab: number): Promise<void> {
    const a = this.attached.get(tab);
    if (!a) return;
    if (a.timer) clearTimeout(a.timer);
    this.attached.delete(tab);
    a.engine.dispose();
    a.session.detachedReason = "idle";
    if (this.rawHolds(tab)) return; // raw CDP still uses it
    try {
      await this.c.debugger.detach({ tabId: tab });
    } catch {
      /* already gone */
    }
  }

  async detachAll(): Promise<void> {
    await Promise.all([...this.attached.keys()].map((t) => this.detach(t)));
  }

  /**
   * A view of this host for one call: records which tabs the call touches so
   * the call fails fast if the owner stops one of them mid-call (e.g. while
   * the engine waits for a page load).
   */
  scoped(): { host: TabHost; stopped: Promise<never>; dispose(): void } {
    const touched = new Set<number>();
    let reject: (e: BrowserError) => void = () => {};
    const stopped = new Promise<never>((_, rej) => (reject = rej));
    stopped.catch(() => {}); // only observed through Promise.race
    const off = this.onStop((tabId, reason) => {
      if (touched.has(tabId) && reason !== "idle") reject(detachError(reason));
    });
    const host: TabHost = {
      listTabs: () => this.listTabs(),
      defaultTab: () => this.defaultTab(),
      createTab: () => this.createTab(),
      engine: (tab) => {
        touched.add(tab);
        return this.engine(tab);
      },
    };
    return { host, stopped, dispose: off };
  }
}
