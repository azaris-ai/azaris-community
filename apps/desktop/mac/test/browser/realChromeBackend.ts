// A real (headless) Chrome standing in for the Azaris extension's raw CDP
// (apps/chrome-extension/src/rawCdp.ts): its page targets are "the Azaris
// group's tabs", and per-tab attach/send/events go over one flattened CDP
// connection the way chrome.debugger does for the extension.

import { CdpConnection } from "../../src/browser/cdpSocket";
import type { RawBackend } from "../../src/browser/extensionCdp";
import type { RawEvent } from "../../src/browser/nativeHost";

interface Info {
  targetId: string;
  type: string;
  url: string;
  title: string;
}

export class RealChromeBackend implements RawBackend {
  private tabIds = new Map<string, number>();
  private nextTab = 1;
  private sessions = new Map<number, string>(); // tabId → top session
  private children = new Map<string, number>(); // child session → tabId
  private listeners = new Set<(e: RawEvent) => void>();
  calls: string[] = [];

  private constructor(private readonly conn: CdpConnection) {}

  static async connect(wsUrl: string): Promise<RealChromeBackend> {
    const conn = await CdpConnection.connect(wsUrl);
    const b = new RealChromeBackend(conn);
    // Every event Chrome sends on any session, mapped to the tab it belongs to.
    const raw = (conn as unknown as { ws: { on(e: string, cb: (d: unknown) => void): void } }).ws;
    raw.on("message", (data) => b.onMessage(String(data)));
    await conn.send("Target.setDiscoverTargets", { discover: true });
    return b;
  }

  connected(): boolean {
    return !this.conn.isClosed();
  }

  onRaw(cb: (e: RawEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(e: RawEvent): void {
    for (const cb of [...this.listeners]) cb(e);
  }

  private onMessage(s: string): void {
    let m: { method?: string; params?: Record<string, unknown>; sessionId?: string };
    try {
      m = JSON.parse(s);
    } catch {
      return;
    }
    if (!m.method) return;
    if (!m.sessionId) {
      if (m.method.startsWith("Target.target")) this.emit({ type: "raw_tabs" });
      return;
    }
    for (const [tabId, top] of this.sessions) {
      if (top === m.sessionId) {
        if (m.method === "Target.attachedToTarget" && typeof m.params?.sessionId === "string") this.children.set(m.params.sessionId, tabId);
        this.emit({ type: "raw_event", tabId, method: m.method, params: m.params ?? {} });
        return;
      }
    }
    const tabId = this.children.get(m.sessionId);
    if (tabId !== undefined) this.emit({ type: "raw_event", tabId, sessionId: m.sessionId, method: m.method, params: m.params ?? {} });
  }

  private tabOf(targetId: string): number {
    let id = this.tabIds.get(targetId);
    if (id === undefined) this.tabIds.set(targetId, (id = this.nextTab++));
    return id;
  }

  private async pages(): Promise<{ targetId: string; tabId: number; url: string; title: string }[]> {
    const r = await this.conn.send("Target.getTargets");
    return (r.targetInfos as Info[]).filter((t) => t.type === "page" && !t.url.startsWith("chrome")).map((t) => ({ targetId: t.targetId, tabId: this.tabOf(t.targetId), url: t.url, title: t.title }));
  }

  private targetOf(tabId: number): string {
    for (const [t, id] of this.tabIds) if (id === tabId) return t;
    throw new Error(`Tab ${tabId} isn't in the Azaris tab group.`);
  }

  async rawRequest(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
    this.calls.push(op === "send" ? `send ${String(args.method)}` : op);
    const tabId = typeof args.tabId === "number" ? args.tabId : -1;
    switch (op) {
      case "targets":
        return { targets: await this.pages() };
      case "create": {
        const r = await this.conn.send("Target.createTarget", { url: String(args.url ?? "about:blank") });
        const t = (await this.pages()).find((p) => p.targetId === r.targetId);
        return t ?? { targetId: r.targetId, tabId: this.tabOf(String(r.targetId)), url: "", title: "" };
      }
      case "close":
        await this.conn.send("Target.closeTarget", { targetId: this.targetOf(tabId) });
        return {};
      case "activate":
        await this.conn.send("Target.activateTarget", { targetId: this.targetOf(tabId) });
        return {};
      case "attach": {
        const r = await this.conn.send("Target.attachToTarget", { targetId: this.targetOf(tabId), flatten: true });
        this.sessions.set(tabId, String(r.sessionId));
        return {};
      }
      case "detach": {
        const s = this.sessions.get(tabId);
        this.sessions.delete(tabId);
        if (s) await this.conn.send("Target.detachFromTarget", { sessionId: s }).catch(() => {});
        return {};
      }
      case "send": {
        const top = this.sessions.get(tabId);
        if (!top) throw new Error("That tab isn't attached.");
        const session = typeof args.sessionId === "string" ? args.sessionId : top;
        return this.conn.send(String(args.method), (args.params as Record<string, unknown>) ?? {}, session);
      }
      default:
        throw new Error(`Unknown raw op ${op}.`);
    }
  }

  close(): void {
    this.conn.close();
  }
}
