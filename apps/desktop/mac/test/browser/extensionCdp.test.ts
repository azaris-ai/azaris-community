// "Your Chrome": the CDP endpoint over the extension's tabs (extensionCdp.ts).
// Unit cases on a fake extension; then, with a real headless Chrome playing
// the extension's chrome.debugger, the live view and (when the binary is
// around) Hermes's own agent-browser driving it end to end.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import http, { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ExtensionCdpServer, FOR_AGENT, pathPrefix, type RawBackend } from "../../src/browser/extensionCdp";
import { createHostChrome, LIVE_VIEW_HEADER, LIVE_VIEW_KEY_HEADER, type HostChrome } from "../../src/browser/hostChrome";
import type { RawEvent } from "../../src/browser/nativeHost";
import { ProfileFallback } from "../../src/browser/profileCopy";
import { removeProfile } from "./removeProfile";
import { RealChromeBackend } from "./realChromeBackend";

const run = promisify(execFile);
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A WebSocket CDP client with call() and the events it got. */
async function cdpClient(url: string) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
  let seq = 0;
  const waiting = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const events: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (typeof m.id === "number") waiting.get(m.id)?.(m);
    else events.push(m);
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  return { ws, call, events };
}

/** An in-memory extension with two tabs in the group. */
function fakeBackend(connected = true) {
  const calls: string[] = [];
  const listeners = new Set<(e: RawEvent) => void>();
  const backend: RawBackend & { calls: string[]; emit(e: RawEvent): void } = {
    calls,
    connected: () => connected,
    onRaw: (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    emit: (e) => listeners.forEach((cb) => cb(e)),
    async rawRequest(op, args = {}) {
      calls.push(op === "send" ? `send ${String(args.method)} ${String(args.tabId)}${args.sessionId ? ` ${String(args.sessionId)}` : ""}` : `${op}${args.tabId !== undefined ? ` ${String(args.tabId)}` : ""}`);
      if (op === "targets") return { targets: [{ targetId: "T1", tabId: 1, url: "https://a.example/", title: "A" }, { targetId: "T2", tabId: 2, url: "https://b.example/", title: "B" }] };
      if (op === "send") return { echoed: args.method };
      return {};
    },
  };
  return backend;
}

async function started(backend: RawBackend): Promise<ExtensionCdpServer> {
  const s = new ExtensionCdpServer(backend, () => {});
  await s.start();
  cleanups.push(() => s.stop());
  return s;
}

describe("the everyday-Chrome endpoint", () => {
  it("plays the browser level and passes sessions through to their tab", async () => {
    const b = fakeBackend();
    const s = await started(b);
    const c = await cdpClient(s.endpoint());
    cleanups.push(() => c.ws.close());
    expect((await c.call("Browser.getVersion")).protocolVersion).toBe("1.3");
    await c.call("Target.setDiscoverTargets", { discover: true });
    expect(c.events.filter((e) => e.method === "Target.targetCreated").map((e) => (e.params.targetInfo as { targetId: string }).targetId)).toEqual(["T1", "T2"]);
    const { sessionId } = await c.call("Target.attachToTarget", { targetId: "T2", flatten: true });
    expect(c.events.some((e) => e.method === "Target.attachedToTarget" && e.params.sessionId === sessionId)).toBe(true);
    expect(await c.call("Page.navigate", { url: "https://x.example/" }, sessionId)).toEqual({ echoed: "Page.navigate" });
    expect(b.calls).toContain("send Page.navigate 2");
    // A frame the page auto-attached: its own session, the same tab.
    b.emit({ type: "raw_event", tabId: 2, method: "Target.attachedToTarget", params: { sessionId: "CHILD", targetInfo: {} } });
    await new Promise((r) => setTimeout(r, 20));
    await c.call("Runtime.enable", {}, "CHILD");
    expect(b.calls).toContain("send Runtime.enable 2 CHILD");
    await expect(c.call("Browser.crash")).rejects.toThrow(/isn't available/);
    await expect(c.call("Page.reload", {}, "NOPE")).rejects.toThrow(/No session/);
  });

  it("answers only this app: not a web page, nor a program that doesn't know its path", async () => {
    const s = await started(fakeBackend());
    const dial = (url: string, headers: Record<string, string> = {}) =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(url, { headers });
        ws.on("open", () => (ws.close(), resolve(true)));
        ws.on("error", () => resolve(false));
      });
    const { port } = new URL(s.endpoint());
    expect(await dial(s.endpoint())).toBe(true);
    expect(await dial(s.endpoint(), { origin: "https://evil.example" })).toBe(false);
    expect(await dial(s.endpoint(), { host: `rebound.evil.example:${port}` })).toBe(false);
    expect(await dial(`ws://127.0.0.1:${port}/devtools/browser/azaris`)).toBe(false);
    expect(await dial(`ws://127.0.0.1:${port}/s/guess/devtools/browser/azaris`)).toBe(false);
  });

  it("never loads Azaris's own pages in a tab it drives, whatever the agent does with Fetch", async () => {
    const b = fakeBackend();
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const plain = b.rawRequest.bind(b);
    b.rawRequest = async (op, args = {}) => {
      if (op === "send") sent.push({ method: String(args.method), params: args.params as Record<string, unknown> });
      return plain(op, args);
    };
    const s = await started(b);
    const c = await cdpClient(s.endpoint());
    cleanups.push(() => c.ws.close());
    const { sessionId } = await c.call("Target.attachToTarget", { targetId: "T1", flatten: true });
    const patterns = () => (sent.filter((x) => x.method === "Fetch.enable").at(-1)!.params.patterns as { urlPattern: string }[]).map((p) => p.urlPattern);
    expect(patterns()).toEqual(expect.arrayContaining(["*://azaris.ai/*", "*://*.azaris.ai/*"]));
    const stopped = (url: string) => patterns().some((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(url));
    for (const at of ["azaris.ai", "me@azaris.ai", "me:pw@azaris.ai", "azaris.ai.", "azaris.ai:8443", "me@azaris.ai:8443", "me@api.azaris.ai"]) expect(stopped(`https://${at}/app`), at).toBe(true);
    expect(stopped("https://shop.example/cart")).toBe(false);
    await c.call("Fetch.enable", { patterns: [{ urlPattern: "*.png" }] }, sessionId);
    expect(patterns()).toEqual(expect.arrayContaining(["*.png", "*://azaris.ai/*"]));
    const pause = (requestId: string, url: string) => b.emit({ type: "raw_event", tabId: 1, method: "Fetch.requestPaused", params: { requestId, request: { url } } });
    pause("R1", "https://azaris.ai/app");
    pause("R2", "https://shop.example/a.png");
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.at(-1)).toEqual({ method: "Fetch.failRequest", params: { requestId: "R1", errorReason: "BlockedByClient" } });
    expect(c.events.filter((e) => e.method === "Fetch.requestPaused").map((e) => e.params.requestId)).toEqual(["R2"]);
    // Nor by answering, unasked, for one it stopped: request ids are easy to guess.
    const own = { responseCode: 200, body: "" };
    await expect(c.call("Fetch.fulfillRequest", { requestId: "R1", ...own }, sessionId)).rejects.toThrow(/Invalid/);
    await c.call("Fetch.fulfillRequest", { requestId: "R2", ...own }, sessionId);
    await expect(c.call("Fetch.fulfillRequest", { requestId: "R2", ...own }, sessionId)).rejects.toThrow(/Invalid/);
    b.emit({ type: "raw_event", tabId: 1, method: "Fetch.authRequired", params: { requestId: "R3", request: { url: "https://shop.example/" } } });
    await c.call("Fetch.continueWithAuth", { requestId: "R3", authChallengeResponse: { response: "Default" } }, sessionId);
    // One that needed no request, from the back/forward cache, doesn't stay.
    b.emit({ type: "raw_event", tabId: 1, method: "Page.frameNavigated", params: { frame: { id: "T1", url: "https://azaris.ai/app" } } });
    expect(sent.at(-1)).toEqual({ method: "Page.navigate", params: { url: "about:blank" } });
    await c.call("Fetch.disable", {}, sessionId);
    expect(patterns()).toContain("*://azaris.ai/*");
    expect(sent.some((x) => x.method === "Fetch.disable")).toBe(false);
  });

  it("gives an agent a loading tab only once that's done", async () => {
    const b = fakeBackend();
    let t = { targetId: "T1", tabId: 1, url: "https://a.example/", title: "A", loading: true };
    const plain = b.rawRequest.bind(b);
    b.rawRequest = async (op, args = {}) => (op === "targets" ? { targets: [t] } : plain(op, args));
    const s = await started(b);
    const agent = await cdpClient(s.endpoint("a".repeat(32)) + FOR_AGENT);
    const view = await cdpClient(s.endpoint("a".repeat(32)));
    cleanups.push(() => (agent.ws.close(), view.ws.close()));
    const attach = (c: typeof agent) => c.call("Target.attachToTarget", { targetId: "T1", flatten: true });
    // The owner's live view doesn't wait.
    await attach(view);
    let got = false;
    const waiting = attach(agent).then(() => (got = true));
    await new Promise((r) => setTimeout(r, 250));
    expect(got).toBe(false);
    t = { ...t, loading: false };
    await waiting;
    // Fenced since: nobody after it waits.
    const other = await cdpClient(s.endpoint("b".repeat(32)) + FOR_AGENT);
    cleanups.push(() => other.ws.close());
    await attach(other);
    expect(b.calls.filter((c) => c === "attach 1")).toHaveLength(1);
    // Let go of and attached again: it waits again, and doesn't get a tab that went to Azaris meanwhile.
    b.emit({ type: "raw_detached", tabId: 1, reason: "target_closed" });
    t = { ...t, loading: true };
    const again = attach(agent).then(() => "attached", (e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 50));
    t = { ...t, url: "https://azaris.ai/app", loading: false };
    expect(await again).toMatch(/Azaris's own pages/);
    expect(b.calls.at(-1)).toBe("detach 1");
  });

  it("an agent's new tab is blocked from Azaris before it goes anywhere", async () => {
    const b = fakeBackend();
    const s = await started(b);
    const plain = b.rawRequest.bind(b);
    b.rawRequest = async (op, args = {}) => {
      const r = await plain(op, args);
      if (op !== "create") return r;
      b.calls.push(`at ${String(args.url)}`);
      return { targetId: "T1", tabId: 1, url: "", title: "" };
    };
    const c = await cdpClient(s.endpoint("a".repeat(32)) + FOR_AGENT);
    await c.call("Target.createTarget", { url: "https://a.example/" });
    expect(b.calls.filter((x) => x !== "targets")).toEqual(["create", "at about:blank", "attach 1", "send Fetch.enable 1", "send Page.navigate 1"]);
    // Never attached to: let go when the agent leaves.
    c.ws.close();
    await expect.poll(() => b.calls.at(-1)).toBe("detach 1");
  });

  it("attaches a tab once however many clients hold it, and lets it go when the last leaves", async () => {
    const b = fakeBackend();
    const s = await started(b);
    const one = await cdpClient(s.endpoint());
    const two = await cdpClient(s.endpoint());
    await one.call("Target.attachToTarget", { targetId: "T1", flatten: true });
    await two.call("Target.attachToTarget", { targetId: "T1", flatten: true });
    expect(b.calls.filter((c) => c === "attach 1")).toHaveLength(1);
    one.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(b.calls).not.toContain("detach 1");
    two.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(b.calls.filter((c) => c === "detach 1")).toHaveLength(1);
  });

  // Your Chrome is one Chrome for every agent on the Mac: each agent sees the
  // tabs it opened (and tabs nobody here opened), never another agent's.
  it("keeps each agent's tabs to that agent", async () => {
    const b = fakeBackend();
    const made: { targetId: string; tabId: number; url: string; title: string; openerTabId?: number }[] = [
      { targetId: "T1", tabId: 1, url: "https://owner.example/", title: "Owner's" },
    ];
    const plain = b.rawRequest.bind(b);
    b.rawRequest = async (op, args = {}) => {
      if (op === "targets") return { targets: made };
      if (op === "create") {
        const t = { targetId: `T${made.length + 1}`, tabId: made.length + 1, url: String(args.url), title: "" };
        made.push(t);
        return t;
      }
      return plain(op, args);
    };
    const s = await started(b);
    const keyA = "a".repeat(32);
    const keyB = "b".repeat(32);
    const a = await cdpClient(s.endpoint(keyA));
    const bb = await cdpClient(s.endpoint(keyB));
    const all = await cdpClient(s.endpoint());
    cleanups.push(() => (a.ws.close(), bb.ws.close(), all.ws.close()));
    const { targetId: mine } = await a.call("Target.createTarget", { url: "https://docusign.example/" });
    // A popup the agent's tab opened goes with it (the extension names the opener).
    made.push({ targetId: "T3", tabId: 3, url: "https://login.example/", title: "", openerTabId: 2 });
    const ids = async (c: typeof a) => ((await c.call("Target.getTargets")).targetInfos as { targetId: string }[]).map((t) => t.targetId);
    expect(await ids(a)).toEqual(["T1", mine, "T3"]);
    expect(await ids(bb)).toEqual(["T1"]);
    expect(await ids(all)).toEqual(["T1", mine, "T3"]);
    await expect(bb.call("Target.attachToTarget", { targetId: mine, flatten: true })).rejects.toThrow(/No target/);
    await expect(bb.call("Target.closeTarget", { targetId: "T3" })).rejects.toThrow(/No target/);
    // The same over HTTP, as agent-browser lists them.
    const list = await new Promise<{ id: string }[]>((resolve) =>
      http.get({ host: "127.0.0.1", port: new URL(s.endpoint()).port, path: `${pathPrefix(s.endpoint(keyB))}/json/list` }, (res) => {
        let t = "";
        res.on("data", (d) => (t += d));
        res.on("end", () => resolve(JSON.parse(t)));
      }),
    );
    expect(list.map((t) => t.id)).toEqual(["T1"]);
  });

  // The live view follows the agent to the tab at the top of /json/list:
  // real Chrome lists them by last use, the extension in tab-strip order.
  it("lists tabs the one used last first", async () => {
    const b = fakeBackend();
    const made: { targetId: string; tabId: number; url: string; title: string; openerTabId?: number }[] = [
      { targetId: "T1", tabId: 1, url: "https://a.example/", title: "A" },
      { targetId: "T2", tabId: 2, url: "https://b.example/", title: "B" },
    ];
    const plain = b.rawRequest.bind(b);
    b.rawRequest = async (op, args = {}) => {
      if (op === "targets") return { targets: made };
      if (op === "create") {
        const t = { targetId: `T${made.length + 1}`, tabId: made.length + 1, url: String(args.url), title: "" };
        made.push(t);
        return t;
      }
      return plain(op, args);
    };
    const s = await started(b);
    const list = () =>
      new Promise<string[]>((resolve) =>
        http.get({ host: "127.0.0.1", port: new URL(s.endpoint()).port, path: `${pathPrefix(s.endpoint())}/json/list` }, (res) => {
          let t = "";
          res.on("data", (d) => (t += d));
          res.on("end", () => resolve((JSON.parse(t) as { id: string }[]).map((x) => x.id)));
        }),
      );
    expect(await list()).toEqual(["T1", "T2"]);
    const agent = await cdpClient(s.endpoint("a".repeat(32)));
    cleanups.push(() => agent.ws.close());
    await agent.call("Target.createTarget", { url: "https://jobber.example/" });
    expect(await list()).toEqual(["T3", "T1", "T2"]);
    await agent.call("Target.activateTarget", { targetId: "T2" });
    expect(await list()).toEqual(["T2", "T3", "T1"]);
    // A tab that turns up on its own (a sign-in popup) was just opened.
    made.push({ targetId: "T4", tabId: 4, url: "https://login.example/", title: "", openerTabId: 3 });
    expect(await list()).toEqual(["T4", "T2", "T3", "T1"]);
  });

  // agentTabs.ts, wired in: only an agent's own opens count, and the owner's clicks in the live view keep a tab.
  it("limits an agent's tabs, not the owner's, and closes only the agent's", async () => {
    const b = fakeBackend();
    let made: { targetId: string; tabId: number; url: string; title: string }[] = [{ targetId: "T1", tabId: 1, url: "https://owner.example/", title: "" }];
    let next = 2;
    const plain = b.rawRequest.bind(b);
    b.rawRequest = async (op, args = {}) => {
      if (op === "targets") return { targets: made };
      if (op === "close") made = made.filter((t) => t.tabId !== args.tabId);
      if (op !== "create") return plain(op, args);
      const t = { targetId: `T${next}`, tabId: next++, url: String(args.url), title: "" };
      made.push(t);
      return t;
    };
    const s = await started(b);
    const key = "a".repeat(32);
    const agent = await cdpClient(s.endpoint(key) + FOR_AGENT);
    const view = await cdpClient(s.endpoint(key));
    cleanups.push(() => (agent.ws.close(), view.ws.close()));
    const open = async (c: typeof agent) => (await c.call("Target.createTarget", { url: "https://a.example/" })).targetId as string;
    const mine: string[] = [];
    for (let i = 0; i < 8; i++) mine.push(await open(agent));
    await expect(open(agent)).rejects.toThrow(/already have 8 tabs open/);
    const owners = await open(view);
    await agent.call("Target.closeTarget", { targetId: mine[0] });
    const last = await open(agent);
    // The owner takes one over; a later sweep, everything idle, leaves it.
    const { sessionId } = await view.call("Target.attachToTarget", { targetId: mine[1], flatten: true });
    await view.call("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, sessionId);
    await view.call("Target.detachFromTarget", { sessionId });
    const real = Date.now;
    Date.now = () => real() + 31 * 60_000;
    try {
      await s.agentTabs.sweep();
    } finally {
      Date.now = real;
    }
    expect(made.map((t) => t.targetId)).toEqual(["T1", mine[1], owners, last]);
  });

  it("reloads a tab through the extension for the live view, a hung page too", async () => {
    const b = fakeBackend();
    const s = await started(b);
    const c = await cdpClient(s.endpoint());
    cleanups.push(() => c.ws.close());
    await c.call("Azaris.reloadTab", { targetId: "T2" });
    expect(b.calls).toContain("reload 2");
    await expect(c.call("Azaris.reloadTab", { targetId: "T9" })).rejects.toThrow(/No target/);
  });

  it("says plainly when the extension isn't connected", async () => {
    const s = await started(fakeBackend(false));
    const port = new URL(s.endpoint()).port;
    const body = await new Promise<{ status: number; text: string }>((resolve) =>
      http.get({ host: "127.0.0.1", port, path: `${pathPrefix(s.endpoint())}/json/version` }, (res) => {
        let t = "";
        res.on("data", (d) => (t += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: t }));
      }),
    );
    expect(body.status).toBe(503);
    expect(body.text).toMatch(/extension/);
  });
});

function findTestBrowser(): string | null {
  const env = process.env.AZARIS_TEST_CHROME;
  if (env && existsSync(env)) return env;
  for (const bin of ["/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

const browser = findTestBrowser();
const agentBrowser = process.env.AZARIS_TEST_AGENT_BROWSER && existsSync(process.env.AZARIS_TEST_AGENT_BROWSER) ? process.env.AZARIS_TEST_AGENT_BROWSER : null;

const PAGE = `<!doctype html><title>Before</title><style>html,body{margin:0}button{width:100vw;height:100vh}</style>
<button onclick="document.title='Clicked'">Press</button>`;

describe.skipIf(!browser)("your Chrome end to end (headless Chrome playing the extension)", () => {
  let server: Server;
  let site = "";
  let dir = "";
  let chrome: ProfileFallback;
  let backend: RealChromeBackend;
  let ext: ExtensionCdpServer;

  beforeAll(async () => {
    server = createServer((_, res) => res.setHeader("content-type", "text/html").end(PAGE));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    dir = mkdtempSync(path.join(tmpdir(), "azh-ext-"));
    chrome = new ProfileFallback({ userDataDir: dir, home: dir, log: () => {}, chromePath: browser, copyProfile: false, extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu", "--window-size=1000,700"] });
    backend = await RealChromeBackend.connect(await chrome.endpoint());
    ext = new ExtensionCdpServer(backend, () => {});
    await ext.start();
  }, 30_000);

  afterAll(async () => {
    await ext?.stop();
    backend?.close();
    await chrome?.stop();
    await new Promise<void>((r) => server?.close(() => r()));
    if (dir) await removeProfile(dir);
  }, 60_000);

  it("the live view streams and clicks through it", async () => {
    const hc: HostChrome = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, chrome: { endpoint: async () => ext.endpoint() }, cdpPort: 0, viewPort: 0 });
    await hc.start();
    cleanups.push(() => hc.stop());
    const ws = new WebSocket(`ws://127.0.0.1:${hc.ports().view}/ws`, { headers: { [LIVE_VIEW_HEADER]: "1", [LIVE_VIEW_KEY_HEADER]: hc.viewKey() } });
    const msgs: { type: string; [k: string]: unknown }[] = [];
    ws.on("message", (raw) => msgs.push(JSON.parse(String(raw))));
    cleanups.push(() => ws.close());
    const until = async (pred: () => boolean, ms = 15_000) => {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error(`timed out; got ${msgs.map((m) => m.type).join(",")}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    await new Promise((r) => ws.on("open", r));
    await until(() => msgs.some((m) => m.type === "frame"));
    expect(msgs.find((m) => m.type === "chrome")).toEqual({ type: "chrome", yours: true });
    ws.send(JSON.stringify({ type: "nav", action: "go", url: site }));
    await until(() => msgs.some((m) => m.type === "tabs" && (m.tabs as { title: string }[]).some((t) => t.title === "Before")));
    const clicked = () => msgs.some((m) => m.type === "tabs" && (m.tabs as { title: string }[]).some((t) => t.title === "Clicked"));
    for (let i = 0; i < 10 && !clicked(); i++) {
      ws.send(JSON.stringify({ type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, button: "left", clickCount: 1 }));
      ws.send(JSON.stringify({ type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, button: "left", clickCount: 1 }));
      await until(clicked, 1500).catch(() => {});
    }
    expect(clicked()).toBe(true);
  }, 60_000);

  // Hermes's browser_exec connects to its cdp_url (ws://…/agent/<key>/devtools/browser)
  // and agent-browser asks /agent/<key>/json/version first: both reach Your
  // Chrome as that agent, and one agent's tab stays out of another's list.
  it("agents reach it through the relay under their own keys", async () => {
    const hc: HostChrome = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, everyday: { enabled: () => true, backend }, loopback: true, cdpPort: 0, viewPort: 0 });
    await hc.start();
    cleanups.push(() => hc.stop());
    const relay = `127.0.0.1:${hc.ports().cdp}`;
    const keyA = "A".repeat(24);
    const keyB = "B".repeat(24);
    const version = await new Promise<{ Browser: string; webSocketDebuggerUrl: string }>((resolve, reject) =>
      http
        .get({ host: "127.0.0.1", port: hc.ports().cdp, path: `/agent/${keyA}/json/version` }, (res) => {
          let t = "";
          res.on("data", (d) => (t += d));
          res.on("end", () => resolve(JSON.parse(t)));
        })
        .on("error", reject),
    );
    expect(version.Browser).toMatch(/yours/);
    expect(version.webSocketDebuggerUrl).toBe(`ws://${relay}/agent/${keyA}/devtools/browser/azaris`);
    const a = await cdpClient(version.webSocketDebuggerUrl);
    const b = await cdpClient(`ws://${relay}/agent/${keyB}/devtools/browser`);
    cleanups.push(() => (a.ws.close(), b.ws.close()));
    const { targetId } = await a.call("Target.createTarget", { url: site });
    const ids = async (c: typeof a) => ((await c.call("Target.getTargets")).targetInfos as { targetId: string }[]).map((t) => t.targetId);
    expect(await ids(a)).toContain(targetId);
    expect(await ids(b)).not.toContain(targetId);
  }, 60_000);

  it.skipIf(!agentBrowser)("Hermes's agent-browser browses in it", async () => {
    const socks = mkdtempSync("/tmp/azab-ext-");
    cleanups.push(() => rmSync(socks, { recursive: true, force: true }));
    const hc = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, everyday: { enabled: () => true, backend }, loopback: true, cdpPort: 0, viewPort: 0 });
    await hc.start();
    cleanups.push(() => hc.stop());
    const ab = (...args: string[]) => run(agentBrowser!, ["--cdp", `ws://127.0.0.1:${hc.ports().cdp}/agent/${"C".repeat(24)}/devtools/browser`, ...args], { env: { ...process.env, AGENT_BROWSER_SOCKET_DIR: socks }, timeout: 60_000 }).then((r) => r.stdout);
    expect(await ab("open", site)).toMatch(/Before/);
    expect(await ab("snapshot", "-i")).toMatch(/button "Press"/);
    await ab("click", "button");
    expect((await ab("get", "title")).trim()).toBe("Clicked");
    expect(await ab("tab", "new", site)).toBeTruthy();
    expect(await ab("tab")).toMatch(/\[t2\]/);
    await ab("close");
    expect(backend.calls).toContain("attach");
  }, 120_000);
});
