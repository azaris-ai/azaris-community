// Installs a downloaded update by itself once nobody would notice the
// restart. electron-updater installs on quit, but a Mac that hosts agents
// never quits (the keep-open agent reopens it) and nobody watches a Mac
// mini's screen for "Restart to Update", so it would fall versions behind.
// Agents keep running through the restart (they live in the VM,
// under azarisd); only Agent Chrome, the live view and this Mac's tools
// pause for the few seconds the app is gone, so it waits for those to be
// quiet too.

export interface IdleInstallInput {
  now: number;
  /** When the update finished downloading; null = nothing to install. */
  readySince: number | null;
  /** This Mac runs agents (azarisd is installed). */
  hosting: boolean;
  /** Seconds since the owner last touched the keyboard or mouse. */
  ownerIdleSeconds: number;
  /** The screen is locked (or the Mac is at the login window). */
  locked: boolean;
  /** Last time an agent used this Mac (Agent Chrome traffic, a tool call). */
  lastAgentActivity: number;
  /** Why a restart would cut something off right now; null = nothing. */
  busy: string | null;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** A hosting Mac: soon after the download, once the owner and the agents are away. */
export const HOSTING_SETTLE_MS = 5 * MIN;
export const HOSTING_OWNER_IDLE_S = 15 * 60;
/** Agents that never go quiet for this long still get the update. */
export const HOSTING_AGENTS_GIVE_UP_MS = 48 * HOUR;
/** Any other Mac: the menu and the quit still install first; this is the backstop. */
export const OTHER_SETTLE_MS = 24 * HOUR;
export const OTHER_OWNER_IDLE_S = 30 * 60;
export const AGENTS_QUIET_MS = 10 * MIN;
/** After a page kept its unsaved work, leave it be this long. */
export const RETRY_MS = HOUR;

/** Null when the update should install now, else why it waits. */
export function idleInstallWait(i: IdleInstallInput): string | null {
  if (i.readySince === null) return "no update";
  const waited = i.now - i.readySince;
  if (waited < (i.hosting ? HOSTING_SETTLE_MS : OTHER_SETTLE_MS)) return "just downloaded";
  if (i.busy) return i.busy;
  const idleFor = i.hosting ? HOSTING_OWNER_IDLE_S : OTHER_OWNER_IDLE_S;
  if (!i.locked && i.ownerIdleSeconds < idleFor) return "the owner is using this Mac";
  const agentsQuiet = i.now - i.lastAgentActivity >= AGENTS_QUIET_MS;
  if (!agentsQuiet && !(i.hosting && waited >= HOSTING_AGENTS_GIVE_UP_MS)) return "an agent is using this Mac";
  return null;
}

export interface IdleInstallDeps {
  input(): Omit<IdleInstallInput, "now">;
  /** Resolves false when it couldn't: a page has unsaved work. */
  install(): void | Promise<boolean>;
  log(msg: string): void;
  now?(): number;
  everyMs?: number;
}

/** Checks every minute until it has installed. */
export function startIdleInstall(d: IdleInstallDeps): { stop(): void } {
  const now = d.now ?? Date.now;
  let lastWhy = "";
  let done = false;
  let notBefore = 0;
  const timer = setInterval(() => {
    if (done || now() < notBefore) return;
    const input = d.input();
    const why = idleInstallWait({ ...input, now: now() });
    if (why === null) {
      done = true;
      d.log("update: installing while this Mac is idle");
      void Promise.resolve(d.install()).then((installed) => {
        if (installed !== false) return;
        d.log("update: a page has unsaved work, trying again later");
        done = false;
        notBefore = now() + RETRY_MS;
      });
      return;
    }
    if (input.readySince !== null && why !== lastWhy) d.log(`update: waiting to install (${why})`);
    lastWhy = why;
  }, d.everyMs ?? MIN);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}

/** Written just before an idle install so the relaunch stays out of sight. */
export interface SilentUpdateMark {
  at: number;
  /** The main window was on screen when the update started. */
  windowVisible: boolean;
}

/** True when this launch follows an idle install and the window was hidden then. */
export function relaunchHidden(mark: unknown, now: number): boolean {
  if (!mark || typeof mark !== "object") return false;
  const m = mark as Partial<SilentUpdateMark>;
  return typeof m.at === "number" && now - m.at >= 0 && now - m.at < 10 * MIN && m.windowVisible === false;
}
