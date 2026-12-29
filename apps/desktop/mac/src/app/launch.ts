// What has to be decided as the app opens, before Mac access starts.
import { dialog } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { handOffToKeepOpen } from "../hosting/keepOpen";
import { relaunchHidden } from "../hosting/idleInstall";
import { reportUncaught, startCrashReports, uncaughtExceptionHandler } from "../telemetry/crashReports";
import { loginItems } from "./hosted";

/** Written before an idle install, so the app comes back the way it was. */
export const silentUpdateFile = (folder: string) => path.join(folder, "silent-update.json");

/** Reads and clears the mark; true when this launch should stay out of sight. */
export function takeSilentUpdateMark(folder: string): boolean {
  const file = silentUpdateFile(folder);
  let mark: unknown;
  try {
    mark = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  rmSync(file, { force: true });
  return relaunchHidden(mark, Date.now());
}

/**
 * On a Mac that runs agents only the login agent's copy is opened again after a
 * crash. Any other copy hands over to it; true when this one should quit now.
 */
export function handOffToLoginAgent(): boolean {
  return handOffToKeepOpen(loginItems(), {
    uid: process.getuid?.() ?? 0,
    argv: process.argv,
    runSync: (cmd, args) => spawnSync(cmd, args, { stdio: "ignore", timeout: 5_000 }).status === 0,
    spawnDetached: (script) => spawn("/bin/sh", ["-c", script], { detached: true, stdio: "ignore" }).unref(),
  });
}

/**
 * Crash reports, and what an error nobody caught does. Only once Mac access is
 * on: `reports` says whether this build may send any. A dropped connection that
 * surfaces here is ignored. Anything else shows Electron's usual error box.
 */
export function watchForCrashes(o: { reports: boolean; version: string; environment: string }): void {
  startCrashReports({ enabled: o.reports, version: o.version, environment: o.environment });
  process.on(
    "uncaughtException",
    uncaughtExceptionHandler({
      report: reportUncaught,
      warn: (m) => console.warn(m),
      showFatal: (err) => {
        const e = err instanceof Error ? err : new Error(String(err));
        console.error("Uncaught Exception:", e);
        dialog.showErrorBox("A JavaScript error occurred in the main process", `Uncaught Exception:\n${e.stack ?? `${e.name}: ${e.message}`}`);
      },
    }),
  );
}
