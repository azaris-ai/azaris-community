// The seam every executor sees: what a call may ask of the app, and what it
// answers with.

import type { ContentBlock } from "./protocol";
import type { AgentChromes } from "../browser/agentChromes";
import type { RawBackend } from "../browser/extensionCdp";
import type { AgentChromeStatus } from "../shared/ipc";
import type { Encryptor } from "./store";

/**
 * Rule classes for "always allow". Trash and Terminal have none.
 * screen: an app's bundle id; app: a Mac app tool group ("calendar");
 * code: a folder Claude Code may be started in; messages: scope "*",
 * the owner's per-agent "send texts without asking" switch, set only
 * in Settings, never from an approval.
 */
export type AlwaysClass = "write" | "browser" | "screen" | "app" | "code" | "terminal" | "messages";

export interface ToolApprovalRequest {
  /** Short verb phrase for the window title, e.g. "Save a file", "Click a button". */
  action: string;
  /** One line under the title, e.g. "~/Documents/report.txt" or "shopify.com — Button “Save”". */
  summary: string;
  /** Optional preview block (first lines of content, typed text masked for passwords). */
  detail?: string;
  /**
   * When set, the window offers "Always allow <agent> <label>" and a stored
   * rule (agent_id, class, scope) skips the window next time. Omit for
   * actions that must always ask (trash, password fields, sends).
   */
  always?: {
    class: AlwaysClass;
    scope: string;
    label: string;
    /**
     * A second scope that must also be covered (a move's destination folder).
     * A matching rule is needed for both; "Always allow" stores a rule for each.
     */
    alsoScope?: string;
    /**
     * False: a stored rule still answers, but the window and the chat card
     * don't offer "Always allow" (the rule is made in Settings only).
     */
    offer?: boolean;
  };
}

/**
 * allow   — go ahead (asked now, or a stored "always" rule matched).
 * deny    — the owner said no → throw ToolError("denied", …).
 * timeout — nobody answered in 120 s → throw ToolError("timeout", …).
 */
export type ToolApprovalOutcome = "allow" | "deny" | "timeout";

export interface ToolContext {
  agentId: string;
  agentName: string;
  /** Shows the approval window unless an "always" rule already covers it, or the owner turned asking off. */
  approve(req: ToolApprovalRequest): Promise<ToolApprovalOutcome>;
  /** True when the last approve() was answered without asking: by a stored rule, or with asking off. */
  approvedByRule?(): boolean;
  /** Aborted when the call's deadline passes; long work should stop. */
  signal: AbortSignal;
}

/** Executors throw ToolError (protocol.ts) for every refusal. */
export type ToolExecutor = (args: Record<string, unknown>, ctx: ToolContext) => Promise<ContentBlock[]>;

/** What browser/index.ts offers the rest of the app. */
export interface BrowserService {
  /** local_browser_* executors. */
  executors: Record<string, ToolExecutor>;
  /** True when the extension is connected, or Agent Chrome is on and Chrome was found. */
  available(): boolean;
  /** Called whenever available() may have changed, so main re-sends hello. */
  onChange(cb: () => void): void;
  /** Writes the native-messaging host manifests + launcher (idempotent). */
  installNativeHost(): Promise<void>;
  /** Owner setting "Agent Chrome" (default on): the app-launched persistent Chrome used when the extension isn't connected. */
  setFallbackEnabled(on: boolean): void;
  /** Google Chrome is on this Mac, so Agent Chrome could open. */
  chromeInstalled?(): boolean;
  /** True while the Azaris for Chrome extension is connected. */
  extensionConnected?(): boolean;
  /** Agent Chrome's <userData>/agent-chrome-status.json, null before its first start. */
  agentChromeStatus?(): AgentChromeStatus | null;
  /**
   * "Re-import my logins": copies the owner's Chrome profile over Agent
   * Chrome's (stopping Agent Chrome first). Resolves null on success, else
   * a message for the owner (e.g. Chrome is still running).
   */
  reimportChromeLogins?(): Promise<string | null>;
  /** For the agents this Mac hosts, and nothing else. */
  hosting?: {
    /** The extension's raw CDP ("Your Chrome"). */
    rawCdp: RawBackend;
    /** Each agent's own Agent Chrome (browser/agentChromes.ts). */
    agentChromes: AgentChromes;
  };
  stop(): Promise<void>;
}

export interface BrowserServiceOptions {
  /** Agent Chrome and what it keeps. */
  userDataDir: string;
  /** Where the extension's socket and launcher are, when that isn't userDataDir. */
  extensionDir?: string;
  log(msg: string): void;
  /** Keeps Agent Chrome's session cookies across its quits (browser/sessionCookies.ts). */
  crypto?: Encryptor;
  /** The servers this app talks to: agents can't open their pages (shared/browser/url.ts). */
  azarisOrigins?: string[];
  /** identity.cjs nativeHost: what this copy's extension asks Chrome for. */
  hostName: string;
  /** identity.cjs extension.id: the only extension that may connect. */
  extensionId: string;
}
