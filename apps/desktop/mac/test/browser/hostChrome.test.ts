// Agent Chrome for hosted agents: the CDP relay, the live view's proxy-only
// gate, and (with a real headless Chrome, when one is installed) the live
// view end to end: frames out, a click in, the page reacting.

import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import http, { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { createHostChrome, fromPlatformProxy, LIVE_VIEW_HEADER, LIVE_VIEW_KEY_HEADER, CHROME_PAUSED_MESSAGE, type HostChrome } from "../../src/browser/hostChrome";
import { AgentChromes } from "../../src/browser/agentChromes";
import { CdpConnection } from "../../src/browser/cdpSocket";
import { PROBE_EVERY, STEP_MS, STILL_AFTER, STILL_EVERY } from "../../src/browser/liveView";
import { ProfileFallback } from "../../src/browser/profileCopy";
import { removeProfile } from "./removeProfile";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function started(chrome: { endpoint(): Promise<string> }): Promise<HostChrome> {
  const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome, cdpPort: 0, viewPort: 0 });
  cleanups.push(() => hc.stop());
  return hc.start().then(() => hc);
}

function get(port: number, headers: Record<string, string>, path = "/"): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path, headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
  });
}

describe("the live view answers only the platform's proxy", () => {
  it("wants the marker, no Origin, and a loopback Host", () => {
    expect(fromPlatformProxy({ [LIVE_VIEW_HEADER]: "1", host: "127.0.0.1:39223" })).toBe(true);
    expect(fromPlatformProxy({ host: "127.0.0.1:39223" })).toBe(false);
    expect(fromPlatformProxy({ [LIVE_VIEW_HEADER]: "1", host: "127.0.0.1:39223", origin: "https://evil.example" })).toBe(false);
    expect(fromPlatformProxy({ [LIVE_VIEW_HEADER]: "1", host: "rebound.evil.example:39223" })).toBe(false);
  });

  it("serves the page to the proxy and nothing to anyone else", async () => {
    const hc = await started({ endpoint: () => Promise.reject(new Error("no chrome")) });
    const { view } = hc.ports();
    const ok = await get(view, { [LIVE_VIEW_HEADER]: "1", [LIVE_VIEW_KEY_HEADER]: hc.viewKey() });
    expect(ok.status).toBe(200);
    expect(ok.body).toContain("Chrome on your Mac");
    expect((await get(view, {})).status).toBe(403);
    expect((await get(view, { [LIVE_VIEW_HEADER]: "1", [LIVE_VIEW_KEY_HEADER]: hc.viewKey(), origin: "https://evil.example" })).status).toBe(403);
    // A web page's websocket (no marker) never upgrades.
    const ws = new WebSocket(`ws://127.0.0.1:${view}/ws`, { headers: { origin: "https://evil.example" } });
    await expect(new Promise((resolve, reject) => (ws.on("open", resolve), ws.on("error", reject)))).rejects.toThrow();
  });
});

describe("the live view's key", () => {
  it("is asked of every request", async () => {
    const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome: { endpoint: () => Promise.reject(new Error("no chrome")) }, cdpPort: 0, viewPort: 0 });
    cleanups.push(() => hc.stop());
    await hc.start();
    const { view } = hc.ports();
    const marker = { [LIVE_VIEW_HEADER]: "1" };
    expect((await get(view, marker)).status).toBe(403);
    // The marker alone is what any program here, or an agent in the VM, can send.
    expect((await get(view, marker)).status).toBe(403);
    expect((await get(view, { ...marker, [LIVE_VIEW_KEY_HEADER]: "x".repeat(43) })).status).toBe(403);
    const ws = new WebSocket(`ws://127.0.0.1:${view}/ws`, { headers: marker });
    await expect(new Promise((resolve, reject) => (ws.on("open", resolve), ws.on("error", reject)))).rejects.toThrow();
    expect((await get(view, { ...marker, [LIVE_VIEW_KEY_HEADER]: hc.viewKey() })).status).toBe(200);
  });
});

describe("the CDP relay", () => {
  it("answers 502 when Agent Chrome can't open", async () => {
    const hc = await started({ endpoint: () => Promise.reject(new Error("Google Chrome isn't installed")) });
    expect(await get(hc.ports().cdp, {}, "/json/version")).toMatchObject({ status: 502 });
  });
});

function findTestBrowser(): string | null {
  const env = process.env.AZARIS_TEST_CHROME;
  if (env && existsSync(env)) return env;
  const pw = path.join(homedir(), "Library", "Caches", "ms-playwright");
  try {
    for (const d of readdirSync(pw).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const arch of ["chrome-mac-arm64", "chrome-mac", "chrome-mac-x64"]) {
        const bin = path.join(pw, d, arch, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
        if (existsSync(bin)) return bin;
      }
    }
  } catch {
    /* no playwright cache */
  }
  for (const bin of ["/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

const browser = findTestBrowser();

// One button filling the page: a click anywhere lands on it.
const PAGE = `<!doctype html><title>Before</title><style>html,body{margin:0}button{width:100vw;height:100vh}</style>
<button onclick="document.title='Clicked'">Press</button>`;

describe.skipIf(!browser)("live view end to end (headless Chrome)", () => {
  let server: Server;
  let site = "";
  let dir = "";
  let hc: HostChrome;

  beforeAll(async () => {
    server = createServer((_, res) => res.setHeader("content-type", "text/html").end(PAGE));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    dir = mkdtempSync(path.join(tmpdir(), "azh-chrome-"));
    const chrome = new ProfileFallback({
      userDataDir: dir,
      home: dir,
      log: () => {},
      chromePath: browser,
      copyProfile: false,
      extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu", "--window-size=1000,700"],
    });
    hc = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, chrome, loopback: true, cdpPort: 0, viewPort: 0 });
    await hc.start();
  }, 30_000);

  afterAll(async () => {
    await hc?.stop();
    await new Promise<void>((r) => server?.close(() => r()));
    if (dir) await removeProfile(dir);
  }, 60_000);

  it("an agent reaches Chrome through the relay", async () => {
    const v = await new Promise<{ Browser?: string; webSocketDebuggerUrl?: string }>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port: hc.ports().cdp, path: "/json/version" }, (res) => {
          let b = "";
          res.on("data", (c) => (b += c));
          res.on("end", () => resolve(JSON.parse(b)));
        })
        .on("error", reject);
    });
    expect(v.Browser).toMatch(/Chrome/);
    // Chrome builds the socket URL from the Host the agent used: the relay's.
    expect(v.webSocketDebuggerUrl).toContain(`127.0.0.1:${hc.ports().cdp}/devtools/browser/`);
  }, 30_000);

  it("streams the agent's tab and takes the owner's click", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${hc.ports().view}/ws`, { headers: { [LIVE_VIEW_HEADER]: "1", [LIVE_VIEW_KEY_HEADER]: hc.viewKey() } });
    const msgs: { type: string; [k: string]: unknown }[] = [];
    const waiters: (() => void)[] = [];
    ws.on("message", (raw) => {
      msgs.push(JSON.parse(String(raw)));
      for (const w of waiters.splice(0)) w();
    });
    const until = async (pred: () => boolean, ms = 15_000) => {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error(`timed out; got ${msgs.map((m) => (m.type === "frame" ? "frame" : JSON.stringify(m))).join(" | ")}`);
        await new Promise<void>((r) => (waiters.push(r), setTimeout(r, 200)));
      }
    };
    await new Promise((r) => ws.on("open", r));
    await until(() => msgs.some((m) => m.type === "frame"));
    ws.send(JSON.stringify({ type: "nav", action: "go", url: site }));
    await until(() => msgs.some((m) => m.type === "tabs" && (m.tabs as { title: string; active: boolean }[]).some((t) => t.active && t.title === "Before")));
    // Click once the loaded page has painted, as a person would.
    const painted = msgs.filter((m) => m.type === "frame").length;
    await until(() => msgs.filter((m) => m.type === "frame").length > painted, 3000).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    const frame = msgs.filter((m) => m.type === "frame").at(-1)!;
    expect(frame.width).toBeGreaterThan(0);
    expect(String(frame.data).length).toBeGreaterThan(100);
    // Under load the first click can land before the page takes input: click
    // again until it reacts, as a person would.
    const clicked = () => msgs.some((m) => m.type === "tabs" && (m.tabs as { title: string }[]).some((t) => t.title === "Clicked"));
    for (let i = 0; i < 10 && !clicked(); i++) {
      ws.send(JSON.stringify({ type: "mouse", event: "mousePressed", x: 0.5, y: 0.5, button: "left", clickCount: 1 }));
      ws.send(JSON.stringify({ type: "mouse", event: "mouseReleased", x: 0.5, y: 0.5, button: "left", clickCount: 1 }));
      await until(clicked, 1500).catch(() => {});
    }
    await until(clicked, 8000).catch(() => {});
    expect(clicked()).toBe(true);
    ws.close();
  }, 60_000);
});

type Msg = { type: string; [k: string]: unknown };
type Tab = { id: string; title: string; url: string; active: boolean };

/** A live-view websocket as the web panel opens it, with a wait for what it's sent. */
async function viewer(hc: HostChrome) {
  const ws = new WebSocket(`ws://127.0.0.1:${hc.ports().view}/ws`, { headers: { [LIVE_VIEW_HEADER]: "1", [LIVE_VIEW_KEY_HEADER]: hc.viewKey() } });
  const msgs: Msg[] = [];
  ws.on("message", (raw) => msgs.push(JSON.parse(String(raw))));
  await new Promise((r) => ws.on("open", r));
  const tabs = () => msgs.filter((m) => m.type === "tabs").at(-1) as { tabs: Tab[]; following: boolean } | undefined;
  return {
    ws,
    msgs,
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    tabs,
    shown: () => tabs()?.tabs.find((t) => t.active),
    async until(pred: () => boolean, ms = 15_000) {
      const end = Date.now() + ms;
      while (!pred()) {
        if (Date.now() > end) throw new Error(`timed out; last tabs ${JSON.stringify(tabs())}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    close: () => new Promise<void>((r) => (ws.once("close", () => r()), ws.close())),
  };
}

describe.skipIf(!browser)("which tab the live view shows (headless Chrome)", () => {
  let server: Server;
  let site = "";
  let dir = "";
  let chrome: ProfileFallback;
  let hc: HostChrome;
  let agent: CdpConnection;

  beforeAll(async () => {
    server = createServer((req, res) => res.setHeader("content-type", "text/html").end(`<!doctype html><title>${(req.url ?? "/").slice(1) || "Home"}</title>`));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    dir = mkdtempSync(path.join(tmpdir(), "azh-tabs-"));
    chrome = new ProfileFallback({
      userDataDir: dir,
      home: dir,
      log: () => {},
      chromePath: browser,
      copyProfile: false,
      extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu", "--window-size=1000,700"],
    });
    hc = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, chrome, loopback: true, cdpPort: 0, viewPort: 0 });
    await hc.start();
    agent = await CdpConnection.connect(await chrome.endpoint());
  }, 30_000);

  afterAll(async () => {
    agent?.close();
    await hc?.stop();
    await new Promise<void>((r) => server?.close(() => r()));
    if (dir) await removeProfile(dir);
  }, 60_000);

  /** The agent opens a page in a tab of its own and brings it forward. */
  const agentOpens = async (title: string) => {
    const { targetId } = await agent.send("Target.createTarget", { url: site + title });
    await agent.send("Target.activateTarget", { targetId });
    return String(targetId);
  };

  it("opens on the tab used last, not the first one Chrome lists", async () => {
    await agentOpens("Extension");
    const agentTab = await agentOpens("Agent");
    await new Promise((r) => setTimeout(r, 300));
    // Something else opens a tab, then the agent goes back to its own.
    await agentOpens("Stray");
    await agent.send("Target.activateTarget", { targetId: agentTab });
    await new Promise((r) => setTimeout(r, 300));
    const v = await viewer(hc);
    await v.until(() => v.shown()?.title === "Agent");
    expect(v.tabs()!.following).toBe(true);
    await v.close();
  }, 30_000);

  it("keeps the owner's tab across views, and a new tab doesn't take it over", async () => {
    const v = await viewer(hc);
    await v.until(() => !!v.shown());
    const stray = v.tabs()!.tabs.find((t) => t.title === "Stray")!;
    v.send({ type: "tab", id: stray.id });
    await v.until(() => v.shown()?.title === "Stray" && v.tabs()!.following === false);
    await agentOpens("Later");
    await new Promise((r) => setTimeout(r, 800));
    expect(v.shown()?.title).toBe("Stray");
    await v.close();
    // The panel reopens (or reloads): the owner's tab, not the agent's newest.
    const again = await viewer(hc);
    await again.until(() => !!again.shown());
    expect(again.shown()?.title).toBe("Stray");
    expect(again.tabs()!.following).toBe(false);
    // "Follow agent": back to the tab used last.
    again.send({ type: "follow" });
    await again.until(() => again.shown()?.title === "Later" && again.tabs()!.following === true);
    await again.close();
  }, 30_000);

  it("clicking in the shown tab takes it over; a popup it opens is shown", async () => {
    const v = await viewer(hc);
    await v.until(() => v.shown()?.title === "Later" && v.tabs()!.following === true);
    v.send({ type: "key", event: "keyDown", key: "a", code: "KeyA", text: "a", keyCode: 65 });
    await v.until(() => v.tabs()!.following === false);
    await agentOpens("Another");
    await new Promise((r) => setTimeout(r, 800));
    expect(v.shown()?.title).toBe("Later");
    // The shown tab opens a sign-in window: it comes up in the view.
    const later = v.shown()!.id;
    const { sessionId } = await agent.send("Target.attachToTarget", { targetId: later, flatten: true });
    await agent.send("Runtime.evaluate", { expression: `window.open(${JSON.stringify(site + "Popup")})`, userGesture: true }, String(sessionId));
    await v.until(() => v.shown()?.title === "Popup");
    // It closes when the sign-in is done: back to the tab that opened it.
    await agent.send("Target.closeTarget", { targetId: v.shown()!.id });
    await v.until(() => v.shown()?.title === "Later");
    expect(v.tabs()!.following).toBe(false);
    await v.close();
  }, 30_000);

  it("opens a new tab from the toolbar and closes one", async () => {
    const v = await viewer(hc);
    await v.until(() => !!v.shown());
    const before = v.tabs()!.tabs.length;
    const was = v.shown()!;
    // "+" then an address typed straight away: it goes to the new tab.
    v.send({ type: "new" });
    v.send({ type: "nav", action: "go", url: site + "Typed" });
    await v.until(() => v.tabs()!.tabs.length === before + 1 && v.shown()?.title === "Typed");
    expect(v.tabs()!.tabs.find((t) => t.id === was.id)?.title).toBe(was.title);
    const typed = v.shown()!.id;
    v.send({ type: "close", id: typed });
    await v.until(() => !v.tabs()!.tabs.some((t) => t.id === typed) && !!v.shown());
    // Their tab is gone, so the view follows the agent again.
    expect(v.tabs()!.following).toBe(true);
    v.send({ type: "new", url: site + "Direct" });
    await v.until(() => v.shown()?.title === "Direct" && v.tabs()!.following === false);
    await v.close();
  }, 30_000);
});

// A passkey request as a site makes one, from the agent's side: how it ended
// (an error's name, or "resolved") and how long it took. A request nothing
// answers (headless Chrome has no passkey sheet) ends at the 1.5 s abort.
const PASSKEY = (opts: string) => `(async () => {
  const t0 = performance.now();
  try {
    await navigator.credentials.get({ ${opts}, signal: AbortSignal.timeout(1500) });
    return { how: "resolved", ms: performance.now() - t0 };
  } catch (e) {
    return { how: e.name, ms: performance.now() - t0 };
  }
})()`;
const PUBLIC_KEY = "publicKey: { challenge: new Uint8Array(16), timeout: 60000, userVerification: 'preferred' }";

describe.skipIf(!browser)("no passkeys while a view shows the tab (headless Chrome)", () => {
  let server: Server;
  let site = "";
  let dir = "";
  let chrome: ProfileFallback;
  let hc: HostChrome;
  let agent: CdpConnection;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const name = (req.url ?? "/").slice(1) || "Home";
      // A sign-in page whose form is in a same-origin frame.
      const frame = name === "Framed" ? `<iframe src="/Inner"></iframe>` : "";
      res.setHeader("content-type", "text/html").end(`<!doctype html><title>${name}</title>${frame}`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    // localhost: WebAuthn takes no IP address as the site.
    site = `http://localhost:${(server.address() as AddressInfo).port}/`;
    dir = mkdtempSync(path.join(tmpdir(), "azh-passkey-"));
    chrome = new ProfileFallback({
      userDataDir: dir,
      home: dir,
      log: () => {},
      chromePath: browser,
      copyProfile: false,
      extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu", "--window-size=1000,700"],
    });
    hc = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, chrome, loopback: true, cdpPort: 0, viewPort: 0 });
    await hc.start();
    agent = await CdpConnection.connect(await chrome.endpoint());
  }, 30_000);

  afterAll(async () => {
    agent?.close();
    await hc?.stop();
    await new Promise<void>((r) => server?.close(() => r()));
    if (dir) await removeProfile(dir);
  }, 60_000);

  it("a site's passkey request fails at once while shown, and works again once the view closes", async () => {
    const { targetId } = await agent.send("Target.createTarget", { url: site + "Framed" });
    await agent.send("Target.activateTarget", { targetId });
    const { sessionId } = await agent.send("Target.attachToTarget", { targetId, flatten: true });
    const page = String(sessionId);
    const run = async (expression: string) =>
      (await agent.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, page)).result.value as { how: string; ms: number } | boolean;
    const passkey = () => run(PASSKEY(PUBLIC_KEY)) as Promise<{ how: string; ms: number }>;
    // The same request from the same-origin frame (its own realm).
    const inFrame = async () =>
      ((await run(`frames[0].eval(${JSON.stringify(PASSKEY(PUBLIC_KEY))})`)) as { how: string }).how;
    const reload = async () => {
      await agent.send("Page.enable", {}, page);
      const loaded = new Promise<void>((r) => {
        const off = agent.on("Page.loadEventFired", () => (off(), r()), page);
      });
      await agent.send("Page.reload", {}, page);
      await loaded;
    };

    // No view: the request waits for a passkey sheet (here, until the site gives up).
    expect((await passkey()).how).toBe("TimeoutError");

    const v = await viewer(hc);
    await v.until(() => v.shown()?.title === "Framed");
    // The page that was already open, then after it loads again.
    await expect.poll(async () => (await passkey()).how, { timeout: 5000 }).toBe("NotAllowedError");
    expect((await passkey()).ms).toBeLessThan(1000);
    expect(await run("PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()")).toBe(false);
    expect(await run("PublicKeyCredential.isConditionalMediationAvailable()")).toBe(false);
    expect(await inFrame()).toBe("NotAllowedError");
    await reload();
    expect((await passkey()).how).toBe("NotAllowedError");
    expect(await inFrame()).toBe("NotAllowedError");
    // Anything but a passkey goes through: a saved-password request resolves.
    expect((await run(PASSKEY("password: true"))) as { how: string }).toMatchObject({ how: "resolved" });

    // The view closes: the page that's open gets its passkeys back, and so does the next one.
    await v.close();
    await expect.poll(async () => (await passkey()).how, { timeout: 5000 }).toBe("TimeoutError");
    expect(await inFrame()).toBe("TimeoutError");
    await reload();
    expect((await passkey()).how).toBe("TimeoutError");
    expect(await run("PublicKeyCredential.isConditionalMediationAvailable()")).toBe(true);
  }, 60_000);

  it("a page back from the back/forward cache follows the view too", async () => {
    let page = "";
    let why = "";
    const run = async (expression: string) => (await agent.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, page)).result.value;
    const passkey = async () => ((await run(PASSKEY(PUBLIC_KEY))) as { how: string }).how;
    const at = (name: string) => expect.poll(() => run("location.pathname + document.readyState").catch(() => ""), { timeout: 5000 }).toBe(`/${name}complete`);
    const open = async (name: string) => {
      const { targetId } = await agent.send("Target.createTarget", { url: site + name });
      await agent.send("Target.activateTarget", { targetId });
      page = String((await agent.send("Target.attachToTarget", { targetId, flatten: true })).sessionId);
      await agent.send("Page.enable", {}, page);
      agent.on("Page.backForwardCacheNotUsed", (e) => (why = JSON.stringify((e as { notRestoredExplanations: unknown }).notRestoredExplanations)), page);
      await at(name);
    };
    const go = async (name: string) => {
      await run("window.cached = 1");
      await agent.send("Page.navigate", { url: site + name }, page);
      await at(name);
    };
    // Back; whether the page came out of the cache (its script state is still there).
    const back = async (name: string) => {
      await run("history.back()");
      await at(name);
      return (await run("window.cached")) === 1;
    };
    // Chrome may empty the cache at any moment, for reasons of its own. Then
    // there's nothing to see yet: again, in a new tab.
    const fromCache = async (half: () => Promise<boolean>) => {
      for (let i = 0; i < 5; i++) if (await half()) return;
      expect.fail(`never from the cache: ${why}`);
    };

    // Loaded with no view; the view comes on the next page; Back to it.
    await fromCache(async () => {
      await open("Before");
      await go("After");
      const v = await viewer(hc);
      await v.until(() => v.shown()?.title === "After");
      await expect.poll(passkey, { timeout: 5000 }).toBe("NotAllowedError");
      const cached = await back("Before");
      if (cached) await expect.poll(passkey, { timeout: 5000 }).toBe("NotAllowedError");
      await v.close();
      return cached;
    });

    // Shown, left in the cache, and the view closes on the next page: Back gets passkeys.
    await fromCache(async () => {
      await open("Shown");
      const v = await viewer(hc);
      await v.until(() => v.shown()?.title === "Shown");
      await expect.poll(passkey, { timeout: 5000 }).toBe("NotAllowedError");
      await go("Later");
      await v.close();
      await expect.poll(passkey, { timeout: 5000 }).toBe("TimeoutError");
      const cached = await back("Shown");
      if (cached) expect(await passkey()).toBe("TimeoutError");
      return cached;
    });
  }, 60_000);
});

describe("which Chrome agents get", () => {
  const KEY = "k".repeat(32);

  it("is the owner's own when they chose it and the extension is there, else Agent Chrome; with no key, only ever the shared one", async () => {
    const agentChrome = createServer((_, res) => res.setHeader("content-type", "application/json").end('{"Browser":"Agent Chrome"}'));
    await new Promise<void>((r) => agentChrome.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => agentChrome.close(r)));
    const endpoint = async () => `ws://127.0.0.1:${(agentChrome.address() as AddressInfo).port}/devtools/browser/x`;
    let everyday = false;
    let connected = true;
    const backend = { connected: () => connected, onRaw: () => () => {}, rawRequest: async () => ({ targets: [] }) };
    const agents = new AgentChromes({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, make: () => ({ endpoint, call: async () => [], stop: async () => {}, reimport: async () => null }) });
    const hc = createHostChrome({
      userDataDir: "/nonexistent",
      home: "/nonexistent",
      log: () => {},
      chrome: { endpoint },
      agents,
      everyday: { enabled: () => everyday, backend },
      cdpPort: 0,
      viewPort: 0,
    });
    await hc.start();
    cleanups.push(() => hc.stop());
    const version = async (path = `/agent/${KEY}/json/version`) => (JSON.parse((await get(hc.ports().cdp, {}, path)).body) as { Browser: string }).Browser;
    expect(await version()).toBe("Agent Chrome");
    everyday = true;
    expect(await version()).toMatch(/yours/);
    expect(await version("/json/version")).toBe("Agent Chrome");
    connected = false; // the extension went away: back to Agent Chrome
    expect(await version()).toBe("Agent Chrome");
  });

  it("never says where Your Chrome's own endpoint is", async () => {
    const backend = { connected: () => true, onRaw: () => () => {}, rawRequest: async () => ({ targets: [] }) };
    const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome: { endpoint: () => Promise.reject(new Error("no")) }, everyday: { enabled: () => true, backend }, cdpPort: 0, viewPort: 0 });
    await hc.start();
    cleanups.push(() => hc.stop());
    const { body } = await get(hc.ports().cdp, { host: "192.168.5.2:39222" }, `/agent/${KEY}/json/version`);
    expect((JSON.parse(body) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl).toBe(`ws://192.168.5.2:39222/agent/${KEY}/devtools/browser/azaris`);
  });
});

describe("Pause and the Websites switch", () => {
  it("end the agents' connections and live views, and refuse new ones until they're back on", async () => {
    const chrome = await unpaintedChrome();
    let on = true;
    const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome, allowed: () => on, cdpPort: 0, viewPort: 0 });
    cleanups.push(() => hc.stop());
    await hc.start();
    const relay = `ws://127.0.0.1:${hc.ports().cdp}/devtools/browser`;
    const agent = await CdpConnection.connect(relay);
    expect(await agent.send("Target.getTargets")).toEqual({ targetInfos: [] });
    const v = await viewer(hc);
    hc.refresh();
    await new Promise((r) => setTimeout(r, 50));
    expect(agent.isClosed()).toBe(false);

    on = false;
    hc.refresh();
    await expect.poll(() => agent.isClosed()).toBe(true);
    await v.until(() => v.msgs.some((m) => m.type === "error" && m.message === CHROME_PAUSED_MESSAGE), 2000);
    await expect.poll(() => hc.liveViews()).toBe(0);
    await expect(CdpConnection.connect(relay)).rejects.toThrow(/503/);
    expect((await get(hc.ports().cdp, {}, "/json/version")).status).toBe(503);
    const again = await viewer(hc);
    await again.until(() => again.msgs.some((m) => m.type === "error" && m.message === CHROME_PAUSED_MESSAGE), 2000);

    on = true;
    (await CdpConnection.connect(relay)).close();
  }, 15_000);

  it("turning Your Chrome off ends the connections on it", async () => {
    let everyday = true;
    const backend = { connected: () => true, onRaw: () => () => {}, rawRequest: async () => ({ targets: [] }) };
    const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome: { endpoint: () => Promise.reject(new Error("no")) }, everyday: { enabled: () => everyday, backend }, cdpPort: 0, viewPort: 0 });
    cleanups.push(() => hc.stop());
    await hc.start();
    const agent = await CdpConnection.connect(`ws://127.0.0.1:${hc.ports().cdp}/agent/${"k".repeat(32)}/devtools/browser`);
    everyday = false;
    hc.refresh();
    await expect.poll(() => agent.isClosed()).toBe(true);
  });

  it("turning Your Chrome off while an agent connects to it leaves no connection", async () => {
    let everyday = true;
    const backend = {
      connected: () => {
        queueMicrotask(() => (everyday = false)); // the owner's switch, as the relay dials
        return true;
      },
      onRaw: () => () => {},
      rawRequest: async () => ({ targets: [] }),
    };
    const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome: { endpoint: () => Promise.reject(new Error("no")) }, everyday: { enabled: () => everyday, backend }, cdpPort: 0, viewPort: 0 });
    cleanups.push(() => hc.stop());
    await hc.start();
    await expect(CdpConnection.connect(`ws://127.0.0.1:${hc.ports().cdp}/agent/${"k".repeat(32)}/devtools/browser`)).rejects.toThrow(/503/);
  });
});

// A Chrome that paints nothing (every window hidden: a Mac with no display)
// but still renders a screenshot on request, as Chrome does.
async function unpaintedChrome(opts: { addScriptAfter?: number } = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let shots = 0;
  const server = createServer((req, res) => {
    // recent(): Chrome's /json/list.
    res.setHeader("content-type", "application/json").end(JSON.stringify([{ id: "T1", type: "page" }]));
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as { id: number; method: string; params?: Record<string, unknown>; sessionId?: string };
      calls.push({ method: m.method, params: m.params ?? {} });
      const page = { targetId: "T1", type: "page", url: "https://login.example/", title: "Sign in" };
      const results: Record<string, unknown> = {
        "Target.getTargets": { targetInfos: [page] },
        "Target.attachToTarget": { sessionId: "S1" },
        "Page.getLayoutMetrics": { cssVisualViewport: { clientWidth: 1000, clientHeight: 700 } },
      };
      if (m.method === "Page.captureScreenshot") results[m.method] = { data: `shot-${++shots}` };
      if (m.method === "Page.addScriptToEvaluateOnNewDocument") results[m.method] = { identifier: "7" };
      const reply = () => ws.send(JSON.stringify({ id: m.id, result: results[m.method] ?? {}, ...(m.sessionId ? { sessionId: m.sessionId } : {}) }));
      if (m.method === "Page.addScriptToEvaluateOnNewDocument" && opts.addScriptAfter) return void setTimeout(reply, opts.addScriptAfter);
      reply();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(() => new Promise<void>((r) => (wss.close(), server.close(() => r()))));
  return { calls, endpoint: async () => `ws://127.0.0.1:${port}/devtools/browser/x` };
}

describe("the live view of a Chrome that isn't painting", () => {
  it("sends screenshots instead, and takes the owner's typing", async () => {
    const chrome = await unpaintedChrome();
    const hc = await started(chrome);
    const v = await viewer(hc);
    cleanups.push(() => v.close());
    const frames = () => v.msgs.filter((m) => m.type === "frame");
    await v.until(() => frames().length >= 2, 6000);
    expect(frames()[0]).toMatchObject({ data: "shot-1", width: 1000, height: 700 });
    expect(chrome.calls.some((c) => c.method === "Page.startScreencast")).toBe(true);

    // A click and typing go to the page, and the next screenshot comes soon after.
    const before = frames().length;
    const at = Date.now();
    v.send({ type: "mouse", event: "mousePressed", x: 0.5, y: 0.25, button: "left", clickCount: 1 });
    v.send({ type: "text", text: "owner@example.com" });
    await v.until(() => frames().length > before, 2000);
    expect(Date.now() - at).toBeLessThan(STILL_EVERY + 200);
    const click = chrome.calls.find((c) => c.method === "Input.dispatchMouseEvent");
    expect(click?.params).toMatchObject({ type: "mousePressed", x: 500, y: 175 });
    expect(chrome.calls.find((c) => c.method === "Input.insertText")?.params).toEqual({ text: "owner@example.com" });
  }, 15_000);

  // Your Chrome: the extension's debugger stays attached to the tab while the
  // agent is, so the view's script outlives its session unless it's removed.
  it("takes its no-passkeys script back out of the tab when it closes", async () => {
    const chrome = await unpaintedChrome();
    const hc = await started(chrome);
    const v = await viewer(hc);
    await v.until(() => chrome.calls.some((c) => c.method === "Page.addScriptToEvaluateOnNewDocument"), 5000);
    const add = chrome.calls.find((c) => c.method === "Page.addScriptToEvaluateOnNewDocument")!;
    expect(add.params).toMatchObject({ runImmediately: true });
    expect(String(add.params.source)).toContain("NotAllowedError");
    await v.close();
    await v.until(() => chrome.calls.some((c) => c.method === "Page.removeScriptToEvaluateOnNewDocument"), 3000);
    expect(chrome.calls.find((c) => c.method === "Page.removeScriptToEvaluateOnNewDocument")?.params).toEqual({ identifier: "7" });
    expect(chrome.calls.some((c) => c.method === "Runtime.evaluate" && String(c.params.expression).includes(".out("))).toBe(true);
  }, 15_000);

  it("removes it even when Chrome adds it late and the view closes first", async () => {
    const chrome = await unpaintedChrome({ addScriptAfter: 1500 });
    const hc = await started(chrome);
    const v = await viewer(hc);
    await v.until(() => chrome.calls.some((c) => c.method === "Page.addScriptToEvaluateOnNewDocument"), 5000);
    await v.close();
    await v.until(() => chrome.calls.some((c) => c.method === "Page.removeScriptToEvaluateOnNewDocument"), 4000);
  }, 15_000);
});

// A Chrome (painting nothing, as on a Mac with no display) with two tabs: T1's page
// hangs, so Chrome answers what it handles itself (attach, activate, the
// screencast) but nothing that needs the page; T2 is fine. Reloading T1
// brings it back.
async function hungTabChrome() {
  const calls: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
  const state = { hung: true };
  const pages = [
    { targetId: "T1", type: "page", url: "https://jobber.example/new", title: "New Job" },
    { targetId: "T2", type: "page", url: "https://login.example/", title: "Sign in" },
  ];
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json").end(JSON.stringify([{ id: "T1", type: "page" }, { id: "T2", type: "page" }]));
  });
  const NEEDS_PAGE = new Set(["Page.enable", "Runtime.evaluate", "Page.getLayoutMetrics", "Page.captureScreenshot", "Input.dispatchKeyEvent"]);
  const wss = new WebSocketServer({ server });
  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw)) as { id: number; method: string; params?: Record<string, unknown>; sessionId?: string };
      calls.push({ method: m.method, params: m.params ?? {}, sessionId: m.sessionId });
      if (m.sessionId === "S-T1" && state.hung && NEEDS_PAGE.has(m.method)) return; // never answered
      if (m.sessionId === "S-T1" && m.method === "Page.reload") state.hung = false;
      const results: Record<string, unknown> = {
        "Target.getTargets": { targetInfos: pages },
        "Target.attachToTarget": { sessionId: `S-${String(m.params?.targetId)}` },
        "Page.getLayoutMetrics": { cssVisualViewport: { clientWidth: 1000, clientHeight: 700 } },
        "Page.captureScreenshot": { data: `shot-${m.sessionId}` },
        "Runtime.evaluate": { result: { type: "number", value: 1 } },
      };
      ws.send(JSON.stringify({ id: m.id, result: results[m.method] ?? {}, ...(m.sessionId ? { sessionId: m.sessionId } : {}) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(() => new Promise<void>((r) => (wss.close(), server.close(() => r()))));
  return { calls, state, endpoint: async () => `ws://127.0.0.1:${port}/devtools/browser/x` };
}

describe("the live view of a tab whose page hangs", () => {
  const health = (v: Awaited<ReturnType<typeof viewer>>) => (v.msgs.filter((m) => m.type === "health").at(-1)?.state as string | undefined) ?? "ok";

  it("says so, isn't pinned by the owner's typing, and still switches tabs at once", async () => {
    const chrome = await hungTabChrome();
    const hc = await started(chrome);
    const v = await viewer(hc);
    cleanups.push(() => v.close());
    await v.until(() => v.shown()?.id === "T1", 5000);
    await v.until(() => health(v) === "unresponsive", STILL_AFTER + STEP_MS + 2000);
    // Typing into it does nothing there, and mustn't pin it for every reopened view.
    v.send({ type: "key", event: "keyDown", key: "a", code: "KeyA", text: "a", keyCode: 65 });
    await new Promise((r) => setTimeout(r, 300));
    expect(v.tabs()?.following).toBe(true);
    // The tab picker isn't held up behind it.
    const at = Date.now();
    v.send({ type: "tab", id: "T2" });
    await v.until(() => v.msgs.some((m) => m.type === "frame" && m.data === "shot-S-T2"), 4000);
    expect(Date.now() - at).toBeLessThan(STILL_AFTER + 1500);
    expect(health(v)).toBe("ok");
  }, 30_000);

  it("reloads it on request, and carries on once the page answers", async () => {
    const chrome = await hungTabChrome();
    const hc = await started(chrome);
    const v = await viewer(hc);
    cleanups.push(() => v.close());
    await v.until(() => health(v) === "unresponsive", STILL_AFTER + STEP_MS + 3000);
    // One cheap question at a time while it's stuck, not a pile of screenshots.
    const shots = chrome.calls.filter((c) => c.method === "Page.captureScreenshot").length;
    expect(shots).toBeLessThanOrEqual(1);
    v.send({ type: "nav", action: "reload" });
    await v.until(() => chrome.calls.some((c) => c.method === "Page.reload" && c.sessionId === "S-T1"), 2000);
    await v.until(() => health(v) === "ok", PROBE_EVERY + 2000);
    await v.until(() => v.msgs.some((m) => m.type === "frame" && m.data === "shot-S-T1"), 3000);
  }, 30_000);
});

describe("an agent using this Mac (idle install)", () => {
  it("is a command it sends, not a keepalive ping", async () => {
    const chrome = await unpaintedChrome();
    const hc = await started(chrome);
    const ws = new WebSocket(`ws://127.0.0.1:${hc.ports().cdp}/devtools/browser`);
    cleanups.push(() => ws.close());
    await new Promise((r) => ws.once("open", r));
    const connected = hc.lastActivity();
    await new Promise((r) => setTimeout(r, 20));
    ws.ping("7777");
    await new Promise((r) => ws.once("pong", r));
    expect(hc.lastActivity()).toBe(connected);
    ws.send(JSON.stringify({ id: 1, method: "Target.getTargets" }));
    await new Promise((r) => ws.once("message", r));
    expect(hc.lastActivity()).toBeGreaterThan(connected);
  });
});
