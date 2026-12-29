// What the app shell (main.cjs, mac-access.cjs) gives this module, and what it
// gets back. The shell stays plain CommonJS, so this is the whole contract.
import type { BaseWindow, BrowserWindow } from "electron";
import type { CloudTarget } from "../access/origins";

export type BridgeGroup = "mac" | "hosting" | "hermes";
export type BridgeHandlers = Record<string, (...args: unknown[]) => unknown>;

/** The roles in app-window.cjs this module's windows take. */
export type WindowRole = "approval" | "pairing" | "overlay" | "guide" | "panel";

export interface MacAccessHost {
  version: string;
  packaged: boolean;
  /** Names other programs know this copy by (identity.cjs). */
  identity: { official: boolean; nativeHost: string; extension: { id: string; url: string | null } };
  target: CloudTarget;
  /** This build can run agents on this Mac. Without it nothing under /Library is even looked at. */
  canHost: boolean;
  /** This copy's data folder. */
  folder: string;
  helperPath: string;
  /** Cloud's page, which only the shell opens. */
  cloud: {
    /** The app's one window, whether Cloud or a local workspace is in front. */
    window(): BaseWindow | null;
    /** Brings it forward, on `url` when that's one of our own pages. */
    show(url?: string): void;
    /** Sends to the page, only while it's one of our own. */
    send(channel: string, value: unknown): void;
    /** Handlers behind one key of window.azarisDesktop. The shell checks every sender. */
    handle(group: BridgeGroup, handlers: BridgeHandlers): void;
  };
  windowOpened(win: BrowserWindow, role: WindowRole): void;
  /** Whether any window of the app is on screen. */
  windowVisible(): boolean;
  /** Something a menu shows has changed. */
  changed(): void;
  quitting(): boolean;
  updates: {
    /** When the waiting update finished downloading; null when there's none. */
    readySince(): number | null;
    /** Restarts into it without asking anything; false when a page has unsaved work. */
    installQuietly(): Promise<boolean>;
    checkIfStale(): void;
  };
}

export interface MacAccess {
  /** Registers the bridge, opens the sockets and connects. Call once. */
  start(o?: { hidden?: boolean }): Promise<void>;
  stop(): void;
  /** The Cloud window is on another page. */
  arrived(url: string): void;
  /** The owner clicked the Dock icon. */
  activated(): void;
  menu(): { status: string; connected: boolean; paused: boolean };
  setPaused(on: boolean): void;
  openActivity(): void;
  openSettings(): void;
  /** Opens a link in the owner's own browser, never in Agent Chrome. */
  openLink(url: string): Promise<void>;
  /** Asks when a restart would stop something the owner started; false to wait. */
  confirmRestart(): Promise<boolean>;
}
