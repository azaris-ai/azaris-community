// "Your Chrome" for the agents this Mac hosts: a Chrome DevTools endpoint
// whose pages are the owner's everyday Chrome tabs in the "Azaris" tab group,
// driven through the Azaris extension's chrome.debugger (rawCdp.ts there).
// The agent's own browser tools (Hermes's agent-browser) and the live view
// speak ordinary CDP to it, exactly as they do to Agent Chrome.
//
// chrome.debugger is per tab, so the browser level is played here: target
// discovery, attach/detach (flattened sessions), new and closed tabs and
// Browser.getVersion, the calls agent-browser and the live view make (their
// traffic was recorded against real Chrome). Everything said on a session
// goes to that tab as it is, child sessions (frames, workers) included.
//
// Every agent drives this one Chrome, so each reaches it under its own key
// (/k/<key>/…, the relay's /agent/<key>/): a tab an agent opens is that
// agent's, and the others don't see it. Tabs nobody here opened (the
// owner's own in the group, popups, tabs from before Azaris restarted) stay
// visible to all, as before keys; a popup goes with its opener's agent when
// the extension says which tab opened it.
//
// Only this app itself connects here (the relay, the live view): the path
// starts with a secret made each launch, and web pages are refused. In every
// tab it drives, Azaris's own pages don't load (FENCE): signed in there as
// the owner, an agent could answer its own approvals. FENCE stops only what
// starts after it's on, so an agent gets a tab once nothing older is still
// loading in it (settle).
//
// Tabs agents leave open are closed, and how many they may have is limited
// (agentTabs.ts).

import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { AZARIS_PAGE_MESSAGE, azarisUrlPatterns, isAzarisUrl } from "../shared/browser";
import { sameKey } from "../hosting/macShell";
import { AgentTabs, isUse, ownerActs } from "./agentTabs";
import { fromProgram } from "./cdpGuard";
import type { RawEvent } from "./nativeHost";

/** NativeHostServer's raw side (tests: a real Chrome standing in). */
export interface RawBackend {
  connected(): boolean;
  rawRequest(op: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  onRaw(cb: (e: RawEvent) => void): () => void;
}

interface RawTarget {
  targetId: string;
  tabId: number;
  url: string;
  title: string;
  /** The tab that opened this one. */
  openerTabId?: number;
  /** Something is loading in it. */
  loading?: boolean;
}

/** True for an endpoint of Your Chrome (this server's), not a Chrome of the app's own. */
export function isYourChrome(ws: string): boolean {
  try {
    return new URL(ws).pathname.endsWith(BROWSER_PATH);
  } catch {
    return false;
  }
}

/**
 * What a Chrome endpoint puts before /devtools/: "" for a real Chrome, Your
 * Chrome's /s/<secret>/k/<key> for one agent's view of it. Its other paths
 * (/json/…) take the same prefix.
 */
export function pathPrefix(ws: string): string {
  const p = new URL(ws).pathname;
  const i = p.indexOf("/devtools/");
  return i > 0 ? p.slice(0, i) : "";
}

/** An agent's key in a path (hostChrome's AGENT_PATH, agentChromes' validChromeKey). */
const KEY_PATH = /^\/k\/([A-Za-z0-9_-]{16,64})(\/.*)?$/;

const BROWSER_PATH = "/devtools/browser/azaris";
/** On an endpoint's address: the client is an agent (the relay's), not the owner's live view. */
export const FOR_AGENT = "?agent";
/** How long an agent waits for a tab that was loading before it was fenced. */
const SETTLE_MS = 10_000;
/** What lets a paused request go on: each works once per pause. */
const FETCH_ANSWERS = new Set(["Fetch.continueRequest", "Fetch.fulfillRequest", "Fetch.failRequest", "Fetch.continueWithAuth", "Fetch.continueResponse"]);
/** Fetch patterns for Azaris's own addresses. */
const FENCE = () => azarisUrlPatterns().map((urlPattern) => ({ urlPattern }));
const NO_METHOD = -32601;
const FAILED = -32000;

type Msg = { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string };

class CdpError extends Error {
  constructor(
    message: string,
    readonly code = FAILED,
  ) {
    super(message);
  }
}

export class ExtensionCdpServer {
  private server: http.Server | null = null;
  private wss = new WebSocketServer({ noServer: true, maxPayload: 64 << 20 });
  private clients = new Set<Client>();
  /** Which clients hold each tab attached: the extension detaches once none do. */
  readonly holders = new Map<number, Set<Client>>();
  /** Which agent's key opened each tab (absent: nobody here, so everyone's). */
  private owners = new Map<number, string>();
  /**
   * When each tab was opened or brought forward (a counter; 0: before this
   * server first listed them). /json/list goes newest first, as real
   * Chrome's does: the live view takes its first tab for the agent's.
   */
  private used = new Map<number, number>();
  private useSeq = 0;
  private listed = false;
  private seq = 0;
  private off: (() => void) | null = null;
  private readonly prefix = `/s/${randomBytes(32).toString("base64url")}`;
  /** The Fetch.enable a client asked for, by tab and child session: one a tab has at most, and FENCE goes with it. */
  private readonly fetching = new Map<string, Record<string, unknown>>();
  /** Paused requests the clients heard of. Chrome numbers them in order: one FENCE stopped is easy to guess. */
  private readonly paused = new Set<string>();
  /** Fenced tabs with nothing left loading from before. */
  private readonly settled = new Set<number>();

  /** The tabs agents opened. */
  readonly agentTabs: AgentTabs;
  private looking: NodeJS.Timeout | null = null;

  constructor(
    readonly backend: RawBackend,
    log: (msg: string) => void,
    /** Where the list of agents' tabs is kept (tests: nowhere). */
    tabsFile?: string,
  ) {
    this.agentTabs = new AgentTabs({
      list: () => this.targets(),
      close: (tabId) => this.backend.rawRequest("close", { tabId }),
      viewed: (tabId) => [...(this.holders.get(tabId) ?? [])].some((c) => !c.agent),
      log,
      file: tabsFile,
    });
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.off = this.backend.onRaw((e) => {
      if (this.fenced(e)) return;
      if (e.type === "raw_gone") this.agentTabs.gone();
      // A popup is known by its opener having just been used: look now.
      if (e.type === "raw_tabs")
        this.looking ??= setTimeout(() => {
          this.looking = null;
          void this.targets().catch(() => {});
        }, 500);
      for (const c of [...this.clients]) c.onRaw(e);
    });
    const server = http.createServer((req, res) => void this.http(req, res));
    server.on("upgrade", (req, socket, head) => {
      const at = this.route(req);
      if (!at?.path.startsWith("/devtools/browser/") || !this.backend.connected()) {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const c = new Client(++this.seq, ws, this, at.key, (req.url ?? "").endsWith(FOR_AGENT));
        this.clients.add(c);
        ws.on("close", () => {
          this.clients.delete(c);
          void c.release();
        });
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    this.server = server;
    this.agentTabs.start();
  }

  /** The browser-level socket, for the live view and the agents' relay: one agent's view of it with a key. */
  endpoint(key?: string | null): string {
    const a = this.server?.address() as AddressInfo | null;
    if (!a) throw new Error("Your Chrome's endpoint isn't open.");
    return `ws://127.0.0.1:${a.port}${this.prefix}${key ? `/k/${key}` : ""}${BROWSER_PATH}`;
  }

  /** A request's agent key and path behind the secret; null when it isn't this app's own. */
  private route(req: http.IncomingMessage): { key: string | null; path: string } | null {
    const url = (req.url ?? "/").split("?")[0]!;
    if (!fromProgram(req.headers) || !sameKey(url.slice(0, this.prefix.length), this.prefix)) return null;
    return splitKey(url.slice(this.prefix.length) || "/");
  }

  async stop(): Promise<void> {
    this.off?.();
    if (this.looking) clearTimeout(this.looking);
    this.looking = null;
    await this.agentTabs.stop();
    for (const c of this.clients) c.ws.close();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
  }

  /** The Azaris group's tabs that key may see (all of them with no key). */
  async targets(key: string | null = null): Promise<RawTarget[]> {
    const r = (await this.backend.rawRequest("targets")) as { targets?: RawTarget[] };
    const all = r.targets ?? [];
    const open = new Set(all.map((t) => t.tabId));
    for (const id of [...this.owners.keys()]) if (!open.has(id)) this.owners.delete(id);
    for (const id of [...this.used.keys()]) if (!open.has(id)) this.used.delete(id);
    // A tab that turned up since the last look was just opened (a popup, the owner's).
    for (const t of all) if (!this.used.has(t.tabId)) this.used.set(t.tabId, this.listed ? ++this.useSeq : 0);
    this.listed = true;
    this.agentTabs.seen(all);
    for (const t of all) {
      const parent = t.openerTabId === undefined ? undefined : this.owners.get(t.openerTabId);
      if (parent && !this.owners.has(t.tabId)) this.owners.set(t.tabId, parent);
    }
    if (key === null) return all;
    return all.filter((t) => {
      const owner = this.owners.get(t.tabId);
      return owner === undefined || owner === key;
    });
  }

  /** tabId was just opened or brought forward. */
  use(tabId: number): void {
    this.used.set(tabId, ++this.useSeq);
  }

  /** A tab key opened is key's alone. */
  own(tabId: number, key: string | null): void {
    if (key) this.owners.set(tabId, key);
  }

  /** Attaches tabId for c (the extension once, however many clients). */
  async hold(c: Client, tabId: number): Promise<void> {
    if (!this.holders.get(tabId)?.size) {
      await this.backend.rawRequest("attach", { tabId });
      try {
        await this.fence(tabId);
      } catch (err) {
        await this.backend.rawRequest("detach", { tabId }).catch(() => {});
        throw err;
      }
    }
    // Another client may have attached it meanwhile.
    const set = this.holders.get(tabId) ?? new Set();
    this.holders.set(tabId, set.add(c));
    if (!c.agent) return;
    try {
      await this.settle(tabId);
    } catch (err) {
      await this.letGo(c, tabId);
      throw err;
    }
  }

  /**
   * Waits out what was already loading when the tab was fenced: Chrome lets
   * that carry on past FENCE, a redirect to Azaris included, and an agent's
   * script would be there to meet it.
   */
  private async settle(tabId: number): Promise<void> {
    if (this.settled.has(tabId)) return;
    const late = Date.now() + SETTLE_MS;
    for (;;) {
      const { targets } = (await this.backend.rawRequest("targets")) as { targets?: RawTarget[] };
      const t = targets?.find((x) => x.tabId === tabId);
      if (!t || isAzarisUrl(t.url)) throw new CdpError(AZARIS_PAGE_MESSAGE);
      if (!t.loading) break;
      if (Date.now() >= late) {
        await this.backend.rawRequest("send", { tabId, method: "Page.stopLoading", params: {} });
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    this.settled.add(tabId);
  }

  async letGo(c: Client, tabId: number): Promise<void> {
    const set = this.holders.get(tabId);
    if (!set?.delete(c)) return;
    if (!c.agent) this.agentTabs.use(tabId); // the owner was just looking at it
    if (set.size > 0) return;
    this.holders.delete(tabId);
    this.unfence(tabId);
    await this.backend.rawRequest("detach", { tabId }).catch(() => {});
  }

  /** One command to a tab. Fetch.enable and .disable keep FENCE on: Chrome has one set of patterns per session. */
  async command(tabId: number, child: string | undefined, method: string, params: Record<string, unknown>): Promise<unknown> {
    const at = `${tabId} ${child ?? ""}`;
    let send = { method, params };
    if (typeof params.requestId === "string" && method.startsWith("Fetch.")) {
      const request = `${at} ${params.requestId}`;
      if (!this.paused.has(request)) throw new CdpError("Invalid InterceptionId.");
      if (FETCH_ANSWERS.has(method)) this.paused.delete(request);
    }
    if (method === "Fetch.enable") {
      const patterns = Array.isArray(params.patterns) ? (params.patterns as unknown[]) : [{ urlPattern: "*" }];
      this.fetching.set(at, params);
      send = { method, params: { ...params, patterns: [...patterns, ...FENCE()] } };
    } else if (method === "Fetch.disable") {
      this.fetching.delete(at);
      send = { method: "Fetch.enable", params: { patterns: FENCE() } };
    }
    return this.backend.rawRequest("send", { tabId, ...(child ? { sessionId: child } : {}), ...send }, 120_000);
  }

  /** Keeps Azaris's pages from loading in a tab, or a frame of it with its own session. */
  private async fence(tabId: number, child?: string): Promise<void> {
    if (this.fetching.has(`${tabId} ${child ?? ""}`)) return;
    await this.backend.rawRequest("send", { tabId, ...(child ? { sessionId: child } : {}), method: "Fetch.enable", params: { patterns: FENCE() } });
  }

  private unfence(tabId: number): void {
    this.settled.delete(tabId);
    for (const at of [...this.fetching.keys(), ...this.paused]) {
      if (!at.startsWith(`${tabId} `)) continue;
      this.fetching.delete(at);
      this.paused.delete(at);
    }
  }

  /** Handles what FENCE stopped; true when the clients shouldn't hear of it. */
  private fenced(e: RawEvent): boolean {
    if (e.type === "raw_detached") {
      this.unfence(e.tabId);
      this.holders.delete(e.tabId);
    }
    if (e.type !== "raw_event") return false;
    const params = (e.params ?? {}) as { requestId?: string; request?: { url?: string }; sessionId?: string; targetInfo?: { type?: string }; frame?: { parentId?: string; url?: string } };
    const on = { tabId: e.tabId, ...(e.sessionId ? { sessionId: e.sessionId } : {}) };
    const say = (method: string, p: Record<string, unknown>) => void this.backend.rawRequest("send", { ...on, method, params: p }).catch(() => {});
    if (e.method === "Target.attachedToTarget" && params.sessionId && params.targetInfo?.type === "iframe") void this.fence(e.tabId, params.sessionId).catch(() => {});
    // One that came without a request (the back/forward cache): it doesn't stay.
    if (e.method === "Page.frameNavigated" && !e.sessionId && !params.frame?.parentId && isAzarisUrl(params.frame?.url ?? "")) say("Page.navigate", { url: "about:blank" });
    const at = `${e.tabId} ${e.sessionId ?? ""}`;
    if (e.method === "Fetch.authRequired") this.paused.add(`${at} ${params.requestId}`);
    if (e.method !== "Fetch.requestPaused") return false;
    if (isAzarisUrl(params.request?.url ?? "")) {
      this.paused.delete(`${at} ${params.requestId}`);
      say("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" });
      return true;
    }
    if (this.fetching.has(at)) {
      this.paused.add(`${at} ${params.requestId}`);
      return false;
    }
    // An address a pattern caught by chance, and no client is there to let it on.
    say("Fetch.continueRequest", { requestId: params.requestId });
    return true;
  }

  private async http(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const at = this.route(req);
    if (!at) return void res.writeHead(404).end();
    const { key, path } = at;
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (!this.backend.connected()) {
      json(503, { error: "Your Chrome isn't connected to Azaris: install the Azaris for Chrome extension, or turn it on." });
      return;
    }
    const host = req.headers.host ?? "127.0.0.1";
    if (path === "/json/version") {
      json(200, { Browser: "Chrome (yours, through Azaris)", "Protocol-Version": "1.3", "User-Agent": "", webSocketDebuggerUrl: `ws://${host}${this.prefix}${key ? `/k/${key}` : ""}${BROWSER_PATH}` });
      return;
    }
    if (path === "/json" || path === "/json/list") {
      try {
        const used = (t: RawTarget) => this.used.get(t.tabId) ?? 0;
        const recent = (await this.targets(key)).sort((a, b) => used(b) - used(a));
        json(200, recent.map((t) => ({ id: t.targetId, type: "page", title: t.title, url: t.url, description: "" })));
      } catch (err) {
        json(502, { error: (err as Error).message });
      }
      return;
    }
    json(404, { error: "not found" });
  }
}

/** A path's agent key (/k/<key>/…) and the path behind it. */
function splitKey(raw: string): { key: string | null; path: string } {
  const m = KEY_PATH.exec(raw);
  return m ? { key: m[1]!, path: m[2] || "/" } : { key: null, path: raw };
}

/** One CDP client (an agent's agent-browser, or a live view of one agent's or every tab). */
class Client {
  /** Our session ids → the tab (and Chrome's own child session, for frames and workers). */
  private sessions = new Map<string, { tabId: number; child?: string }>();
  private tabSession = new Map<number, string>();
  /** Tabs it opened and hasn't attached: held so that they stay fenced. */
  private opened = new Set<number>();
  private discovering = false;
  private known = new Map<string, RawTarget>();
  private rediscovering: NodeJS.Timeout | null = null;

  constructor(
    readonly id: number,
    readonly ws: WebSocket,
    private readonly srv: ExtensionCdpServer,
    private readonly key: string | null = null,
    /** An agent's, not a live view. */
    readonly agent = false,
  ) {
    ws.on("message", (raw) => void this.onMessage(String(raw)));
  }

  private send(msg: object): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private info(t: RawTarget): Record<string, unknown> {
    return { targetId: t.targetId, type: "page", title: t.title, url: t.url, attached: this.tabSession.has(t.tabId), canAccessOpener: false, browserContextId: "azaris" };
  }

  private async onMessage(raw: string): Promise<void> {
    let m: Msg;
    try {
      m = JSON.parse(raw) as Msg;
    } catch {
      return;
    }
    if (typeof m.id !== "number" || typeof m.method !== "string") return;
    try {
      const result = m.sessionId ? await this.onSession(m.sessionId, m.method, m.params) : await this.onBrowser(m.method, m.params ?? {});
      this.send({ id: m.id, result: result ?? {}, ...(m.sessionId ? { sessionId: m.sessionId } : {}) });
    } catch (err) {
      const e = err instanceof CdpError ? err : new CdpError((err as Error).message);
      this.send({ id: m.id, error: { code: e.code, message: e.message }, ...(m.sessionId ? { sessionId: m.sessionId } : {}) });
    }
  }

  private async onSession(sessionId: string, method: string, params?: Record<string, unknown>): Promise<unknown> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new CdpError(`No session with given id: ${sessionId}`);
    if (this.agent ? isUse(method) : ownerActs(method, params ?? {})) this.srv.agentTabs[this.agent ? "use" : "keep"](s.tabId);
    return this.srv.command(s.tabId, s.child, method, params ?? {});
  }

  private async target(targetId: unknown): Promise<RawTarget> {
    const t = (await this.srv.targets(this.key)).find((x) => x.targetId === targetId);
    if (!t) throw new CdpError(`No target with given id found`);
    return t;
  }

  private async onBrowser(method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "Browser.getVersion":
        return { protocolVersion: "1.3", product: "Chrome/Azaris", revision: "", userAgent: "", jsVersion: "" };
      case "Browser.close": // never the owner's Chrome
      case "Browser.setDownloadBehavior":
      case "Browser.grantPermissions":
      case "Browser.resetPermissions":
      case "Target.setAutoAttach":
        return {};
      case "Browser.getWindowForTarget":
        return { windowId: 1, bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: "normal" } };
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      case "Target.setDiscoverTargets": {
        this.discovering = p.discover === true;
        if (this.discovering) await this.rediscover();
        return {};
      }
      case "Target.getTargets":
        return { targetInfos: (await this.srv.targets(this.key)).map((t) => this.info(t)) };
      case "Target.getTargetInfo":
        if (typeof p.targetId !== "string") return { targetInfo: { targetId: "azaris-browser", type: "browser", title: "", url: "", attached: true } };
        return { targetInfo: this.info(await this.target(p.targetId)) };
      case "Target.attachToTarget": {
        const t = await this.target(p.targetId);
        const existing = this.tabSession.get(t.tabId);
        if (existing) return { sessionId: existing };
        await this.srv.hold(this, t.tabId);
        if (this.ws.readyState !== WebSocket.OPEN) return this.srv.letGo(this, t.tabId);
        const sessionId = `AZ${this.id}.${t.tabId}`;
        this.sessions.set(sessionId, { tabId: t.tabId });
        this.tabSession.set(t.tabId, sessionId);
        this.send({ method: "Target.attachedToTarget", params: { sessionId, targetInfo: this.info(t), waitingForDebugger: false } });
        return { sessionId };
      }
      case "Target.detachFromTarget": {
        const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
        const s = this.sessions.get(sessionId);
        if (!s || s.child) return {};
        await this.drop(s.tabId);
        return {};
      }
      case "Target.createTarget": {
        const url = typeof p.url === "string" && p.url ? p.url : "about:blank";
        // An agent's opens blank and is fenced before it goes anywhere, so there's nothing to wait out.
        const first = this.agent ? "about:blank" : url;
        const create = () => this.srv.backend.rawRequest("create", { url: first }) as Promise<RawTarget>;
        const t = await (this.agent ? this.srv.agentTabs.open(this.key ?? "", create) : create());
        this.srv.own(t.tabId, this.key);
        if (url !== first) {
          await this.srv.hold(this, t.tabId);
          this.opened.add(t.tabId);
          void this.srv.command(t.tabId, undefined, "Page.navigate", { url }).catch(() => {});
        }
        this.srv.use(t.tabId);
        if (this.discovering && !this.known.has(t.targetId)) {
          this.known.set(t.targetId, t);
          this.send({ method: "Target.targetCreated", params: { targetInfo: this.info(t) } });
        }
        return { targetId: t.targetId };
      }
      case "Target.closeTarget":
        await this.srv.backend.rawRequest("close", { tabId: (await this.target(p.targetId)).tabId });
        return { success: true };
      case "Azaris.reloadTab": {
        // The live view's Reload tab: chrome.tabs.reload needs nothing from
        // the page, so it works on a hung one too (an older extension
        // says it doesn't know the op, and the view falls back).
        const { tabId } = await this.target(p.targetId);
        await this.srv.backend.rawRequest("reload", { tabId }, 10_000);
        return {};
      }
      case "Target.activateTarget": {
        const { tabId } = await this.target(p.targetId);
        await this.srv.backend.rawRequest("activate", { tabId });
        this.srv.use(tabId);
        if (this.agent) this.srv.agentTabs.use(tabId);
        return {};
      }
      default:
        throw new CdpError(`'${method}' isn't available through your everyday Chrome`, NO_METHOD);
    }
  }

  /** Re-reads the Azaris tabs and says what came and went. */
  private async rediscover(): Promise<void> {
    let now: RawTarget[];
    try {
      now = await this.srv.targets(this.key);
    } catch {
      return;
    }
    const seen = new Set<string>();
    for (const t of now) {
      seen.add(t.targetId);
      const before = this.known.get(t.targetId);
      if (!before) this.send({ method: "Target.targetCreated", params: { targetInfo: this.info(t) } });
      else if (before.url !== t.url || before.title !== t.title) this.send({ method: "Target.targetInfoChanged", params: { targetInfo: this.info(t) } });
      this.known.set(t.targetId, t);
    }
    for (const [id] of this.known) {
      if (seen.has(id)) continue;
      this.known.delete(id);
      this.send({ method: "Target.targetDestroyed", params: { targetId: id } });
    }
  }

  private async drop(tabId: number, closed = false): Promise<void> {
    const sessionId = this.tabSession.get(tabId);
    if (!sessionId) return;
    this.tabSession.delete(tabId);
    for (const [sid, s] of [...this.sessions]) if (s.tabId === tabId) this.sessions.delete(sid);
    const targetId = [...this.known.values()].find((t) => t.tabId === tabId)?.targetId;
    this.send({ method: "Target.detachedFromTarget", params: { sessionId, ...(targetId ? { targetId } : {}) } });
    if (!closed) await this.srv.letGo(this, tabId);
  }

  onRaw(e: RawEvent): void {
    switch (e.type) {
      case "raw_event": {
        const top = this.tabSession.get(e.tabId);
        if (!top) return;
        const params = (e.params ?? {}) as Record<string, unknown>;
        // A frame or worker the page auto-attached: commands on it go to that tab.
        if (e.method === "Target.attachedToTarget" && typeof params.sessionId === "string") this.sessions.set(params.sessionId, { tabId: e.tabId, child: params.sessionId });
        if (e.method === "Target.detachedFromTarget" && typeof params.sessionId === "string") this.sessions.delete(params.sessionId);
        this.send({ method: e.method, params, sessionId: e.sessionId ?? top });
        return;
      }
      case "raw_detached":
        this.opened.delete(e.tabId);
        if (this.tabSession.has(e.tabId)) {
          this.srv.holders.get(e.tabId)?.delete(this);
          void this.drop(e.tabId, true);
        }
        if (this.discovering) void this.rediscover();
        return;
      case "raw_tabs":
        if (this.discovering && !this.rediscovering)
          this.rediscovering = setTimeout(() => {
            this.rediscovering = null;
            void this.rediscover();
          }, 300);
        return;
      case "raw_gone":
        this.ws.close();
        return;
    }
  }

  /** The client went away: let go of its tabs (the bar goes once nobody holds them). */
  async release(): Promise<void> {
    if (this.rediscovering) clearTimeout(this.rediscovering);
    for (const tabId of new Set([...this.tabSession.keys(), ...this.opened])) await this.srv.letGo(this, tabId);
    this.tabSession.clear();
    this.sessions.clear();
  }
}
