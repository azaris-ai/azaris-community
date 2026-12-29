// Raw CDP for agents that run on this Mac ("Your Chrome"): the
// app turns these frames into a Chrome DevTools endpoint that the
// agent's own browser tools drive, so an agent browses in the owner's
// everyday Chrome instead of Agent Chrome. Only tabs in the "Azaris" tab
// group are visible or controllable; new ones open there, and the group
// keeps a window of its own. While a tab is attached Chrome shows its own
// "Azaris started debugging this browser" bar; Cancel there stops all of this
// until the owner allows it again in the popup. What an agent may say to a
// tab is the app's to check (rawPolicy.ts, cdpGuard.ts); the same list is
// checked here too, and Azaris's own pages aren't among the tabs.
//
// App → extension: {id, type:"raw", op, ...}
//   targets                       the Azaris group's tabs
//   create {url}                  a new tab in the group
//   close {tabId} | activate {tabId}
//   reload {tabId}                Chrome reloads it (a page that hangs too)
//   attach {tabId} | detach {tabId}
//   send {tabId, sessionId?, method, params}
// Extension → app: {id, type:"raw_result", ok, result | error:{message}}
//   and, unasked: {type:"raw_event", tabId, sessionId?, method, params},
//   {type:"raw_detached", tabId, reason}, {type:"raw_tabs"} (the group changed)

import { checkRawCommand, isAzarisUrl, STOPPED_MESSAGE } from "../../desktop/mac/src/shared/browser";
import type { ChromeTabHost } from "./chromeHost";

type Chrome = typeof chrome;

export interface RawTarget {
  targetId: string;
  tabId: number;
  url: string;
  title: string;
  /** The tab that opened it: the app gives a popup to its opener's agent. */
  openerTabId?: number;
  /** Something is loading in it: the app waits for that before an agent gets the tab. */
  loading: boolean;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class RawCdp {
  /** Tabs attached for raw use (the tool engine may hold some too). */
  private tabs = new Set<number>();

  constructor(
    private readonly c: Chrome,
    private readonly host: ChromeTabHost,
    private readonly post: (msg: object) => void,
  ) {}

  /** True while raw use holds tabId attached (the engine then reuses it). */
  holds(tabId: number): boolean {
    return this.tabs.has(tabId);
  }

  /** Tabs only raw use holds attached. */
  count(): number {
    return [...this.tabs].filter((t) => !this.host.isAttached(t)).length;
  }

  /** Registers chrome.* listeners. Call once, synchronously, at service-worker start. */
  install(): void {
    this.c.debugger.onEvent.addListener((source, method, params) => {
      if (source.tabId === undefined || !this.tabs.has(source.tabId)) return;
      const sessionId = (source as { sessionId?: string }).sessionId;
      this.post({ type: "raw_event", tabId: source.tabId, ...(sessionId ? { sessionId } : {}), method, params: params ?? {} });
    });
    this.c.debugger.onDetach.addListener((source, reason) => {
      if (source.tabId === undefined || !this.tabs.delete(source.tabId)) return;
      this.post({ type: "raw_detached", tabId: source.tabId, reason: String(reason) });
    });
    // Tabs update constantly (every load, in every window): say so at most
    // twice a second, and only while raw use is on.
    let pending: ReturnType<typeof setTimeout> | null = null;
    const changed = () => {
      if (pending || this.tabs.size === 0) return;
      pending = setTimeout(() => {
        pending = null;
        this.post({ type: "raw_tabs" });
      }, 500);
    };
    this.c.tabs.onRemoved.addListener((tabId) => {
      if (this.tabs.delete(tabId)) this.post({ type: "raw_detached", tabId, reason: "target_closed" });
      changed();
    });
    this.c.tabs.onUpdated?.addListener(changed);
    this.c.tabs.onCreated?.addListener(changed);
  }

  /** Handles one raw frame; returns once its result is posted. */
  async handle(msg: Record<string, unknown>): Promise<void> {
    const id = typeof msg.id === "string" ? msg.id : "";
    if (!id) return;
    try {
      const result = await this.run(msg);
      this.post({ id, type: "raw_result", ok: true, result: result ?? {} });
    } catch (err) {
      this.post({ id, type: "raw_result", ok: false, error: { message: errMessage(err) } });
    }
  }

  private async run(m: Record<string, unknown>): Promise<unknown> {
    const tabId = typeof m.tabId === "number" ? m.tabId : -1;
    if (this.host.isCancelled() && m.op !== "targets" && m.op !== "detach") throw new Error(STOPPED_MESSAGE);
    switch (m.op) {
      case "targets":
        return { targets: await this.targets() };
      case "create": {
        const url = typeof m.url === "string" && /^(https?:|about:blank$)/.test(m.url) && !isAzarisUrl(m.url) ? m.url : "about:blank";
        const tab = await this.host.createTabInOwnWindow(url);
        const target = (await this.targets()).find((t) => t.tabId === tab);
        if (!target) throw new Error("The new tab didn't open.");
        return target;
      }
      case "close":
        await this.ours(tabId);
        await this.c.tabs.remove(tabId);
        return {};
      case "reload":
        await this.ours(tabId);
        await this.c.tabs.reload(tabId);
        return {};
      case "activate":
        await this.ours(tabId);
        await this.host.activateInOwnWindow(tabId);
        return {};
      case "attach":
        await this.ours(tabId);
        if (this.tabs.has(tabId)) return {};
        if (!this.host.isAttached(tabId)) {
          try {
            await this.c.debugger.attach({ tabId }, "1.3");
          } catch (err) {
            if (/already attached/i.test(errMessage(err))) throw new Error("Another debugger (DevTools or another extension) is attached to that tab.", { cause: err });
            throw err;
          }
        }
        this.tabs.add(tabId);
        return {};
      case "detach":
        if (!this.tabs.delete(tabId)) return {};
        if (!this.host.isAttached(tabId)) await this.c.debugger.detach({ tabId }).catch(() => {});
        return {};
      case "send": {
        if (!this.tabs.has(tabId)) throw new Error("That tab isn't attached.");
        const method = typeof m.method === "string" ? m.method : "";
        if (!method) throw new Error("No method.");
        const v = checkRawCommand(method, typeof m.params === "object" && m.params !== null ? (m.params as Record<string, unknown>) : {}, { loopback: true });
        if ("refuse" in v) throw new Error(v.refuse);
        if ("answer" in v) return v.answer;
        const target = { tabId, ...(typeof m.sessionId === "string" ? { sessionId: m.sessionId } : {}) } as chrome.debugger.Debuggee;
        return await this.c.debugger.sendCommand(target, method, v.params);
      }
      default:
        throw new Error(`Unknown raw op ${String(m.op)}.`);
    }
  }

  /** The Azaris group's tabs, with Chrome's own target ids. */
  private async targets(): Promise<RawTarget[]> {
    const [ids, infos, tabs] = await Promise.all([this.host.groupTabIds(), this.c.debugger.getTargets(), this.c.tabs.query({})]);
    const byTab = new Map<number, chrome.debugger.TargetInfo>();
    for (const t of infos) if (t.tabId !== undefined && t.type === "page" && !isAzarisUrl(t.url)) byTab.set(t.tabId, t);
    const openers = new Map<number, number>();
    const loading = new Set(tabs.filter((t) => t.status === "loading").map((t) => t.id));
    for (const t of tabs) if (t.id !== undefined && t.openerTabId !== undefined) openers.set(t.id, t.openerTabId);
    const out: RawTarget[] = [];
    for (const tabId of ids) {
      const t = byTab.get(tabId);
      const opener = openers.get(tabId);
      if (t) out.push({ targetId: t.id, tabId, url: t.url, title: t.title, loading: loading.has(tabId), ...(opener !== undefined ? { openerTabId: opener } : {}) });
    }
    return out;
  }

  private async ours(tabId: number): Promise<void> {
    if (!(await this.host.groupTabIds()).includes(tabId)) throw new Error(`Tab ${tabId} isn't in the Azaris tab group.`);
  }
}
