// Agent Chrome (the default): when the extension isn't connected and
// the owner left "Agent Chrome" on, launch the REAL Chrome binary on a
// persistent profile at <userData>/agent-chrome/ with remote debugging and
// drive it with the shared engine over CDP. The profile is seeded ONCE with a
// copy of the owner's Chrome profile (logins, cookies); after that it's the
// agents' own Chrome — the owner signs into anything missing there and it
// persists. Only "Re-import my logins" copies again.
//
// Why the real binary: cookies and saved logins are encrypted with the
// "Chrome Safe Storage" Keychain item, whose ACL trusts Google Chrome — so the
// same binary can decrypt the copy. macOS may still ask the owner once for Keychain access.
// Chrome 136+ refuses remote debugging on the *default* user-data dir; a copy
// in another dir is allowed.

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, promises as fsp, readFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { azarisOrigins, BrowserError, ownCookie, runBrowserTool, type TabHost, type TabId } from "../shared/browser";
import type { AgentChromeStatus } from "../shared/ipc";
import { ToolError, type ContentBlock } from "../access/protocol";
import type { Encryptor } from "../access/store";
import { CdpConnection } from "./cdpSocket";
import { noAzaris, NOT_WEBDRIVER } from "./chromeFlags";
import { Tabs } from "./tabs";
import type { BrowserBackend } from "./executors";
import { restoreSessionCookies, saveSessionCookies } from "./sessionCookies";

export const CHROME_APP_RELATIVE = "Google Chrome.app/Contents/MacOS/Google Chrome";

/** Files/dirs copied from the source profile. Caches, Service Worker, extensions and history are skipped. */
export const PROFILE_ENTRIES = [
  "Cookies",
  "Cookies-journal",
  "Network", // Chrome 96+ keeps Cookies here (plus small network state files)
  "Login Data",
  "Login Data-journal",
  "Login Data For Account",
  "Login Data For Account-journal",
  "Preferences",
  "Secure Preferences",
  "Web Data",
  "Web Data-journal",
  "Account Web Data",
  "Account Web Data-journal",
  "Bookmarks",
  "Local Storage",
  "Session Storage",
] as const;

/** Never copied even if they appear inside a copied dir. */
const SKIP_NAMES = new Set(["Cache", "Code Cache", "GPUCache", "Service Worker", "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "GrShaderCache", "ShaderCache", "Media Cache"]);

export function findChrome(home: string, exists: (p: string) => boolean = existsSync): string | null {
  for (const base of ["/Applications", path.join(home, "Applications")]) {
    const bin = path.join(base, CHROME_APP_RELATIVE);
    if (exists(bin)) return bin;
  }
  return null;
}

export function chromeUserDataDir(home: string): string {
  return path.join(home, "Library", "Application Support", "Google", "Chrome");
}

/** The pid in <user-data-dir>/SingletonLock ("<host>-<pid>"); undefined = no lock, null = unreadable. */
function lockPid(userDataDir: string): number | null | undefined {
  let target: string;
  try {
    target = readlinkSync(path.join(userDataDir, "SingletonLock"));
  } catch {
    return undefined;
  }
  const pid = Number(target.slice(target.lastIndexOf("-") + 1));
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** The command line of the Chrome holding userDataDir's lock; null when unknown. */
function lockCommand(userDataDir: string): Promise<string | null> {
  const pid = lockPid(userDataDir);
  if (typeof pid !== "number") return Promise.resolve(null);
  return new Promise((resolve) => execFile("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], (err, out) => resolve(err ? null : out.trim() || null)));
}

/** Chrome holds <user-data-dir>/SingletonLock → "<host>-<pid>" while running. */
export function isChromeRunning(userDataDir: string): boolean {
  const pid = lockPid(userDataDir);
  if (pid === undefined) return false;
  if (pid === null) return true; // unreadable lock: assume running
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The profile the owner last used (Local State profile.last_used), else "Default". */
export async function sourceProfileName(srcUserData: string): Promise<string> {
  try {
    const ls = JSON.parse(await fsp.readFile(path.join(srcUserData, "Local State"), "utf8"));
    const name = ls?.profile?.last_used;
    if (typeof name === "string" && name && !name.includes("/") && existsSync(path.join(srcUserData, name))) return name;
  } catch {
    /* fall through */
  }
  return "Default";
}

async function copyEntry(src: string, dest: string): Promise<void> {
  const st = await fsp.lstat(src).catch(() => null);
  if (!st || st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    await fsp.cp(src, dest, { recursive: true, filter: (s) => !SKIP_NAMES.has(path.basename(s)) });
  } else if (st.isFile()) {
    await fsp.copyFile(src, dest);
  }
}

/**
 * Copies the owner's profile into `dest` (replaced atomically). The copy is
 * always laid out as `<dest>/Default` so it launches with --profile-directory=Default.
 */
export async function copyProfile(srcUserData: string, dest: string): Promise<{ profile: string }> {
  const profile = await sourceProfileName(srcUserData);
  const tmp = `${dest}.new`;
  await fsp.rm(tmp, { recursive: true, force: true });
  await fsp.mkdir(path.join(tmp, "Default"), { recursive: true, mode: 0o700 });
  await copyEntry(path.join(srcUserData, "Local State"), path.join(tmp, "Local State"));
  for (const name of PROFILE_ENTRIES) {
    await copyEntry(path.join(srcUserData, profile, name), path.join(tmp, "Default", name));
  }
  await fsp.writeFile(path.join(tmp, ".azaris-copied-at"), new Date().toISOString() + "\n");
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.rename(tmp, dest);
  return { profile };
}

export const AGENT_CHROME_DIR = "agent-chrome";
export const AGENT_CHROME_STATUS_FILE = "agent-chrome-status.json";
/** An older version's per-launch copy; deleted on first run. */
export const LEGACY_PROFILE_DIR = "chrome-profile";
export const AGENT_CHROME_WINDOW_NAME = "Azaris Agent";
export { noAzaris, NOT_WEBDRIVER };
export const CHROME_OPEN_REIMPORT_MESSAGE = "Quit Chrome first (⌘Q), then try again.";

export function readAgentChromeStatus(userDataDir: string): AgentChromeStatus | null {
  try {
    const v = JSON.parse(readFileSync(path.join(userDataDir, AGENT_CHROME_STATUS_FILE), "utf8"));
    if (v?.seeded === true && typeof v.at === "string") return { seeded: true, at: v.at, profile: typeof v.profile === "string" ? v.profile : "Default" };
    if (v?.seeded === false && (v.reason === "chrome_open" || v.reason === "copy_failed")) return { seeded: false, reason: v.reason };
  } catch {
    /* missing or unreadable */
  }
  return null;
}

async function writeAgentChromeStatus(userDataDir: string, status: AgentChromeStatus): Promise<void> {
  const file = path.join(userDataDir, AGENT_CHROME_STATUS_FILE);
  await fsp.mkdir(userDataDir, { recursive: true });
  await fsp.writeFile(`${file}.tmp`, JSON.stringify(status) + "\n", { mode: 0o600 });
  await fsp.rename(`${file}.tmp`, file);
}

export async function readDevToolsActivePort(userDataDir: string): Promise<string | null> {
  try {
    const [port, wsPath] = (await fsp.readFile(path.join(userDataDir, "DevToolsActivePort"), "utf8")).split("\n");
    if (!port || !/^\d+$/.test(port.trim()) || !wsPath?.startsWith("/devtools/")) return null;
    return `ws://127.0.0.1:${port.trim()}${wsPath.trim()}`;
  } catch {
    return null;
  }
}

export interface LaunchedChrome {
  proc: ChildProcess | null;
  wsUrl: string;
}

/** Launches Chrome on `userDataDir` with remote debugging and waits for DevToolsActivePort. */
export async function launchChrome(binary: string, userDataDir: string, extraArgs: string[] = [], timeoutMs = 20_000): Promise<LaunchedChrome> {
  await fsp.rm(path.join(userDataDir, "DevToolsActivePort"), { force: true });
  const proc = spawn(
    binary,
    [
      `--user-data-dir=${userDataDir}`,
      "--profile-directory=Default",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      // Agents work in Agent Chrome while it sits behind other windows: keep
      // it rendering, so screenshots and the live view stay current.
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      `--window-name=${AGENT_CHROME_WINDOW_NAME}`,
      // Remote debugging makes Chrome report navigator.webdriver =
      // true, and Cloudflare's check then loops on "Verify you are human"
      // even for the owner's own clicks.
      // This keeps it false; --test-type hides the "unsupported command-line
      // flag" bar it brings.
      NOT_WEBDRIVER,
      "--test-type",
      noAzaris(),
      ...extraArgs,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let exited: string | null = null;
  proc.once("exit", (code, sig) => (exited = `exited (${code ?? sig})`));
  proc.once("error", (err) => (exited = err.message));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const url = await readDevToolsActivePort(userDataDir);
    if (url) return { proc, wsUrl: url };
    if (exited) throw new BrowserError("internal", `Chrome ${exited} before it was ready.`);
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new BrowserError("timeout", "Chrome didn't start within 20 s.");
}

export interface ProfileFallbackOptions {
  userDataDir: string;
  home: string;
  log(msg: string): void;
  /** Overrides findChrome (tests: a headless Chromium). */
  chromePath?: string | null;
  /** false = never seed from the owner's profile; launch on an empty one (tests). Default true. */
  copyProfile?: boolean;
  /** Launches Chrome (tests stub it). Default launchChrome. */
  launch?: typeof launchChrome;
  extraArgs?: string[];
  /**
   * The Chrome user-data folder the first seed copies (an agent's own
   * Agent Chrome: the shared one). Default: the owner's Chrome. Re-import
   * always copies the owner's Chrome.
   */
  seedFrom?: () => string;
  /** Encrypts the session cookies kept across a quit (sessionCookies.ts); without it they aren't kept. */
  crypto?: Encryptor;
}

export class ProfileFallback implements TabHost, BrowserBackend {
  readonly kind = "fallback" as const;
  private conn: CdpConnection | null = null;
  private proc: ChildProcess | null = null;
  private starting: Promise<CdpConnection> | null = null;
  private reimporting: Promise<string | null> | null = null;
  private readonly tabs = new Tabs(() => this.ensure());

  constructor(private readonly opts: ProfileFallbackOptions) {}

  chromeBinary(): string | null {
    return this.opts.chromePath !== undefined ? this.opts.chromePath : findChrome(this.opts.home);
  }

  profileDir(): string {
    return path.join(this.opts.userDataDir, AGENT_CHROME_DIR);
  }

  status(): AgentChromeStatus | null {
    return readAgentChromeStatus(this.opts.userDataDir);
  }

  /** Deletes the old per-launch copy at <userData>/chrome-profile/ (it held a copy of the owner's cookies). */
  async removeLegacyProfile(): Promise<void> {
    const legacy = path.join(this.opts.userDataDir, LEGACY_PROFILE_DIR);
    if (!existsSync(legacy)) return;
    await fsp.rm(legacy, { recursive: true, force: true });
    this.opts.log("removed the legacy chrome-profile copy");
  }

  /**
   * Seeds the Agent Chrome profile from the owner's Chrome once, whether or
   * not the owner's Chrome is open.
   */
  async prepareProfile(): Promise<void> {
    const dir = this.profileDir();
    // Seeded before: never re-copy. A profile that started empty (an older
    // build refused while Chrome was open, or a copy failed) tries again.
    const status = readAgentChromeStatus(this.opts.userDataDir);
    if (existsSync(path.join(dir, "Default")) && status?.seeded !== false) return;
    if (this.opts.copyProfile === false) {
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      return;
    }
    // Copied even while the owner's Chrome is open, the usual case on the
    // first browser call. Each SQLite file travels with
    // its -journal, so a copy taken mid-write opens at the last committed
    // state; a torn copy costs some logins, and Re-import fixes it.
    const src = this.opts.seedFrom?.() ?? chromeUserDataDir(this.opts.home);
    try {
      const { profile } = await copyProfile(src, dir);
      await writeAgentChromeStatus(this.opts.userDataDir, { seeded: true, at: new Date().toISOString(), profile });
      this.opts.log(`seeded Agent Chrome from Chrome profile "${profile}"`);
    } catch (err) {
      this.opts.log(`couldn't copy the Chrome profile (${(err as Error).message}); Agent Chrome starts empty`);
      await fsp.mkdir(path.join(dir, "Default"), { recursive: true, mode: 0o700 });
      await writeAgentChromeStatus(this.opts.userDataDir, { seeded: false, reason: "copy_failed" });
    }
  }

  /**
   * "Re-import my logins": copies the owner's Chrome profile over Agent
   * Chrome's. Refuses while the owner's Chrome is running; stops Agent Chrome
   * first. Resolves with a refusal message, or null on success.
   */
  reimport(): Promise<string | null> {
    const run = this.doReimport().finally(() => {
      if (this.reimporting === run) this.reimporting = null;
    });
    this.reimporting = run;
    return run;
  }

  private async doReimport(): Promise<string | null> {
    await this.reimporting?.catch(() => {});
    await this.starting?.catch(() => {});
    if (isChromeRunning(chromeUserDataDir(this.opts.home))) return CHROME_OPEN_REIMPORT_MESSAGE;
    if (!existsSync(chromeUserDataDir(this.opts.home))) return "Google Chrome has no profile on this Mac to import from.";
    await this.stop({ quitAgentChrome: true });
    const { profile } = await copyProfile(chromeUserDataDir(this.opts.home), this.profileDir());
    await writeAgentChromeStatus(this.opts.userDataDir, { seeded: true, at: new Date().toISOString(), profile });
    this.opts.log(`re-imported Chrome profile "${profile}" into Agent Chrome`);
    return null;
  }

  /**
   * Agent Chrome's browser-level DevTools URL, launching it first if it
   * isn't running (hosting: the agents' CDP relay and the live view).
   */
  async endpoint(): Promise<string> {
    await this.ensure();
    const url = await readDevToolsActivePort(this.profileDir());
    if (!url) throw new BrowserError("unsupported", "Agent Chrome isn't answering.");
    return url;
  }

  private async ensure(): Promise<CdpConnection> {
    if (this.reimporting) await this.reimporting.catch(() => {});
    if (this.conn && !this.conn.isClosed()) return this.conn;
    this.starting ??= this.start().finally(() => (this.starting = null));
    return this.starting;
  }

  // Reconnect: when Agent Chrome quits (or the CDP socket drops), onClosed →
  // reset() clears this.conn, so the next browser call lands here and
  // relaunches it. Closing just the window leaves Chrome running on macOS;
  // the socket stays up and the next local_browser_open opens a new window.
  private async start(): Promise<CdpConnection> {
    const bin = this.chromeBinary();
    if (!bin) throw new BrowserError("unsupported", "Google Chrome isn't installed in /Applications, so Azaris can't open Agent Chrome.");
    const dir = this.profileDir();
    let wsUrl: string | null = null;
    let launched = false;
    // Agent Chrome may still be running from an earlier session: reuse it,
    // unless an older Desktop launched it without NOT_WEBDRIVER (Cloudflare
    // would keep looping until it quit) or noAzaris(): then it's quit and
    // launched again.
    if (isChromeRunning(dir)) {
      const cmd = await lockCommand(dir);
      if (cmd !== null && (!cmd.includes(NOT_WEBDRIVER) || !cmd.includes(noAzaris()))) {
        this.opts.log("Agent Chrome runs without today's switches; launching it again");
        await this.waitForAgentChromeExit(0);
      } else {
        wsUrl = await readDevToolsActivePort(dir);
      }
    }
    if (!wsUrl) {
      await this.removeLegacyProfile().catch(() => {});
      await this.prepareProfile();
      const chrome = await (this.opts.launch ?? launchChrome)(bin, dir, this.opts.extraArgs ?? []);
      this.proc = chrome.proc;
      wsUrl = chrome.wsUrl;
      launched = true;
    }
    const conn = await CdpConnection.connect(wsUrl);
    // Before endpoint() hands Chrome to an agent, so its first page has them.
    if (launched) await this.restoreSession(conn);
    await this.forgetAzaris(conn);
    conn.onClosed(() => {
      if (this.conn === conn) this.reset();
    });
    this.tabs.watch(conn);
    await conn.send("Target.setDiscoverTargets", { discover: true });
    this.conn = conn;
    return conn;
  }

  private async restoreSession(conn: CdpConnection): Promise<void> {
    try {
      const r = await restoreSessionCookies(conn, this.profileDir(), this.opts.crypto);
      if (r) this.opts.log(`restored ${r.restored} session cookies (${r.failed} refused) from ${r.savedAt}`);
    } catch (err) {
      this.opts.log(`couldn't restore session cookies: ${(err as Error).message}`);
    }
  }

  /** Signs the copied profile out of Azaris: the owner's login there is no agent's. */
  private async forgetAzaris(conn: CdpConnection): Promise<void> {
    try {
      await fsp.chmod(this.profileDir(), 0o700);
      const { cookies } = (await conn.send("Storage.getCookies")) as { cookies: Record<string, unknown>[] };
      const { targetInfos } = (await conn.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string }[] };
      const page = targetInfos.find((t) => t.type === "page");
      const targetId = page?.targetId ?? String((await conn.send("Target.createTarget", { url: "about:blank" })).targetId);
      const { sessionId } = await conn.send("Target.attachToTarget", { targetId, flatten: true });
      for (const c of cookies.filter(ownCookie)) {
        await conn.send("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path, ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}) }, sessionId);
      }
      for (const origin of azarisOrigins()) await conn.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" }, sessionId);
      await conn.send("Target.detachFromTarget", { sessionId });
    } catch (err) {
      this.opts.log(`couldn't clear Azaris's own login from Agent Chrome: ${(err as Error).message}`);
    }
  }

  private async saveSession(conn: CdpConnection): Promise<void> {
    try {
      const n = await saveSessionCookies(conn, this.profileDir(), this.opts.crypto);
      if (n) this.opts.log(`saved ${n} session cookies for the next launch`);
    } catch (err) {
      this.opts.log(`couldn't save session cookies: ${(err as Error).message}`);
    }
  }

  private reset(): void {
    this.conn = null;
    this.tabs.reset();
  }

  listTabs = () => this.tabs.listTabs();
  createTab = () => this.tabs.createTab();
  defaultTab = () => this.tabs.defaultTab();
  engine = (tab: TabId) => this.tabs.engine(tab);

  async call(tool: string, args: Record<string, unknown>): Promise<ContentBlock[]> {
    try {
      return await runBrowserTool(this, tool, args);
    } catch (err) {
      if (err instanceof BrowserError) throw new ToolError(err.code, err.message);
      throw err;
    }
  }

  /**
   * Disconnects. Closes the Chrome we launched; one we merely re-attached to
   * keeps running unless `quitAgentChrome` (an idle quit, re-import), which
   * also waits for its SingletonLock to clear. A Chrome it closes keeps its
   * session cookies for the next launch (sessionCookies.ts).
   */
  async stop(opts: { quitAgentChrome?: boolean } = {}): Promise<void> {
    const conn = this.conn;
    this.reset();
    if (conn) {
      if (this.proc || opts.quitAgentChrome) {
        await this.saveSession(conn);
        await conn.send("Browser.close").catch(() => {});
      }
      conn.close();
    }
    if (this.proc && this.proc.exitCode === null) this.proc.kill();
    this.proc = null;
    if (opts.quitAgentChrome) await this.waitForAgentChromeExit(conn ? 3_000 : 0);
  }

  /** Waits for Agent Chrome's SingletonLock to clear; SIGTERMs the lock's pid after `graceMs`. */
  private async waitForAgentChromeExit(graceMs: number, timeoutMs = 10_000): Promise<void> {
    const dir = this.profileDir();
    const start = Date.now();
    let signalled = false;
    while (isChromeRunning(dir)) {
      if (Date.now() - start > timeoutMs) throw new BrowserError("timeout", "Agent Chrome didn't quit. Quit it from the Dock, then try again.");
      const pid = lockPid(dir);
      if (!signalled && Date.now() - start >= graceMs && typeof pid === "number") {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          /* gone */
        }
        signalled = true;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
