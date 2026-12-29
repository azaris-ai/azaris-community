// Agent Chrome: seed-once persistent profile, re-import, legacy
// cleanup, and which backend the browser service picks. No real Chrome: the
// owner's profile is a fake dir and "Chrome is running" is a SingletonLock
// symlink pointing at a live pid.

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserService } from "../../src/browser";
import type { NativeHostServer } from "../../src/browser/nativeHost";
import { chromeUserDataDir, launchChrome, noAzaris, ProfileFallback, readAgentChromeStatus, type ProfileFallbackOptions } from "../../src/browser/profileCopy";
import { BrowserError, NOT_CONNECTED_MESSAGE } from "../../src/shared/browser";

let root = "";
let home = "";
let userData = "";
let owner = "";

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "azac-"));
  home = path.join(root, "home");
  userData = path.join(root, "userData");
  owner = chromeUserDataDir(home);
  mkdirSync(path.join(owner, "Default", "Local Storage"), { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(path.join(owner, "Local State"), JSON.stringify({ profile: { last_used: "Default" } }));
  writeFileSync(path.join(owner, "Default", "Cookies"), "cookies-v1");
  writeFileSync(path.join(owner, "Default", "Local Storage", "x"), "ls");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const agentDir = () => path.join(userData, "agent-chrome");
const lockAt = (dir: string, pid: number) => symlinkSync(`host-${pid}`, path.join(dir, "SingletonLock"));

function fallback(over: Partial<ProfileFallbackOptions> = {}, logs: string[] = []): ProfileFallback {
  return new ProfileFallback({ userDataDir: userData, home, log: (m) => logs.push(m), chromePath: "/fake/Google Chrome", ...over });
}

describe("Agent Chrome profile", () => {
  it("seeds from the owner's profile once; a second start doesn't copy again", async () => {
    const fb = fallback();
    await fb.prepareProfile();
    expect(readFileSync(path.join(agentDir(), "Default", "Cookies"), "utf8")).toBe("cookies-v1");
    const st = readAgentChromeStatus(userData);
    expect(st).toMatchObject({ seeded: true, profile: "Default" });
    expect(st?.seeded && !Number.isNaN(Date.parse(st.at))).toBe(true);

    // Owner's cookies change; Agent Chrome's own sign-ins must survive.
    writeFileSync(path.join(owner, "Default", "Cookies"), "cookies-v2");
    writeFileSync(path.join(agentDir(), "Default", "Cookies"), "signed-in-inside-agent-chrome");
    await fallback().prepareProfile();
    expect(readFileSync(path.join(agentDir(), "Default", "Cookies"), "utf8")).toBe("signed-in-inside-agent-chrome");
  });

  it("owner's Chrome open at seed time → still seeded (live copy)", async () => {
    lockAt(owner, process.pid);
    await fallback().prepareProfile();
    expect(readFileSync(path.join(agentDir(), "Default", "Cookies"), "utf8")).toBe("cookies-v1");
    expect(readAgentChromeStatus(userData)).toMatchObject({ seeded: true, profile: "Default" });
  });

  it("a profile that started empty (older build, Chrome was open) is seeded on the next start", async () => {
    mkdirSync(path.join(agentDir(), "Default"), { recursive: true });
    writeFileSync(path.join(userData, "agent-chrome-status.json"), JSON.stringify({ seeded: false, reason: "chrome_open" }));
    lockAt(owner, process.pid);
    await fallback().prepareProfile();
    expect(readFileSync(path.join(agentDir(), "Default", "Cookies"), "utf8")).toBe("cookies-v1");
    expect(readAgentChromeStatus(userData)).toMatchObject({ seeded: true });
  });

  it("a browser call prepares the profile and launches Chrome on agent-chrome/", async () => {
    mkdirSync(path.join(userData, "chrome-profile", "Default"), { recursive: true });
    const launches: string[] = [];
    const fb = fallback({
      launch: async (_bin, dir) => {
        launches.push(dir);
        throw new BrowserError("internal", "stub launch");
      },
    });
    await expect(fb.call("local_browser_tabs", {})).rejects.toMatchObject({ message: "stub launch" });
    expect(launches).toEqual([agentDir()]);
    expect(readAgentChromeStatus(userData)?.seeded).toBe(true);
    expect(existsSync(path.join(userData, "chrome-profile"))).toBe(false);
  });

  it("removes the legacy chrome-profile dir", async () => {
    mkdirSync(path.join(userData, "chrome-profile", "Default"), { recursive: true });
    writeFileSync(path.join(userData, "chrome-profile", "Default", "Cookies"), "old");
    await fallback().removeLegacyProfile();
    expect(existsSync(path.join(userData, "chrome-profile"))).toBe(false);
    await fallback().removeLegacyProfile(); // idempotent
  });

  it("launches with the Agent Chrome flags", async () => {
    const bin = path.join(root, "fake-chrome.sh");
    const argsFile = path.join(root, "args.txt");
    writeFileSync(
      bin,
      `#!/bin/sh
printf '%s\\n' "$@" > "${argsFile}"
for a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done
printf '9222\\n/devtools/browser/x\\n' > "$d/DevToolsActivePort"
`,
    );
    chmodSync(bin, 0o755);
    mkdirSync(agentDir(), { recursive: true });
    const r = await launchChrome(bin, agentDir());
    expect(r.wsUrl).toBe("ws://127.0.0.1:9222/devtools/browser/x");
    const args = readFileSync(argsFile, "utf8").trim().split("\n");
    expect(args).toEqual(
      expect.arrayContaining([
        `--user-data-dir=${agentDir()}`,
        "--remote-debugging-port=0",
        "--no-first-run",
        "--no-default-browser-check",
        "--window-name=Azaris Agent",
        "--disable-blink-features=AutomationControlled",
        "--test-type",
        expect.stringMatching(/^--host-resolver-rules=MAP azaris\.ai ~NOTFOUND, MAP \*\.azaris\.ai ~NOTFOUND/),
      ]),
    );
  });

  // A stand-in for a running Agent Chrome: a live process holding the lock, with these arguments.
  function runningChrome(args: string[]): number {
    const p = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "--", ...args], { stdio: "ignore" });
    children.push(p);
    mkdirSync(agentDir(), { recursive: true });
    lockAt(agentDir(), p.pid!);
    writeFileSync(path.join(agentDir(), "DevToolsActivePort"), "1\n/devtools/browser/x\n");
    return p.pid!;
  }
  const children: ReturnType<typeof spawn>[] = [];
  afterEach(() => children.splice(0).forEach((p) => p.kill("SIGKILL")));
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it("an Agent Chrome an older Desktop launched (navigator.webdriver on) is quit and launched again", async () => {
    const pid = runningChrome([`--user-data-dir=${agentDir()}`, "--remote-debugging-port=0"]);
    const launches: string[] = [];
    const fb = fallback({
      launch: async (_bin, dir) => {
        launches.push(dir);
        throw new BrowserError("internal", "stub launch");
      },
    });
    await expect(fb.call("local_browser_tabs", {})).rejects.toMatchObject({ message: "stub launch" });
    expect(launches).toEqual([agentDir()]);
    expect(alive(pid)).toBe(false);
  });

  it("so is one that could still open Azaris's own pages", async () => {
    const pid = runningChrome([`--user-data-dir=${agentDir()}`, "--remote-debugging-port=0", "--disable-blink-features=AutomationControlled"]);
    const fb = fallback({ launch: () => Promise.reject(new BrowserError("internal", "stub launch")) });
    await expect(fb.call("local_browser_tabs", {})).rejects.toMatchObject({ message: "stub launch" });
    expect(alive(pid)).toBe(false);
  });

  it("an Agent Chrome running with today's switches is reused", async () => {
    const pid = runningChrome([`--user-data-dir=${agentDir()}`, "--remote-debugging-port=0", "--disable-blink-features=AutomationControlled", noAzaris()]);
    const launches: string[] = [];
    const fb = fallback({
      launch: async (_bin, dir) => {
        launches.push(dir);
        throw new BrowserError("internal", "stub launch");
      },
    });
    // Reused: it connects to the DevToolsActivePort (nothing listens there in the test).
    await expect(fb.call("local_browser_tabs", {})).rejects.not.toMatchObject({ message: "stub launch" });
    expect(launches).toEqual([]);
    expect(alive(pid)).toBe(true);
  });
});

describe("Re-import my logins", () => {
  it("refuses while the owner's Chrome is running", async () => {
    const fb = fallback();
    await fb.prepareProfile();
    lockAt(owner, process.pid);
    writeFileSync(path.join(owner, "Default", "Cookies"), "cookies-v2");
    expect(await fb.reimport()).toBe("Quit Chrome first (⌘Q), then try again.");
    expect(readFileSync(path.join(agentDir(), "Default", "Cookies"), "utf8")).toBe("cookies-v1");
  });

  it("stops a running Agent Chrome, copies over the profile and records the import", async () => {
    lockAt(owner, process.pid);
    const fb = fallback();
    await fb.prepareProfile(); // empty: Chrome was open
    rmSync(path.join(owner, "SingletonLock"));

    // An Agent Chrome left over from an earlier session (not ours to close via CDP).
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    const exited = new Promise((r) => child.once("exit", r));
    lockAt(agentDir(), child.pid!);
    writeFileSync(path.join(agentDir(), "Default", "Bookmarks"), "agent-only");

    expect(await fb.reimport()).toBeNull();
    await exited;
    expect(readFileSync(path.join(agentDir(), "Default", "Cookies"), "utf8")).toBe("cookies-v1");
    expect(existsSync(path.join(agentDir(), "Default", "Bookmarks"))).toBe(false);
    expect(readAgentChromeStatus(userData)).toMatchObject({ seeded: true, profile: "Default" });
  });

  it("the service passes refusals through and reports a missing Chrome", async () => {
    lockAt(owner, process.pid);
    const svc = service({ connected: false });
    expect(await svc.reimportChromeLogins!()).toBe("Quit Chrome first (⌘Q), then try again.");
    await svc.stop();
    const noChrome = service({ connected: false, chromePath: null });
    expect(await noChrome.reimportChromeLogins!()).toMatch(/isn't installed/);
    await noChrome.stop();
  });
});

function fakeServer(connected: boolean): NativeHostServer {
  return {
    connected: () => connected,
    onChange: () => () => {},
    start: async () => {},
    stop: async () => {},
    request: async () => [{ type: "text", text: "from-extension" }],
  } as unknown as NativeHostServer;
}

function service(o: { connected: boolean; chromePath?: string | null }) {
  return createBrowserService(
    { userDataDir: userData, log: () => {}, hostName: "ai.example.test", extensionId: "a".repeat(32) },
    {
      home,
      server: fakeServer(o.connected),
      fallback: fallback({
        chromePath: o.chromePath === undefined ? "/fake/Google Chrome" : o.chromePath,
        launch: async () => {
          throw new BrowserError("internal", "agent-chrome-launch");
        },
      }),
    },
  );
}

const ctx = { agentId: "a", agentName: "A", approve: async () => "allow" as const, signal: new AbortController().signal };

describe("availability", () => {
  const cases: { connected: boolean; agentChrome: boolean; chrome: boolean; available: boolean; backend: "extension" | "agent-chrome" | "none" }[] = [
    { connected: true, agentChrome: true, chrome: true, available: true, backend: "extension" },
    { connected: true, agentChrome: false, chrome: false, available: true, backend: "extension" },
    { connected: false, agentChrome: true, chrome: true, available: true, backend: "agent-chrome" },
    { connected: false, agentChrome: true, chrome: false, available: false, backend: "none" },
    { connected: false, agentChrome: false, chrome: true, available: false, backend: "none" },
  ];
  for (const c of cases) {
    it(`extension ${c.connected ? "on" : "off"}, Agent Chrome ${c.agentChrome ? "on" : "off"}, Chrome ${c.chrome ? "found" : "missing"} → ${c.backend}`, async () => {
      const svc = service({ connected: c.connected, chromePath: c.chrome ? "/fake/Google Chrome" : null });
      svc.setFallbackEnabled(c.agentChrome);
      expect(svc.available()).toBe(c.available);
      expect(svc.extensionConnected?.()).toBe(c.connected);
      const run = svc.executors.local_browser_tabs!({}, ctx);
      if (c.backend === "extension") await expect(run).resolves.toEqual([{ type: "text", text: "from-extension" }]);
      else if (c.backend === "agent-chrome") await expect(run).rejects.toMatchObject({ message: "agent-chrome-launch" });
      else await expect(run).rejects.toMatchObject({ code: "unsupported", message: NOT_CONNECTED_MESSAGE });
      await svc.stop();
    });
  }

  it("the not-connected text points at Agent Chrome", () => {
    expect(NOT_CONNECTED_MESSAGE).toBe("Chrome isn't available on this Mac — ask the owner to turn on Agent Chrome in Azaris settings (Google Chrome must be installed).");
  });
});
