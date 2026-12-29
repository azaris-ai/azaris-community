// The tools an agent can call on this Mac, built once Mac access starts, and
// the macOS permissions they need.
import { desktopCapturer, Notification, shell, systemPreferences, type BaseWindow } from "electron";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Settings } from "../access/settings";
import { nativeImageCodec } from "../access/nativeImageCodec";
import { displayPath } from "../access/paths";
import { ToolError } from "../access/protocol";
import type { ToolApprover } from "../access/approvals";
import type { ScreenOverlay } from "../access/screenOverlay";
import type { ToolExecutor } from "../access/toolContext";
import { claudeSignedIn, findClaude, loginShellPath } from "../code/claude";
import { PermissionServer } from "../code/permissionServer";
import { CodeRuns, SAFE_GIT } from "../code/runs";
import { codeExecutors, NOT_INSTALLED, NOT_SIGNED_IN } from "../executors/code";
import { FilesExecutor } from "../executors/files";
import { filesExecutors } from "../executors/filesTools";
import { createHelperRunner, exclusiveRename } from "../executors/helper";
import type { DecodedImage } from "../executors/images";
import { runJxa } from "../executors/jxa";
import { macAppsExecutors } from "../executors/macApps";
import { messagesExecutors, osascriptSender } from "../executors/messages";
import { screenExecutors } from "../executors/screen";
import { createStepAside, nextAppPid } from "../executors/stepAside";
import { terminalExecutors } from "../executors/terminal";
import type { TransferPolicy } from "../executors/transfer";
import type { MacPermissionKind, MacPermissions } from "../shared/ipc";

export interface MacToolsDeps {
  helperPath: string;
  /** The app's data folder. */
  folder: string;
  settings(): Settings;
  approve: ToolApprover;
  approvalOpen(): boolean;
  overlay(): ScreenOverlay | null;
  appWindow(): BaseWindow | null;
  /** Where files may be sent and fetched; Azaris Cloud's storage unless given. */
  transfer?: TransferPolicy;
}

const PANE = "x-apple.systempreferences:com.apple.preference.security?";
export const PRIVACY_PANES: Record<MacPermissionKind, string> = {
  accessibility: `${PANE}Privacy_Accessibility`,
  screenRecording: `${PANE}Privacy_ScreenCapture`,
  calendar: `${PANE}Privacy_Calendars`,
  reminders: `${PANE}Privacy_Reminders`,
  contacts: `${PANE}Privacy_Contacts`,
  mail: `${PANE}Privacy_Automation`,
  notes: `${PANE}Privacy_Automation`,
  messages: `${PANE}Privacy_Automation`,
  fullDiskAccess: `${PANE}Privacy_AllFiles`,
};

export const isPermissionKind = (v: unknown): v is MacPermissionKind => typeof v === "string" && Object.hasOwn(PRIVACY_PANES, v);

export type MacTools = ReturnType<typeof createMacTools>;

export function createMacTools(d: MacToolsDeps) {
  const home = os.homedir();
  // Runs once per call and exits, so making the runner starts nothing.
  const helper = createHelperRunner(d.helperPath);

  const files = new FilesExecutor({
    home,
    roots: () => d.settings().roots,
    imageCodec: nativeImageCodec,
    trash: (p) => shell.trashItem(p),
    ...(d.transfer ? { transfer: d.transfer } : {}),
    renameExclusive: (from, to) => exclusiveRename(helper)(from, to),
  });

  /** The main display at full resolution, through macOS's own screencapture. */
  async function capture(signal: AbortSignal): Promise<DecodedImage> {
    const file = path.join(os.tmpdir(), `azaris-screen-${randomBytes(6).toString("hex")}.png`);
    try {
      await new Promise<void>((resolve, reject) => {
        execFile("/usr/sbin/screencapture", ["-x", "-m", "-t", "png", file], { timeout: 20_000, signal }, (err) => (err ? reject(err) : resolve()));
      });
      const img = await nativeImageCodec.decode(file);
      if (!img) throw new ToolError("internal", "macOS returned no screenshot.");
      return img;
    } catch (err) {
      if (err instanceof ToolError) throw err;
      if (signal.aborted) throw new ToolError("timeout", "Cancelled.");
      throw new ToolError("internal", `Couldn't take a screenshot: ${(err as Error).message}`);
    } finally {
      await fsp.rm(file, { force: true }).catch(() => undefined);
    }
  }

  const stepAside = createStepAside({
    selfPid: process.pid,
    frontmostPid: async (signal) => {
      const f = (await helper("info", {}, signal ? { signal } : {})).frontmost as { pid?: unknown } | undefined;
      return typeof f?.pid === "number" ? f.pid : undefined;
    },
    nextApp: async (signal) => nextAppPid(await helper("apps", {}, signal ? { signal } : {}), process.pid),
    activate: async (pid, signal) => {
      await helper("activate", { pid }, signal ? { signal } : {}).catch(() => undefined);
    },
    mainVisible: () => {
      const win = d.appWindow();
      return !!win && win.isVisible() && !win.isMinimized();
    },
    hideMain: () => d.appWindow()?.hide(),
    showMainInactive: () => d.appWindow()?.showInactive(),
    steppedAside: (away) => d.overlay()?.hold(away),
    restoreAfterMs: 15_000,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
  });

  const screenTools = screenExecutors({
    stepAside,
    helper,
    capture,
    selfPid: process.pid,
    approvalOpen: () => d.approvalOpen(),
    acting: (agentName, at) => d.overlay()?.acting(agentName, at),
    uncover: async (at) => d.overlay()?.uncover(at),
    marker: { show: (x, y) => d.overlay()?.marker.show(x, y), hide: () => d.overlay()?.marker.hide() },
  });

  const messageTools = messagesExecutors({
    helper,
    send: osascriptSender,
    // A text that went out without asking (the owner's switch): say so at once.
    onAutoSent: (agentName, to, body) => {
      if (!Notification.isSupported()) return;
      new Notification({ title: `${agentName || "Your agent"} texted ${to}`, body: body.length > 200 ? `${body.slice(0, 199)}…` : body }).show();
    },
  });

  // Claude Code: the owner's own `claude`, found and checked when an agent
  // first asks. An app opened from the Dock gets a bare PATH, so runs get the
  // login shell's.
  let shellPath: Promise<string | null> | null = null;
  const userPath = () => (shellPath ??= loginShellPath());
  const codeEnv = async (): Promise<NodeJS.ProcessEnv> => {
    const p = (await userPath()) ?? process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin";
    return { ...process.env, PATH: [p, path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"].join(":") };
  };
  let signedInUntil = 0;
  async function claudeReadiness(): Promise<string | null> {
    const bin = await findClaude(home, await userPath());
    if (!bin) return NOT_INSTALLED;
    if (Date.now() < signedInUntil) return null;
    if (!(await claudeSignedIn(bin, await codeEnv()))) return NOT_SIGNED_IN;
    signedInUntil = Date.now() + 10 * 60_000;
    return null;
  }
  const codePermissions = new PermissionServer();
  const codeRuns = new CodeRuns({
    claude: async () => findClaude(home, await userPath()),
    env: codeEnv,
    approve: (who, req, signal) => d.approve(who, req, signal),
    permissions: codePermissions,
    sessionsFile: path.join(d.folder, "code-sessions.json"),
  });
  const codeTools = codeExecutors({
    runs: codeRuns,
    resolveFolder: async (p) => {
      const real = await files.resolve(p);
      return { real, shown: displayPath(real, home, true) };
    },
    readiness: claudeReadiness,
    repoRoot: (real) =>
      new Promise((resolve) => {
        execFile("git", [...SAFE_GIT, "-C", real, "rev-parse", "--show-toplevel"], { timeout: 10_000 }, (err, stdout) => resolve(err ? null : String(stdout).trim() || null));
      }),
  });

  const executors: Record<string, ToolExecutor> = {
    ...filesExecutors(files),
    ...screenTools,
    ...macAppsExecutors({ helper, jxa: runJxa }),
    ...messageTools,
    ...codeTools,
    ...terminalExecutors(),
  };

  return {
    helper,
    files,
    stepAside,
    codeRuns,
    executors,

    /** What macOS allows now, from a fresh helper process. Its answers inside this app stay as they were until a restart. */
    async readPermissions(): Promise<MacPermissions> {
      const o = await helper("info");
      const s = d.settings();
      const apps = s.macApps || s.messages ? await helper("perm-status") : undefined;
      return {
        accessibility: o.accessibility === true,
        screenRecording: o.screenRecording === true,
        ...(apps ? { apps: Object.fromEntries(Object.entries(apps).filter(([k, v]) => k !== "ok" && typeof v === "string")) as Record<string, string> } : {}),
      };
    },

    async permissionGranted(kind: MacPermissionKind): Promise<boolean> {
      if (kind === "accessibility" || kind === "screenRecording") return (await helper("info"))[kind] === true;
      return (await helper("perm-status"))[kind] === "granted";
    },

    /**
     * Asks macOS for a permission: its own prompt the first time. After a
     * "Don't Allow" macOS stays quiet, so the pane in System Settings opens.
     */
    async openPermission(kind: MacPermissionKind): Promise<void> {
      const pane = () => shell.openExternal(PRIVACY_PANES[kind]);
      if (kind === "accessibility") {
        systemPreferences.isTrustedAccessibilityClient(true);
        return pane();
      }
      // macOS has no prompt for Full Disk Access: the owner adds the app in the list.
      if (kind === "fullDiskAccess") return pane();
      if (kind === "screenRecording") {
        await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => undefined);
        return pane();
      }
      const r = await helper("perm-request", { kind }, { timeoutMs: 130_000 }).catch(() => ({}) as Record<string, unknown>);
      if (r[kind] !== "granted") await pane();
    },

    stop(): void {
      codeRuns.stopAll();
      void codePermissions.stop();
    },
  };
}
