// Agent Chrome for the agents this Mac hosts (hosting mode). Two loopback
// servers in front of it:
//
//   CDP relay (HOSTING_CDP_PORT)  agents in the Mac's VM drive Chrome over
//                                 CDP through Lima's host address; the relay
//                                 launches Agent Chrome on the first
//                                 connection and passes on what an agent may
//                                 say to it (cdpGuard.ts).
//   Live view (HOSTING_VIEW_PORT) the owner watches and takes over from the
//                                 web or their phone: a page, and a
//                                 websocket of screencast frames out and
//                                 clicks and keys in (liveView.ts). The
//                                 platform reaches it through the Mac's
//                                 tunnel (azarisd's browser-view target).
//
// Neither answers a web page: a request with an Origin, or with a Host that
// isn't this Mac's, is refused (a page the owner or an agent visits can
// reach this Mac's loopback, but always sends the one, and a rebound DNS name
// still names its own Host).
//
// The live view answers only the platform's proxy: its marker header, and
// this launch's key, which azarisd adds (as macShell.ts's: agents in the VM
// and other programs here can forge the rest).
//
// Each agent has a Chrome of its own (agentChromes.ts): the relay
// answers /agent/<key>/… for that key's Chrome alone, and the live view
// shows the Chrome the platform names in its X-Azaris-Chrome-Key header.
// Requests with no key (agents set up before keys, until they're set up
// again) reach the shared Agent Chrome, never the owner's everyday one, and
// see only tabs opened that way.
//
// Pause, and turning Websites off, end every connection here and refuse new
// ones (allowed(), refresh()).

import { realpathSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import WebSocket, { WebSocketServer } from "ws";
import { pageRefusal, STAGING_DIR } from "../shared/browser";
import { newShellKey, sameKey } from "../hosting/macShell";
import type { Encryptor } from "../access/store";
import { AgentChromes, validChromeKey } from "./agentChromes";
import { fromProgram, guardCdp } from "./cdpGuard";
import { ExtensionCdpServer, FOR_AGENT, isYourChrome, pathPrefix, type RawBackend } from "./extensionCdp";
import { atEndpoint, LiveSession, type ChromeEndpoint, type ViewMemory } from "./liveView";
import { LIVE_VIEW_PAGE } from "./liveViewPage";
import { ProfileFallback } from "./profileCopy";

/** Fixed: the VM and azarisd are set up to reach these. */
export const HOSTING_CDP_PORT = 39222;
export const HOSTING_VIEW_PORT = 39223;
/** The platform proxy's marker. */
export const LIVE_VIEW_HEADER = "x-azaris-live-view";
/** The agent whose Chrome a live view shows. */
export const CHROME_KEY_HEADER = "x-azaris-chrome-key";
/** The key azarisd adds to the platform's live-view requests. */
export const LIVE_VIEW_KEY_HEADER = "x-azaris-live-view-key";
export const CHROME_PAUSED_MESSAGE = "Azaris is paused, or Websites is off, on this Mac. The owner can turn it back on in Settings.";
/** An agent's own Chrome behind the relay. */
const AGENT_PATH = /^\/agent\/([A-Za-z0-9_-]{16,64})(\/[^\s]*)?$/;
/** One CDP message (a full-page screenshot, a PDF). */
const MAX_MESSAGE = 256 << 20;
/** The owner's tab choice lapses this long after they last chose or used it. */
const CHOICE_TTL = 30 * 60_000;

export interface HostChromeOptions {
  userDataDir: string;
  home: string;
  log(msg: string): void;
  /**
   * "Your Chrome": while enabled() and the extension is connected, agents
   * and the live view use the owner's everyday Chrome (its Azaris tab
   * group) through the extension instead of Agent Chrome.
   */
  everyday?: { enabled(): boolean; backend: RawBackend };
  /** Each agent's own Agent Chrome (the browser service's, shared with local_browser_*). */
  agents?: AgentChromes;
  /** Whether agents may use a Chrome on this Mac now (not paused, Websites on). Call refresh() when it changes. */
  allowed?(): boolean;
  /** Keeps Agent Chrome's session cookies across its quits (sessionCookies.ts). */
  crypto?: Encryptor;
  /** Overrides for tests. */
  loopback?: boolean;
  chrome?: ChromeEndpoint & { stop?(): Promise<void> };
  cdpPort?: number;
  viewPort?: number;
}

export interface HostChrome {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** The ports actually bound (tests bind 0). */
  ports(): { cdp: number; view: number };
  /** Open live views (someone is watching an agent's Chrome). */
  liveViews(): number;
  /** Last time an agent connected or sent a command (0 = never). */
  lastActivity(): number;
  /** A setting changed: ends the connections it no longer allows. */
  refresh(): void;
  /** What azarisd must add to every live-view request (view.key). */
  viewKey(): string;
}

/** True for a request the platform's proxy sent (see the file comment). */
export function fromPlatformProxy(headers: http.IncomingHttpHeaders): boolean {
  return headers[LIVE_VIEW_HEADER] === "1" && headers.origin === undefined && /^(127\.0\.0\.1|localhost):\d+$/.test(headers.host ?? "");
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self' wss: ws:",
  "x-content-type-options": "nosniff",
};

export function createHostChrome(opts: HostChromeOptions): HostChrome {
  const agentChrome = opts.chrome ?? new ProfileFallback({ userDataDir: opts.userDataDir, home: opts.home, log: opts.log, crypto: opts.crypto });
  let yours: ExtensionCdpServer | null = null;
  // Your Chrome's endpoint, for one agent's tabs with its key; null when it's off or not connected.
  const yoursFor = async (key: string): Promise<string | null> => {
    const e = opts.everyday;
    if (!e?.enabled() || !e.backend.connected()) return null;
    if (!yours) {
      yours = new ExtensionCdpServer(e.backend, opts.log, path.join(opts.userDataDir, "agent-tabs.json"));
      await yours.start();
    }
    return yours.endpoint(key);
  };
  const agents = opts.agents ?? new AgentChromes({ userDataDir: opts.userDataDir, home: opts.home, log: opts.log, crypto: opts.crypto });
  // An agent's own Chrome: the owner's everyday one when it's on and
  // connected (one Chrome for every agent, each seeing only its own tabs
  // there), else its own Agent Chrome. No key: the shared Agent Chrome.
  const chromeFor = (key: string | null): ChromeEndpoint =>
    key === null
      ? agentChrome
      : {
          endpoint: async () => (await yoursFor(key)) ?? agents.endpoint(key),
        };
  const allowed = () => opts.allowed?.() ?? true;
  const sessions = new Set<LiveSession>();
  // The tab the owner took over in each Chrome ("" = the shared one), so a
  // reopened panel, a reload or a reconnect shows it again (liveView.ts).
  const memories = new Map<string, ViewMemory>();
  const memoryFor = (key: string | null): ViewMemory => {
    let c = memories.get(key ?? "");
    if (!c) {
      let chosen: { id: string; at: number } | null = null;
      c = {
        get: () => (chosen && Date.now() - chosen.at < CHOICE_TTL ? chosen.id : null),
        set: (id) => void (chosen = id ? { id, at: Date.now() } : null),
        shown: null,
      };
      memories.set(key ?? "", c);
    }
    return c;
  };

  let lastActivity = 0;
  const touched = () => void (lastActivity = Date.now());
  const loopback = opts.loopback ?? false;
  const downloadDir = path.join(opts.home, ...STAGING_DIR);
  /** A file that is really in the staging folder, links followed. */
  const staged = (file: string): boolean => {
    try {
      return path.isAbsolute(file) && realpathSync(file).startsWith(realpathSync(downloadDir) + path.sep);
    } catch {
      return false;
    }
  };
  /** Agents' connections, and whether each is on Your Chrome. */
  const relayed = new Map<WebSocket, boolean>();
  /** Tabs opened with no key. */
  const keyless = new Set<string>();

  /** A relay request's agent and the path behind it, or how to refuse it. */
  const relayTarget = (req: http.IncomingMessage): { key: string | null; path: string } | { status: number; error: string } => {
    if (!fromProgram(req.headers)) return { status: 403, error: "Web pages can't use this." };
    if (!allowed()) return { status: 503, error: CHROME_PAUSED_MESSAGE };
    const url = (req.url ?? "/").split("?")[0]!;
    const m = AGENT_PATH.exec(url);
    return m ? { key: m[1]!, path: m[2] || "/" } : { key: null, path: url };
  };

  const relay = http.createServer((req, res) => {
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json", connection: "close" }).end(JSON.stringify(body));
    const t = relayTarget(req);
    if ("status" in t) return void json(t.status, { error: t.error });
    if (req.method !== "GET" || !/^\/json(\/(version|list|protocol))?\/?$/.test(t.path)) return void json(404, { error: "not found" });
    touched();
    const release = t.key ? agents.hold(t.key) : () => {};
    res.once("close", release);
    void about(chromeFor(t.key), t.path).then(
      (body) => {
        if (Array.isArray(body)) {
          // Tabs by address only: everything else goes through the browser's own socket.
          const tabs = body as { id?: string; url?: string; webSocketDebuggerUrl?: unknown; devtoolsFrontendUrl?: unknown }[];
          json(
            200,
            tabs
              .filter((x) => pageRefusal(x.url ?? "", { loopback }) === null && (t.key !== null || keyless.has(x.id ?? "")))
              .map(({ webSocketDebuggerUrl: _ws, devtoolsFrontendUrl: _ui, ...x }) => x),
          );
          return;
        }
        const v = body as { webSocketDebuggerUrl?: string };
        if (typeof v.webSocketDebuggerUrl === "string") {
          const p = new URL(v.webSocketDebuggerUrl).pathname;
          v.webSocketDebuggerUrl = `ws://${req.headers.host}${t.key ? `/agent/${t.key}` : ""}${p.slice(p.indexOf("/devtools/"))}`;
        }
        json(200, v);
      },
      (err: Error) => {
        opts.log(`agent CDP request refused: couldn't open Agent Chrome (${err.message})`);
        json(502, { error: "Couldn't open Chrome on this Mac." });
      },
    );
  });
  const relayWss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false });
  relay.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const t = relayTarget(req);
    if ("status" in t) return void hangUp(socket, t.status, t.error);
    // /devtools/browser is whichever Chrome runs now: the id behind it is new each launch.
    if (!/^\/devtools\/browser(\/[^/]*)?$/.test(t.path)) return void hangUp(socket, 404, "not found");
    touched();
    const release = t.key ? agents.hold(t.key) : () => {};
    socket.once("close", release);
    void (async () => {
      const url = await chromeFor(t.key).endpoint();
      const chrome = await dial(isYourChrome(url) ? url + FOR_AGENT : url);
      // Asked again: the owner may have paused, or turned Your Chrome off, while it opened.
      if (socket.destroyed || !allowed() || (isYourChrome(url) && !opts.everyday?.enabled())) {
        chrome.terminate();
        return void hangUp(socket, 503, CHROME_PAUSED_MESSAGE);
      }
      let joined = false;
      relayWss.handleUpgrade(req, socket, head, (ws) => {
        joined = true;
        relayed.set(ws, isYourChrome(url));
        ws.on("close", () => relayed.delete(ws));
        guardCdp(ws, chrome, {
          loopback,
          staged,
          downloadDir,
          ...(t.key ? {} : { owned: keyless }),
          onCommand: () => {
            if (t.key) agents.touch(t.key);
            touched();
          },
        });
      });
      // A malformed handshake: ws answered it, and Chrome's side has nobody.
      if (!joined) chrome.terminate();
    })().catch((err: Error) => {
      opts.log(`agent CDP connection refused: couldn't open Agent Chrome (${err.message})`);
      hangUp(socket, 502, "Couldn't open Chrome on this Mac.");
    });
  });

  const viewKey = newShellKey();
  const fromPlatform = (headers: http.IncomingHttpHeaders) => fromPlatformProxy(headers) && sameKey(headers[LIVE_VIEW_KEY_HEADER], viewKey);
  const view = http.createServer((req, res) => {
    if (!fromPlatform(req.headers)) {
      res.writeHead(403).end();
      return;
    }
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && path === "/") {
      res.writeHead(200, PAGE_HEADERS).end(LIVE_VIEW_PAGE);
      return;
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  view.on("upgrade", (req, socket, head) => {
    if (!fromPlatform(req.headers) || (req.url ?? "").split("?")[0] !== "/ws") {
      socket.destroy();
      return;
    }
    // The platform names the agent; without a valid key, the shared Chrome.
    const raw = req.headers[CHROME_KEY_HEADER];
    const key = validChromeKey(raw) ? raw : null;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const release = key ? agents.hold(key) : () => {};
      const s = new LiveSession(ws, atEndpoint(chromeFor(key)), opts.log, memoryFor(key));
      sessions.add(s);
      ws.on("close", () => {
        sessions.delete(s);
        release();
      });
      if (!allowed()) return void s.fail(CHROME_PAUSED_MESSAGE);
      void s.start();
    });
  });

  const listen = (srv: net.Server, port: number, what: string) =>
    new Promise<void>((resolve) => {
      srv.once("error", (err) => {
        opts.log(`couldn't open Agent Chrome's ${what} on 127.0.0.1:${port}: ${err.message}`);
        resolve();
      });
      srv.listen(port, "127.0.0.1", () => resolve());
    });
  const portOf = (srv: net.Server) => {
    const a = srv.address();
    return a && typeof a === "object" ? a.port : 0;
  };

  return {
    async start() {
      await Promise.all([listen(relay, opts.cdpPort ?? HOSTING_CDP_PORT, "CDP relay"), listen(view, opts.viewPort ?? HOSTING_VIEW_PORT, "live view")]);
      opts.log(`Agent Chrome for this Mac's agents: CDP relay :${portOf(relay)}, live view :${portOf(view)}`);
    },
    async stop() {
      for (const s of sessions) s.close();
      for (const ws of relayed.keys()) ws.terminate();
      await Promise.allSettled([new Promise((r) => relay.close(r)), new Promise((r) => view.close(r))]);
      await (yours as ExtensionCdpServer | null)?.stop().catch(() => {});
      await agentChrome.stop?.().catch(() => {});
      if (!opts.agents) await agents.stop().catch(() => {});
    },
    ports: () => ({ cdp: portOf(relay), view: portOf(view) }),
    liveViews: () => sessions.size,
    lastActivity: () => lastActivity,
    refresh() {
      const on = allowed();
      const everyday = opts.everyday?.enabled() ?? false;
      for (const [ws, yours] of [...relayed]) if (!on || (yours && !everyday)) ws.terminate();
      for (const s of [...sessions]) {
        if (!on) s.fail(CHROME_PAUSED_MESSAGE);
        else if (s.onYourChrome() && !everyday) s.fail("Your agents use Agent Chrome now. Open this again to see it.");
      }
    },
    viewKey: () => viewKey,
  };
}

/** Refuses a websocket before it opens. */
function hangUp(socket: Duplex, status: number, message: string): void {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ""}\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(message)}\r\nconnection: close\r\n\r\n${message}`);
}

/** A Chrome's browser-level socket, open. */
function dial(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: MAX_MESSAGE, handshakeTimeout: 10_000 });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

/** What a Chrome says about itself (/json/version, /json/list…). */
async function about(chrome: ChromeEndpoint, path: string): Promise<unknown> {
  const ws = await chrome.endpoint();
  const r = await fetch(`http://127.0.0.1:${new URL(ws).port}${pathPrefix(ws)}${path}`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Chrome answered ${r.status}`);
  return await r.json();
}
