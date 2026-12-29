import { describe, expect, it } from "vitest";
import { DAEMON_SERVICE, type DaemonStatus, type LoginItems, daemonStatus, hostingSupport, registerDaemon, unregisterDaemon } from "../src/hosting/daemonService";

/** SMAppService as Electron exposes it: register → requires approval until the owner approves. */
function fakeApp(initial: DaemonStatus = "not-registered") {
  let status = initial;
  const calls: unknown[] = [];
  const app: LoginItems & { approve(): void } = {
    getLoginItemSettings(o) {
      expect(o).toEqual({ type: "daemonService", serviceName: DAEMON_SERVICE });
      return { status };
    },
    setLoginItemSettings(s) {
      calls.push(s);
      status = s.openAtLogin ? (status === "enabled" ? "enabled" : "requires-approval") : "not-registered";
    },
    approve() {
      status = "enabled";
    },
  };
  return { app, calls };
}

describe("daemon service", () => {
  it("registers the plist the app ships, then waits for the owner's approval", () => {
    const { app, calls } = fakeApp();
    expect(registerDaemon(app)).toBe("requires-approval");
    expect(calls).toEqual([{ type: "daemonService", serviceName: "ai.azaris.host.daemon.plist", openAtLogin: true }]);
    app.approve();
    expect(daemonStatus(app)).toBe("enabled");
  });

  it("doesn't re-register an enabled daemon", () => {
    const { app, calls } = fakeApp("enabled");
    expect(registerDaemon(app)).toBe("enabled");
    expect(calls).toEqual([]);
  });

  it("unregisters", () => {
    const { app } = fakeApp("enabled");
    expect(unregisterDaemon(app)).toBe("not-registered");
  });
});

describe("hosting support", () => {
  const mac = { platform: "darwin", arch: "arm64", release: "25.3.0", appleSilicon: true };
  it("allows an Apple silicon Mac on macOS 14+ running the arm64 build", () => {
    expect(hostingSupport(mac)).toEqual({ ok: true });
    expect(hostingSupport({ ...mac, release: "23.0.0" }).ok).toBe(true);
  });
  it("says why not", () => {
    expect(hostingSupport({ ...mac, appleSilicon: false, arch: "x64" }).reason).toMatch(/Apple silicon/);
    expect(hostingSupport({ ...mac, arch: "x64" }).reason).toMatch(/Apple silicon version of Azaris/);
    expect(hostingSupport({ ...mac, release: "22.6.0" }).reason).toMatch(/macOS 14/);
    expect(hostingSupport({ ...mac, platform: "win32" }).reason).toMatch(/needs a Mac/);
  });
});
