// The tabs agents open in the owner's Chrome ("Your Chrome"), and closing the
// ones they leave behind. An agent's browser tool opens a tab for each session
// and only hangs up at the end of it, so tabs pile up until the Mac runs out of
// memory.
//
// An agent's tab closes once the agent hasn't used it for IDLE_CLOSE_MS, all
// but the one it used last (what the live view shows, and where a sign-in
// waits for the owner). Agents can only have so many open: a new one takes the
// place of the one used longest ago, and when all are in use the agent is told
// to close some.
//
// Only tabs known to be an agent's are ever closed: ones it opened through
// here, and popups that came up while it was using the tab that opened them.
// The owner's own never are, nor one the owner acted on in the live view (it's
// theirs from then on), nor one a live view is showing.
//
// The list is kept on disk by Chrome's own target ids, so tabs from before
// Azaris restarted are still known. Chrome gives them new ids when it
// restarts: tabs it restores then count as the owner's.

import { createHash } from "node:crypto";
import { promises as fsp, readFileSync } from "node:fs";

export const IDLE_CLOSE_MS = 30 * 60_000;
export const MAX_PER_AGENT = 8;
export const MAX_PER_MAC = 20;
/** To make room, an agent's own tab goes once unused this long; another agent's takes longer. */
const OWN_QUIET_MS = 60_000;
const OTHER_QUIET_MS = 5 * 60_000;
/** A popup is the agent's when it used the opener this recently. */
const POPUP_MS = 5000;
const SWEEP_MS = 60_000;

export interface SeenTab {
  targetId: string;
  tabId: number;
  openerTabId?: number;
}

interface Tab {
  targetId: string;
  /** null: from before Chrome (re)connected, until it's listed again. */
  tabId: number | null;
  /** The agent, by a hash of its key: the key is a secret. */
  agent: string;
  used: number;
}

export interface AgentTabsOptions {
  /** Lists the Azaris group's tabs, and passes them to seen(). */
  list(): Promise<unknown>;
  close(tabId: number): Promise<unknown>;
  /** A live view is showing the tab. */
  viewed(tabId: number): boolean;
  log(msg: string): void;
  /** Where the list is kept; absent: in memory only. */
  file?: string;
  now?: () => number;
}

/** Commands a browser tool sends every tab it attaches to, or that answer the page: no sign the agent is using it. */
const NOT_USE = /^(Fetch\.|Target\.|Emulation\.|.*\.(enable|disable)$|Page\.(getFrameTree|addScriptToEvaluateOnNewDocument|setLifecycleEventsEnabled)$|Runtime\.(runIfWaitingForDebugger|addBinding)$)/;

export function isUse(method: string): boolean {
  return !NOT_USE.test(method);
}

/** What the owner does to a page in the live view, watching and pointer moves aside. */
export function ownerActs(method: string, params: Record<string, unknown>): boolean {
  if (method === "Input.dispatchMouseEvent") return params.type === "mousePressed";
  return method.startsWith("Input.") || method === "Page.navigate" || method === "Page.navigateToHistoryEntry";
}

export class AgentTabs {
  private tabs = new Set<Tab>();
  /** Tabs listed before, whoever's: a popup is looked at once. Null until the first list. */
  private known: Set<number> | null = null;
  /** Tabs being opened, one entry each. */
  private opening: string[] = [];
  private lock: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private saved = "[]";
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly o: AgentTabsOptions) {
    if (o.file) this.load(o.file);
  }

  start(): void {
    this.timer ??= setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.save();
    await this.saving;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private at(tabId: number): Tab | undefined {
    return [...this.tabs].find((t) => t.tabId === tabId);
  }

  /** Opens a tab for the agent with this key, once there's room for it. Throws what to tell the agent when there's none. */
  async open<T extends SeenTab>(key: string, create: () => Promise<T>): Promise<T> {
    const agent = agentOf(key);
    await this.locked(() => this.makeRoom(agent));
    try {
      const t = await create();
      const had = this.at(t.tabId);
      if (had) this.tabs.delete(had);
      this.tabs.add({ targetId: t.targetId, tabId: t.tabId, agent, used: this.now() });
      this.known?.add(t.tabId);
      this.save();
      return t;
    } finally {
      this.opening.splice(this.opening.indexOf(agent), 1);
    }
  }

  /** The agent, or a live view, used it just now. */
  use(tabId: number): void {
    const t = this.at(tabId);
    if (t) t.used = this.now();
  }

  /** The owner acted on it: it's theirs now. */
  keep(tabId: number): void {
    const t = this.at(tabId);
    if (!t) return;
    this.tabs.delete(t);
    this.save();
  }

  /** Every tab in the group now. */
  seen(all: SeenTab[]): void {
    const byTab = new Map(all.map((t) => [t.tabId, t]));
    const byTarget = new Map(all.map((t) => [t.targetId, t]));
    for (const t of [...this.tabs]) {
      const now = t.tabId === null ? byTarget.get(t.targetId) : byTab.get(t.tabId);
      if (!now) this.tabs.delete(t);
      else [t.tabId, t.targetId] = [now.tabId, now.targetId];
    }
    for (const t of all) {
      if (!this.known || this.known.has(t.tabId) || t.openerTabId === undefined || this.at(t.tabId)) continue;
      const opener = this.at(t.openerTabId);
      if (opener && this.now() - opener.used <= POPUP_MS) this.tabs.add({ targetId: t.targetId, tabId: t.tabId, agent: opener.agent, used: this.now() });
    }
    this.known = new Set(byTab.keys());
    this.save();
  }

  /** Chrome disconnected: tab ids may mean other tabs when it's back. */
  gone(): void {
    this.known = null;
    for (const t of this.tabs) t.tabId = null;
  }

  /** Closes the tabs agents left, and the ones past the limits (popups come up without asking). */
  sweep(): Promise<void> {
    return this.locked(async () => {
      if (this.tabs.size === 0 || !(await this.look())) return;
      const newest = this.newest();
      let closed = 0;
      for (const t of this.oldestFirst()) if (!newest.has(t) && this.free(t, IDLE_CLOSE_MS) && (await this.shut(t))) closed++;
      for (const agent of new Set([...this.tabs].map((t) => t.agent))) while (this.count(agent) > MAX_PER_AGENT && (await this.closeOne(agent, agent))) closed++;
      while (this.count() > MAX_PER_MAC && (await this.closeOne(null))) closed++;
      if (closed > 0) this.o.log(`closed ${closed} tab(s) agents had left open in your Chrome; ${this.tabs.size} still open`);
      this.save();
    });
  }

  /** Room for one more of the agent's, counted from here on in opening. */
  private async makeRoom(agent: string): Promise<void> {
    if (await this.look()) {
      while (this.count(agent) >= MAX_PER_AGENT) {
        if (!(await this.closeOne(agent, agent))) throw new Error(`You already have ${MAX_PER_AGENT} tabs open in this Chrome, the most an agent may have. Close the ones you're done with (Target.closeTarget), or go to the new page in a tab you have.`);
      }
      // An agent with none always gets one.
      while (this.count() >= MAX_PER_MAC) {
        if (await this.closeOne(null, agent)) continue;
        if (this.count(agent) === 0) break;
        throw new Error(`Agents already have ${MAX_PER_MAC} tabs open in this Mac's Chrome, the most it may have. Close the ones you're done with (Target.closeTarget), or go to the new page in a tab you have.`);
      }
    }
    this.opening.push(agent);
  }

  private count(agent?: string): number {
    const mine = (a: string) => agent === undefined || a === agent;
    return [...this.tabs].filter((t) => mine(t.agent)).length + this.opening.filter(mine).length;
  }

  /** Closes the tab used longest ago, of one agent's or (null) of all; false when none can go. */
  private async closeOne(of: string | null, asking?: string): Promise<boolean> {
    const newest = this.newest();
    for (const t of this.oldestFirst()) {
      if ((of !== null && t.agent !== of) || newest.has(t)) continue;
      if (this.free(t, t.agent === asking ? OWN_QUIET_MS : OTHER_QUIET_MS) && (await this.shut(t))) return true;
    }
    return false;
  }

  private free(t: Tab, quiet: number): boolean {
    return t.tabId !== null && this.now() - t.used >= quiet && !this.o.viewed(t.tabId);
  }

  private oldestFirst(): Tab[] {
    return [...this.tabs].sort((a, b) => a.used - b.used);
  }

  /** Each agent's tab it used last. */
  private newest(): Set<Tab> {
    return new Set(new Map(this.oldestFirst().map((t) => [t.agent, t])).values());
  }

  private async shut(t: Tab): Promise<boolean> {
    try {
      await this.o.close(t.tabId!);
    } catch (err) {
      this.o.log(`couldn't close an agent's tab: ${(err as Error).message}`);
      return false;
    }
    this.tabs.delete(t);
    return true;
  }

  private async look(): Promise<boolean> {
    try {
      await this.o.list();
      return true;
    } catch {
      return false; // Chrome isn't there, or doesn't answer
    }
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.lock.then(fn);
    this.lock = r.catch(() => {});
    return r;
  }

  private load(file: string): void {
    let v: unknown;
    try {
      v = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return; // none yet, or unreadable: those tabs count as the owner's
    }
    if (!Array.isArray(v)) return;
    for (const t of v as Partial<Tab>[]) {
      if (typeof t?.targetId === "string" && typeof t.agent === "string" && typeof t.used === "number") this.tabs.add({ targetId: t.targetId, agent: t.agent, used: Math.min(t.used, this.now()), tabId: null });
    }
  }

  private save(): void {
    const file = this.o.file;
    if (!file) return;
    const text = JSON.stringify([...this.tabs].map(({ targetId, agent, used }) => ({ targetId, agent, used })));
    if (text === this.saved) return;
    this.saved = text;
    this.saving = this.saving
      .then(async () => {
        await fsp.writeFile(`${file}.tmp`, text, { mode: 0o600 });
        await fsp.rename(`${file}.tmp`, file);
      })
      .catch((err: Error) => this.o.log(`couldn't save the list of agents' tabs: ${err.message}`));
  }
}

function agentOf(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 24);
}
