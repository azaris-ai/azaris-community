// What stands between a hosted agent and the Chrome it drives (cdpGuard.ts,
// rawPolicy.ts), through the relay an agent connects to: on a scripted
// Chrome, then on a real headless one.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http, { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { AgentChromes } from "../../src/browser/agentChromes";
import { CdpConnection } from "../../src/browser/cdpSocket";
import { createHostChrome } from "../../src/browser/hostChrome";
import { ProfileFallback } from "../../src/browser/profileCopy";
import { removeProfile } from "./removeProfile";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
}, 60_000);

const KEY = "k".repeat(32);

type Params = Record<string, unknown>;
interface Target {
  targetId: string;
  type: string;
  url: string;
  title: string;
  openerId?: string;
}

/** A Chrome that keeps tabs, says what a real one says about them, and records what reaches it. */
async function scriptedChrome(tabs: [id: string, url: string][] = []) {
  const targets = new Map<string, Target>();
  const calls: { method: string; params: Params; sessionId?: string }[] = [];
  const socks = new Set<WebSocket>();
  const answers: Record<string, (p: Params) => unknown> = {};
  const emit = (method: string, params: Params, sessionId?: string) => {
    for (const ws of socks) ws.send(JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) }));
  };
  const add = (id: string, url: string, openerId?: string) => {
    const t: Target = { targetId: id, type: "page", url, title: id, ...(openerId ? { openerId } : {}) };
    targets.set(id, t);
    emit("Target.targetCreated", { targetInfo: t });
    return t;
  };
  for (const [id, url] of tabs) add(id, url);
  const server = createServer((_, res) => res.setHeader("content-type", "application/json").end(JSON.stringify([...targets.values()].map((t) => ({ id: t.targetId, type: "page", url: t.url, webSocketDebuggerUrl: "ws://x/devtools/page/" + t.targetId })))));
  const wss = new WebSocketServer({ server });
  wss.on("connection", (ws) => {
    socks.add(ws);
    ws.on("close", () => socks.delete(ws));
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as { id: number; method: string; params?: Params; sessionId?: string };
      const p = m.params ?? {};
      calls.push({ method: m.method, params: p, ...(m.sessionId ? { sessionId: m.sessionId } : {}) });
      const reply = (result: unknown) => ws.send(JSON.stringify({ id: m.id, result, ...(m.sessionId ? { sessionId: m.sessionId } : {}) }));
      if (m.method === "Hang.here" || answers[m.method]) return void (answers[m.method] && reply(answers[m.method]!(p)));
      const t = targets.get(String(p.targetId ?? m.sessionId?.slice(2)));
      switch (m.method) {
        case "Target.getTargets":
          return reply({ targetInfos: [...targets.values()] });
        case "Target.getTargetInfo":
          return t ? reply({ targetInfo: t }) : ws.send(JSON.stringify({ id: m.id, error: { code: -32602, message: "No target with given id found" } }));
        case "Target.createTarget": {
          // As Chrome: the news of the tab comes before the answer.
          const made = add(`new${targets.size}`, String(p.url));
          return reply({ targetId: made.targetId });
        }
        case "Target.attachToTarget":
          ws.send(JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: `S-${t!.targetId}`, targetInfo: t, waitingForDebugger: false } }));
          return reply({ sessionId: `S-${t!.targetId}` });
        case "Page.getFrameTree":
          return reply({ frameTree: { frame: { id: t?.targetId, url: t?.url ?? "https://pay.example/" } } });
        case "Runtime.evaluate":
          if (p.expression === "hang") return;
          return reply({ result: { value: "page text" } });
        default:
          return reply({});
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(() => new Promise<void>((r) => (socks.forEach((s) => s.terminate()), wss.close(), server.close(() => r()))));
  const endpoint = async () => `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/browser/x`;
  /** Commands an agent caused, without the guard's own questions. */
  const reached = (method: string) => calls.filter((c) => c.method === method);
  return { targets, calls, reached, answers, add, emit, endpoint };
}

async function relayTo(chrome: { endpoint(): Promise<string> }, over: Partial<Parameters<typeof createHostChrome>[0]> = {}) {
  const agents = new AgentChromes({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, make: () => ({ endpoint: () => chrome.endpoint(), call: async () => [], stop: async () => {}, reimport: async () => null }) });
  const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome, agents, cdpPort: 0, viewPort: 0, ...over });
  await hc.start();
  cleanups.push(() => hc.stop());
  const port = hc.ports().cdp;
  const connect = async (key: string | null) => {
    const c = await CdpConnection.connect(`ws://127.0.0.1:${port}${key ? `/agent/${key}` : ""}/devtools/browser`);
    cleanups.push(() => c.close());
    return c;
  };
  return { port, connect };
}

const ids = async (c: CdpConnection) => ((await c.send("Target.getTargets")).targetInfos as Target[]).map((t) => t.targetId);

function status(port: number, path: string, headers: Record<string, string>, method = "GET"): Promise<number> {
  return new Promise((resolve, reject) => http.request({ host: "127.0.0.1", port, path, headers, method, agent: false }, (res) => (res.resume(), resolve(res.statusCode ?? 0))).on("error", reject).end());
}

describe("who may connect to the relay", () => {
  it("not a web page: no Origin, and only this Mac's own names as Host", async () => {
    const chrome = await scriptedChrome();
    const { port } = await relayTo(chrome);
    const dial = (path: string, headers: Record<string, string>) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
        ws.on("open", () => (ws.close(), resolve("open")));
        ws.on("error", (e) => resolve(e.message));
      });
    for (const path of ["/devtools/browser/azaris", `/agent/${KEY}/devtools/browser`]) {
      expect(await dial(path, { origin: "https://evil.example" })).toMatch(/403/);
      expect(await dial(path, { origin: "null" })).toMatch(/403/);
      expect(await dial(path, { host: `rebound.evil.example:${port}` })).toMatch(/403/);
      expect(await dial(path, {})).toBe("open");
      expect(await dial(path, { host: "192.168.5.2:39222" })).toBe("open");
    }
    expect(await status(port, "/json/version", { origin: "https://evil.example" })).toBe(403);
    expect(await status(port, "/json/version", { host: "rebound.evil.example" })).toBe(403);
    // A page's picture has no Origin, and would still open a Chrome for any key it makes up.
    expect(await status(port, `/agent/${KEY}/json/version`, { "sec-fetch-site": "cross-site" })).toBe(403);
    // Only the browser's own socket, and only reading over HTTP.
    expect(await dial("/devtools/page/T1", {})).toMatch(/404/);
    expect(await status(port, "/json/new?https://x.example/", {}, "PUT")).toBe(404);
    expect(await status(port, "/json/close/T1", {})).toBe(404);
  });
});

describe("what an agent may say", () => {
  it("nothing that reads files, takes every site's cookies or changes the browser", async () => {
    const chrome = await scriptedChrome([["T1", "https://shop.example/"]]);
    const c = await (await relayTo(chrome)).connect(KEY);
    const { sessionId } = await c.send("Target.attachToTarget", { targetId: "T1", flatten: true });
    const tries: [string, Params?][] = [
      ["Page.navigate", { url: "file:///etc/passwd" }],
      ["Page.navigate", { url: "view-source:https://shop.example/" }],
      ["Page.navigate", { url: "chrome://settings/passwords" }],
      ["Page.navigate", { url: "devtools://devtools/bundled/inspector.html" }],
      ["Page.navigate", { url: "chrome-extension://abc/page.html" }],
      ["Page.navigate", { url: "https://azaris.ai/app" }],
      ["Page.navigate", { url: "http://127.0.0.1:39223/" }],
      ["Fetch.continueRequest", { requestId: "1", url: "file:///etc/passwd" }],
      ["Storage.getCookies"],
      ["Storage.getStorageKey"],
      ["Network.getAllCookies"],
      ["Network.loadNetworkResource", { url: "file:///etc/passwd" }],
      ["Network.setCookie", { name: "a", value: "b", domain: ".azaris.ai" }],
      ["DOM.setFileInputFiles", { files: ["/etc/passwd"] }],
      ["Input.dispatchDragEvent", { type: "drop", data: { files: ["/etc/passwd"] } }],
      ["Target.sendMessageToTarget", { message: "{}" }],
      ["Extensions.loadUnpacked", { path: "/tmp/x" }],
      ["Tracing.start"],
      ["SystemInfo.getInfo"],
      ["Azaris.reloadTab", { targetId: "T1" }],
    ];
    const before = chrome.calls.length;
    for (const [method, params] of tries) await expect(c.send(method, params, String(sessionId)), `${method} ${JSON.stringify(params)}`).rejects.toThrow();
    for (const [method, params] of [["Target.createTarget", { url: "file:///etc/passwd" }], ["Target.createTarget", { url: "https://azaris.ai/" }], ["Target.exposeDevToolsProtocol", { targetId: "T1" }], ["Target.attachToTarget", { targetId: "T1" }], ["Browser.crash"], ["Browser.grantPermissions", { permissions: ["localNetworkAccess"], origin: "https://evil.example" }], ["Browser.setPermission", { permission: { name: "local-network-access" }, setting: "granted" }], ["Browser.grantPermissions", { permissions: ["geolocation", "audioCapture"] }], ["Browser.setPermission", { permission: { name: "camera" }, setting: "granted" }], ["Browser.executeBrowserCommand", { commandId: "x" }]] as [string, Params?][]) {
      await expect(c.send(method, params), method).rejects.toThrow();
    }
    expect(await c.send("Browser.close")).toEqual({});
    expect(chrome.calls.slice(before)).toEqual([]);
    // A profile of its own, but not one whose sites may read every other.
    await c.send("Target.createBrowserContext", { disposeOnDetach: true, originsWithUniversalNetworkAccess: ["https://evil.example"] });
    expect(chrome.reached("Target.createBrowserContext").at(-1)!.params).toEqual({ disposeOnDetach: true });
    // And what they do all day goes through.
    await c.send("Page.navigate", { url: "https://shop.example/cart" }, String(sessionId));
    expect(chrome.reached("Page.navigate").at(-1)!.params).toEqual({ url: "https://shop.example/cart" });
    expect(await c.send("Runtime.evaluate", { expression: "1" }, String(sessionId))).toEqual({ result: { value: "page text" } });
  });

  it("files only in and out of ~/Downloads/Azaris", async () => {
    const home = realpathSync(mkdtempSync(path.join(tmpdir(), "azg-home-")));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const staging = path.join(home, "Downloads", "Azaris");
    mkdirSync(staging, { recursive: true });
    writeFileSync(path.join(staging, "invoice.pdf"), "x");
    writeFileSync(path.join(home, "secret"), "x");
    symlinkSync(path.join(home, "secret"), path.join(staging, "link"));
    const chrome = await scriptedChrome([["T1", "https://shop.example/"]]);
    const c = await (await relayTo(chrome, { home })).connect(KEY);
    const { sessionId } = await c.send("Target.attachToTarget", { targetId: "T1", flatten: true });
    const upload = (...files: string[]) => c.send("DOM.setFileInputFiles", { files, backendNodeId: 1 }, String(sessionId));
    await upload(path.join(staging, "invoice.pdf"));
    for (const bad of [path.join(home, "secret"), path.join(staging, "link"), path.join(staging, "..", "..", "secret"), "invoice.pdf"]) await expect(upload(bad), bad).rejects.toThrow(/Downloads\/Azaris/);
    await expect(upload(path.join(staging, "invoice.pdf"), path.join(home, "secret"))).rejects.toThrow();
    expect(chrome.reached("DOM.setFileInputFiles")).toHaveLength(1);
    await c.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: path.join(home, "Library", "LaunchAgents") });
    expect(chrome.reached("Browser.setDownloadBehavior")[0]!.params).toEqual({ behavior: "allow", downloadPath: staging });
  });

  it("a page's own cookies, never another site's or Azaris's", async () => {
    const chrome = await scriptedChrome([["T1", "https://shop.example/"]]);
    chrome.answers["Network.getCookies"] = () => ({ cookies: [{ name: "a", domain: "shop.example" }, { name: "s", domain: ".azaris.ai" }] });
    const c = await (await relayTo(chrome)).connect(KEY);
    const { sessionId } = await c.send("Target.attachToTarget", { targetId: "T1", flatten: true });
    expect(await c.send("Network.getCookies", { urls: ["https://bank.example/", "https://azaris.ai/"] }, String(sessionId))).toEqual({ cookies: [{ name: "a", domain: "shop.example" }] });
    expect(chrome.reached("Network.getCookies")[0]!.params).toEqual({});
  });

  it("can't read one command's answer as another's", async () => {
    const chrome = await scriptedChrome([["T1", "https://azaris.ai/"]]);
    const { port } = await relayTo(chrome);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/agent/${KEY}/devtools/browser`);
    cleanups.push(() => ws.close());
    await new Promise((r) => ws.once("open", r));
    const got: { id: number; error?: unknown; result?: { targetInfos?: unknown[] } }[] = [];
    ws.on("message", (raw) => got.push(JSON.parse(String(raw))));
    ws.send(JSON.stringify({ id: 5, method: "Target.getTargets" }));
    ws.send(JSON.stringify({ id: 5, method: "Browser.getVersion" }));
    ws.send(JSON.stringify({ id: 1_500_000_000, method: "Browser.getVersion" }));
    await expect.poll(() => got.length).toBe(3);
    expect(got.find((m) => m.result)?.result?.targetInfos).toEqual([]);
    expect(got.filter((m) => m.error)).toHaveLength(2);
  });
});

describe("pages an agent doesn't get", () => {
  it("aren't listed, attached to, closed or gone back to", async () => {
    const chrome = await scriptedChrome([["ok", "https://shop.example/"], ["own", "https://azaris.ai/app"], ["local", "http://localhost:3000/"], ["settings", "chrome://settings/"], ["file", "file:///Users/x/"]]);
    chrome.answers["Page.getNavigationHistory"] = () => ({ currentIndex: 1, entries: [{ id: 1, url: "https://azaris.ai/app" }, { id: 2, url: "https://shop.example/" }] });
    const { port, connect } = await relayTo(chrome);
    const c = await connect(KEY);
    expect(await ids(c)).toEqual(["ok"]);
    for (const id of ["own", "local", "settings", "file"]) {
      for (const method of ["Target.attachToTarget", "Target.closeTarget", "Target.activateTarget", "Target.getTargetInfo"]) await expect(c.send(method, { targetId: id, flatten: true }), `${method} ${id}`).rejects.toThrow();
    }
    for (const method of ["Target.attachToTarget", "Target.closeTarget", "Target.activateTarget"]) expect(chrome.reached(method)).toEqual([]);
    const list = await new Promise<{ id: string; webSocketDebuggerUrl?: string }[]>((resolve) =>
      http.get({ host: "127.0.0.1", port, path: `/agent/${KEY}/json/list`, agent: false }, (res) => {
        let t = "";
        res.on("data", (d) => (t += d));
        res.on("end", () => resolve(JSON.parse(t)));
      }),
    );
    expect(list).toEqual([{ id: "ok", type: "page", url: "https://shop.example/" }]);
    const { sessionId } = await c.send("Target.attachToTarget", { targetId: "ok", flatten: true });
    await expect(c.send("Page.navigateToHistoryEntry", { entryId: 1 }, String(sessionId))).rejects.toThrow(/Azaris's own pages/);
    await c.send("Page.navigateToHistoryEntry", { entryId: 2 }, String(sessionId));
    expect(chrome.reached("Page.navigateToHistoryEntry")).toHaveLength(1);
  });

  it("take the tab away when it moves to one, a redirect or a link", async () => {
    const chrome = await scriptedChrome([["T1", "https://shop.example/"]]);
    const c = await (await relayTo(chrome)).connect(KEY);
    const { sessionId } = await c.send("Target.attachToTarget", { targetId: "T1", flatten: true });
    const sid = String(sessionId);
    const events: string[] = [];
    c.on("Target.detachedFromTarget", (p) => events.push(`detached ${(p as { sessionId: string }).sessionId}`));
    c.on("Page.loadEventFired", () => events.push("load"), sid);
    // It can't stop the relay from watching.
    await c.send("Page.disable", {}, sid);
    expect(chrome.reached("Page.disable")).toEqual([]);
    const hanging = c.send("Runtime.evaluate", { expression: "hang" }, sid);
    chrome.targets.get("T1")!.url = "https://azaris.ai/app";
    chrome.emit("Page.frameNavigated", { frame: { id: "T1", url: "https://azaris.ai/app" } }, sid);
    chrome.emit("Page.loadEventFired", {}, sid);
    await expect(hanging).rejects.toThrow(/Azaris's own pages/);
    const before = chrome.reached("Runtime.evaluate").length;
    await expect(c.send("Runtime.evaluate", { expression: "document.body.innerText" }, sid)).rejects.toThrow(/Azaris's own pages/);
    expect(chrome.reached("Runtime.evaluate")).toHaveLength(before);
    expect(events).toEqual([`detached ${sid}`]);
    expect(chrome.reached("Target.detachFromTarget")).toHaveLength(1);
    await expect(c.send("Target.attachToTarget", { targetId: "T1", flatten: true })).rejects.toThrow(/Azaris's own pages/);
  });

  it("don't include a new tab that hasn't loaded anything yet", async () => {
    const chrome = await scriptedChrome([["T1", ""]]);
    // What Chrome answers for a frame with no document of its own yet.
    chrome.answers["Page.getFrameTree"] = () => ({ frameTree: { frame: { id: "T1", url: ":" } } });
    const c = await (await relayTo(chrome)).connect(KEY);
    const sid = String((await c.send("Target.attachToTarget", { targetId: "T1", flatten: true })).sessionId);
    await expect.poll(() => chrome.reached("Page.getFrameTree").length).toBe(1);
    await c.send("Browser.getVersion");
    expect(await c.send("Runtime.evaluate", { expression: "1" }, sid)).toEqual({ result: { value: "page text" } });
  });

  it("aren't reached through a frame Chrome attaches by itself", async () => {
    const chrome = await scriptedChrome([["T1", "https://shop.example/"]]);
    const c = await (await relayTo(chrome)).connect(KEY);
    const sid = String((await c.send("Target.attachToTarget", { targetId: "T1", flatten: true })).sessionId);
    const frames: string[] = [];
    c.on("Target.attachedToTarget", (p) => frames.push((p as { sessionId: string }).sessionId), sid);
    chrome.emit("Target.attachedToTarget", { sessionId: "F1", targetInfo: { targetId: "F1", type: "iframe", url: "https://azaris.ai/embed" }, waitingForDebugger: true }, sid);
    chrome.emit("Target.attachedToTarget", { sessionId: "F2", targetInfo: { targetId: "F2", type: "iframe", url: "https://pay.example/" }, waitingForDebugger: false }, sid);
    await expect.poll(() => frames).toEqual(["F2"]);
    await expect(c.send("Runtime.evaluate", { expression: "1" }, "F1")).rejects.toThrow();
    // Not left paused behind the agent's back.
    expect(chrome.reached("Runtime.runIfWaitingForDebugger").map((x) => x.sessionId)).toEqual(["F1"]);
  });
});

describe("an agent without a key", () => {
  it("sees the tabs it opened and their popups, never another agent's or the owner's", async () => {
    const chrome = await scriptedChrome([["owner", "https://bank.example/"]]);
    const { port, connect } = await relayTo(chrome);
    const c = await connect(null);
    const heard: string[] = [];
    c.on("Target.targetCreated", (p) => heard.push((p as { targetInfo: Target }).targetInfo.targetId));
    await c.send("Target.setDiscoverTargets", { discover: true });
    expect(await ids(c)).toEqual([]);
    await expect(c.send("Target.attachToTarget", { targetId: "owner", flatten: true })).rejects.toThrow(/No target/);
    await expect(c.send("Target.closeTarget", { targetId: "owner" })).rejects.toThrow(/No target/);
    const { targetId } = await c.send("Target.createTarget", { url: "https://shop.example/" });
    chrome.add("popup", "https://login.example/", String(targetId));
    chrome.add("later", "https://mail.example/");
    expect(await ids(c)).toEqual([targetId, "popup"]);
    expect(heard).toEqual([targetId, "popup"]);
    // A reconnect keeps them.
    c.close();
    expect(await ids(await connect(null))).toEqual([targetId, "popup"]);
    const list = await new Promise<string>((resolve) => http.get({ host: "127.0.0.1", port, path: "/json/list", agent: false }, (res) => res.on("data", (d) => resolve(String(d)))));
    expect((JSON.parse(list) as { id: string }[]).map((t) => t.id)).toEqual([targetId, "popup"]);
  });
});

function findTestBrowser(): string | null {
  const env = process.env.AZARIS_TEST_CHROME;
  if (env && existsSync(env)) return env;
  const pw = path.join(homedir(), "Library", "Caches", "ms-playwright");
  try {
    for (const d of readdirSync(pw).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      const bin = path.join(pw, d, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
      if (existsSync(bin)) return bin;
    }
  } catch {
    /* no playwright cache */
  }
  return null;
}
const browser = findTestBrowser();

describe.skipIf(!browser)("on a real Chrome (headless)", () => {
  const real = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "azg-chrome-"));
    cleanups.push(() => removeProfile(dir));
    const chrome = () => {
      const c = new ProfileFallback({ userDataDir: dir, home: dir, log: () => {}, chromePath: browser, copyProfile: false, extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu"] });
      cleanups.push(() => c.stop({ quitAgentChrome: true }));
      return c;
    };
    return { dir, chrome };
  };

  it("an agent works in a tab, and loses it when the page sends it to this Mac's localhost", async () => {
    const server = createServer((_, res) => res.setHeader("content-type", "text/html").end("<title>secret</title>secret"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => (server.closeAllConnections(), server.close(r))));
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const c = await (await relayTo(real().chrome())).connect(KEY);
    const { targetId } = await c.send("Target.createTarget", { url: "data:text/html,<title>Shop</title>" });
    const sid = String((await c.send("Target.attachToTarget", { targetId, flatten: true })).sessionId);
    const title = () => c.send("Runtime.evaluate", { expression: "document.title" }, sid).then((r) => r.result.value as string);
    await expect.poll(title).toBe("Shop");
    await expect(c.send("Page.navigate", { url: local }, sid)).rejects.toThrow(/localhost/);
    const seen: string[] = [];
    await c.send("Runtime.evaluate", { expression: `location.href = ${JSON.stringify(local)}` }, sid);
    await expect
      .poll(async () => {
        try {
          seen.push(await title());
          return "still there";
        } catch (err) {
          return (err as Error).message;
        }
      })
      .toMatch(/localhost/);
    expect(seen).not.toContain("secret");
    expect(await ids(c)).not.toContain(targetId);
  }, 30_000);

  it("Azaris doesn't open in Agent Chrome, and a copied login there is gone before an agent gets it", async () => {
    const { chrome } = real();
    /** A page on azaris.ai with no network, to look at what the profile keeps for it. */
    const azarisPage = async (conn: CdpConnection) => {
      const { targetId } = await conn.send("Target.createTarget", { url: "about:blank" });
      const sid = String((await conn.send("Target.attachToTarget", { targetId, flatten: true })).sessionId);
      const run = (expression: string) => conn.send("Runtime.evaluate", { expression }, sid).then((r) => r.result.value);
      const nav = (await conn.send("Page.navigate", { url: "https://azaris.ai/" }, sid)) as { errorText?: string };
      conn.on("Fetch.requestPaused", (p) => void conn.send("Fetch.fulfillRequest", { requestId: (p as { requestId: string }).requestId, responseCode: 200, body: "" }, sid).catch(() => {}), sid);
      await conn.send("Fetch.enable", {}, sid);
      await conn.send("Page.navigate", { url: "https://azaris.ai/" }, sid);
      await expect.poll(() => run("location.origin")).toBe("https://azaris.ai");
      return { nav, run };
    };
    const first = chrome();
    const a = await CdpConnection.connect(await first.endpoint());
    const page = await azarisPage(a);
    expect(page.nav.errorText).toBe("net::ERR_NAME_NOT_RESOLVED");
    await page.run("localStorage.setItem('token', 'owner')");
    const expires = Date.now() / 1000 + 86_400;
    await a.send("Storage.setCookies", { cookies: [{ name: "sb-auth", value: "owner", domain: ".azaris.ai", path: "/", secure: true, expires }, { name: "shop", value: "kept", domain: "shop.example", path: "/", expires }] });
    await new Promise((r) => setTimeout(r, 500));
    a.close();
    await first.stop({ quitAgentChrome: true });

    const b = await CdpConnection.connect(await chrome().endpoint());
    const { cookies } = await b.send("Storage.getCookies");
    expect((cookies as { name: string }[]).map((c) => c.name)).toEqual(["shop"]);
    expect(await (await azarisPage(b)).run("localStorage.getItem('token')")).toBeNull();
    b.close();
  }, 60_000);
});
