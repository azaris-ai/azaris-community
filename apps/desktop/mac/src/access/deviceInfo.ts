// What the pairing page and hello frame show about this Mac.
import { execFile } from "node:child_process";
import os from "node:os";

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 3000 }, (err, stdout) => resolve(err ? null : stdout.trim() || null));
  });
}

/** "Kitchen-Mac-mini.local" → "Kitchen Mac mini". */
export function prettifyHostname(host: string): string {
  return host.replace(/\.local$/i, "").replace(/[-_]+/g, " ").trim() || "Mac";
}

export interface DeviceInfo {
  name: string;
  model: string;
  os: string;
}

export async function getDeviceInfo(): Promise<DeviceInfo> {
  const [name, model, version] = await Promise.all([
    process.platform === "darwin" ? run("/usr/sbin/scutil", ["--get", "ComputerName"]) : Promise.resolve(null),
    process.platform === "darwin" ? run("/usr/sbin/sysctl", ["-n", "hw.model"]) : Promise.resolve(null),
    process.platform === "darwin" ? run("/usr/bin/sw_vers", ["-productVersion"]) : Promise.resolve(null),
  ]);
  return {
    name: name ?? prettifyHostname(os.hostname()),
    model: model ?? os.arch(),
    os: process.platform === "darwin" ? `macOS ${version ?? os.release()}` : `${os.type()} ${os.release()}`,
  };
}
