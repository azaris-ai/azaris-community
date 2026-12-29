// Each agent this Mac hosts browses in a Chrome of its own: the relay
// routes /agent/<key>/… to that key's Chrome, the live view shows the Chrome
// the platform names, local_browser_* calls go to the calling agent's, and
// an idle agent's Chrome quits. With a real headless Chrome, two agents'
// tabs never meet.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import http, { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { AgentChromes, validChromeKey } from "../../src/browser/agentChromes";
import { CdpConnection } from "../../src/browser/cdpSocket";
import { createBrowserExecutors } from "../../src/browser/executors";
import { CHROME_KEY_HEADER, createHostChrome, LIVE_VIEW_HEADER, LIVE_VIEW_KEY_HEADER } from "../../src/browser/hostChrome";
import { ProfileFallback } from "../../src/browser/profileCopy";
import { removeProfile } from "./removeProfile";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
}, 60_000);

const ADA = "adaKey_0123456789abcdefghijklmn";
const BOB = "bobKey_0123456789abcdefghijklmn";

/** A stand-in Chrome DevTools port: answers /json/version and records requests and upgrades. */
async function fakeChrome(name: string) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} host=${req.headers.host}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ Browser: name, webSocketDebuggerUrl: `ws://${req.headers.host}/devtools/browser/${name}` }));
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    seen.push(`UPGRADE ${req.url}`);
    wss.handleUpgrade(req, socket, head, (ws) => ws.on("message", (raw) => ws.send(JSON.stringify({ id: JSON.parse(String(raw)).id, result: { product: name } }))));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(() => new Promise((r) => server.close(r)));
  const port = (server.address() as AddressInfo).port;
  return { seen, url: `ws://127.0.0.1:${port}/devtools/browser/${name}` };
}

/** A pool whose agents' Chromes are the given stand-ins. */
function pool(chromes: Record<string, string>, extra: { idleMs?: number; now?: () => number } = {}) {
  const stopped: string[] = [];
  const userDataDir = mkdtempSync(path.join(tmpdir(), "agent-chromes-"));
  // dirFor is a pure function of the key: a second pool names the same folders.
  const names = new AgentChromes({ userDataDir, home: "/nonexistent", log: () => {} });
  const agents: AgentChromes = new AgentChromes({
    userDataDir,
    home: "/nonexistent",
    log: () => {},
    ...extra,
    make: (o) => {
      const name: string = Object.keys(chromes).find((k) => o.userDataDir === names.dirFor(k))!;
      return {
        endpoint: async () => chromes[name]!,
        call: async (tool: string) => [{ type: "text" as const, text: `${tool} on ${name}` }],
        stop: async () => void stopped.push(name),
        reimport: async () => null,
      };
    },
  });
  cleanups.push(() => agents.stop());
  return { agents, stopped };
}

/** An agent's request, from its VM. */
const FROM_VM = { host: "192.168.5.2:39222" };

function getJSON(port: number, path: string): Promise<{ Browser: string; webSocketDebuggerUrl: string }> {
  return new Promise((resolve, reject) =>
    http
      .get({ host: "127.0.0.1", port, path, headers: FROM_VM, agent: false }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve(JSON.parse(b)));
      })
      .on("error", reject),
  );
}

/** Which Chrome answers on a browser socket at path. */
function product(port: number, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: FROM_VM });
    ws.on("error", reject);
    ws.on("open", () => ws.send(JSON.stringify({ id: 1, method: "Browser.getVersion" })));
    ws.on("message", (raw) => {
      ws.close();
      resolve(JSON.parse(String(raw)).result.product);
    });
  });
}

describe("one Agent Chrome per agent", () => {
  it("only takes the platform's keys", () => {
    expect(validChromeKey(ADA)).toBe(true);
    expect(validChromeKey("short")).toBe(false);
    expect(validChromeKey("../../etc/passwd/xxxxxxxxxxxxxxxx")).toBe(false);
    expect(validChromeKey(undefined)).toBe(false);
  });

  it("routes each agent's requests to its own Chrome, and the rest to the shared one", async () => {
    const shared = await fakeChrome("shared");
    const ada = await fakeChrome("ada");
    const bob = await fakeChrome("bob");
    const { agents } = pool({ [ADA]: ada.url, [BOB]: bob.url });
    const hc = createHostChrome({ userDataDir: "/nonexistent", home: "/nonexistent", log: () => {}, chrome: { endpoint: async () => shared.url }, agents, cdpPort: 0, viewPort: 0 });
    await hc.start();
    cleanups.push(() => hc.stop());
    const port = hc.ports().cdp;

    // Discovery: asked of Ada's Chrome without the prefix, answered with it.
    const body = await getJSON(port, `/agent/${ADA}/json/version`);
    expect(body.Browser).toBe("ada");
    expect(body.webSocketDebuggerUrl).toBe(`ws://192.168.5.2:39222/agent/${ADA}/devtools/browser/ada`);

    // Her websocket reaches her Chrome, prefix gone. The URL the platform
    // writes names no browser id: whichever runs now.
    expect(await product(port, `/agent/${ADA}/devtools/browser/ada`)).toBe("ada");
    expect(await product(port, `/agent/${ADA}/devtools/browser`)).toBe("ada");
    expect(ada.seen.slice(1)).toEqual(["UPGRADE /devtools/browser/ada", "UPGRADE /devtools/browser/ada"]);

    expect((await getJSON(port, `/agent/${BOB}/json/version`)).Browser).toBe("bob");
    // No key: the shared Agent Chrome, as before.
    expect((await getJSON(port, `/json/version`)).Browser).toBe("shared");
    expect(await product(port, `/devtools/browser/shared`)).toBe("shared");
    expect(ada.seen).toHaveLength(3);
  });

  it("shows the live view of the Chrome the platform names", async () => {
    const asked: string[] = [];
    const { agents } = pool({ [ADA]: "ws://127.0.0.1:1/devtools/browser/ada" });
    const original = agents.endpoint.bind(agents);
    agents.endpoint = async (key: string) => (asked.push(key), original(key).then(() => Promise.reject(new Error("no chrome"))));
    const hc = createHostChrome({
      userDataDir: "/nonexistent",
      home: "/nonexistent",
      log: () => {},
      chrome: { endpoint: async () => (asked.push("shared"), Promise.reject(new Error("no chrome"))) },
      agents,
      cdpPort: 0,
      viewPort: 0,
    });
    await hc.start();
    cleanups.push(() => hc.stop());
    const open = async (headers: Record<string, string>) => {
      const ws = new WebSocket(`ws://127.0.0.1:${hc.ports().view}/ws`, { headers: { [LIVE_VIEW_HEADER]: "1", [LIVE_VIEW_KEY_HEADER]: hc.viewKey(), ...headers } });
      await new Promise((r) => ws.on("close", r));
    };
    await open({ [CHROME_KEY_HEADER]: ADA });
    await open({});
    await open({ [CHROME_KEY_HEADER]: "not a key" });
    expect(asked).toEqual([ADA, "shared", "shared"]);
  });

  it("sends an agent's local_browser_* calls to its own Chrome", async () => {
    const picked: (string | undefined)[] = [];
    const exec = createBrowserExecutors((key) => {
      picked.push(key);
      return { kind: "fallback", call: async () => [{ type: "text", text: "ok" }] };
    });
    const ctx = { signal: new AbortController().signal } as Parameters<NonNullable<(typeof exec)["local_browser_tabs"]>>[1];
    await exec.local_browser_tabs!({ chrome: ADA }, ctx);
    await exec.local_browser_tabs!({}, ctx);
    await exec.local_browser_tabs!({ chrome: "../x" }, ctx);
    expect(picked).toEqual([ADA, undefined, undefined]);
    const { agents } = pool({ [ADA]: "ws://unused" });
    expect(await agents.backend(ADA).call("local_browser_tabs", {}, {})).toEqual([{ type: "text", text: "local_browser_tabs on " + ADA }]);
  });

  it("quits an agent's Chrome nobody has used for a while, never one in use", async () => {
    let now = 0;
    const { agents, stopped } = pool({ [ADA]: "ws://a", [BOB]: "ws://b" }, { idleMs: 1000, now: () => now });
    await agents.endpoint(ADA);
    await agents.endpoint(BOB);
    const release = agents.hold(BOB);
    now = 5000;
    agents.sweep();
    expect(stopped).toEqual([ADA]);
    release();
    agents.sweep();
    expect(stopped).toEqual([ADA]); // just released: not idle yet
    now = 7000;
    agents.sweep();
    expect(stopped).toEqual([ADA, BOB]);
    agents.sweep();
    expect(stopped).toEqual([ADA, BOB]); // quit once
  });

  it("keeps each agent's profile in a folder named by a hash, not the key", () => {
    const { agents } = pool({});
    expect(agents.dirFor(ADA)).not.toContain(ADA);
    expect(agents.dirFor(ADA)).not.toBe(agents.dirFor(BOB));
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
const agentBrowser = process.env.AZARIS_TEST_AGENT_BROWSER && existsSync(process.env.AZARIS_TEST_AGENT_BROWSER) ? process.env.AZARIS_TEST_AGENT_BROWSER : null;
const run = promisify(execFile);

describe.skipIf(!browser)("two agents, two real Chromes (headless)", () => {
  it("keeps one agent's tabs out of the other's Chrome", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agent-chromes-real-"));
    cleanups.push(() => removeProfile(dir));
    const agents = new AgentChromes({
      userDataDir: dir,
      home: dir,
      log: () => {},
      make: (o) =>
        new ProfileFallback({ ...o, chromePath: browser, copyProfile: false, extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu"] }),
    });
    cleanups.push(() => agents.stop());
    const hc = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, chrome: { endpoint: () => Promise.reject(new Error("no shared")) }, agents, loopback: true, cdpPort: 0, viewPort: 0 });
    await hc.start();
    cleanups.push(() => hc.stop());
    const port = hc.ports().cdp;
    const discover = (key: string) =>
      new Promise<string>((resolve, reject) =>
        http
          .get({ host: "127.0.0.1", port, path: `/agent/${key}/json/version`, agent: false }, (res) => {
            let b = "";
            res.on("data", (c) => (b += c));
            res.on("end", () => resolve(JSON.parse(b).webSocketDebuggerUrl));
          })
          .on("error", reject),
      );
    const adaWs = await discover(ADA);
    const bobWs = await discover(BOB);
    expect(adaWs).toContain(`127.0.0.1:${port}/agent/${ADA}/devtools/browser/`);
    expect(bobWs).toContain(`127.0.0.1:${port}/agent/${BOB}/devtools/browser/`);

    // As agent-browser does: the browser socket, through the relay.
    const ada = await CdpConnection.connect(adaWs);
    const bob = await CdpConnection.connect(bobWs);
    cleanups.push(() => (ada.close(), bob.close()));
    await ada.send("Target.createTarget", { url: "about:blank#ada" });
    const urls = async (c: CdpConnection) => ((await c.send("Target.getTargets")).targetInfos as { url: string }[]).map((t) => t.url);
    expect(await urls(ada)).toContain("about:blank#ada");
    expect(await urls(bob)).not.toContain("about:blank#ada");
    // Two profiles on disk, one per agent.
    expect(existsSync(path.join(agents.dirFor(ADA), "agent-chrome", "Default"))).toBe(true);
    expect(existsSync(path.join(agents.dirFor(BOB), "agent-chrome", "Default"))).toBe(true);
  }, 60_000);

  it.skipIf(!agentBrowser)("Hermes's agent-browser browses in an agent's own Chrome", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agent-chromes-ab-"));
    cleanups.push(() => removeProfile(dir));
    const site = createServer((_, res) => res.setHeader("content-type", "text/html").end("<!doctype html><title>Ada's page</title><p>hi</p>"));
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => site.close(r)));
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const agents = new AgentChromes({
      userDataDir: dir,
      home: dir,
      log: () => {},
      make: (o) => new ProfileFallback({ ...o, chromePath: browser, copyProfile: false, extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu"] }),
    });
    cleanups.push(() => agents.stop());
    const hc = createHostChrome({ userDataDir: dir, home: dir, log: () => {}, chrome: { endpoint: () => Promise.reject(new Error("no shared")) }, agents, loopback: true, cdpPort: 0, viewPort: 0 });
    await hc.start();
    cleanups.push(() => hc.stop());
    const port = hc.ports().cdp;
    const socks = mkdtempSync("/tmp/azab-");
    mkdirSync(socks, { recursive: true });
    cleanups.push(() => rmSync(socks, { recursive: true, force: true }));
    const ab = (cdp: string, session: string, ...args: string[]) =>
      run(agentBrowser!, ["--cdp", cdp, ...args], { env: { ...process.env, AGENT_BROWSER_SOCKET_DIR: socks, AGENT_BROWSER_SESSION: session }, timeout: 60_000 }).then(
        (r) => r.stdout,
        (err: Error & { stdout?: string; stderr?: string }) => {
          throw new Error(`agent-browser ${args.join(" ")}: ${err.stderr || err.stdout || err.message}`);
        },
      );

    // The websocket URL the platform writes.
    const adaURL = `ws://127.0.0.1:${port}/agent/${ADA}/devtools/browser`;
    expect(await ab(adaURL, "ada", "open", url)).toMatch(/Ada's page/);
    expect((await ab(adaURL, "ada", "get", "title")).trim()).toBe("Ada's page");
    await ab(adaURL, "ada", "close");
    // The socket URL Hermes resolves an http one to.
    const ws = await new Promise<string>((resolve, reject) =>
      http
        .get({ host: "127.0.0.1", port, path: `/agent/${BOB}/json/version`, agent: false }, (res) => {
          let b = "";
          res.on("data", (c) => (b += c));
          res.on("end", () => resolve(JSON.parse(b).webSocketDebuggerUrl));
        })
        .on("error", reject),
    );
    expect(await ab(ws, "bob", "open", "about:blank")).toBeTruthy();
    // Bob's Chrome never saw Ada's page.
    const bob = await CdpConnection.connect(ws);
    cleanups.push(() => bob.close());
    const urls = ((await bob.send("Target.getTargets")).targetInfos as { url: string }[]).map((t) => t.url);
    expect(urls).not.toContain(url);
    await ab(ws, "bob", "close");
  }, 120_000);
});
