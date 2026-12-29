// The agents in the workspace on this computer, using this Mac. It has the same
// tools, approvals and activity log as Mac access for Cloud agents
// (../app/createMacAccess.ts), but its own switches, folders and rules: turning
// something on for one never turns it on for the other. It connects only to the
// workspace on this computer, and pairs with nothing.
//
// Importing this file does nothing, and neither does calling
// createLocalAccess. Only start() reads, writes, connects or opens.
import { app, dialog, safeStorage, type BaseWindow, type BrowserWindow, type MessageBoxOptions } from "electron";
import os from "node:os";
import { ActivityLog } from "../access/activity";
import { createApprovals, createRuleStore, createToolApprover, type RuleStore, type ToolApprover } from "../access/approvals";
import { electronPresenter, registerApprovalIpc } from "../access/approvalWindow";
import type { BrowserService } from "../access/toolContext";
import { getDeviceInfo } from "../access/deviceInfo";
import { handleCall, LiveCalls, type DispatcherDeps } from "../access/dispatcher";
import { displayPath } from "../access/paths";
import type { PermissionGuide } from "../access/permissionGuide";
import type { ScreenOverlay } from "../access/screenOverlay";
import { allOff, capabilitiesFor } from "../access/settings";
import { Store, type AppState, type StateProblem } from "../access/store";
import { BROWSER_CAPABILITIES, createBrowserService } from "../browser";
import { openInOwnersBrowser, openInOwnersChrome } from "../browser/ownerBrowser";
import { macHandlers } from "../app/cloudControls";
import { chooseFolder, isExistingDir } from "../app/folders";
import type { BridgeHandlers, WindowRole } from "../app/host";
import { activityRow, approvalsOpen, ROLES, sharedGuide, sharedOverlay, whileAsking } from "../app/shared";
import { createMacTools } from "../app/tools";
import { protectOrigins } from "../shared/browser";
import type { MacPermissionKind, MacPermissions, SettingsPatch, SettingsView } from "../shared/ipc";
import { onWindowOpened } from "../windows/windows";
import { WorkspaceLink, type LinkState } from "./link";

const CI = process.platform === "darwin";

/** The switches local agents have. Claude Code and answering from a phone are Cloud's. */
const SWITCHES = ["readFiles", "changeFiles", "chrome", "agentChrome", "screen", "macApps", "messages", "terminal", "askFirst"] as const;

const PROBLEM_NOTICE: Record<StateProblem, string> = {
  changed: "Something other than Azaris changed this Mac's settings, so everything is switched off. Turn on what you want your agents to use.",
  locked: "Your Mac didn't let Azaris open its saved key, so everything is off for now. Quit Azaris and open it again. If macOS asks, choose Allow.",
};

const OTHER_WORKSPACE = "This is a different workspace, so everything is switched off. Turn on what its agents may use.";

export interface LocalAccessHost {
  packaged: boolean;
  /** Its own folder, never the one Mac access for Cloud agents uses. */
  folder: string;
  /** The app's own folder. Chrome's extension connects there, for Cloud agents too. */
  appFolder: string;
  identity: { nativeHost: string; extension: { id: string; url: string | null } };
  helperPath: string;
  /** The app's one window. */
  window(): BaseWindow | null;
  /** The workspace's address and a code that signs in once; null while it isn't running. */
  workspace(): Promise<{ origin: string; code: string } | null>;
  windowOpened(win: BrowserWindow, role: WindowRole): void;
  /** Something the page or a menu shows has changed. */
  changed(view: SettingsView): void;
}

export interface LocalAccess {
  /** For the workspace's page. The shell checks who asks. */
  handlers: BridgeHandlers;
  start(): Promise<void>;
  stop(): void;
  /** The workspace's address while it is connected and has proved what it is. */
  origin(): string | null;
  /** The workspace has just opened. */
  nudge(): void;
  /** The owner clicked the Dock icon. */
  activated(): void;
  /** A call runs or waits for an answer. */
  busy(): boolean;
  menu(): { status: string; paused: boolean };
  setPaused(on: boolean): void;
  /** Opens a link in the owner's own browser, never in Agent Chrome. */
  openLink(url: string): Promise<void>;
}

export function createLocalAccess(host: LocalAccessHost): LocalAccess {
  const home = os.homedir();
  const store = new Store(host.folder, safeStorage, { sealed: true });
  const log = (msg: string) => console.log(`[mac] ${msg}`);
  const live = new LiveCalls();

  let state: AppState = { paired: null, paused: false, pairingDeclined: false, settings: allOff(), rules: [] };
  let rules!: RuleStore;
  let activity!: ActivityLog;
  let approver!: ToolApprover;
  let guide: PermissionGuide | null = null;
  let overlay: ScreenOverlay | null = null;
  let browser: BrowserService | null = null;
  let agentChromeNotice: string | undefined;
  let permissions: MacPermissions = { accessibility: null, screenRecording: null };
  let notice: string | undefined;
  let linkState: LinkState = "connecting";
  let name = "This Mac";
  let calls = 0;
  let stopped = false;

  async function confirm(message: string, detail: string, yes = "Allow"): Promise<boolean> {
    const about = state.workspace;
    const opts: MessageBoxOptions = { type: "question", buttons: [yes, "Cancel"], defaultId: 1, cancelId: 1, message, detail };
    const parent = host.window();
    // Attached to a hidden or minimized window, nobody would see it.
    const res = parent?.isVisible() && !parent.isMinimized() ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    return res.response === 0 && state.workspace === about;
  }

  const link = new WorkspaceLink({
    async workspace() {
      const found = await host.workspace();
      // Signed in there as the owner, an agent could answer its own questions.
      if (found) protectOrigins([found.origin, found.origin.replace("//127.0.0.1", "//localhost")]);
      return found;
    },
    offer: () => ({ name, tools: capabilities(), roots: tools.files.rootsDisplay() }),
    onCall: async (call, signal) => {
      calls++;
      try {
        return await handleCall(call, dispatcher, signal);
      } finally {
        calls--;
      }
    },
    onState: (s) => {
      linkState = s;
      publish();
    },
    onWorkspace: follow,
    log,
  });

  // Asked here, in a window of the app's own. Neither the workspace's page nor
  // its server can answer.
  const ask = createApprovals({ present: electronPresenter });
  const tools = createMacTools({
    helperPath: host.helperPath,
    folder: host.folder,
    settings: () => state.settings,
    approve: (who, req, signal) => approver(who, req, signal),
    approvalOpen: () => approvalsOpen() > 0,
    overlay: () => overlay,
    appWindow: host.window,
    transfer: {
      hosts: ["127.0.0.1"],
      allowHttp: true,
      get origin() {
        return link.origin ?? "none";
      },
    },
  });

  const capabilities = () => capabilitiesFor({ settings: { ...state.settings, code: false }, browserTools: browser ? BROWSER_CAPABILITIES : null, browserAvailable: browser?.available() ?? false });

  const dispatcher: DispatcherDeps = {
    live,
    isPaused: () => state.paused,
    capabilities,
    get executors() {
      return { ...(browser?.executors ?? {}), ...tools.executors };
    },
    approve: (who, req, signal) => approver(who, req, signal),
    log: (e) => activity.append(e),
    onPermissionMissing: (kind, agentName) => void guide?.offer(kind, agentName),
  };

  function save(next: AppState): void {
    state = next;
    store.writeState(state);
  }

  /** What the owner allowed was for the agents of one workspace. Another one starts with nothing. */
  function follow(workspace: string): void {
    if (state.workspace === workspace) return;
    const other = state.workspace !== undefined;
    save({ ...state, workspace, ...(other ? { settings: allOff() } : {}) });
    if (!other) return;
    browser?.setFallbackEnabled(false);
    for (const r of rules.list()) rules.revoke(r.id);
    notice = OTHER_WORKSPACE;
    changed();
  }

  function status(): string {
    if (state.paused) return "Paused";
    return { connected: "Connected", connecting: "Connecting…", offline: "Offline" }[linkState];
  }

  function view(): SettingsView {
    const s = state.settings;
    return {
      paired: true,
      accountEmail: null,
      status: status(),
      paused: state.paused,
      roots: s.roots.map((r) => ({ path: r, missing: !isExistingDir(r) })),
      readFiles: s.readFiles,
      changeFiles: s.changeFiles,
      chrome: s.chrome,
      agentChrome: s.agentChrome,
      everydayChrome: false,
      hostsAgents: false,
      agentChromeStatus: browser?.agentChromeStatus?.() ?? null,
      ...(agentChromeNotice ? { agentChromeNotice } : {}),
      extensionConnected: browser?.extensionConnected?.() ?? false,
      browserService: browser !== null,
      chromeAvailable: browser?.available() ?? false,
      chromeInstalled: browser?.chromeInstalled?.() ?? false,
      screen: s.screen,
      macApps: s.macApps,
      messages: s.messages,
      code: false,
      terminal: s.terminal,
      askFirst: s.askFirst,
      permissions,
      rules: rules.list().map((r) => ({ id: r.id, agentName: r.agent_name, kind: r.class, label: r.label })),
      autoSend: [
        ...new Set(
          rules
            .list()
            .filter((r) => r.class === "messages")
            .map((r) => r.agent_id),
        ),
      ],
      launchAtLogin: host.packaged && app.getLoginItemSettings().openAtLogin,
      launchAtLoginSupported: host.packaged,
      ...(notice ? { notice } : {}),
    };
  }

  function publish(): void {
    if (!stopped) host.changed(view());
  }

  /** A switch changed: tell the workspace and the page, and end what it no longer allows. */
  function changed(): void {
    const allowed = new Set(capabilities());
    live.stopUnless((tool) => !state.paused && allowed.has(tool));
    link.update();
    publish();
  }

  async function refreshPermissions(): Promise<void> {
    try {
      const next = await tools.readPermissions();
      if (JSON.stringify(next) === JSON.stringify(permissions)) return;
      permissions = next;
      publish();
    } catch (err) {
      console.warn(`permission check failed: ${(err as Error).message}`);
    }
  }

  function apply(patch: SettingsPatch): void {
    const s = { ...state.settings };
    for (const k of SWITCHES) {
      const v = patch[k];
      if (typeof v === "boolean") s[k] = v;
    }
    if (typeof patch.launchAtLogin === "boolean" && host.packaged) app.setLoginItemSettings({ openAtLogin: patch.launchAtLogin });
    notice = undefined;
    save({ ...state, settings: s, paused: typeof patch.paused === "boolean" ? patch.paused : state.paused });
    browser?.setFallbackEnabled(s.agentChrome);
    changed();
    if (patch.macApps === true || patch.messages === true) void refreshPermissions();
    // Just turned on: walk them through what macOS needs.
    const needs: MacPermissionKind[] = [];
    if (patch.screen === true) needs.push("screenRecording", "accessibility");
    if (patch.messages === true) needs.push("fullDiskAccess", "messages");
    if (needs.length) void guide?.start(needs);
  }

  async function addFolder(): Promise<void> {
    notice = undefined;
    const about = state.workspace;
    const chosen = await chooseFolder(state.settings.roots);
    if (!chosen || state.workspace !== about) return;
    if ("refused" in chosen) {
      notice = chosen.refused;
      return;
    }
    save({ ...state, settings: { ...state.settings, roots: [...state.settings.roots, chosen.add] } });
    changed();
  }

  function removeFolder(p: string): void {
    notice = undefined;
    save({ ...state, settings: { ...state.settings, roots: state.settings.roots.filter((r) => r !== p) } });
    changed();
  }

  function startBrowser(): void {
    try {
      browser = createBrowserService({
        userDataDir: host.folder,
        extensionDir: host.appFolder,
        log: (msg) => log(`browser: ${msg}`),
        crypto: safeStorage,
        hostName: host.identity.nativeHost,
        extensionId: host.identity.extension.id,
      });
    } catch (err) {
      // Everything else works without Chrome.
      console.error("browser service failed to start", err);
      return;
    }
    browser.onChange(changed);
    browser.setFallbackEnabled(state.settings.agentChrome);
    void browser.installNativeHost().catch((err: unknown) => console.error("native host install failed", err));
  }

  const setPaused = (on: boolean) => apply({ paused: on });

  return {
    handlers: macHandlers({
      view,
      local: true,
      accepts: [...SWITCHES, "paused", "launchAtLogin"],
      switches: () => ({ ...state.settings, paused: state.paused }),
      rules: () => rules,
      apply,
      addFolder,
      removeFolder,
      reimportChrome: async () => {
        agentChromeNotice = (await browser?.reimportChromeLogins?.()) ?? undefined;
      },
      pairedTo: () => null,
      connecting: () => false,
      pairProof: () => null,
      connect: () => link.nudge(),
      activity: () => activity.readLast(200).map(activityRow),
      startGuide: (kind) => void guide?.start([kind]),
      // The extension installs only in Google Chrome. The page passes nothing.
      addChromeExtension: async () => {
        const url = host.identity.extension.url;
        if (url) await openInOwnersChrome(url);
        return url !== null;
      },
      confirm,
    }),

    async start() {
      onWindowOpened((win, page) => host.windowOpened(win, ROLES[page]));
      registerApprovalIpc();
      const loaded = store.load();
      state = loaded.state;
      if (loaded.problem) notice = PROBLEM_NOTICE[loaded.problem];
      activity = new ActivityLog(store.activityFile);
      rules = createRuleStore(state.rules, (next) => {
        save({ ...state, rules: next });
        publish();
      });
      approver = createToolApprover({
        ask: (req) => whileAsking(() => ask(req)),
        rules,
        askFirst: () => state.settings.askFirst,
        caseInsensitive: CI,
        labelFor: (cls, scope) => (cls === "write" ? `in ${displayPath(scope, home, CI)}` : `on ${scope}`),
      });
      name = (await getDeviceInfo()).name;
      guide = sharedGuide({ granted: tools.permissionGranted, open: tools.openPermission, changed: () => void refreshPermissions() });
      overlay = sharedOverlay(() => {
        if (!state.paused) setPaused(true);
        tools.stepAside.restoreNow();
      });
      void refreshPermissions();
      // Back from System Settings: show what the owner just allowed.
      app.on("browser-window-focus", () => {
        if (!stopped) void refreshPermissions();
      });
      startBrowser();
      link.start();
      publish();
    },

    stop() {
      if (stopped) return;
      stopped = true;
      link.stop();
      void browser?.stop();
      tools.stop();
    },

    origin: () => link.origin,
    nudge: () => link.nudge(),
    activated: () => tools.stepAside.restoreNow(),
    busy: () => calls > 0 || approvalsOpen() > 0,
    menu: () => ({ status: status(), paused: state.paused }),
    setPaused,
    openLink: openInOwnersBrowser,
  };
}
