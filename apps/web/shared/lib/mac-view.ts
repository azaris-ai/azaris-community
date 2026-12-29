// What an agent may use on the owner's Mac, as the desktop app tells the page
// (window.azarisDesktop.mac; the shapes mirror apps/desktop/mac/src/shared/ipc.ts).
// Anything that widens it is confirmed in a native macOS dialog by the app,
// not here. An optional field is one an older app doesn't have.

/** The Azaris extension for Google Chrome. */
export const CHROME_EXTENSION_URL = "https://chromewebstore.google.com/detail/ipcfglfcahonhhlpimbaegjncjgiieag";

export interface MacRoot {
  path: string;
  missing: boolean;
}

export interface MacRule {
  id: string;
  agentName: string;
  label: string;
}

export interface MacView {
  paired: boolean;
  accountEmail: string | null;
  /** "Connected", "Connecting…", "Offline", "Paused", "Not connected". */
  status: string;
  paused: boolean;
  roots: MacRoot[];
  readFiles: boolean;
  changeFiles: boolean;
  chrome: boolean;
  agentChrome: boolean;
  agentChromeStatus: unknown;
  agentChromeNotice?: string;
  extensionConnected: boolean;
  /** Agents this Mac hosts browse in the owner's own Chrome, not Agent Chrome; absent on older app versions. */
  everydayChrome?: boolean;
  /** This Mac runs agents (hosting); absent on older app versions. */
  hostsAgents?: boolean;
  browserService: boolean;
  chromeAvailable: boolean;
  /** Google Chrome is on this Mac, so turning websites on can open Agent Chrome; absent on older app versions. */
  chromeInstalled?: boolean;
  /** Screen control; absent on app versions before it existed. */
  screen?: boolean;
  /** Mail, Calendar, Contacts, Notes, Reminders; absent on older app versions. */
  macApps?: boolean;
  /** The owner's iMessage/SMS; absent on older app versions. */
  messages?: boolean;
  /** Agents hand coding work to the owner's own Claude Code; absent on older app versions. */
  code?: boolean;
  /** Agents run commands the owner approves in their shell; absent before Desktop 0.2.8. */
  terminal?: boolean;
  /** Approvals answerable from the chat on the web or a phone; absent on older app versions. */
  remoteApprovals?: boolean;
  /** False: agents act without asking; absent before Desktop 0.2.46, which always asks. */
  askFirst?: boolean;
  /** macOS privacy permissions; null = not checked yet. */
  permissions?: MacPermissions;
  rules: MacRule[];
  /** Agent ids allowed to send texts without asking; absent before Desktop 0.2.43. */
  autoSend?: string[];
  launchAtLogin: boolean;
  launchAtLoginSupported: boolean;
  notice?: string;
}

export type MacPermissionKind = "accessibility" | "screenRecording" | "calendar" | "reminders" | "contacts" | "mail" | "notes" | "messages" | "fullDiskAccess";

export interface MacPermissions {
  accessibility: boolean | null;
  screenRecording: boolean | null;
  /** Per Mac app: "granted", "denied", "not_determined", "not_running", "write_only", "unknown". */
  apps?: Record<string, string>;
}

export interface MacPatch {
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

export interface MacActivityRow {
  ts: string;
  agent_name: string;
  tool: string;
  args: string;
  outcome: string;
  message?: string;
  decision?: string;
  duration_ms: number;
}

/** The calls. The app answers each with the view as it is afterwards. */
export interface MacBridge {
  mac: {
    get(): Promise<MacView | null>;
    /** Returns an unsubscribe from the app 0.1.11 on; nothing before. */
    onChange(cb: (v: MacView) => void): void | (() => void);
    update(patch: MacPatch): Promise<MacView | null>;
    addFolder(): Promise<MacView | null>;
    removeFolder(path: string): Promise<MacView | null>;
    revokeRule(id: string): Promise<MacView | null>;
    reimportChrome(): Promise<MacView | null>;
    /** "Send texts without asking" for one agent; on is confirmed on the Mac. Absent before 0.2.43. */
    setAutoSend?(agentId: string, agentName: string, on: boolean): Promise<MacView | null>;
    connect(): Promise<void>;
    activity(): Promise<MacActivityRow[] | null>;
    /** Absent on app versions before screen control. */
    openPermission?(kind: MacPermissionKind): Promise<MacView | null>;
    /** Opens Azaris for Chrome's listing in Google Chrome; absent before 0.1.8. */
    addChromeExtension?(): Promise<boolean | null>;
  };
}
