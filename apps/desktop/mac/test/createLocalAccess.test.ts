import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CallFrame, ResultFrame } from "../src/access/protocol";
import type { WorkspaceLinkOptions } from "../src/local/link";
import type { SettingsView } from "../src/shared/ipc";

const fake = vi.hoisted(() => ({
  asked: [] as { message: string; detail: string }[],
  answer: 0,
  browser: { options: null as Record<string, unknown> | null, on: [] as boolean[], connected: false, enabled: false, stopped: 0, reimported: 0, changed: () => {} },
  opened: [] as string[],
  links: [] as { o: unknown; updates: number; stopped: boolean }[],
  approvals: [] as string[],
  approve: "allow",
}));
vi.mock("electron", () => ({
  app: { on: () => undefined, getLoginItemSettings: () => ({ openAtLogin: false }), getAppPath: () => "/app" },
  BaseWindow: class {
    static getFocusedWindow = () => null;
  },
  BrowserWindow: class {},
  dialog: { showMessageBox: async (...args: unknown[]) => (fake.asked.push(args.at(-1) as (typeof fake.asked)[number]), { response: fake.answer }) },
  ipcMain: { handle: () => undefined, on: () => undefined },
  Notification: class {
    static isSupported = () => false;
  },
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
}));
vi.mock("../src/browser", async (original) => ({
  ...(await original<object>()),
  createBrowserService: (options: Record<string, unknown>) => {
    const b = fake.browser;
    b.options = options;
    return {
      executors: { local_browser_tabs: async () => [{ type: "text", text: "no tabs" }] },
      available: () => b.connected || b.enabled,
      chromeInstalled: () => true,
      extensionConnected: () => b.connected,
      onChange: (cb: () => void) => void (b.changed = cb),
      installNativeHost: async () => undefined,
      setFallbackEnabled: (on: boolean) => void (b.on.push(on), (b.enabled = on)),
      reimportChromeLogins: async () => (b.reimported++, "Quit Chrome first."),
      stop: async () => void b.stopped++,
    };
  },
}));
vi.mock("../src/browser/ownerBrowser", () => ({ openInOwnersBrowser: async () => undefined, openInOwnersChrome: async (url: string) => void fake.opened.push(url) }));
vi.mock("../src/access/deviceInfo", () => ({ getDeviceInfo: async () => ({ name: "Test Mac", model: "Mac0,0", os: "macOS 26" }) }));
vi.mock("../src/access/approvalWindow", () => ({
  registerApprovalIpc: () => undefined,
  electronPresenter: (view: unknown) => (fake.approvals.push(JSON.stringify(view)), { answer: Promise.resolve(fake.approve), close: () => undefined }),
}));
vi.mock("../src/local/link", () => ({
  WorkspaceLink: class {
    seen = { o: null as unknown, updates: 0, stopped: false };
    origin = "http://127.0.0.1:3212";
    constructor(o: unknown) {
      this.seen.o = o;
      fake.links.push(this.seen);
    }
    start() {}
    stop() {
      this.seen.stopped = true;
    }
    nudge() {}
    update() {
      this.seen.updates++;
    }
  },
}));

import { createLocalAccess } from "../src/local/createLocalAccess";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "azaris-local-"));
  fake.asked.length = fake.links.length = fake.approvals.length = 0;
  fake.answer = fake.opened.length = fake.browser.on.length = 0;
  Object.assign(fake.browser, { options: null, connected: false, enabled: false, stopped: 0, reimported: 0 });
  fake.approve = "allow";
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

async function start() {
  const views: SettingsView[] = [];
  const access = createLocalAccess({
    packaged: true,
    folder,
    appFolder: "/the/app",
    identity: { nativeHost: "ai.example.test", extension: { id: "a".repeat(32), url: "https://store.example/ext" } },
    helperPath: path.join(folder, "no-helper"),
    window: () => null,
    workspace: async () => null,
    windowOpened: () => undefined,
    changed: (v) => views.push(v),
  });
  expect(readdirSync(folder), "making it writes nothing").toEqual(existsSync(path.join(folder, "state.json")) ? readdirSync(folder) : []);
  await access.start();
  const seen = fake.links.at(-1)!;
  const link = seen.o as WorkspaceLinkOptions;
  const page = (name: string, ...args: unknown[]) => Promise.resolve(access.handlers[`web-mac:${name}`]!(...args)) as Promise<SettingsView>;
  let n = 0;
  const run = (tool: string, args: Record<string, unknown>, signal = new AbortController().signal): Promise<ResultFrame> =>
    link.onCall({ type: "call", id: `c${++n}`, agent_id: "a1", agent_name: "Atlas", tool, args, deadline_ms: 5_000 } as CallFrame, signal);
  return { access, views, link, seen, page, run };
}

it("starts with everything off, and offers the workspace nothing", async () => {
  const { link, page, run } = await start();
  expect(link.offer()).toMatchObject({ name: "Test Mac", tools: [] });
  expect(await page("get")).toMatchObject({
    readFiles: false,
    changeFiles: false,
    screen: false,
    macApps: false,
    messages: false,
    terminal: false,
    chrome: false,
    agentChrome: false,
    chromeAvailable: false,
    chromeInstalled: true,
    browserService: true,
    askFirst: true,
    paused: false,
  });
  expect(await run("local_files_list", { path: "~" })).toMatchObject({ ok: false, error: { code: "unsupported" } });
  expect(await run("local_terminal_run", { command: "id" })).toMatchObject({ ok: false });
  expect(fake.approvals).toEqual([]);
});

it("asks before anything widens, says where it goes, and keeps the answer", async () => {
  const { page, link, seen, access } = await start();
  fake.answer = 1; // Cancel
  await page("update", { readFiles: true });
  expect(link.offer().tools).toEqual([]);
  fake.answer = 0;
  await page("update", { readFiles: true });
  expect(fake.asked.at(-1)!.detail).toContain("the AI provider you chose");
  expect(fake.asked.at(-1)!.detail).not.toMatch(/cloud/i);
  expect(link.offer().tools).toContain("local_files_list");
  expect(link.offer().tools).not.toContain("local_files_write");
  expect(seen.updates).toBe(1);
  // What only Cloud has can't be turned on from here, and nobody is asked.
  const asked = fake.asked.length;
  expect(await page("update", { code: true, remoteApprovals: true, everydayChrome: true })).toMatchObject({ code: false, everydayChrome: false });
  expect(fake.asked).toHaveLength(asked);
  expect(link.offer().tools.some((t) => /code|browser/.test(t))).toBe(false);
  access.stop();
  expect(seen.stopped).toBe(true);
  expect((await start()).link.offer().tools).toContain("local_files_list");
});

it("asks for each command, and a pause ends everything at once", async () => {
  const { page, run, access, link } = await start();
  await page("update", { terminal: true });
  fake.approve = "deny";
  expect(await run("local_terminal_run", { command: "echo hi" })).toMatchObject({ ok: false, error: { code: "denied" } });
  expect(fake.approvals).toHaveLength(1);
  expect(fake.approvals[0]).toContain("echo hi");
  access.setPaused(true);
  expect(access.menu()).toEqual({ status: "Paused", paused: true });
  expect(await run("local_terminal_run", { command: "echo hi" })).toMatchObject({ ok: false });
  expect(fake.approvals).toHaveLength(1);
  expect(await page("activity")).toHaveLength(2);
  link.onState("connected");
  access.setPaused(false);
  expect(access.menu()).toEqual({ status: "Connected", paused: false });
  expect(access.busy()).toBe(false);
});

it("stops asking only after the owner says so here, and asks again when told to", async () => {
  const first = await start();
  first.link.onWorkspace("w1");
  await first.page("update", { terminal: true });
  fake.approve = "deny";
  fake.answer = 1; // Cancel
  expect((await first.page("update", { askFirst: false })).askFirst).toBe(true);
  expect(fake.asked.at(-1)!.message).toContain("without asking");
  expect(await first.run("local_terminal_run", { command: "true" })).toMatchObject({ ok: false, error: { code: "denied" } });
  expect(fake.approvals).toHaveLength(1);

  fake.answer = 0;
  expect((await first.page("update", { askFirst: false })).askFirst).toBe(false);
  await first.run("local_terminal_run", { command: "true" });
  expect(fake.approvals).toHaveLength(1);
  expect((await first.page("activity") as unknown as { decision: string }[]).map((r) => r.decision)).toContain("not-asked");
  // What is switched off stays off.
  expect(await first.run("local_files_list", { path: "~" })).toMatchObject({ ok: false, error: { code: "unsupported" } });
  first.access.stop();

  // Kept for the next start, and turned back on without a question.
  const { page, run, link } = await start();
  expect((await page("get")).askFirst).toBe(false);
  const asked = fake.asked.length;
  expect((await page("update", { askFirst: true })).askFirst).toBe(true);
  expect(fake.asked).toHaveLength(asked);
  await run("local_terminal_run", { command: "true" });
  expect(fake.approvals).toHaveLength(2);

  // Another workspace's agents ask.
  await page("update", { askFirst: false });
  link.onWorkspace("w2");
  expect((await page("get")).askFirst).toBe(true);
});

it("takes no settings another program wrote", async () => {
  const first = await start();
  await first.page("update", { readFiles: true });
  first.access.stop();
  const file = path.join(folder, "state.json");
  writeFileSync(file, JSON.stringify({ paired: null, paused: false, settings: { readFiles: true, terminal: true, askFirst: false, roots: ["/"] }, rules: [] }));
  const { link, page } = await start();
  expect(link.offer().tools).toEqual([]);
  expect(await page("get")).toMatchObject({ askFirst: true, notice: expect.stringContaining("switched off") });
});

it("gives another workspace nothing the owner allowed this one", async () => {
  const first = await start();
  first.link.onWorkspace("w1");
  await first.page("update", { readFiles: true, terminal: true });
  first.access.stop();
  const { link, page } = await start();
  link.onWorkspace("w1");
  expect(link.offer().tools).toContain("local_terminal_run");
  // It changes while a question about the old one is open: that yes is not for it.
  const question = page("update", { screen: true });
  link.onWorkspace("w2");
  expect((await question).screen).toBe(false);
  expect(link.offer().tools).toEqual([]);
  expect(await page("get")).toMatchObject({ readFiles: false, terminal: false, rules: [], notice: expect.stringContaining("different workspace") });
});

it("gives them a Chrome of their own, or the owner's through the extension Cloud agents use too", async () => {
  const { page, link, run, access } = await start();
  expect(fake.browser.options).toMatchObject({ userDataDir: folder, extensionDir: "/the/app", hostName: "ai.example.test" });
  const asked = fake.asked.length;
  expect(await page("update", { chrome: true, agentChrome: true })).toMatchObject({ chrome: true, agentChrome: true, chromeAvailable: true });
  expect(fake.asked).toHaveLength(asked + 1);
  expect(fake.asked.at(-1)!.detail).toMatch(/copy of your logins.*ask you first.*the AI provider you chose/);
  expect(link.offer().tools).toContain("local_browser_open");
  expect(await run("local_browser_tabs", {})).toMatchObject({ ok: true });
  expect(await page("reimport-chrome")).toMatchObject({ agentChromeNotice: "Quit Chrome first." });
  await page("add-chrome-extension");
  expect(fake.opened).toEqual(["https://store.example/ext"]);

  // Agent Chrome off and no extension: nothing to browse in, until one connects.
  await page("update", { agentChrome: false });
  expect(link.offer().tools).not.toContain("local_browser_open");
  fake.browser.connected = true;
  fake.browser.changed();
  expect(link.offer().tools).toContain("local_browser_open");
  expect(await page("get")).toMatchObject({ extensionConnected: true });

  // Another workspace's agents get none of it.
  link.onWorkspace("one");
  await page("update", { agentChrome: true });
  link.onWorkspace("two");
  expect(fake.browser.on.at(-1)).toBe(false);
  expect(link.offer().tools).toEqual([]);
  expect(await run("local_browser_tabs", {})).toMatchObject({ ok: false });
  access.stop();
  expect(fake.browser.stopped).toBe(1);
});
