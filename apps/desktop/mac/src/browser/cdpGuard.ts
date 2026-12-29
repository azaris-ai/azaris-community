// Between an agent this Mac hosts and the Chrome it drives (hostChrome.ts's
// relay). Raw CDP is the whole browser: every tab, every site's cookies, any
// file Chrome can read. So the agent's connection ends here, and only what
// shared/browser/rawPolicy.ts lets through reaches Chrome.
//
// Pages an agent may not have (Azaris's own, this Mac's localhost, Chrome's
// settings) don't exist for it: not listed, not attached to, and a tab that
// moves to one is taken away. Chrome says a page has moved before it answers
// anything asked of that page, so the agent hears nothing of it here. A script
// already on its way can still run there first: what keeps Azaris's pages from
// loading at all is noAzaris() (profileCopy.ts) and FENCE (extensionCdp.ts).

import type http from "node:http";
import WebSocket, { type RawData } from "ws";
import { checkRawCommand, ownCookie, pageRefusal, type RawPolicyOptions } from "../shared/browser";

/** Where a hosted agent's VM finds this Mac (Lima's address for its host), and this Mac itself. */
const RELAY_HOSTS = /^(127\.0\.0\.1|localhost|\[::1\]|192\.168\.5\.2)(:\d+)?$/i;

/**
 * A program's own request, not a web page's: pages always send an Origin on a
 * websocket, and a name of theirs pointed at this Mac still says so in Host.
 * A picture or frame of theirs has no Origin, but browsers mark it.
 */
export function fromProgram(headers: http.IncomingHttpHeaders): boolean {
  return headers.origin === undefined && headers["sec-fetch-site"] === undefined && RELAY_HOSTS.test(headers.host ?? "");
}

/** Ids of the guard's own questions to Chrome; an agent's stay below. */
const OWN_IDS = 1_500_000_000;
const ASK_MS = 5000;
/** Chrome's events wait while this much is still on its way to the agent. */
const MAX_UNSENT = 32 << 20;
const FAILED = -32000;
const NO_SESSION = -32001;

export interface GuardOptions extends RawPolicyOptions {
  /**
   * The tabs agents without a key opened, and all they get to see (a shared
   * set: they can't be told apart). Absent for an agent in a Chrome of its own.
   */
  owned?: Set<string>;
  /** The agent sent a command (a keepalive ping isn't one). */
  onCommand?(): void;
}

type Params = Record<string, unknown>;
type Msg = { id?: number; method?: string; params?: Params; result?: Params; error?: { message?: string }; sessionId?: string };
interface TargetInfo {
  targetId: string;
  type?: string;
  url: string;
  openerId?: string;
}
interface Session {
  targetId: string;
  parent?: string;
}
interface Pending {
  method: string;
  sessionId?: string;
  /** The guard's own question. */
  answer?(m: Msg | null): void;
}

/** Joins an agent's connection to Chrome's, both open. Either closing closes the other. */
export function guardCdp(client: WebSocket, chrome: WebSocket, o: GuardOptions): void {
  const sessions = new Map<string, Session>();
  /** Sessions taken away, and what to say about it. */
  const cut = new Map<string, string>();
  const pending = new Map<number, Pending>();
  /** Targets the agent was told of. */
  const shown = new Set<string>();
  let ownId = OWN_IDS;
  /** Tabs being opened: whose a new one is isn't known until Chrome answers, so what it says meanwhile waits. */
  let creating = 0;
  const waiting: string[] = [];

  const end = () => {
    client.terminate();
    chrome.terminate();
    for (const p of pending.values()) p.answer?.(null);
    pending.clear();
  };
  for (const ws of [client, chrome]) {
    ws.on("close", end);
    ws.on("error", end);
  }
  if (chrome.readyState !== WebSocket.OPEN) return end();

  const toAgent = (m: object | string) => {
    if (client.readyState !== WebSocket.OPEN) return;
    client.send(typeof m === "string" ? m : JSON.stringify(m), () => chrome.isPaused && client.bufferedAmount < MAX_UNSENT && chrome.resume());
    if (client.bufferedAmount > MAX_UNSENT) chrome.pause();
  };
  const toChrome = (m: Msg) => {
    if (chrome.readyState === WebSocket.OPEN) chrome.send(JSON.stringify(m));
  };
  const refuse = (id: number, sessionId: string | undefined, message: string, code = FAILED) => toAgent({ id, error: { code, message }, ...(sessionId ? { sessionId } : {}) });

  /** The guard's own question to Chrome: its result, or null (an error, no answer). */
  const ask = (method: string, params: Params, sessionId?: string): Promise<Params | null> =>
    new Promise((resolve) => {
      const id = ownId++;
      const timer = setTimeout(() => (pending.delete(id), resolve(null)), ASK_MS);
      pending.set(id, { method, sessionId, answer: (m) => (clearTimeout(timer), resolve(m?.result ?? null)) });
      toChrome({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    });

  /** Why the agent may not have this target, or null. */
  const hidden = (t: TargetInfo): string | null => {
    if (t.type === "browser") return null;
    if (o.owned && !o.owned.has(t.targetId)) {
      // A popup is whoever's tab opened it; a frame is its session's (attached).
      if (!t.openerId || !o.owned.has(t.openerId)) return "No target with given id found";
      o.owned.add(t.targetId);
    }
    return pageRefusal(t.url, o);
  };

  /** Ends a session and those under it, telling the agent why when it next uses one. */
  const cutSession = (sessionId: string, why: string) => {
    const s = sessions.get(sessionId);
    if (!s) return;
    const gone = new Set([sessionId]);
    // Children come after their parents.
    for (const [id, x] of sessions) if (x.parent && gone.has(x.parent)) gone.add(id);
    for (const id of gone) {
      sessions.delete(id);
      cut.set(id, why);
    }
    for (const [id, p] of [...pending]) {
      if (p.answer || !p.sessionId || !gone.has(p.sessionId)) continue;
      pending.delete(id);
      refuse(id, p.sessionId, why);
    }
    void ask("Target.detachFromTarget", { sessionId }, s.parent);
    toAgent({ method: "Target.detachedFromTarget", params: { sessionId, targetId: s.targetId }, ...(s.parent ? { sessionId: s.parent } : {}) });
  };

  /** Watches a page's session for a move to somewhere the agent may not be. */
  const watch = (sessionId: string) => {
    void ask("Page.enable", {}, sessionId);
    void ask("Page.getFrameTree", {}, sessionId).then((r) => {
      const url = (r?.frameTree as { frame?: { url?: unknown } } | undefined)?.frame?.url;
      const no = typeof url === "string" ? pageRefusal(url, o) : null;
      if (no) cutSession(sessionId, no);
    });
  };

  // ── agent → Chrome ─────────────────────────────────────────────────────────

  async function fromAgent(raw: string): Promise<void> {
    let m: Msg;
    try {
      m = JSON.parse(raw) as Msg;
    } catch {
      return;
    }
    const { id, method, sessionId } = m ?? {};
    if (typeof id !== "number" || typeof method !== "string") return;
    if (!Number.isInteger(id) || id < 0 || id >= OWN_IDS || pending.has(id)) return refuse(id, sessionId, "Use a new id for each command.");
    o.onCommand?.();
    if (sessionId !== undefined && !sessions.has(sessionId)) return refuse(id, sessionId, cut.get(sessionId) ?? "Session with given id not found.", NO_SESSION);
    const verdict = checkRawCommand(method, typeof m.params === "object" && m.params ? m.params : {}, o);
    if ("refuse" in verdict) return refuse(id, sessionId, verdict.refuse);
    // watch() needs its events.
    if ("answer" in verdict || method === "Page.disable") return toAgent({ id, result: "answer" in verdict ? verdict.answer : {}, ...(sessionId ? { sessionId } : {}) });
    const params = verdict.params;
    if (typeof params.targetId === "string") {
      const info = (await ask("Target.getTargetInfo", { targetId: params.targetId }))?.targetInfo as TargetInfo | undefined;
      const no = info ? hidden(info) : "No target with given id found";
      if (no) return refuse(id, sessionId, no);
    }
    if (method === "Page.navigateToHistoryEntry") {
      const entries = (await ask("Page.getNavigationHistory", {}, sessionId))?.entries as { id: number; url: string }[] | undefined;
      const entry = entries?.find((e) => e.id === params.entryId);
      const no = entry ? pageRefusal(entry.url, o) : "No entry with passed id";
      if (no) return refuse(id, sessionId, no);
    }
    // It may have been taken away while Chrome was asked.
    if (sessionId !== undefined && !sessions.has(sessionId)) return refuse(id, sessionId, cut.get(sessionId) ?? "Session with given id not found.", NO_SESSION);
    if (method === "Target.createTarget" && o.owned) creating++;
    pending.set(id, { method, sessionId });
    toChrome({ id, method, params, ...(sessionId ? { sessionId } : {}) });
  }
  let queue: Promise<void> = Promise.resolve();
  client.on("message", (raw: RawData) => {
    const text = String(raw);
    queue = queue.then(() => fromAgent(text)).catch(() => end());
  });

  // ── Chrome → agent ─────────────────────────────────────────────────────────

  const parse = (raw: string): Msg | null => {
    try {
      return JSON.parse(raw) as Msg;
    } catch {
      return null;
    }
  };

  const onAnswer = (id: number, m: Msg, raw: string) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (p.answer) return p.answer(m);
    const r = m.result;
    switch (p.method) {
      case "Target.getTargets":
        if (Array.isArray(r?.targetInfos)) return toAgent({ ...m, result: { ...r, targetInfos: (r.targetInfos as TargetInfo[]).filter((t) => !hidden(t)) } });
        break;
      case "Target.getTargetInfo": {
        const no = r?.targetInfo ? hidden(r.targetInfo as TargetInfo) : null;
        if (no) return refuse(id, p.sessionId, no);
        break;
      }
      case "Network.getCookies":
        if (Array.isArray(r?.cookies)) return toAgent({ ...m, result: { ...r, cookies: (r.cookies as Params[]).filter((c) => !ownCookie(c)) } });
        break;
    }
    toAgent(raw);
  };

  const onEvent = (m: Msg, raw: string) => {
    const p = m.params ?? {};
    // A session taken away, or never given.
    if (m.sessionId !== undefined && !sessions.has(m.sessionId)) return;
    switch (m.method) {
      case "Target.targetCreated":
      case "Target.targetInfoChanged": {
        const info = p.targetInfo as TargetInfo;
        const was = shown.has(info.targetId);
        if (hidden(info)) {
          if (shown.delete(info.targetId)) toAgent({ method: "Target.targetDestroyed", params: { targetId: info.targetId } });
          return;
        }
        shown.add(info.targetId);
        if (!was && m.method === "Target.targetInfoChanged") return toAgent({ ...m, method: "Target.targetCreated" });
        break;
      }
      case "Target.targetDestroyed":
      case "Target.targetCrashed":
        if (m.method === "Target.targetDestroyed") o.owned?.delete(String(p.targetId));
        if (!shown.has(String(p.targetId))) return;
        if (m.method === "Target.targetDestroyed") shown.delete(String(p.targetId));
        break;
      case "Target.attachedToTarget": {
        const sessionId = String(p.sessionId);
        const info = p.targetInfo as TargetInfo;
        // A page's own frames and workers come on its session.
        const no = m.sessionId !== undefined && !info.openerId ? pageRefusal(info.url, o) : hidden(info);
        if (no) {
          cut.set(sessionId, no);
          if (p.waitingForDebugger) void ask("Runtime.runIfWaitingForDebugger", {}, sessionId);
          void ask("Target.detachFromTarget", { sessionId }, m.sessionId);
          return;
        }
        sessions.set(sessionId, { targetId: info.targetId, parent: m.sessionId });
        if (info.type === "page" || info.type === "iframe") watch(sessionId);
        break;
      }
      case "Target.detachedFromTarget":
        if (!sessions.delete(String(p.sessionId))) return;
        break;
      case "Target.receivedMessageFromTarget":
        return;
      case "Page.frameNavigated": {
        const frame = p.frame as { id?: string; parentId?: string; url?: string };
        const own = !frame.parentId || frame.id === sessions.get(m.sessionId ?? "")?.targetId;
        const no = own ? pageRefusal(frame.url ?? "", o) : null;
        if (no && m.sessionId) return cutSession(m.sessionId, no);
        break;
      }
    }
    toAgent(raw);
  };

  const take = (raw: string) => {
    const m = parse(raw);
    if (!m) return;
    if (typeof m.id === "number") onAnswer(m.id, m, raw);
    else if (typeof m.method === "string") onEvent(m, raw);
  };
  chrome.on("message", (data: RawData) => {
    const raw = String(data);
    if (creating === 0) return take(raw);
    waiting.push(raw);
    const m = parse(raw);
    if (typeof m?.id !== "number" || pending.get(m.id)?.method !== "Target.createTarget") return;
    creating--;
    if (typeof m.result?.targetId === "string") o.owned?.add(m.result.targetId);
    if (creating === 0) for (const w of waiting.splice(0)) take(w);
  });
}
