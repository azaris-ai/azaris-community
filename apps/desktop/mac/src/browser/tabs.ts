// The tabs of one Chrome as the browser tools see them: page targets under
// small numbers, each with an engine once it's used.
import { BrowserError, PageEngine, type TabHost, type TabId, type TabSummary } from "../shared/browser";
import type { CdpPeer } from "./cdpPeer";

interface Attached {
  sessionId: string;
  engine: PageEngine;
}

export class Tabs implements TabHost {
  private ids = new Map<string, TabId>(); // targetId → tab id
  private targets = new Map<TabId, string>(); // tab id → targetId
  private attached = new Map<string, Attached>(); // targetId → session
  private nextId = 1;
  private lastTab: TabId | null = null;

  constructor(private readonly connect: () => Promise<CdpPeer>) {}

  /** Forgets tabs as they close. Call once for each connection. */
  watch(conn: CdpPeer): void {
    conn.on("Target.targetDestroyed", (p) => this.forget(String((p as { targetId?: string }).targetId ?? "")));
    conn.on("Target.detachedFromTarget", (p) => {
      const sid = (p as { sessionId?: string }).sessionId;
      for (const [tid, a] of this.attached) if (a.sessionId === sid) this.dropSession(tid);
    });
  }

  /** The connection is gone. */
  reset(): void {
    for (const [tid] of this.attached) this.dropSession(tid);
    this.ids.clear();
    this.targets.clear();
    this.lastTab = null;
  }

  /** The tab used last, for a view that follows the agent. */
  get used(): string | null {
    return this.lastTab === null ? null : (this.targets.get(this.lastTab) ?? null);
  }

  private dropSession(targetId: string): void {
    this.attached.get(targetId)?.engine.dispose();
    this.attached.delete(targetId);
  }

  private forget(targetId: string): void {
    this.dropSession(targetId);
    const id = this.ids.get(targetId);
    if (id !== undefined) {
      this.ids.delete(targetId);
      this.targets.delete(id);
      if (this.lastTab === id) this.lastTab = null;
    }
  }

  private idFor(targetId: string): TabId {
    let id = this.ids.get(targetId);
    if (id === undefined) {
      id = this.nextId++;
      this.ids.set(targetId, id);
      this.targets.set(id, targetId);
    }
    return id;
  }

  private async pages(): Promise<{ id: TabId; url: string; title: string }[]> {
    const conn = await this.connect();
    const r = await conn.send("Target.getTargets");
    const infos: { targetId: string; type: string; url: string; title: string }[] = r?.targetInfos ?? [];
    return infos.filter((t) => t.type === "page" && !/^(chrome|devtools|chrome-extension|chrome-untrusted):/.test(t.url)).map((t) => ({ id: this.idFor(t.targetId), url: t.url, title: t.title }));
  }

  async listTabs(): Promise<{ tabs: TabSummary[]; others: number }> {
    const pages = await this.pages();
    const active = this.lastTab ?? pages[0]?.id;
    return { tabs: pages.map((p) => ({ ...p, active: p.id === active })), others: 0 };
  }

  async createTab(): Promise<TabId> {
    const conn = await this.connect();
    const r = await conn.send("Target.createTarget", { url: "about:blank" });
    const id = this.idFor(String(r.targetId));
    this.lastTab = id;
    return id;
  }

  async defaultTab(): Promise<TabId> {
    const pages = await this.pages();
    if (this.lastTab !== null && pages.some((p) => p.id === this.lastTab)) return this.lastTab;
    const first = pages[0];
    if (!first) throw new BrowserError("not_found", "No Azaris tabs are open — use local_browser_open first.");
    return first.id;
  }

  /** A tab's target, or not_found. */
  async target(tab: TabId): Promise<string> {
    if (!this.targets.has(tab)) await this.pages();
    const targetId = this.targets.get(tab);
    if (!targetId) throw new BrowserError("not_found", `Tab ${tab} isn't open. Use local_browser_tabs to list tabs.`);
    return targetId;
  }

  async engine(tab: TabId): Promise<PageEngine> {
    const conn = await this.connect();
    const targetId = await this.target(tab);
    let a = this.attached.get(targetId);
    if (!a) {
      const r = await conn.send("Target.attachToTarget", { targetId, flatten: true });
      const engine = new PageEngine(conn.session(String(r.sessionId)), { tabLabel: tab });
      a = { sessionId: String(r.sessionId), engine };
      this.attached.set(targetId, a);
    }
    await a.engine.init();
    this.lastTab = tab;
    return a.engine;
  }
}
