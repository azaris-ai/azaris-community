import { createHmac } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportPrivateKeyDer, generateDeviceKeys } from "../src/access/deviceIdentity";
import { originsFor } from "../src/access/origins";
import type { MacAccessHost } from "../src/app/host";
import type { createMacTools, MacToolsDeps } from "../src/app/tools";
import type { SettingsView } from "../src/shared/ipc";

type Handler = (...args: unknown[]) => unknown;
const fake = vi.hoisted(() => ({
  ipc: new Map<string, unknown>(),
  asked: [] as { message: string; detail: string }[],
  answer: 0,
  tunnels: [] as { opts: Record<string, unknown>; started: boolean; stopped: boolean; hellos: number }[],
  browser: { options: null as Record<string, unknown> | null, fallback: [] as boolean[], installed: 0, stopped: 0 },
  hosted: { made: 0, installed: false, begun: 0, updated: 0, stopped: 0 },
  used: [] as string[],
}));

// safeStorage's stand-in, as in store.test.ts.
vi.mock("electron", () => ({
  app: { on: () => fake.used.push("app.on"), getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings: () => fake.used.push("login item"), getAppPath: () => "/app" },
  BaseWindow: class {
    static getFocusedWindow = () => null;
  },
  BrowserWindow: class {},
  dialog: {
    showMessageBox: async (...args: unknown[]) => {
      fake.asked.push(args.at(-1) as { message: string; detail: string });
      return { response: fake.answer };
    },
  },
  ipcMain: { handle: (name: string, fn: unknown) => fake.ipc.set(name, fn), on: () => undefined },
  Notification: class {
    static isSupported = () => false;
  },
  powerMonitor: { getSystemIdleTime: () => 0, getSystemIdleState: () => "active" },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ours:${s}`),
    decryptString: (b: Buffer) => {
      if (!b.toString().startsWith("ours:")) throw new Error("can't decrypt");
      return b.toString().slice(5);
    },
  },
  shell: {},
  screen: {},
  nativeImage: {},
  desktopCapturer: {},
  systemPreferences: { isTrustedAccessibilityClient: () => false, getMediaAccessStatus: () => "denied" },
  protocol: {},
  session: {},
}));
vi.mock("../src/access/tunnel", () => ({
  TunnelClient: class {
    seen = { opts: {} as Record<string, unknown>, started: false, stopped: false, hellos: 0 };
    constructor(opts: Record<string, unknown>) {
      this.seen.opts = opts;
      fake.tunnels.push(this.seen);
    }
    start() {
      this.seen.started = true;
    }
    stop() {
      this.seen.stopped = true;
    }
    sendHello() {
      this.seen.hellos++;
    }
    sendFrame() {
      return true;
    }
  },
}));
vi.mock("../src/access/deviceInfo", () => ({ getDeviceInfo: async () => ({ name: "Test Mac", model: "Mac0,0", os: "macOS 26" }) }));
vi.mock("../src/telemetry/crashReports", () => ({ reportMemory: () => undefined }));
vi.mock("../src/browser", async (original) => ({
  ...(await original<object>()),
  createBrowserService: (options: Record<string, unknown>) => {
    fake.browser.options = options;
    return {
      executors: {},
      available: () => true,
      onChange: () => undefined,
      installNativeHost: async () => void fake.browser.installed++,
      setFallbackEnabled: (on: boolean) => void fake.browser.fallback.push(on),
      stop: async () => void fake.browser.stopped++,
    };
  },
}));
vi.mock("../src/app/hosted", () => ({
  loginItems: () => ({ getLoginItemSettings: () => ({ status: "not-registered" }) }),
  createHostedAgents: () => {
    fake.hosted.made++;
    return {
      available: () => fake.hosted.installed,
      executors: {},
      begin: () => void fake.hosted.begun++,
      updated: () => void fake.hosted.updated++,
      handlers: { "web-hosting:get": () => null },
      refresh: () => undefined,
      closeTerminals: () => undefined,
      terminals: () => 0,
      liveViews: () => 0,
      lastActivity: () => 0,
      stop: () => void fake.hosted.stopped++,
    };
  },
}));
vi.mock("../src/app/tools", async (original) => {
  const real = await original<{ createMacTools: typeof createMacTools }>();
  return { ...real, createMacTools: (d: MacToolsDeps) => ({ ...real.createMacTools(d), readPermissions: async () => ({ accessibility: true, screenRecording: false }) }) };
});

import { createMacAccess } from "../src/app/createMacAccess";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "azaris-access-"));
  fake.ipc.clear();
  fake.asked.length = fake.tunnels.length = fake.used.length = fake.browser.fallback.length = 0;
  fake.answer = 0;
  Object.assign(fake.browser, { options: null, installed: 0, stopped: 0 });
  Object.assign(fake.hosted, { made: 0, installed: false, begun: 0, updated: 0, stopped: 0 });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

function setup(over: Partial<MacAccessHost> = {}) {
  const bridge = new Map<string, Handler>();
  const groups: string[] = [];
  const shown: (string | undefined)[] = [];
  const sent: [string, unknown][] = [];
  const access = createMacAccess({
    version: "0.6.8",
    packaged: true,
    identity: { official: true, nativeHost: "ai.example.host", extension: { id: "a".repeat(32), url: null } },
    target: "production",
    canHost: true,
    folder,
    helperPath: path.join(folder, "no-helper"),
    cloud: {
      window: () => null,
      show: (url) => shown.push(url),
      send: (channel, value) => sent.push([channel, value]),
      handle: (group, handlers) => {
        groups.push(group);
        for (const [name, fn] of Object.entries(handlers)) bridge.set(name, fn);
      },
    },
    windowOpened: () => undefined,
    windowVisible: () => false,
    changed: () => undefined,
    quitting: () => false,
    updates: { readySince: () => null, installQuietly: async () => false, checkIfStale: () => undefined },
    ...over,
  });
  const call = (name: string, ...args: unknown[]) => Promise.resolve(bridge.get(name)!(...args)) as Promise<SettingsView>;
  return { access, groups, shown, sent, call };
}

const paired = {
  device_id: "dev_1",
  devgw_url: "wss://devices.azaris.ai",
  account_email: "owner@example.com",
  paired_at: "2026-12-01T00:00:00.000Z",
  api_origin: originsFor("production").api,
};
// state.json's settings and rules as 0.2.44, the last version of the separate
// Mac app, wrote them.
const settings0244 = {
  roots: ["~/Desktop", "~/Documents", "/opt/work"],
  readFiles: true,
  changeFiles: false,
  chrome: true,
  agentChrome: true,
  everydayChrome: true,
  everydayChromePicked: false,
  screen: true,
  macApps: true,
  messages: false,
  code: true,
  terminal: true,
  remoteApprovals: true,
};
const rule = { id: "r1", agent_id: "a1", agent_name: "Cedar", class: "write", scope: "/Users/x/Projects", label: "in ~/Projects", created_at: "2026-12-01T00:00:00.000Z" };

/** Writes a data folder the way 0.2.44 did. On purpose not with this app's own code. */
function folderFrom0244(state: Record<string, unknown> = {}, device = true): Record<string, unknown> {
  const o: Record<string, unknown> = { paired, paused: false, pairingDeclined: false, settings: settings0244, rules: [rule], ...state };
  const key = Buffer.alloc(32, 7).toString("base64");
  const deviceKey = device ? exportPrivateKeyDer(generateDeviceKeys().privateKey).toString("base64") : "";
  const covered = ["paired", "paused", "pairingDeclined", "settings", "rules", "lastAccount"].filter((k) => o[k] !== undefined).map((k) => [k, o[k]]);
  const seal = createHmac("sha256", Buffer.from(key, "base64")).update(`azaris state v1\n${deviceKey}\n${JSON.stringify(covered)}`).digest("base64");
  writeFileSync(path.join(folder, "state.json"), JSON.stringify({ ...o, seal }, null, 2));
  writeFileSync(path.join(folder, "state-key.bin"), `ours:${key}`);
  if (device) writeFileSync(path.join(folder, "device-key.bin"), `ours:${deviceKey}\n`);
  return { ...o, seal };
}
const files = () => Object.fromEntries(readdirSync(folder).map((f) => [f, readFileSync(path.join(folder, f), "utf8")]));

describe("an owner of the earlier Mac app", () => {
  it("keeps the pairing, every switch, folder and rule, and connects at once", async () => {
    folderFrom0244();
    const before = files();
    const { access, call, shown } = setup();
    await access.start();
    // Nothing is rewritten, so going back would find its own files too.
    expect(files()).toEqual(before);
    const view = await call("web-mac:get");
    const { everydayChromePicked: _picked, roots, ...switches } = settings0244;
    expect(view).toMatchObject({ ...switches, paired: true, accountEmail: "owner@example.com", paused: false });
    expect(view.roots.map((r) => r.path)).toEqual(roots);
    expect(view.rules).toEqual([{ id: "r1", agentName: "Cedar", kind: "write", label: "in ~/Projects" }]);
    expect(view.notice).toBeUndefined();
    expect(fake.tunnels).toHaveLength(1);
    expect(fake.tunnels[0]).toMatchObject({ started: true, opts: { devgwUrl: paired.devgw_url, deviceId: "dev_1", appVersion: "0.6.8" } });
    const hello = JSON.stringify((fake.tunnels[0]!.opts.hello as () => unknown)());
    for (const tool of ["local_files_read", "local_terminal_run"]) expect(hello).toContain(tool);
    expect(hello).not.toContain("local_files_write");
    expect(fake.asked).toEqual([]);
    expect(shown).toEqual([]);
    access.stop();
  });

  it("still asks when the file says nothing about it, as before 0.2.46", async () => {
    folderFrom0244();
    const { access, call } = setup();
    await access.start();
    expect((await call("web-mac:get")).askFirst).toBe(true);
    access.stop();
  });

  it("keeps asking turned off, and Terminal and Claude Code's always allowed, as 0.2.46 saved them", async () => {
    const more = [
      { ...rule, id: "r2", class: "terminal", scope: "/Users/x/Projects", label: "running commands in ~/Projects" },
      { ...rule, id: "r3", class: "code", scope: "/Users/x/Projects\ntool:Task", label: "Task" },
      { ...rule, id: "r4", class: "screen", scope: "com.google.Chrome", label: "to control Google Chrome" },
    ];
    folderFrom0244({ settings: { ...settings0244, askFirst: false }, rules: [rule, ...more] });
    const { access, call } = setup();
    await access.start();
    const view = await call("web-mac:get");
    expect(view.askFirst).toBe(false);
    expect(view.rules.map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4"]);
    // Back on goes straight through; off again asks in a window of the app's own.
    expect((await call("web-mac:update", { askFirst: true })).askFirst).toBe(true);
    expect(fake.asked).toEqual([]);
    await call("web-mac:update", { askFirst: false });
    expect(fake.asked.map((a) => a.message)).toEqual(["Let your agents act on this Mac without asking?"]);
    access.stop();
  });

  it("stays paused, or without a rule or folder list, as they left it", async () => {
    folderFrom0244({ paused: true, rules: [], settings: { ...settings0244, roots: [] } });
    const { access, call } = setup();
    await access.start();
    expect(await call("web-mac:get")).toMatchObject({ paused: true, status: "Paused", roots: [], rules: [] });
    expect(access.menu()).toEqual({ status: "Paused", connected: true, paused: true });
    access.stop();
  });

  it("whose no to pairing was saved is not asked again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    folderFrom0244({ paired: null, pairingDeclined: true, lastAccount: { account_email: "owner@example.com", api_origin: paired.api_origin } }, false);
    const { access } = setup();
    await access.start();
    expect(fetch).not.toHaveBeenCalled();
    expect(fake.tunnels).toEqual([]);
    access.stop();
  });

  it("gets everything switched off, and is told, when something else changed the file", async () => {
    folderFrom0244({ settings: { ...settings0244, askFirst: false } });
    const file = path.join(folder, "state.json");
    writeFileSync(file, readFileSync(file, "utf8").replace('"messages": false', '"messages": true'));
    const { access, call } = setup();
    await access.start();
    const view = await call("web-mac:get");
    expect([view.messages, view.terminal, view.readFiles, view.remoteApprovals]).toEqual([false, false, false, false]);
    expect(view.askFirst).toBe(true);
    expect(view.paired).toBe(true);
    expect(fake.asked.map((a) => a.message)).toEqual(["Your agents' access to this Mac is off"]);
    access.stop();
  });
});

describe("a new owner who accepted", () => {
  it("has every switch off, isn't paired and isn't asked anything", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { access, call, groups, shown } = setup();
    await access.start();
    const view = await call("web-mac:get");
    expect(Object.entries(view).filter(([k, v]) => v === true && !["hostsAgents", "browserService", "chromeAvailable", "launchAtLoginSupported"].includes(k))).toEqual([["askFirst", true]]);
    expect(fake.tunnels).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(fake.asked).toEqual([]);
    expect(shown).toEqual([]);
    expect(groups).toEqual(["mac", "hermes", "hosting"]);
    expect(fake.used).not.toContain("login item");
    access.stop();
  });

  it("turns a switch on only after a yes on this Mac", async () => {
    const { access, call } = setup();
    await access.start();
    fake.answer = 1;
    expect((await call("web-mac:update", { terminal: true })).terminal).toBe(false);
    expect(fake.asked).toHaveLength(1);
    fake.answer = 0;
    expect((await call("web-mac:update", { terminal: true })).terminal).toBe(true);
    // Turning off needs no question.
    expect((await call("web-mac:update", { terminal: false })).terminal).toBe(false);
    expect(fake.asked).toHaveLength(2);
    access.stop();
  });
});

describe("what a build can do", () => {
  it("leaves hosting out, and never looks for it, when the build can't host", async () => {
    const { access, groups } = setup({ canHost: false });
    await access.start();
    expect(groups).toEqual(["mac", "hermes"]);
    expect(fake.hosted.made).toBe(0);
    access.stop();
  });

  it("gives Chrome this copy's own names", async () => {
    const { access } = setup();
    await access.start();
    expect(fake.browser.options).toMatchObject({ hostName: "ai.example.host", extensionId: "a".repeat(32), userDataDir: folder });
    expect(fake.browser.installed).toBe(1);
    access.stop();
    expect(fake.browser.stopped + fake.hosted.stopped).toBe(2);
    access.stop();
    expect(fake.browser.stopped).toBe(1);
  });

  it("does nothing until it is started", () => {
    folderFrom0244();
    const before = files();
    setup();
    expect(files()).toEqual(before);
    expect([fake.ipc.size, fake.tunnels.length, fake.browser.options, fake.used.length]).toEqual([0, 0, null, 0]);
  });
});

describe("connecting this Mac", () => {
  const answers = (account: string) =>
    vi.fn(async (url: string) => {
      const body = url.endsWith("/start")
        ? { pairing_id: "p1", user_code: "ABCD-1234", approve_url: "https://azaris.ai/app/devices/pair?p=p1", expires_at: new Date(Date.now() + 600_000).toISOString(), interval: 0 }
        : { device_id: "dev_2", devgw_url: "wss://devices.azaris.ai", account_email: account };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    });

  it("to another account asks first, then starts with every switch off, and asking on", async () => {
    folderFrom0244({ settings: { ...settings0244, askFirst: false } });
    vi.stubGlobal("fetch", answers("other@example.com"));
    const { access, call, shown } = setup();
    await access.start();
    await call("web-mac:connect");
    await vi.waitFor(async () => expect((await call("web-mac:get")).accountEmail).toBe("other@example.com"), { timeout: 15_000 });
    expect(fake.asked.map((a) => a.message)).toEqual(["Connect this Mac again?", "Connect this Mac to other@example.com?"]);
    const view = await call("web-mac:get");
    expect([view.terminal, view.readFiles, view.screen, view.remoteApprovals, view.rules]).toEqual([false, false, false, false, []]);
    expect(view.askFirst).toBe(true);
    expect(fake.tunnels[0]!.stopped).toBe(true);
    expect(shown.at(-1)).toBe("https://azaris.ai/app/settings#computer");
    access.stop();
  }, 20_000);
});
