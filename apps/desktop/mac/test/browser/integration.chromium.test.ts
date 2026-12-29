// INTEGRATION TEST — launches a real headless Chrome/Chromium if one is
// installed locally and drives it through the profile-copy fallback's CDP
// path + the shared engine. Skips cleanly when no browser is found.
// Browser lookup: $AZARIS_TEST_CHROME, Playwright's "Chrome for Testing"
// cache, /Applications/Chromium.app, then /Applications/Google Chrome.app
// (headless, throwaway profile, mock keychain — never the owner's profile).

import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CdpConnection } from "../../src/browser/cdpSocket";
import { ProfileFallback } from "../../src/browser/profileCopy";
import { SESSION_COOKIES_FILE } from "../../src/browser/sessionCookies";
import { jpegSize } from "../../src/shared/browser";
import { fakeCrypto } from "./fakeCrypto";
import { removeProfile } from "./removeProfile";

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

const FORM = `<!doctype html><html><head><title>Test Form</title></head><body>
<h1>Sign in</h1>
<form action="/done" method="get">
  <label>Email <input name="email"></label>
  <label>Password <input type="password" name="pw" value="prefilled-secret"></label>
  <select name="country" aria-label="Country"><option value="us">United States</option><option value="ca">Canada</option></select>
  <button type="submit">Continue</button>
</form>
<a href="/done?skipped=1">Skip</a>
<button style="display:none">Hidden button</button>
<div style="height:3000px"></div>
</body></html>`;

describe.skipIf(!browser)(`integration: headless ${browser ? path.basename(browser) : "(no Chrome found — skipped)"}`, () => {
  let server: Server;
  let base = "";
  let dir = "";
  let fb: ProfileFallback;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      res.setHeader("content-type", "text/html");
      if (u.pathname === "/login") res.setHeader("set-cookie", "sid=fresh; Path=/; HttpOnly");
      if (u.pathname === "/done") res.end(`<!doctype html><title>Done</title><h1>Done ${u.searchParams.toString().replace(/&/g, " ")}</h1>`);
      else res.end(FORM);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dir = mkdtempSync(path.join(tmpdir(), "azi-"));
    fb = new ProfileFallback({
      userDataDir: dir,
      home: dir,
      log: () => {},
      chromePath: browser,
      copyProfile: false,
      extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu", "--window-size=1280,900"],
    });
  }, 30_000);

  afterAll(async () => {
    await fb?.stop();
    await new Promise<void>((r) => server?.close(() => r()));
    if (dir) await removeProfile(dir);
  }, 60_000);

  const text = (c: { type: string; text?: string }[]) => c.map((b) => b.text ?? "").join("\n");
  const refOf = (snap: string, re: RegExp) => {
    const line = snap.split("\n").find((l) => re.test(l));
    const m = line && /\[@(e\d+)\]/.exec(line);
    if (!m) throw new Error(`no ref for ${re} in:\n${snap}`);
    return `@${m[1]}`;
  };

  it("opens, snapshots, types, selects, clicks, goes back and screenshots", async () => {
    const opened = text(await fb.call("local_browser_open", { url: base + "/" }));
    expect(opened).toMatch(/^Opened tab \d+: Test Form/);
    expect(opened).toContain('heading "Sign in"');
    expect(opened).toMatch(/button "Continue" \[@e\d+\]/);
    expect(opened).toMatch(/link "Skip" \[@e\d+\]/);
    expect(opened).toMatch(/textbox "Password" password \[@e\d+\]/);
    expect(opened).not.toContain("prefilled-secret");
    expect(opened).not.toContain("Hidden button");

    const pwRef = refOf(opened, /textbox "Password"/);
    const described = JSON.parse(text(await fb.call("local_browser_describe", { ref: pwRef })));
    expect(described).toMatchObject({ origin: base, role: "textbox", name: "Password", isPassword: true });

    const afterType = text(await fb.call("local_browser_type", { ref: refOf(opened, /textbox "Email"/), text: "a@b.c" }));
    expect(afterType).toMatch(/textbox "Email" value="a@b.c"/);

    const afterSelect = text(await fb.call("local_browser_select", { ref: refOf(afterType, /combobox "Country"/), value: "Canada" }));
    expect(afterSelect).toMatch(/^Selected "Canada"/);

    const done = text(await fb.call("local_browser_click", { ref: refOf(afterSelect, /button "Continue"/), expect_origin: base }));
    expect(done).toContain("title: Done");
    expect(done).toMatch(/email=a%40b\.c/);
    expect(done).toMatch(/country=ca/);

    const back = text(await fb.call("local_browser_back", {}));
    expect(back).toContain("title: Test Form");

    const scrolled = text(await fb.call("local_browser_scroll", { direction: "down", amount: 500 }));
    expect(scrolled).toContain("url: " + base + "/");

    const shot = await fb.call("local_browser_screenshot", {});
    expect(shot[0]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    const size = jpegSize((shot[0] as { data: string }).data);
    expect(size).not.toBeNull();
    expect(Math.max(size!.width, size!.height)).toBeLessThanOrEqual(1568);

    const tabs = text(await fb.call("local_browser_tabs", {}));
    expect(tabs).toMatch(/\tactive\thttp:\/\/127\.0\.0\.1:\d+\/\tTest Form/);
  }, 60_000);

  it("refuses to navigate to non-http URLs and to drive data: pages", async () => {
    await expect(fb.call("local_browser_navigate", { url: "file:///etc/passwd" })).rejects.toMatchObject({ code: "invalid" });
    // A data: page reached without the guard (e.g. user-driven) still can't be snapshotted.
    const tab = await fb.createTab();
    const engine = await fb.engine(tab);
    await engine.navigate("data:text/html,<button>Hi</button>");
    await expect(engine.snapshot()).rejects.toMatchObject({ code: "unsupported" });
  }, 30_000);

  it("keeps a site's session cookie across a quit", async () => {
    const cdir = mkdtempSync(path.join(tmpdir(), "azc-"));
    const chrome = new ProfileFallback({
      userDataDir: cdir,
      home: cdir,
      log: () => {},
      chromePath: browser,
      copyProfile: false,
      crypto: fakeCrypto,
      extraArgs: ["--headless=new", "--use-mock-keychain", "--disable-gpu"],
    });
    try {
      await chrome.call("local_browser_open", { url: `${base}/login` });
      await chrome.stop({ quitAgentChrome: true });
      // A Chrome may keep session cookies over a clean close by itself:
      // the save is changed, so only a restore
      // can put this value back.
      const file = path.join(cdir, "agent-chrome", SESSION_COOKIES_FILE);
      const saved = JSON.parse(fakeCrypto.decryptString(readFileSync(file)));
      expect(saved.cookies).toEqual([expect.objectContaining({ name: "sid", value: "fresh", httpOnly: true })]);
      saved.cookies[0].value = "restored";
      writeFileSync(file, fakeCrypto.encryptString(JSON.stringify(saved)));

      const conn = await CdpConnection.connect(await chrome.endpoint());
      try {
        const { cookies } = await conn.send("Storage.getCookies");
        expect(cookies.find((c: { name: string }) => c.name === "sid")?.value).toBe("restored");
      } finally {
        conn.close();
      }
      expect(existsSync(file)).toBe(false);
    } finally {
      await chrome.stop();
      await removeProfile(cdir);
    }
  }, 60_000);
});
