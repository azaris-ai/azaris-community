// On a Mac that runs agents the app has to stay open: Agent Chrome, the live
// view and the agents' use of this Mac all live in it. Once hosting is set
// up, the app registers a LaunchAgent (SMAppService.agent, Electron's
// app.setLoginItemSettings with type "agentService", from the plist shipped
// in Contents/Library/LaunchAgents) that opens it at login and again after a
// crash; a quit the owner chose exits 0 and stays quit. The plain login item
// is switched off then, so login doesn't open the app twice.

/** The plist's file name under Contents/Library/LaunchAgents. */
export const KEEP_OPEN_SERVICE = "ai.azaris.desktop.agent.plist";

type Status = "not-registered" | "enabled" | "requires-approval" | "not-found";

/** The slice of Electron's app this module uses (tests pass a fake). */
export interface KeepOpenItems {
  getLoginItemSettings(o?: { type: "agentService"; serviceName: string }): { status?: Status; openAtLogin: boolean };
  setLoginItemSettings(s: { openAtLogin: boolean; type?: "agentService"; serviceName?: string }): void;
}

const agent = { type: "agentService", serviceName: KEEP_OPEN_SERVICE } as const;

/** True while the agent keeps the app open. */
export function keepingOpen(app: KeepOpenItems): boolean {
  return app.getLoginItemSettings(agent).status === "enabled";
}

/** Registers the agent (a no-op once it is) and drops the plain login item. */
export function keepOpen(app: KeepOpenItems, log: (msg: string) => void): void {
  try {
    if (!keepingOpen(app)) {
      app.setLoginItemSettings({ ...agent, openAtLogin: true });
      log(`keep-open agent: ${app.getLoginItemSettings(agent).status ?? "unknown"}`);
    }
    if (keepingOpen(app) && app.getLoginItemSettings().openAtLogin) app.setLoginItemSettings({ openAtLogin: false });
  } catch (err) {
    log(`keep-open agent: ${(err as Error).message}`);
  }
}

/** Unregisters the agent, putting the plain login item back as it was asked. */
export function stopKeepingOpen(app: KeepOpenItems, openAtLogin: boolean): void {
  if (keepingOpen(app)) app.setLoginItemSettings({ ...agent, openAtLogin: false });
  app.setLoginItemSettings({ openAtLogin });
}

/** The agent's launchd label (the plist's Label). */
export const KEEP_OPEN_LABEL = "ai.azaris.desktop.agent";
/** Passed by the hand-off's fallback so a failed hand-off can't loop. */
export const NO_HANDOFF_ARG = "--azaris-no-handoff";

/** True when launchd started this process as the keep-open agent. */
export function underKeepOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.XPC_SERVICE_NAME === KEEP_OPEN_LABEL;
}

export interface HandOffDeps {
  uid: number;
  argv: readonly string[];
  env?: NodeJS.ProcessEnv;
  /** Runs a command to completion; true on exit 0. */
  runSync(cmd: string, args: string[]): boolean;
  /** Starts a detached shell script that outlives this process. */
  spawnDetached(script: string): void;
}

/**
 * A copy of the app the agent didn't start (the owner opened it, or an
 * update restarted it) isn't reopened after a crash: hand over to the agent
 * and quit. Returns true when the caller should quit now. The agent starts
 * the app two seconds later, once this copy has let go of the
 * single-instance lock; if that fails the app opens the usual way, told not
 * to hand off again.
 */
export function handOffToKeepOpen(app: KeepOpenItems, d: HandOffDeps): boolean {
  if (!keepingOpen(app) || underKeepOpen(d.env) || d.argv.includes(NO_HANDOFF_ARG)) return false;
  const target = `gui/${d.uid}/${KEEP_OPEN_LABEL}`;
  if (!d.runSync("/bin/launchctl", ["print", target])) return false;
  d.spawnDetached(`sleep 2; /bin/launchctl kickstart ${target} || /usr/bin/open -b ai.azaris.desktop --args ${NO_HANDOFF_ARG}`);
  return true;
}
