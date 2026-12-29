// Hosting mode's supervisor daemon, as
// the app sees it: registered through SMAppService.daemon (Electron's
// app.setLoginItemSettings with type "daemonService") from the plist the
// app ships in Contents/Library/LaunchDaemons. macOS then asks the owner to
// approve it in System Settings → Login Items (admin password), after which
// it runs as root at every boot, before anyone logs in.

import os from "node:os";

/** The plist's file name under Contents/Library/LaunchDaemons. */
export const DAEMON_SERVICE = "ai.azaris.host.daemon.plist";

/** Opens System Settings → General → Login Items & Extensions. */
export const LOGIN_ITEMS_SETTINGS_URL = "x-apple.systempreferences:com.apple.LoginItems-Settings.extension";

export type DaemonStatus = "not-registered" | "enabled" | "requires-approval" | "not-found";

/** The slice of Electron's app this module uses (tests pass a fake). */
export interface LoginItems {
  getLoginItemSettings(o: { type: "daemonService"; serviceName: string }): { status: DaemonStatus };
  setLoginItemSettings(s: { openAtLogin: boolean; type: "daemonService"; serviceName: string }): void;
}

const opts = { type: "daemonService", serviceName: DAEMON_SERVICE } as const;

export function daemonStatus(app: LoginItems): DaemonStatus {
  return app.getLoginItemSettings(opts).status;
}

/**
 * Registers the daemon and returns where that left it: "requires-approval"
 * on a first install (send the owner to Login Items), "enabled" once
 * approved. Registering an already registered daemon is a no-op.
 */
export function registerDaemon(app: LoginItems): DaemonStatus {
  if (daemonStatus(app) !== "enabled") app.setLoginItemSettings({ ...opts, openAtLogin: true });
  return daemonStatus(app);
}

/** Unregisters the daemon (launchd stops it; the VM's own job is the daemon's to remove first). */
export function unregisterDaemon(app: LoginItems): DaemonStatus {
  app.setLoginItemSettings({ ...opts, openAtLogin: false });
  return daemonStatus(app);
}

export interface HostingSupport {
  ok: boolean;
  /** Why not, in words for the setup wizard. */
  reason?: string;
}

/** Darwin 23 = macOS 14 Sonoma, the oldest the VM is tested on. */
const MIN_DARWIN = 23;

/**
 * Whether this Mac can host agents: Apple silicon (the VM and image are
 * arm64), this app's Apple-silicon build (the x64 build ships no daemon),
 * and macOS 14 or later.
 */
export function hostingSupport(env: { platform: string; arch: string; release: string; appleSilicon: boolean } = currentEnv()): HostingSupport {
  if (env.platform !== "darwin") return { ok: false, reason: "Running agents on your own computer needs a Mac." };
  if (!env.appleSilicon) return { ok: false, reason: "Running agents on this Mac needs Apple silicon (an M-series Mac)." };
  if (env.arch !== "arm64") return { ok: false, reason: "Install the Apple silicon version of Azaris to run agents on this Mac." };
  const major = Number.parseInt(env.release.split(".")[0] ?? "", 10);
  if (!Number.isFinite(major) || major < MIN_DARWIN) return { ok: false, reason: "Running agents on this Mac needs macOS 14 Sonoma or later." };
  return { ok: true };
}

function currentEnv() {
  // Under Rosetta, process.arch is x64 but the CPU is still Apple silicon.
  const appleSilicon = process.arch === "arm64" || os.cpus().some((c) => /Apple/i.test(c.model));
  return { platform: process.platform, arch: process.arch, release: os.release(), appleSilicon };
}
