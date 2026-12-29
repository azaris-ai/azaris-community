// Owner settings: shared folders, per-group switches. Pure logic; the
// file they live in is store.ts's.

import path from "node:path";
import type { AlwaysRule } from "./approvals";
import { CLOUD_UNDER_LIBRARY, DEFAULT_ROOTS, displayPath, isDeniedName, isInside, samePath, SYSTEM_DIRS } from "./paths";
import { asksEveryTime, CODE_TOOLS, FILES_READ_TOOLS, FILES_WRITE_TOOLS, MAC_APP_READ_TOOLS, MAC_APP_WRITE_TOOLS, MESSAGES_TOOLS, SCREEN_TOOLS, TERMINAL_TOOLS } from "./tools";

export interface Settings {
  /** Shared folders, `~/…` or absolute. */
  roots: string[];
  /** "Read files": list, read, search, send to agent. */
  readFiles: boolean;
  /** "Change files": write, move, trash, mkdir, save from agent (each asks). */
  changeFiles: boolean;
  /** "Chrome": serve local_browser_* when the browser service is available. */
  chrome: boolean;
  /** "Agent Chrome" (default on): a persistent app-launched Chrome when the extension isn't connected. */
  agentChrome: boolean;
  /**
   * "Your Chrome" (default on): agents this Mac hosts browse in
   * the owner's own Chrome (its Azaris tab group) through the extension; with
   * the extension not connected, Agent Chrome.
   */
  everydayChrome: boolean;
  /** The owner chose between Your Chrome and Agent Chrome themselves: their choice stands over the default. */
  everydayChromePicked: boolean;
  /** "Screen control" (default off): local_screen_*; needs Screen Recording + Accessibility. */
  screen: boolean;
  /** "Mac apps" (default off): Mail, Calendar, Contacts, Notes, Reminders. */
  macApps: boolean;
  /** "Messages" (default off): the owner's iMessage/SMS; needs Full Disk Access. */
  messages: boolean;
  /** "Claude Code" (default off): local_code_*, the owner's own Claude Code in a shared folder. */
  code: boolean;
  /** "Terminal" (default off): local_terminal_run, a command in the owner's shell. */
  terminal: boolean;
  /** "Approve from your phone and browser" (default on): prompts also go to the chat. */
  remoteApprovals: boolean;
  /** "Ask before agents act" (default on). Off: whatever the switches above allow runs without asking. */
  askFirst: boolean;
}

/** What a saved setting that isn't in state.json reads as. A new owner gets allOff(). */
export const DEFAULT_SETTINGS: Settings = {
  roots: [...DEFAULT_ROOTS],
  readFiles: true,
  changeFiles: true,
  chrome: true,
  agentChrome: true,
  everydayChrome: true,
  everydayChromePicked: false,
  screen: false,
  macApps: false,
  messages: false,
  code: false,
  terminal: false,
  remoteApprovals: true,
  askFirst: true,
};

/** Every switch off: a new owner's settings, and a Mac's when its saved ones can't be trusted. */
export function allOff(): Settings {
  const off = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([k, v]) => [k, typeof v === "boolean" ? false : v])) as unknown as Settings;
  // everydayChromePicked: or normaliseSettings turns Your Chrome back on.
  // askFirst: off is the wide side of this one.
  return { ...off, roots: [...DEFAULT_ROOTS], everydayChromePicked: true, askFirst: true };
}

export function normaliseSettings(v: unknown): Settings {
  const o = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const bool = (k: keyof Settings) => (typeof o[k] === "boolean" ? (o[k] as boolean) : (DEFAULT_SETTINGS[k] as boolean));
  const roots = Array.isArray(o.roots) ? o.roots.filter((r): r is string => typeof r === "string" && r !== "") : [...DEFAULT_ROOTS];
  return {
    roots,
    readFiles: bool("readFiles"),
    changeFiles: bool("changeFiles"),
    chrome: bool("chrome"),
    // The old "chromeProfileCopy" key is ignored on purpose: existing installs flip to on.
    agentChrome: bool("agentChrome"),
    // Saved settings carry everydayChrome: false from when that was the
    // default; only an owner's own pick keeps it. Your Chrome is the default,
    // so agents are signed in where the owner is.
    everydayChrome: o.everydayChromePicked === true ? bool("everydayChrome") : DEFAULT_SETTINGS.everydayChrome,
    everydayChromePicked: o.everydayChromePicked === true,
    screen: bool("screen"),
    macApps: bool("macApps"),
    messages: bool("messages"),
    code: bool("code"),
    terminal: bool("terminal"),
    remoteApprovals: bool("remoteApprovals"),
    askFirst: bool("askFirst"),
  };
}

/** Drops, with anything malformed, control of apps that ask every time. */
export function normaliseRules(v: unknown): AlwaysRule[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (r): r is AlwaysRule =>
      typeof r === "object" &&
      r !== null &&
      typeof r.id === "string" &&
      typeof r.agent_id === "string" &&
      (r.class === "write" || r.class === "browser" || r.class === "screen" || r.class === "app" || r.class === "code" || r.class === "terminal" || r.class === "messages") &&
      typeof r.scope === "string" &&
      r.scope !== "" &&
      !(r.class === "screen" && asksEveryTime(r.scope)),
  );
}

/**
 * Why `real` (a folder's realpath) can't be a shared folder, or null when it can.
 * Refuses ~/Library, system folders (SYSTEM_DIRS; nothing inside them either),
 * and folders under a secrets segment (.ssh, …). The whole disk and the whole
 * home folder may be shared, for a Mac set aside for an agent; the files
 * executor keeps their protected zones out of reach (protectedZone).
 */
export function rootRefusal(real: string, home: string, caseInsensitive = process.platform === "darwin"): string | null {
  const p = path.resolve(real);
  const lib = path.join(home, "Library");
  const cloud = CLOUD_UNDER_LIBRARY.map((c) => path.join(lib, c));
  const inCloud = cloud.some((c) => isInside(p, c, caseInsensitive) && !samePath(p, c, caseInsensitive));
  if (isInside(p, lib, caseInsensitive) && !inCloud) return "~/Library holds app data and passwords; it can't be shared.";
  for (const d of SYSTEM_DIRS) {
    if (isInside(p, d, caseInsensitive)) return `${d} is a system folder; it can't be shared.`;
  }
  const below = displayPath(p, home, caseInsensitive);
  if (below.split(path.sep).some((s) => s && isDeniedName(s))) return "That folder holds secrets (keys or credentials); it can't be shared.";
  return null;
}

/** The form stored in settings and sent in hello: `~/…` inside home, absolute otherwise. */
export function rootDisplay(real: string, home: string, caseInsensitive = process.platform === "darwin"): string {
  return displayPath(real, home, caseInsensitive);
}

export interface CapabilityInputs {
  settings: Settings;
  /** local_browser_* tool names the browser service serves, or null when there's no service. */
  browserTools: readonly string[] | null;
  browserAvailable: boolean;
}

/** The hello `capabilities`: enabled tools only. */
export function capabilitiesFor(i: CapabilityInputs): string[] {
  const out: string[] = [];
  if (i.settings.readFiles) out.push(...FILES_READ_TOOLS);
  if (i.settings.changeFiles) out.push(...FILES_WRITE_TOOLS);
  if (i.settings.chrome && i.browserTools && i.browserAvailable) out.push(...i.browserTools);
  if (i.settings.screen) out.push(...SCREEN_TOOLS);
  if (i.settings.macApps) out.push(...MAC_APP_READ_TOOLS, ...MAC_APP_WRITE_TOOLS);
  if (i.settings.messages) out.push(...MESSAGES_TOOLS);
  if (i.settings.code) out.push(...CODE_TOOLS);
  if (i.settings.terminal) out.push(...TERMINAL_TOOLS);
  return out;
}
