import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { azarisdSource, hasAzarisd } from "./repo";
import { HOST_LOGS, HOST_ROOT, SERVICE_USER, shellScriptCommand, UNINSTALL_SCRIPT, VM_PLIST, uninstallHosting, type UninstallDeps } from "../src/hosting/uninstall";

function deps(over: Partial<UninstallDeps> = {}) {
  let status = "enabled";
  const calls: string[] = [];
  const d: UninstallDeps = {
    unregisterDaemon: () => {
      calls.push("unregister");
      status = "not-registered";
      return status;
    },
    daemonStatus: () => status,
    runAsAdmin: async (script) => {
      calls.push(script === UNINSTALL_SCRIPT ? "root" : `root: ${script}`);
      return "azaris-hosting-removed\n";
    },
    stopKeepingOpen: () => void calls.push("keep-open off"),
    log: vi.fn(),
    sleep: async () => {},
    ...over,
  };
  return { d, calls };
}

describe("taking hosting off a Mac", () => {
  it("unregisters the daemon before anything is removed as root, and stops the keep-open agent last", async () => {
    const { d, calls } = deps();
    await expect(uninstallHosting(d)).resolves.toEqual({ ok: true });
    // The supervisor re-runs setup whenever its daemon restarts: it must be gone first.
    expect(calls).toEqual(["unregister", "root", "keep-open off"]);
  });

  it("removes nothing as root while macOS still runs the service", async () => {
    const root = vi.fn();
    const { d } = deps({ unregisterDaemon: () => "enabled", daemonStatus: () => "enabled", runAsAdmin: root });
    const r = await uninstallHosting(d);
    expect(r.ok).toBe(false);
    expect(root).not.toHaveBeenCalled();
  });

  it("says a cancelled password prompt removed nothing, and keeps the app opening", async () => {
    const keep = vi.fn();
    const { d } = deps({
      runAsAdmin: async () => {
        throw new Error("Command failed: osascript execution error: User canceled. (-128)");
      },
      stopKeepingOpen: keep,
    });
    await expect(uninstallHosting(d)).resolves.toMatchObject({ ok: false, cancelled: true });
    expect(keep).not.toHaveBeenCalled();
  });

  it("fails when the script didn't get to the end", async () => {
    const { d } = deps({ runAsAdmin: async () => "rm: Operation not permitted\n" });
    await expect(uninstallHosting(d)).resolves.toMatchObject({ ok: false });
  });

  it("is a valid script that boots out the VM job before deleting its folders and user", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "uninstall-test-"));
    const f = path.join(dir, "u.sh");
    writeFileSync(f, UNINSTALL_SCRIPT);
    execFileSync("/bin/sh", ["-n", f]);
    const at = (s: string) => {
      const i = UNINSTALL_SCRIPT.indexOf(s);
      expect(i, s).toBeGreaterThanOrEqual(0);
      return i;
    };
    expect(at("launchctl bootout system/ai.azaris.host.vm")).toBeLessThan(at(`rm -f '${VM_PLIST}'`));
    expect(at("pkill -9 -u _azarishost")).toBeLessThan(at(`rm -rf '${HOST_ROOT}' '${HOST_LOGS}'`));
    expect(at(`rm -rf '${HOST_ROOT}'`)).toBeLessThan(at("dscl . -delete /Users/" + SERVICE_USER));
    // Never a path a variable could empty into "/".
    expect(UNINSTALL_SCRIPT).not.toMatch(/rm -rf\s+["']?\$/);
  });
});

describe("the root script", () => {
  // Never from a file: another process could rewrite it behind the password prompt.
  it.runIf(process.platform === "darwin")("reaches the shell inside the AppleScript, exactly as written", () => {
    const tricky = `printf '%s|' "a \\"b\\" \\\\ c" 'd "e"' "$((1 + 1))"\nprintf '%s' done`;
    const direct = execFileSync("/bin/sh", ["-c", tricky], { encoding: "utf8" });
    const viaApple = execFileSync("/usr/bin/osascript", ["-e", shellScriptCommand(tricky)], { encoding: "utf8" });
    expect(direct).toContain("done");
    expect(viaApple.trimEnd()).toBe(direct);
    // The real one, only parsed (sh -n), after the same quoting.
    const parse = `cat <<'AZ_END' | /bin/sh -n && echo parsed\n${UNINSTALL_SCRIPT}AZ_END`;
    expect(execFileSync("/usr/bin/osascript", ["-e", shellScriptCommand(parse)], { encoding: "utf8" }).trimEnd()).toBe("parsed");
  });

  it("leaves nothing to end the AppleScript string early", () => {
    const cmd = shellScriptCommand(UNINSTALL_SCRIPT);
    expect(cmd).not.toMatch(/\n/);
    expect(cmd.slice('do shell script "'.length, -1)).not.toMatch(/(^|[^\\])(\\\\)*"/);
  });
});

describe("the uninstall's paths", () => {
  it.skipIf(!hasAzarisd)("are the ones azarisd's setup creates", () => {
    const go = azarisdSource("DefaultRoot = ");
    expect(go).toContain(`DefaultRoot = "${HOST_ROOT}"`);
    expect(go).toContain(`LogDir      = "${HOST_LOGS}"`);
    expect(go).toContain(`ServiceUser = "_azarishost"`);
    expect(go).toContain(`VMLabel     = "ai.azaris.host.vm"`);
    expect(go).toContain(`VMPlistPath = "/Library/LaunchDaemons/" + VMLabel + ".plist"`);
  });
});
