// Mac access as one object: the saved state, the switches, the tunnel to the
// owner's Cloud account, the tools and the windows, put together in the order
// they need each other. Importing this file does nothing, and neither does
// calling createMacAccess. Only start() reads, writes, connects or opens.
import { app, dialog, ipcMain, powerMonitor, safeStorage, type BrowserWindow, type IpcMainInvokeEvent, type MessageBoxOptions } from "electron";
import { rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { ActivityLog } from "../access/activity";
import { notificationPresenter } from "../access/approvalNotification";
import { APPROVAL_TIMEOUT_MS, createApprovals, createRuleStore, createToolApprover, type RuleStore, type ToolApprover } from "../access/approvals";
import { electronPresenter, registerApprovalIpc } from "../access/approvalWindow";
import { getDeviceInfo, type DeviceInfo } from "../access/deviceInfo";
import { handleCall, LiveCalls, type DispatcherDeps } from "../access/dispatcher";
import { gatewayAllowed, originsFor } from "../access/origins";
import { displayPath } from "../access/paths";
import { hostedAgentsMay } from "../access/pause";
import type { PermissionGuide } from "../access/permissionGuide";
import { helloFrame } from "../access/protocol";
import { createRemoteApprovals } from "../access/remoteApprovals";
import type { ScreenOverlay } from "../access/screenOverlay";
import { allOff, capabilitiesFor } from "../access/settings";
import { knownAccount, pairsAtLaunch, Store, type AppState, type PairedState, type StateProblem } from "../access/store";
import type { BrowserService, ToolExecutor } from "../access/toolContext";
import { TunnelClient, type TunnelState } from "../access/tunnel";
import { BROWSER_CAPABILITIES, createBrowserService } from "../browser";
import { openInOwnersBrowser, openInOwnersChrome } from "../browser/ownerBrowser";
import { startIdleInstall, type SilentUpdateMark } from "../hosting/idleInstall";
import { HOST_INSTALL_TOOL } from "../hosting/installExecutor";
import { keepingOpen, keepOpen, stopKeepingOpen } from "../hosting/keepOpen";
import { IPC, type MacPermissionKind, type MacPermissions, type SettingsPatch, type SettingsView } from "../shared/ipc";
import { reportMemory } from "../telemetry/crashReports";
import { startMemoryWatch } from "../telemetry/memoryWatch";
import { createSecureWindow, isTrustedSender, onWindowOpened } from "../windows/windows";
import { macHandlers } from "./cloudControls";
import { chooseFolder, isExistingDir } from "./folders";
import { hermesHandlers } from "./hermesImport";
import type { MacAccess, MacAccessHost } from "./host";
import { createHostedAgents, loginItems } from "./hosted";
import { silentUpdateFile } from "./launch";
import { createPairing } from "./pairing";
import { activityRow, approvalsOpen, ROLES, sharedGuide, sharedOverlay, whileAsking } from "./shared";
import { createMacTools } from "./tools";

const CI = process.platform === "darwin";
/** Long enough to answer from a phone. */
const REMOTE_APPROVAL_TIMEOUT_MS = 9 * 60_000;

const PROBLEM_NOTICE: Record<StateProblem | "address", string> = {
  address: "This Mac's saved connection doesn't lead to Azaris, so it isn't connected. Connect this Mac again.",
  changed: "Something other than Azaris changed this Mac's settings, so everything is switched off. Turn on what you want your agents to use.",
  locked: "Your Mac didn't let Azaris open its saved key, so this Mac isn't connected and everything is off for now. Quit Azaris and open it again. If macOS asks, choose Allow.",
};

type ConnectionStatus = "Connected" | "Connecting…" | "Offline" | "Paused" | "Not connected";

export function createMacAccess(host: MacAccessHost): MacAccess {
  const home = os.homedir();
  const origins = originsFor(host.target);
  const store = new Store(host.folder, safeStorage);
  const log = (msg: string) => console.log(`[mac] ${msg}`);

  // Until start() has read the saved state, everything is off.
  let state: AppState = { paired: null, paused: false, pairingDeclined: false, settings: allOff(), rules: [] };
  /** What was wrong with the saved state at launch, until the owner has dealt with it. */
  let problem: StateProblem | "address" | null = null;
  let rules!: RuleStore;
  let activity!: ActivityLog;
  let device!: DeviceInfo;
  let approver!: ToolApprover;
  let browser: BrowserService | null = null;
  let guide: PermissionGuide | null = null;
  let overlay: ScreenOverlay | null = null;
  let idle: { stop(): void } | null = null;
  let tunnel: TunnelClient | null = null;
  let tunnelState: TunnelState | null = null;
  let revoked = false;
  let toldAboutClock = false;
  let permissions: MacPermissions = { accessibility: null, screenRecording: null };
  /** The last folder refusal, and the last login import refusal. */
  let folderNotice: string | undefined;
  let agentChromeNotice: string | undefined;
  let activityWin: BrowserWindow | null = null;
  let settingsWin: BrowserWindow | null = null;
  let stopped = false;

  // What an update restart would cut off.
  let callsRunning = 0;
  let lastCallAt = 0;

  const paired = (): PairedState | null => (state.paired && state.paired.api_origin === origins.api ? state.paired : null);
  const settingsPage = `${origins.web}/app/settings#computer`;

  /** A question the page can't draw or answer; false unless the owner says yes. */
  async function confirm(message: string, detail: string, yes = "Allow"): Promise<boolean> {
    const opts: MessageBoxOptions = { type: "question", buttons: [yes, "Cancel"], defaultId: 1, cancelId: 1, message, detail };
    const parent = host.cloud.window();
    // Attached to a hidden or minimized window, nobody would see it.
    const res = parent?.isVisible() && !parent.isMinimized() ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    return res.response === 0;
  }

  // ---------- approvals ----------

  // With remote approvals on, a macOS notification here and a card in the
  // agent's chat everywhere, whichever answers first. Off, the window here.
  const remote = createRemoteApprovals({
    enabled: () => state.settings.remoteApprovals && paired() !== null,
    send: (frame) => tunnel?.sendFrame(frame) ?? false,
  });
  const notifyAndOffer = remote.wrap(
    notificationPresenter({
      openChat: (agentId) => host.cloud.show(agentId ? `${origins.web}/app/chat/${encodeURIComponent(agentId)}` : undefined),
      review: electronPresenter,
    }),
  );
  const ask = createApprovals({
    present: (view) => (state.settings.remoteApprovals ? notifyAndOffer(view) : electronPresenter(view)),
    timeoutMs: () => (state.settings.remoteApprovals ? REMOTE_APPROVAL_TIMEOUT_MS : APPROVAL_TIMEOUT_MS),
  });

  const tools = createMacTools({
    helperPath: host.helperPath,
    folder: host.folder,
    settings: () => state.settings,
    approve: (who, req, signal) => approver(who, req, signal),
    approvalOpen: () => approvalsOpen() > 0,
    overlay: () => overlay,
    appWindow: host.cloud.window,
  });

  const hosted = host.canHost
    ? createHostedAgents({
        packaged: host.packaged,
        version: host.version,
        folder: host.folder,
        helperPath: host.helperPath,
        browser: () => browser,
        chromeAllowed: () => hostedAgentsMay("chrome", state),
        everydayChrome: () => state.settings.everydayChrome,
        terminalAllowed: () => hostedAgentsMay("terminal", state),
        confirm,
        log,
      })
    : null;
  const hosting = () => hosted?.available() === true;

  // ---------- switches ----------

  function executors(): Record<string, ToolExecutor> {
    return { ...(browser?.executors ?? {}), ...tools.executors, ...(hosted && hosting() ? hosted.executors : {}) };
  }

  function capabilities(): string[] {
    const caps = capabilitiesFor({
      settings: state.settings,
      // The published tools only. executors also holds one the browser tools
      // use between themselves for the approval text.
      browserTools: browser ? BROWSER_CAPABILITIES : null,
      browserAvailable: browser?.available() ?? false,
    });
    // This Mac can be sent an agent to run.
    return hosting() ? [...caps, HOST_INSTALL_TOOL] : caps;
  }

  /**
   * Ends what the switches no longer allow: calls running or waiting for an
   * answer, Claude Code, open Terminal tabs, and the Chrome connections and live
   * views of agents that run on this Mac. An agent being set up here is left to
   * finish: that call is Azaris's own, not an agent's.
   */
  const live = new LiveCalls();
  function enforceSwitches(): void {
    const off = state.paused || !paired();
    const allowed = new Set(capabilities());
    live.stopUnless((tool) => tool === HOST_INSTALL_TOOL || (!off && allowed.has(tool)));
    if (off || !state.settings.code) tools.codeRuns.stopAll();
    if (!hostedAgentsMay("terminal", state)) hosted?.closeTerminals();
    hosted?.refresh();
  }

  const dispatcher: DispatcherDeps = {
    live,
    isPaused: () => state.paused,
    capabilities,
    executors,
    approve: (who, req, signal) => approver(who, req, signal),
    log: (e) => activity.append(e),
    // An agent hit a missing permission: ask the owner, then walk them through it.
    onPermissionMissing: (kind, agentName) => void guide?.offer(kind, agentName),
  };

  function save(next: AppState): void {
    state = next;
    store.writeState(state);
  }

  /** A switch or what's available changed: tell Azaris, the menus and the pages. */
  function changed(): void {
    hosted?.refresh();
    tunnel?.sendHello();
    publish();
  }

  /** Shows the current state in the menus and the pages. */
  function publish(): void {
    // While quitting, a window's page may already be gone.
    if (host.quitting() || stopped) return;
    host.changed();
    const view = settingsView();
    try {
      if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(IPC.settingsChanged, view);
    } catch {
      /* its page went away meanwhile */
    }
    host.cloud.send(IPC.webMacChanged, view);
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

  // ---------- tunnel ----------

  function offline(why: StateProblem | "address", reason: string): void {
    problem = why;
    tunnelState = { status: "offline", reason, retryAt: 0 };
    publish();
  }

  function connect(): void {
    const p = paired();
    if (!p || stopped) return;
    if (!gatewayAllowed(p.devgw_url, host.packaged)) return offline("address", "not an Azaris address");
    const keys = store.loadKeys();
    // Kept as it is: macOS may open the key next time.
    if (keys === "unreadable") return offline("locked", "the device key can't be opened");
    if (!keys) {
      console.warn("paired, but the device key is missing: this Mac has to be connected again");
      return forgetDevice();
    }
    tunnel?.stop();
    tunnel = new TunnelClient({
      devgwUrl: p.devgw_url,
      deviceId: p.device_id,
      appVersion: host.version,
      privateKey: keys.privateKey,
      hello: () => helloFrame(capabilities(), device.name, host.version, device.os, tools.files.rootsDisplay()),
      onCall: async (call) => {
        callsRunning++;
        lastCallAt = Date.now();
        try {
          return await handleCall(call, dispatcher);
        } finally {
          callsRunning--;
          lastCallAt = Date.now();
        }
      },
      onState: onTunnelState,
      onApprovalAnswer: (answer) => remote.answer(answer),
      onOpen: () => remote.reoffer(),
    });
    tunnel.start();
  }

  function disconnect(): void {
    tunnel?.stop();
    tunnel = null;
    tunnelState = null;
  }

  function forgetDevice(): void {
    disconnect();
    rules.clear();
    state = store.forgetDevice(state);
    enforceSwitches();
    hosted?.closeTerminals();
    changed();
  }

  function onTunnelState(s: TunnelState): void {
    if (stopped) return;
    tunnelState = s;
    if (s.status === "connected") toldAboutClock = false;
    if (s.status === "revoked") {
      tunnel = null;
      forgetDevice();
      revoked = true;
      publish();
      void askToReconnect();
      return;
    }
    if (s.status === "offline" && s.clockSkewSec !== undefined && !toldAboutClock) {
      toldAboutClock = true;
      void dialog.showMessageBox({
        type: "warning",
        message: "Your Mac's clock is wrong",
        detail: `It's off by about ${Math.abs(s.clockSkewSec)} seconds, so Azaris can't connect. Turn on "Set time and date automatically" in System Settings → General → Date & Time. Azaris keeps retrying.`,
      });
    }
    publish();
  }

  async function askToReconnect(): Promise<void> {
    const { response } = await dialog.showMessageBox({
      type: "info",
      message: "This Mac was disconnected from Azaris",
      detail: "Your agents can no longer use this Mac. Reconnect to pair it again.",
      buttons: ["Reconnect…", "Not now"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) void pairing.begin();
  }

  const pairing = createPairing({
    origins,
    packaged: host.packaged,
    version: host.version,
    device: () => device,
    show: (url) => host.cloud.show(url),
    paired: async (to, keys) => {
      // Another account than before: only with the owner's yes on this Mac,
      // and without what they had set up for the first one.
      const before = knownAccount(state);
      const other = before !== undefined && (before.account_email !== to.account_email || before.api_origin !== origins.api);
      if (
        other &&
        !(await confirm(
          `Connect this Mac to ${to.account_email || "another Azaris account"}?`,
          `This Mac was connected to ${before.account_email || "a different account"}. Agents in ${to.account_email || "the other account"} would use it instead. Every switch turns off and your shared folders are reset. If you didn't start this, choose Cancel.`,
          "Connect",
        ))
      ) {
        return false;
      }
      store.saveKeys(keys);
      disconnect();
      problem = null;
      if (other) {
        rules.clear();
        save({ ...state, settings: allOff() });
        browser?.setFallbackEnabled(false);
        enforceSwitches();
      }
      save({ ...state, paired: { ...to, paired_at: new Date().toISOString(), api_origin: origins.api }, pairingDeclined: false });
      revoked = false;
      connect();
      host.cloud.show(settingsPage);
      return true;
    },
    // Don't ask again at every launch.
    declined: () => save({ ...state, pairingDeclined: true }),
    changed: publish,
  });

  // ---------- settings ----------

  function status(): ConnectionStatus {
    if (state.paused) return "Paused";
    if (!paired()) return "Not connected";
    switch (tunnelState?.status) {
      case "connected":
        return "Connected";
      case "connecting":
      case undefined:
        return "Connecting…";
      default:
        return "Offline";
    }
  }

  /** The one notice a page shows: the last folder refusal, else why this Mac isn't connected. */
  function notice(): string | undefined {
    if (folderNotice) return folderNotice;
    if (problem) return PROBLEM_NOTICE[problem];
    if (revoked && !paired()) return "This Mac was disconnected from Azaris. Connect it again to let your agents use it.";
    if (tunnelState?.status === "offline" && tunnelState.clockSkewSec !== undefined) {
      return `This Mac's clock is off by ${Math.abs(tunnelState.clockSkewSec)} s. Fix it in System Settings → General → Date & Time.`;
    }
    return undefined;
  }

  // On a Mac that runs agents, the login agent is what opens the app.
  const keptOpen = () => host.canHost && keepingOpen(loginItems());

  function settingsView(): SettingsView {
    const p = paired();
    const s = state.settings;
    const said = notice();
    return {
      paired: p !== null,
      accountEmail: p?.account_email || null,
      status: status(),
      paused: state.paused,
      roots: s.roots.map((r) => ({ path: r, missing: !isExistingDir(r) })),
      readFiles: s.readFiles,
      changeFiles: s.changeFiles,
      chrome: s.chrome,
      agentChrome: s.agentChrome,
      everydayChrome: s.everydayChrome,
      hostsAgents: hosting(),
      agentChromeStatus: browser?.agentChromeStatus?.() ?? null,
      ...(agentChromeNotice ? { agentChromeNotice } : {}),
      extensionConnected: browser?.extensionConnected?.() ?? false,
      browserService: browser !== null,
      chromeAvailable: browser?.available() ?? false,
      chromeInstalled: browser?.chromeInstalled?.() ?? false,
      screen: s.screen,
      macApps: s.macApps,
      messages: s.messages,
      code: s.code,
      terminal: s.terminal,
      remoteApprovals: s.remoteApprovals,
      askFirst: s.askFirst,
      permissions,
      rules: rules.list().map((r) => ({ id: r.id, agentName: r.agent_name, kind: r.class, label: r.label })),
      autoSend: [...new Set(rules.list().filter((r) => r.class === "messages").map((r) => r.agent_id))],
      launchAtLogin: host.packaged && (app.getLoginItemSettings().openAtLogin || keptOpen()),
      launchAtLoginSupported: host.packaged,
      ...(said ? { notice: said } : {}),
    };
  }

  function apply(patch: SettingsPatch): void {
    const s = { ...state.settings };
    for (const k of ["readFiles", "changeFiles", "screen", "macApps", "terminal", "messages", "code", "remoteApprovals", "askFirst"] as const) {
      const v = patch[k];
      if (typeof v === "boolean") s[k] = v;
    }
    if (typeof patch.chrome === "boolean" && browser) s.chrome = patch.chrome;
    if (typeof patch.agentChrome === "boolean" && browser) {
      s.agentChrome = patch.agentChrome;
      browser.setFallbackEnabled(patch.agentChrome);
    }
    if (typeof patch.everydayChrome === "boolean") {
      s.everydayChrome = patch.everydayChrome;
      s.everydayChromePicked = true;
    }
    // Connected or not: a pause outlasts a disconnect, and has to be undoable then.
    const paused = typeof patch.paused === "boolean" ? patch.paused : state.paused;
    if (typeof patch.launchAtLogin === "boolean" && host.packaged) {
      if (!patch.launchAtLogin && keptOpen()) stopKeepingOpen(loginItems(), false);
      else if (patch.launchAtLogin && hosting()) keepOpen(loginItems(), log);
      else app.setLoginItemSettings({ openAtLogin: patch.launchAtLogin });
    }
    // They've been here since: the notice has done its job.
    if (problem === "changed") problem = null;
    save({ ...state, settings: s, paused });
    enforceSwitches();
    changed();
    if (patch.macApps === true || patch.messages === true) void refreshPermissions();
    // Just turned on: walk them through what macOS needs.
    const needs: MacPermissionKind[] = [];
    if (patch.screen === true) needs.push("screenRecording", "accessibility");
    if (patch.messages === true) needs.push("fullDiskAccess", "messages");
    if (needs.length) void guide?.start(needs);
  }

  async function addFolder(): Promise<void> {
    folderNotice = undefined;
    const chosen = await chooseFolder(state.settings.roots);
    if (!chosen) return;
    if ("refused" in chosen) {
      folderNotice = chosen.refused;
      return;
    }
    save({ ...state, settings: { ...state.settings, roots: [...state.settings.roots, chosen.add] } });
    changed();
  }

  function removeFolder(p: string): void {
    folderNotice = undefined;
    save({ ...state, settings: { ...state.settings, roots: state.settings.roots.filter((r) => r !== p) } });
    changed();
  }

  async function reimportChrome(): Promise<void> {
    agentChromeNotice = (await browser?.reimportChromeLogins?.()) ?? undefined;
  }

  const setPaused = (on: boolean) => apply({ paused: on });

  // ---------- windows ----------

  function openPanel(page: "activity" | "settings", current: BrowserWindow | null, size: { width: number; height: number; title: string }, closed: () => void): BrowserWindow {
    if (current && !current.isDestroyed()) {
      current.show();
      current.focus();
      return current;
    }
    const win = createSecureWindow({ page, ...size, resizable: true });
    win.on("closed", closed);
    return win;
  }

  function openActivity(): void {
    activityWin = openPanel("activity", activityWin, { width: 720, height: 520, title: "Azaris activity" }, () => (activityWin = null));
  }

  function openSettings(): void {
    settingsWin = openPanel("settings", settingsWin, { width: 480, height: 720, title: "Azaris on this Mac" }, () => {
      settingsWin = null;
      folderNotice = agentChromeNotice = undefined;
    });
  }

  /** The module's own two pages. Only their session can call these. */
  function registerPanels(): void {
    const handle = (channel: string, fn: (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown, refused: unknown = null) =>
      ipcMain.handle(channel, (e, ...args: unknown[]) => (isTrustedSender(e) ? fn(e, ...args) : refused));
    handle(IPC.activityList, () => activity.readLast(200).map(activityRow), []);
    activity.onAppend((entry) => {
      if (activityWin && !activityWin.isDestroyed()) activityWin.webContents.send(IPC.activityAppend, activityRow(entry));
    });
    const settings = (channel: string, fn: (arg: unknown) => void | Promise<void>) =>
      handle(channel, async (_e, arg) => {
        await fn(arg);
        return settingsView();
      });
    settings(IPC.settingsGet, () => undefined);
    settings(IPC.settingsUpdate, (patch) => {
      if (typeof patch === "object" && patch !== null) apply(patch as SettingsPatch);
    });
    settings(IPC.settingsAddFolder, addFolder);
    settings(IPC.settingsRemoveFolder, (p) => {
      if (typeof p === "string") removeFolder(p);
    });
    settings(IPC.settingsRevokeRule, (id) => {
      if (typeof id === "string") rules.revoke(id);
    });
    // Here only. Settings → Your computer in Cloud removes it from the account.
    settings(IPC.settingsDisconnect, forgetDevice);
    settings(IPC.settingsReimportChrome, reimportChrome);
    handle(IPC.settingsConnect, () => void pairing.begin());
    handle(IPC.settingsOpenActivity, openActivity);
    registerApprovalIpc();
  }

  function startBrowser(): void {
    const { nativeHost, extension } = host.identity;
    try {
      browser = createBrowserService({
        userDataDir: host.folder,
        log: (msg) => log(`browser: ${msg}`),
        crypto: safeStorage,
        azarisOrigins: [origins.api, origins.web],
        hostName: nativeHost,
        extensionId: extension.id,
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

  // ---------- updates ----------

  /** Why an update restart would cut something off now; null = nothing. */
  function busy(): string | null {
    if (approvalsOpen() > 0) return "an approval is waiting";
    if (callsRunning > 0) return "an agent's tool call is running";
    if (pairing.active()) return "this Mac is being connected";
    if (tools.codeRuns.running().length > 0) return "Claude Code is running";
    if ((hosted?.terminals() ?? 0) > 0) return "a Terminal tab is open";
    if ((hosted?.liveViews() ?? 0) > 0) return "someone is watching Chrome on this Mac";
    return null;
  }

  /** Installs the waiting update now, quietly: nobody is at this Mac. */
  async function installWhileIdle(): Promise<boolean> {
    const file = silentUpdateFile(host.folder);
    const mark: SilentUpdateMark = { at: Date.now(), windowVisible: host.windowVisible() };
    try {
      writeFileSync(file, JSON.stringify(mark));
    } catch (err) {
      console.warn(`update: couldn't note that it was quiet: ${(err as Error).message}`);
    }
    const installing = await host.updates.installQuietly();
    if (!installing) rmSync(file, { force: true });
    return installing;
  }

  return {
    async start({ hidden = false } = {}) {
      onWindowOpened((win, page) => host.windowOpened(win, ROLES[page]));
      const loaded = store.load();
      state = loaded.state;
      problem = loaded.problem;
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
      device = await getDeviceInfo();

      registerPanels();
      host.cloud.handle(
        "mac",
        macHandlers({
          view: settingsView,
          switches: () => ({ ...state.settings, paused: state.paused }),
          rules: () => rules,
          apply,
          addFolder,
          removeFolder,
          reimportChrome,
          pairedTo: () => paired()?.account_email ?? null,
          connecting: () => pairing.active(),
          pairProof: (id) => pairing.prove(id),
          connect: () => void pairing.begin(),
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
      );
      host.cloud.handle(
        "hermes",
        hermesHandlers({ base: origins.web, appWindow: () => host.cloud.window(), accountEmail: () => state.paired?.account_email || null, confirm: (m, detail) => confirm(m, detail), log }),
      );
      if (hosted) host.cloud.handle("hosting", hosted.handlers);

      startBrowser();
      hosted?.begin();
      hosted?.updated();
      guide = sharedGuide({ granted: tools.permissionGranted, open: tools.openPermission, changed: () => void refreshPermissions() });
      overlay = sharedOverlay(() => {
        if (paired() && !state.paused) setPaused(true);
        // Paused: the owner wants their chat back.
        tools.stepAside.restoreNow();
      });
      void refreshPermissions();
      // Back from System Settings: show what the owner just allowed.
      app.on("browser-window-focus", () => {
        void refreshPermissions();
        host.updates.checkIfStale();
      });
      idle = startIdleInstall({
        input: () => ({
          readySince: host.updates.readySince(),
          hosting: hosting(),
          ownerIdleSeconds: powerMonitor.getSystemIdleTime(),
          locked: powerMonitor.getSystemIdleState(60) === "locked",
          lastAgentActivity: Math.max(lastCallAt, hosted?.lastActivity() ?? 0),
          busy: busy(),
        }),
        install: installWhileIdle,
        log,
      });
      if (host.packaged) {
        startMemoryWatch({
          report: reportMemory,
          activity: () => ({
            liveViews: hosted?.liveViews() ?? 0,
            terminals: hosted?.terminals() ?? 0,
            codeRuns: tools.codeRuns.running().length,
            callsRunning,
            approvalsOpen: approvalsOpen(),
            tunnel: tunnelState?.status ?? "none",
            windowVisible: host.windowVisible(),
            extensionConnected: browser?.extensionConnected?.() ?? false,
            chrome: state.settings.chrome,
            everydayChrome: state.settings.everydayChrome,
            screen: state.settings.screen,
            terminal: state.settings.terminal,
            code: state.settings.code,
          }),
        });
      }

      connect();
      host.changed();
      if (problem) {
        void dialog.showMessageBox({
          type: "warning",
          message: problem === "changed" ? "Your agents' access to this Mac is off" : "This Mac isn't connected to Azaris",
          detail: PROBLEM_NOTICE[problem],
        });
      }
      // A Mac that was connected before asks to be again, unless the owner said
      // no. One that never was waits for Connect this Mac.
      if (!hidden && knownAccount(state) && pairsAtLaunch(paired() !== null, state)) void pairing.begin();
    },

    stop() {
      if (stopped) return;
      stopped = true;
      idle?.stop();
      pairing.cancel();
      tunnel?.stop();
      hosted?.stop();
      void browser?.stop();
      tools.stop();
    },

    arrived: (url) => pairing.arrived(url),
    // A Dock click while an agent has the screen: the chat comes back now.
    activated: () => tools.stepAside.restoreNow(),
    menu: () => ({ status: status(), connected: paired() !== null, paused: state.paused }),
    setPaused,
    openActivity,
    openSettings,
    openLink: openInOwnersBrowser,

    async confirmRestart() {
      const n = tools.codeRuns.running().length;
      if (n === 0) return true;
      const r = await dialog.showMessageBox({
        type: "question",
        buttons: ["Restart Now", "Later"],
        defaultId: 1,
        cancelId: 1,
        message: "Restart Azaris to update now?",
        detail: `Claude Code is still working (${n} run${n === 1 ? "" : "s"}). Restarting stops it; what it already changed stays. The update also installs the next time you quit.`,
      });
      return r.response === 0;
    },
  };
}
