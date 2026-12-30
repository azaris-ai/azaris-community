// The whole main ⇄ renderer surface. Preload exposes exactly these calls as
// `window.azaris`; main validates the sender of every one of them.

export const IPC = {
  pairingGet: "pairing:get",
  pairingUpdate: "pairing:update",
  pairingOpenBrowser: "pairing:open-browser",
  pairingCancel: "pairing:cancel",
  activityList: "activity:list",
  activityAppend: "activity:append",
  approvalGet: "approval:get",
  approvalAnswer: "approval:answer",
  settingsGet: "settings:get",
  settingsChanged: "settings:changed",
  settingsUpdate: "settings:update",
  settingsAddFolder: "settings:add-folder",
  settingsRemoveFolder: "settings:remove-folder",
  settingsRevokeRule: "settings:revoke-rule",
  settingsDisconnect: "settings:disconnect",
  settingsConnect: "settings:connect",
  settingsOpenActivity: "settings:open-activity",
  settingsReimportChrome: "settings:reimport-chrome",
  // The web app's bridge (preload/webPreload.ts): this Mac's controls on
  // Settings → Your computer, inside the main window.
  // Which keys of window.azarisDesktop this page gets, asked as it loads. The
  // shell answers this one and web-offer, web-place, web-update and web-notify itself
  // (cloud-bridge.cjs), because they work before Mac access is on.
  webBridgeGroups: "web-bridge:groups",
  webOfferGet: "web-offer:get",
  webOfferAccept: "web-offer:accept",
  webPlaceComputer: "web-place:computer",
  webMacGet: "web-mac:get",
  webMacChanged: "web-mac:changed",
  webMacUpdate: "web-mac:update",
  webMacAddFolder: "web-mac:add-folder",
  webMacRemoveFolder: "web-mac:remove-folder",
  webMacRevokeRule: "web-mac:revoke-rule",
  webMacReimportChrome: "web-mac:reimport-chrome",
  webMacSetAutoSend: "web-mac:set-auto-send",
  webMacConnect: "web-mac:connect",
  webMacPairProof: "web-mac:pair-proof",
  webMacActivity: "web-mac:activity",
  webMacOpenPermission: "web-mac:open-permission",
  webMacAddChromeExtension: "web-mac:add-chrome-extension",
  // Hosting mode's setup wizard (hosting/hosting.ts).
  webHostingGet: "web-hosting:get",
  webHostingInstall: "web-hosting:install",
  webHostingOpenLoginItems: "web-hosting:open-login-items",
  webHostingIdentity: "web-hosting:identity",
  webHostingPair: "web-hosting:pair",
  webHostingPrepare: "web-hosting:prepare",
  // Take hosting off this Mac (hosting/uninstall.ts).
  webHostingUninstall: "web-hosting:uninstall",
  // A Hermes import onto this Mac (hermes/).
  webHermesFind: "web-hermes:find",
  webHermesChoose: "web-hermes:choose",
  webHermesMigrate: "web-hermes:migrate",
  // Over-the-air updates for the web app.
  webUpdateGet: "web-update:get",
  webUpdateChanged: "web-update:changed",
  webUpdateInstall: "web-update:install",
  webUpdateChannel: "web-update:channel",
  webUpdateNightly: "web-update:nightly",
  webUpdateChannelChanged: "web-update:channel-changed",
  // Agent notifications from the web app (cloud-notifications.cjs).
  webNotifyShow: "web-notify:show",
  webNotifyClick: "web-notify:click",
  webNotifyBadge: "web-notify:badge",
  // The "<agent> is using your screen" banner (access/screenOverlay.ts).
  overlayGet: "overlay:get",
  overlayUpdate: "overlay:update",
  overlayPause: "overlay:pause",
  // The permission guide (access/permissionGuide.ts).
  permissionGet: "permission:get",
  permissionUpdate: "permission:update",
  permissionDrag: "permission:drag",
  permissionRestart: "permission:restart",
  permissionClose: "permission:close",
  permissionNext: "permission:next",
  consoleStatus: "console:status",
  consoleAgents: "console:agents",
  consoleSend: "console:send",
  consoleEvent: "console:event",
  consoleApprove: "console:approve",
  consoleStop: "console:stop",
} as const;

/** Hosting mode for the web app's setup wizard (hosting/hosting.ts). */
export interface HostingView {
  /** False on a Mac that can't host (Intel, the x64 build, macOS < 14): see reason. */
  supported: boolean;
  reason?: string;
  /** The background service as macOS sees it (SMAppService). */
  daemon: "not-registered" | "enabled" | "requires-approval" | "not-found";
  /** azarisd answers on its socket. */
  reachable: boolean;
  /** "console" when this user may set it up (an admin of this Mac). */
  role?: "status" | "console" | null;
  build?: string;
  setup?: { step: string; error?: string };
  vm?: string;
  vmLog?: string;
  prepare?: { state: "idle" | "running" | "done" | "error"; step?: string; error?: string };
  tunnel?: { state: string; error?: string; host_id?: string };
  agents?: { id: string; name: string; health: string }[];
  message?: string;
  /** FileVault is on: after a power cut or crash this Mac waits for a
   * password at startup before the VM (and its agents) can come back. */
  fileVault?: boolean;
}

/** Hosting mode: what the local console shows about this Mac. */
export interface ConsoleStatus {
  reachable: boolean;
  role: "status" | "console" | null;
  mode: string | null;
  vm: string | null;
  agent: string | null;
  message?: string;
}

export interface ConsoleAgent {
  id: string;
  name: string;
  kind: string;
}

/** One update for a chat turn, pushed main → console window. */
export type ConsoleEvent =
  | { chatId: string; type: "run"; runId: string }
  | { chatId: string; type: "event"; event: string; data: unknown }
  | { chatId: string; type: "end" }
  | { chatId: string; type: "error"; message: string };

export type ApprovalChoice = "once" | "session" | "always" | "deny";

export type PairingStatus = "starting" | "waiting" | "paired" | "denied" | "expired" | "error";

export interface PairingView {
  status: PairingStatus;
  userCode?: string;
  fingerprint?: string;
  accountEmail?: string;
  message?: string;
}

export interface ActivityRow {
  ts: string;
  agent_name: string;
  tool: string;
  args: string;
  outcome: string;
  message?: string;
  decision?: string;
  duration_ms: number;
}

export interface ApprovalPrompt {
  id: string;
  agentName: string;
  tool: string;
  action?: string;
  summary: string;
  detail?: string;
  allowAlways: boolean;
  /** "in ~/Documents" → button "Always allow <agent> in ~/Documents". */
  alwaysLabel?: string;
  expiresAt: number;
}

export interface SettingsRuleRow {
  id: string;
  agentName: string;
  kind: "write" | "browser" | "screen" | "app" | "code" | "terminal" | "messages";
  label: string;
}

/** "granted" | "denied" | "not_determined" | "not_running" (Mail/Notes closed) | "write_only" | "unknown". */
export type AppPermission = string;

/** macOS privacy permissions, as a fresh helper process sees them (null = not checked yet). */
export interface MacPermissions {
  accessibility: boolean | null;
  screenRecording: boolean | null;
  /** Mac apps: calendar, reminders, contacts, mail, notes, messages (automation), fullDiskAccess. */
  apps?: Record<string, AppPermission>;
}

export type MacPermissionKind =
  | "accessibility"
  | "screenRecording"
  | "calendar"
  | "reminders"
  | "contacts"
  | "mail"
  | "notes"
  | "messages"
  | "fullDiskAccess";

export interface OverlayView {
  agentName: string;
}

export interface PermissionGuideView {
  /** The name System Settings lists this app under. */
  app: string;
  kind: MacPermissionKind;
  title: string;
  body: string;
  /** Show the app icon to drag into the list. */
  draggable: boolean;
  granted: boolean;
  /** Permissions still to go after this one. */
  more: number;
  /** What it lets agents do, one line. */
  why: string;
  /** What to do, in order. */
  steps: string[];
  /** macOS applies it only after Azaris restarts. */
  restart: boolean;
  /** This one's place in the walk-through (1-based) and how many there are. */
  step: number;
  total: number;
}

/**
 * <userData>/agent-chrome-status.json. `seeded: false` means Agent Chrome
 * started on an empty profile ("chrome_open": the owner's Chrome was running
 * at seed time; "copy_failed": the copy threw).
 */
export type AgentChromeStatus = { seeded: true; at: string; profile: string } | { seeded: false; reason: "chrome_open" | "copy_failed" };

export interface SettingsView {
  paired: boolean;
  accountEmail: string | null;
  /** Connection status text ("Connected", "Offline", …). */
  status: string;
  paused: boolean;
  roots: { path: string; missing: boolean }[];
  readFiles: boolean;
  changeFiles: boolean;
  chrome: boolean;
  agentChrome: boolean;
  /** Agent Chrome's seed status; null = not started yet. */
  agentChromeStatus: AgentChromeStatus | null;
  /** Inline result of the last "Re-import my logins" (a refusal or error), if any. */
  agentChromeNotice?: string;
  /** The Azaris for Chrome extension is connected (agents use the owner's own Chrome). */
  extensionConnected: boolean;
  /** "Your Chrome": agents this Mac hosts browse in the owner's own Chrome, not Agent Chrome. */
  everydayChrome: boolean;
  /** This Mac runs agents (hosting): where they browse is a choice. */
  hostsAgents: boolean;
  /** False when the browser service failed to start. */
  browserService: boolean;
  chromeAvailable: boolean;
  /** Google Chrome is on this Mac, so turning websites on can open Agent Chrome. */
  chromeInstalled?: boolean;
  /** "Screen control": screenshots, clicks, typing, keys, opening apps. */
  screen: boolean;
  /** "Mac apps": Mail, Calendar, Contacts, Notes, Reminders. */
  macApps: boolean;
  /** "Messages": the owner's iMessage/SMS (Full Disk Access + Messages automation). */
  messages: boolean;
  /** "Claude Code": agents hand coding work to the owner's own Claude Code. */
  code: boolean;
  /** "Terminal": agents run commands in the owner's shell. */
  terminal: boolean;
  /** Approvals also answerable from the chat on the web or a phone. Local agents' never are. */
  remoteApprovals?: boolean;
  /** Agents ask the owner before they act; off, nothing on this Mac asks. */
  askFirst: boolean;
  permissions: MacPermissions;
  rules: SettingsRuleRow[];
  /** Agents the owner lets send texts without asking (a `messages` rule each). */
  autoSend: string[];
  launchAtLogin: boolean;
  launchAtLoginSupported: boolean;
  /** A one-off notice, e.g. why a folder couldn't be added. */
  notice?: string;
}

export interface SettingsPatch {
  readFiles?: boolean;
  changeFiles?: boolean;
  chrome?: boolean;
  agentChrome?: boolean;
  everydayChrome?: boolean;
  screen?: boolean;
  macApps?: boolean;
  messages?: boolean;
  code?: boolean;
  terminal?: boolean;
  remoteApprovals?: boolean;
  askFirst?: boolean;
  paused?: boolean;
  launchAtLogin?: boolean;
}

export type ApprovalAnswer = "allow" | "allow_always" | "deny";

export interface AzarisBridge {
  pairing: {
    get(): Promise<PairingView>;
    onUpdate(cb: (v: PairingView) => void): void;
    openBrowser(): Promise<void>;
    cancel(): Promise<void>;
  };
  activity: {
    list(): Promise<ActivityRow[]>;
    onAppend(cb: (row: ActivityRow) => void): void;
  };
  approval: {
    get(): Promise<ApprovalPrompt | null>;
    answer(id: string, decision: ApprovalAnswer): Promise<void>;
  };
  settings: {
    get(): Promise<SettingsView>;
    onChange(cb: (v: SettingsView) => void): void;
    update(patch: SettingsPatch): Promise<SettingsView>;
    addFolder(): Promise<SettingsView>;
    removeFolder(path: string): Promise<SettingsView>;
    revokeRule(id: string): Promise<SettingsView>;
    disconnect(): Promise<SettingsView>;
    connect(): Promise<void>;
    openActivity(): Promise<void>;
    reimportChrome(): Promise<SettingsView>;
  };
  console: {
    status(): Promise<ConsoleStatus>;
    agents(): Promise<ConsoleAgent[]>;
    send(chatId: string, agentId: string, input: string, sessionId: string): Promise<void>;
    onEvent(cb: (e: ConsoleEvent) => void): void;
    approve(agentId: string, runId: string, choice: ApprovalChoice): Promise<void>;
    stop(agentId: string, runId: string): Promise<void>;
  };
  overlay: {
    get(): Promise<OverlayView | null>;
    onUpdate(cb: (v: OverlayView) => void): void;
    pause(): Promise<void>;
  };
  permission: {
    get(): Promise<PermissionGuideView | null>;
    onUpdate(cb: (v: PermissionGuideView) => void): void;
    drag(): void;
    restart(): Promise<void>;
    close(): Promise<void>;
    /** After one that needs a restart: go on to the next without restarting yet. */
    next(): Promise<void>;
  };
}

/** One agent in a Hermes folder, as the import's scan sends it (hermes/scan.ts). */
export interface HermesAgentFound {
  /** "__main__" or "profiles/<name>". */
  key: string;
  name: string;
  memories: number;
  skills: number;
  /** What its import would upload. */
  bytes: number;
}

/** A Hermes folder on this Mac. No agents: the folder isn't one. */
export interface HermesFound {
  path: string;
  /** The path with ~ for the home folder. */
  display: string;
  agents: HermesAgentFound[];
  /** A Hermes gateway runs on this Mac (its Telegram bot would answer twice). */
  gatewayRunning: boolean;
}

export interface HermesMigrateResult {
  ok: boolean;
  error?: string;
  /** Agents uploaded. */
  transfers: number;
  failed: number;
}

/** An over-the-air update as the web app shows it. */
export type DesktopUpdateView =
  | { kind: "idle" | "checking" | "error" }
  | { kind: "downloading"; version: string; percent: number | null }
  | { kind: "ready"; version: string };

/** Which updates this copy of the app gets. */
export interface UpdateChannelView {
  version: string;
  nightly: boolean;
}

/** One agent notification as the web app asks for it. `tag` names what it is
 * about (a conversation); a newer one with the same tag replaces it. */
export interface WebNotification {
  title: string;
  body: string;
  tag: string;
}

/**
 * window.azarisDesktop in the Cloud window of a Mac build, for the web app's
 * own origin only. Until the owner turns Mac access on it has version, updates,
 * notifications, place and offer. After that offer is gone, and mac, hermes and
 * hosting are there. Widening changes ask in a native dialog first
 * (bridge/policy.ts). The web app looks for each part before using it, so an
 * older copy without one still works.
 */
export interface AzarisDesktopBridge {
  version: string;
  updates: {
    get(): Promise<DesktopUpdateView>;
    /** Returns an unsubscribe. */
    onChange(cb: (v: DesktopUpdateView) => void): () => void;
    /** Restarts into a downloaded update (asks first if Claude Code is mid-run); false when none is ready. */
    install(): Promise<boolean>;
    /** Null in a build without updates. */
    channel(): Promise<UpdateChannelView | null>;
    onChannel(cb: (v: UpdateChannelView | null) => void): () => void;
    /** Turning it on asks in a native dialog. Answers with what is so afterwards. */
    setNightly(on: boolean): Promise<UpdateChannelView | null>;
  };
  /** Running agents on this Mac (hosting mode). Left out of builds that can't host. */
  hosting?: {
    get(): Promise<HostingView>;
    install(): Promise<HostingView>;
    openLoginItems(): Promise<void>;
    identity(): Promise<{ publicKey: string; name: string; model: string; os: string }>;
    pair(hostId: string, tunnelUrl: string): Promise<HostingView>;
    prepare(image: string): Promise<HostingView>;
    /** Removes the Azaris service, its VM and the hidden user
     * from this Mac, after a native confirm and the owner's admin password. */
    uninstall?(): Promise<{ ok: true } | { ok: false; error: string; cancelled?: boolean }>;
  };
  /**
   * Turning Mac access on. Here only while it's off, when mac, hosting and
   * hermes aren't: accepting reloads the page with those instead.
   */
  offer?: {
    /** Available once the app itself has confirmed that someone is signed in. */
    get(): Promise<{ available: boolean; reason?: string }>;
    /** Asks in a native dialog. */
    accept(): Promise<{ ok: boolean; reason?: string }>;
  };
  /** The other place in this window: the workspace on this computer. */
  place?: {
    /** Shows it, or the welcome screen when there is none. Cloud's page stays as it is. */
    computer(): Promise<void>;
  };
  /** Importing the Hermes on this Mac. Only with Mac access on. */
  hermes?: {
    /** ~/.hermes, or null when there's none. */
    find(): Promise<HermesFound | null>;
    /** The owner picks a folder; null when they cancel. */
    choose(): Promise<HermesFound | null>;
    /** Uploads the agents the owner picks on the page; asks on the Mac first. */
    migrate(code: string, path: string): Promise<HermesMigrateResult>;
  };
  /** Native notifications and the Dock badge for agent
   * messages (cloud-notifications.cjs). */
  notifications?: {
    show(n: WebNotification): Promise<boolean>;
    /** A click on a notification: the window is up; the page opens `tag`'s
     * conversation. Returns an unsubscribe. */
    onClick(cb: (tag: string) => void): () => void;
    setBadge(count: number): Promise<void>;
  };
  /** This Mac's controls. Only with Mac access on. */
  mac?: {
    get(): Promise<SettingsView>;
    /** Returns an unsubscribe. */
    onChange(cb: (v: SettingsView) => void): () => void;
    update(patch: SettingsPatch): Promise<SettingsView>;
    addFolder(): Promise<SettingsView>;
    removeFolder(path: string): Promise<SettingsView>;
    revokeRule(id: string): Promise<SettingsView>;
    reimportChrome(): Promise<SettingsView>;
    /** "Send texts without asking" for one agent; turning it on is confirmed on the Mac. */
    setAutoSend(agentId: string, agentName: string, on: boolean): Promise<SettingsView>;
    connect(): Promise<void>;
    /** Signs the pairing if it is the one this app is waiting on, else null. */
    pairProof(pairingId: string): Promise<string | null>;
    activity(): Promise<ActivityRow[]>;
    /** Asks macOS for the permission (its prompt, then System Settings). */
    openPermission(kind: MacPermissionKind): Promise<SettingsView>;
    /** Opens Azaris for Chrome's store listing in Google Chrome. */
    addChromeExtension(): Promise<boolean>;
  };
}
