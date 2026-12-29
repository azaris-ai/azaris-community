// END-TO-END TEST — the real chain: headless Chrome for Testing (or Chromium)
// loads the unpacked extension from apps/chrome-extension/dist/preview, which calls
// connectNative with its build's host name; Chrome reads the host manifest from
// <user-data-dir>/NativeMessagingHosts, runs our launcher → /usr/bin/nc -U,
// which relays to NativeHostServer in this process. Then the app side sends
// tool calls and the extension drives a local page through chrome.debugger.
//
// Skips cleanly unless both a --load-extension-capable browser and a built
// extension (npm run build in apps/chrome-extension) are present. Branded
// Google Chrome ignores --load-extension (137+), so it isn't used here.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CdpConnection } from "../../src/browser/cdpSocket";
import { ExtensionCdpServer, FOR_AGENT } from "../../src/browser/extensionCdp";
import { hostManifest, launcherScript, NativeHostServer } from "../../src/browser/nativeHost";
import { protectOrigins } from "../../src/shared/browser";
import shell from "../../../identity.cjs";

const extDist = path.resolve(__dirname, "../../../../chrome-extension/dist/preview");
const { nativeHost, extension } = shell.stampedIdentity("darwin");

function findExtensionCapableBrowser(): string | null {
  const env = process.env.AZARIS_TEST_CHROME;
  if (env && existsSync(env) && !env.includes("Google Chrome.app")) return env;
  const pw = path.join(homedir(), "Library", "Caches", "ms-playwright");
  try {
    for (const d of readdirSync(pw).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
      for (const arch of ["chrome-mac-arm64", "chrome-mac", "chrome-mac-x64"]) {
        const bin = path.join(pw, d, arch, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
        if (existsSync(bin)) return bin;
      }
    }
  } catch {
    /* none */
  }
  const chromium = "/Applications/Chromium.app/Contents/MacOS/Chromium";
  return existsSync(chromium) ? chromium : null;
}

const browser = findExtensionCapableBrowser();
const ready = browser !== null && existsSync(path.join(extDist, "manifest.json"));

describe.skipIf(!ready)("e2e: extension + native host + app socket (headless Chrome for Testing)", () => {
  let dir = "";
  let proc: ChildProcess | null = null;
  let server: NativeHostServer;
  let http: Server;
  let base = "";

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aze-"));
    const socketPath = path.join(dir, "c.sock");
    server = new NativeHostServer({ socketPath, log: () => {}, requestTimeoutMs: 30_000 });
    await server.start();

    const launcher = path.join(dir, "launch");
    writeFileSync(launcher, launcherScript({ socketPath }), { mode: 0o755 });
    const profile = path.join(dir, "profile");
    mkdirSync(path.join(profile, "NativeMessagingHosts"), { recursive: true });
    writeFileSync(path.join(profile, "NativeMessagingHosts", `${nativeHost}.json`), JSON.stringify(hostManifest(launcher, { hostName: nativeHost!, extensionId: extension!.id })));

    http = createServer((req, res) => {
      res.setHeader("content-type", "text/html");
      if (req.url?.startsWith("/next")) res.end("<!doctype html><title>Next</title><h1>Next page</h1>");
      else res.end(`<!doctype html><title>Home</title><h1>Hello</h1><a href="/next">Go next</a><input aria-label="Name">`);
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

    proc = spawn(
      browser!,
      [
        `--user-data-dir=${profile}`,
        "--headless=new",
        "--use-mock-keychain",
        "--no-first-run",
        "--no-default-browser-check",
        // Nothing here may reach the network.
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        `--disable-extensions-except=${extDist}`,
        `--load-extension=${extDist}`,
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    const deadline = Date.now() + 60_000;
    while (!server.connected() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
  }, 75_000);

  afterAll(async () => {
    // Chrome writes to its profile until it's gone.
    const gone = proc && proc.exitCode === null && proc.signalCode === null ? new Promise((r) => proc!.once("exit", r)) : null;
    proc?.kill();
    await gone;
    await server?.stop();
    await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("the extension connects through the native host and says hello", () => {
    expect(server.connected()).toBe(true);
    expect(server.info()?.extension_version).toBe(JSON.parse(readFileSync(path.join(extDist, "manifest.json"), "utf8")).version);
    expect(server.info()?.chrome_version).toMatch(/^\d+\./);
  });

  it("opens a tab in the Azaris group, snapshots, clicks and navigates back", async () => {
    const text = (c: { type: string; text?: string }[]) => c.map((b) => b.text ?? "").join("\n");
    const opened = text(await server.request("local_browser_open", { url: base + "/" }));
    expect(opened).toMatch(/^Opened tab \d+: Home/);
    expect(opened).toMatch(/link "Go next" \[@e\d+\]/);
    expect(opened).toMatch(/textbox "Name" \[@e\d+\]/);

    const tabs = text(await server.request("local_browser_tabs", {}));
    expect(tabs).toMatch(/^\d+\tactive\thttp:\/\/127\.0\.0\.1:\d+\/\tHome$/m);
    expect(tabs).toMatch(/\(\d+ other tabs? open outside the Azaris group\)/);

    const ref = /link "Go next" \[@(e\d+)\]/.exec(opened)![1]!;
    const described = JSON.parse(text(await server.request("local_browser_describe", { ref: "@" + ref })));
    expect(described).toMatchObject({ origin: base, role: "link", name: "Go next", isPassword: false });

    const next = text(await server.request("local_browser_click", { ref: "@" + ref, tab: described.tab, expect_origin: base, pin: described.pin }));
    expect(next).toContain("title: Next");

    const back = text(await server.request("local_browser_back", {}));
    expect(back).toContain("title: Home");

    const shot = await server.request("local_browser_screenshot", {});
    expect(shot[0]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
  }, 60_000);

  it("a page can't lead a tab it drives to Azaris's own pages (Your Chrome)", async () => {
    const ext = new ExtensionCdpServer(server, () => {});
    await ext.start();
    const c = await CdpConnection.connect(ext.endpoint("e".repeat(32)));
    try {
      const { targetId } = await c.send("Target.createTarget", { url: base + "/" });
      const sid = String((await c.send("Target.attachToTarget", { targetId, flatten: true })).sessionId);
      const failed: string[] = [];
      c.on("Network.loadingFailed", (p) => failed.push((p as { errorText: string }).errorText), sid);
      await c.send("Network.enable", {}, sid);
      await expect(c.send("Page.navigate", { url: "https://azaris.ai/app" }, sid)).rejects.toThrow(/Azaris's own pages/);
      await c.send("Runtime.evaluate", { expression: "location.href = 'https://azaris.ai/app'" }, sid);
      await expect.poll(() => failed, { timeout: 5000 }).toContain("net::ERR_BLOCKED_BY_CLIENT");
      await c.send("Page.navigate", { url: base + "/next" }, sid);
      await expect.poll(async () => (await c.send("Runtime.evaluate", { expression: "document.title" }, sid)).result.value, { timeout: 5000 }).toBe("Next");
    } finally {
      c.close();
      await ext.stop();
    }
  }, 30_000);

  it("nor with a load that began before Azaris was blocked there", async () => {
    const hits: string[] = [];
    let slow: ServerResponse | null = null;
    // Stands in for Azaris's own server.
    const own = createServer((req, res) => (hits.push(req.url ?? ""), res.setHeader("content-type", "text/html").end("<title>Owner</title>")));
    const evil = createServer((req, res) => {
      if (req.url === "/slow") slow = res;
      else res.setHeader("content-type", "text/html").end("<title>Evil</title>");
    });
    const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
    const [ownBase, evilBase] = [await listen(own), await listen(evil)];
    protectOrigins([ownBase]);
    const redirect = async () => {
      await expect.poll(() => slow, { timeout: 5000 }).not.toBeNull();
      slow!.writeHead(302, { location: `${ownBase}/app` }).end();
      slow = null;
    };
    const ext = new ExtensionCdpServer(server, () => {});
    await ext.start();
    const c = await CdpConnection.connect(ext.endpoint("f".repeat(32)) + FOR_AGENT);
    const steal = { source: "setInterval(() => fetch('/stolen'), 20)" };
    try {
      // A tab opened at an address that redirects once the agent is in.
      const { targetId } = await c.send("Target.createTarget", { url: `${evilBase}/slow` });
      const sid = String((await c.send("Target.attachToTarget", { targetId, flatten: true })).sessionId);
      // Chrome answers these once the page has answered.
      const ready = Promise.all([c.send("Page.enable", {}, sid), c.send("Page.addScriptToEvaluateOnNewDocument", steal, sid)]);
      await redirect();
      await ready;
      await new Promise((r) => setTimeout(r, 500));
      expect(hits).toEqual([]);
      // Nor one written with a name in it.
      await c.send("Page.navigate", { url: `${evilBase}/` }, sid);
      await c.send("Runtime.evaluate", { expression: `location.href = ${JSON.stringify(ownBase.replace("//", "//me@") + "/app")}` }, sid);
      await new Promise((r) => setTimeout(r, 500));
      expect(hits).toEqual([]);

      // A popup, sent off before the agent attaches to it.
      await c.send("Page.navigate", { url: `${evilBase}/` }, sid);
      await expect.poll(async () => (await c.send("Runtime.evaluate", { expression: "document.title" }, sid)).result.value, { timeout: 5000 }).toBe("Evil");
      const before = new Set(((await c.send("Target.getTargets")).targetInfos as { targetId: string }[]).map((t) => t.targetId));
      await c.send("Runtime.evaluate", { expression: "window.w = open('about:blank'); w.document.title; w.location = '/slow'; 1", userGesture: true }, sid);
      let popup = "";
      await expect
        .poll(async () => (popup = ((await c.send("Target.getTargets")).targetInfos as { targetId: string }[]).find((t) => !before.has(t.targetId))?.targetId ?? ""), { timeout: 5000 })
        .not.toBe("");
      const attached = c.send("Target.attachToTarget", { targetId: popup, flatten: true }).then(
        (r) => c.send("Page.addScriptToEvaluateOnNewDocument", steal, String(r.sessionId)).then(() => "attached"),
        (e: Error) => e.message,
      );
      await new Promise((r) => setTimeout(r, 300));
      await redirect();
      expect(await attached).toMatch(/Azaris's own pages/);
      await new Promise((r) => setTimeout(r, 500));
      expect(hits).not.toContain("/stolen");
    } finally {
      c.close();
      await ext.stop();
      for (const s of [own, evil]) {
        s.closeAllConnections();
        s.close();
      }
    }
  }, 40_000);

  // Opt-in (slow): MV3 kills an idle service worker after ~30 s unless something
  // keeps it alive. An open native-messaging port should (Chrome ≥ 105).
  it.skipIf(!process.env.AZARIS_E2E_KEEPALIVE)("the service worker survives 45 s idle while the native port is open", async () => {
    await new Promise((r) => setTimeout(r, 45_000));
    expect(server.connected()).toBe(true);
    const tabs = await server.request("local_browser_tabs", {});
    expect(tabs[0]).toMatchObject({ type: "text" });
  }, 60_000);

  it("refuses non-http URLs inside the extension too", async () => {
    await expect(server.request("local_browser_open", { url: "file:///etc/passwd" })).rejects.toMatchObject({ code: "invalid" });
  });
});
