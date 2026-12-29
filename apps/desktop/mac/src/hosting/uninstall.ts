// Taking hosting off this Mac: what Settings → Where agents run → "Stop
// running agents on this Mac" ends with, once the page has moved the agents
// to the cloud or deleted them and disconnected the Mac from the account.
//
// Order matters. The root supervisor (azarisd, ai.azaris.host.daemon, an
// SMAppService daemon from this app) runs setup again every time its daemon
// restarts, which would put back everything removed below; so the daemon is
// unregistered first and only then is the rest removed, as root, after the
// owner's admin password: the VM's own LaunchDaemon (ai.azaris.host.vm, a
// plist setup wrote), every process of the hidden _azarishost user,
// the "Azaris Host" folders (the VM, its disks and the agents' homes in
// it), and the user and its group. The keep-open agent goes last, so the
// app stops reopening itself.
//
// Left alone: `pmset autorestart` (setup turned it on; what it was before
// isn't known) and this app, which the owner removes like any other.

import { execFile } from "node:child_process";

/** Where azarisd puts things on a Mac. */
export const HOST_ROOT = "/Library/Application Support/Azaris Host";
export const HOST_LOGS = "/Library/Logs/Azaris Host";
export const VM_LABEL = "ai.azaris.host.vm";
export const VM_PLIST = `/Library/LaunchDaemons/${VM_LABEL}.plist`;
export const SERVICE_USER = "_azarishost";
const DONE = "azaris-hosting-removed";

/** The root half: idempotent, so a retry after a failure finishes the job. */
export const UNINSTALL_SCRIPT = `#!/bin/sh
set -u
/bin/launchctl bootout system/${VM_LABEL} 2>/dev/null || true
i=0
while /bin/launchctl print system/${VM_LABEL} >/dev/null 2>&1 && [ "$i" -lt 60 ]; do i=$((i + 1)); /bin/sleep 1; done
/bin/rm -f '${VM_PLIST}'
if /usr/bin/id -u ${SERVICE_USER} >/dev/null 2>&1; then
  /usr/bin/pkill -u ${SERVICE_USER} 2>/dev/null || true
  /bin/sleep 2
  /usr/bin/pkill -9 -u ${SERVICE_USER} 2>/dev/null || true
fi
/bin/rm -rf '${HOST_ROOT}' '${HOST_LOGS}' || exit 1
/usr/bin/dscl . -delete /Users/${SERVICE_USER} 2>/dev/null || true
/usr/bin/dscl . -delete /Groups/${SERVICE_USER} 2>/dev/null || true
echo ${DONE}
`;

export interface UninstallDeps {
  /** Unregisters the daemon (daemonService.unregisterDaemon); its status after. */
  unregisterDaemon(): string;
  /** The daemon's status now ("not-registered" once launchd let it go). */
  daemonStatus(): string;
  /** Runs the script's text as root after the owner's admin password; its stdout. */
  runAsAdmin(script: string): Promise<string>;
  /** Stops the keep-open agent (keepOpen.stopKeepingOpen). */
  stopKeepingOpen(): void;
  log(msg: string): void;
  sleep?(ms: number): Promise<void>;
}

export type UninstallResult = { ok: true } | { ok: false; error: string; cancelled?: boolean };

export async function uninstallHosting(d: UninstallDeps): Promise<UninstallResult> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  try {
    d.unregisterDaemon();
  } catch (err) {
    d.log(`uninstall: unregister daemon: ${(err as Error).message}`);
  }
  // launchd stops the supervisor and its daemon; give it a moment.
  for (let i = 0; i < 20 && d.daemonStatus() !== "not-registered" && d.daemonStatus() !== "not-found"; i++) await sleep(500);
  const st = d.daemonStatus();
  if (st !== "not-registered" && st !== "not-found") {
    return { ok: false, error: "macOS didn't stop the Azaris service. Quit Azaris, open it again and try once more." };
  }
  try {
    const out = await d.runAsAdmin(UNINSTALL_SCRIPT);
    if (!out.includes(DONE)) {
      d.log(`uninstall: script output: ${out.slice(0, 500)}`);
      return { ok: false, error: "Removing the agents' VM didn't finish. Try again." };
    }
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    // osascript: -128 is the owner pressing Cancel on the password prompt.
    if (/-128|User canceled/i.test(msg)) return { ok: false, cancelled: true, error: "Cancelled: nothing was removed from this Mac yet." };
    d.log(`uninstall: ${msg}`);
    return { ok: false, error: "Removing the agents' VM didn't finish. Try again." };
  }
  d.stopKeepingOpen();
  d.log("uninstall: hosting removed from this Mac");
  return { ok: true };
}

/**
 * The script's text as an AppleScript `do shell script` command. The text
 * itself, never a file: another process of the owner's could rewrite a file
 * while the password prompt is open, and it would run as root.
 */
export function shellScriptCommand(script: string): string {
  return `do shell script "${script.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

/** runAsAdmin for real: macOS's own admin password prompt, then sh as root. */
export function osascriptAsAdmin(script: string): Promise<string> {
  const apple = `${shellScriptCommand(script)} with prompt "Azaris needs your password to remove the agents' VM from this Mac." with administrator privileges`;
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-e", apple], { timeout: 5 * 60_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message} ${String(stderr)}`.trim()));
      else resolve(String(stdout));
    });
  });
}
