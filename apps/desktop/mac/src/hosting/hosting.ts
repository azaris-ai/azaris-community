// Hosting mode for the web app's setup wizard:
// what Settings → Your computer → "Run your agents on this Mac" drives
// through window.azarisDesktop.hosting. This module only talks to macOS
// (registering the background service) and to azarisd over its socket; the
// wizard itself, and every call to our servers, is the web page's.

import { execFile } from "node:child_process";
import { statfsSync } from "node:fs";
import { HostClient, HostError, type StatusResult } from "./hostClient";
import { type DaemonStatus, type HostingSupport, type LoginItems, daemonStatus, hostingSupport, registerDaemon } from "./daemonService";
import type { HostingView } from "../shared/ipc";

export interface HostingDeps {
  app: LoginItems;
  socketPath: string;
  connect?: (socketPath: string) => Promise<HostClient>;
  support?: () => HostingSupport;
  openURL: (url: string) => Promise<void>;
  deviceInfo: () => Promise<{ name: string; model: string; os: string }>;
  /** Whether FileVault is on (tests pass a fake; default asks fdesetup). */
  fileVault?: () => Promise<boolean>;
  /** Free bytes on the Mac's disk (tests pass a fake). */
  freeBytes?: () => number;
}

/**
 * Free disk a Mac needs before it starts hosting (the servers ask
 * for the same): the VM's disks are sparse and grow
 * into it, and a full Mac disk stops every agent on it.
 */
export const MIN_FREE_BYTES = 40 * 2 ** 30;

function macFreeBytes(): number {
  try {
    const s = statfsSync("/");
    return s.bavail * s.bsize;
  } catch {
    return Number.POSITIVE_INFINITY; // unknown: don't block setup on it
  }
}

/** Why this Mac can't start hosting for lack of disk; null when it can. */
export function lowDiskReason(free: number): string | null {
  if (free >= MIN_FREE_BYTES) return null;
  const gb = (n: number) => Math.floor(n / 2 ** 30); // as Finder rounds: GiB
  return `This Mac needs at least ${gb(MIN_FREE_BYTES)} GB free to run agents; it has ${gb(free)} GB. Free up some space, then try again.`;
}

/** `fdesetup isactive`: exit 0 and "true" while FileVault is on. */
function fileVaultOn(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("/usr/bin/fdesetup", ["isactive"], { timeout: 5_000 }, (_err, stdout) => resolve(String(stdout).trim() === "true"));
  });
}

export interface HostingService {
  get(): Promise<HostingView>;
  /** Registers the background service; macOS then asks the owner to approve it in Login Items. */
  install(): Promise<HostingView>;
  openLoginItems(): Promise<void>;
  /** This Mac's hosting key and labels, for the page to register with Azaris. */
  identity(): Promise<{ publicKey: string; name: string; model: string; os: string }>;
  /** `replace`: the owner agreed on this Mac to take it off the host id it has (pairedTo). */
  pair(hostId: string, tunnelUrl: string, replace?: boolean): Promise<HostingView>;
  /** The host id this Mac answers to, or null (not set up, or disconnected from the account). */
  pairedTo(): Promise<string | null>;
  prepare(image: string): Promise<HostingView>;
  /**
   * After this app updated itself (and the daemon binary inside it), asks a
   * daemon still running the old build to restart onto the new one. Agents
   * keep running. Returns whether it asked.
   */
  restartIfStale(appVersion: string): Promise<boolean>;
  close(): void;
}

const LOGIN_ITEMS_URL = "x-apple.systempreferences:com.apple.LoginItems-Settings.extension";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMAGE_RE = /^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$/;

export function createHostingService(d: HostingDeps): HostingService {
  const connect = d.connect ?? ((p: string) => HostClient.connect(p));
  const baseSupport = d.support ?? (() => hostingSupport());
  const freeBytes = d.freeBytes ?? macFreeBytes;
  // A Mac already hosting keeps going (the platform warns its owner about
  // the disk); only a new setup is refused.
  const support = (): HostingSupport => {
    const s = baseSupport();
    if (!s.ok) return s;
    let status: DaemonStatus;
    try {
      status = daemonStatus(d.app);
    } catch {
      status = "not-found";
    }
    if (status !== "not-registered" && status !== "not-found") return s;
    const low = lowDiskReason(freeBytes());
    return low ? { ok: false, reason: low } : s;
  };
  // Asked once: it changes only when the owner turns FileVault on or off.
  let fileVault: Promise<boolean> | null = null;
  const fv = () => (fileVault ??= (d.fileVault ?? fileVaultOn)().catch(() => false));
  let client: HostClient | null = null;
  let connecting: Promise<HostClient> | null = null;

  const get_ = (): Promise<HostClient> => {
    if (client) return Promise.resolve(client);
    if (!connecting) {
      connecting = connect(d.socketPath)
        .then((c) => {
          client = c;
          c.onClose(() => {
            if (client === c) client = null;
          });
          return c;
        })
        .finally(() => {
          connecting = null;
        });
    }
    return connecting;
  };

  const message = (err: unknown): string => (err instanceof HostError ? err.message : "The Azaris service on this Mac isn't running yet.");

  async function view(): Promise<HostingView> {
    const s = support();
    if (!s.ok) return { supported: false, reason: s.reason, daemon: "not-registered", reachable: false };
    let daemon: DaemonStatus;
    try {
      daemon = daemonStatus(d.app);
    } catch {
      daemon = "not-found";
    }
    const base: HostingView = { supported: true, daemon, reachable: false, fileVault: await fv() };
    try {
      const c = await get_();
      const [hello, st] = await Promise.all([c.hello(), c.status() as Promise<StatusResult>]);
      return {
        ...base,
        reachable: true,
        role: hello.role,
        build: st.build,
        setup: st.setup,
        vm: st.vm,
        vmLog: st.vm_log,
        prepare: st.prepare,
        tunnel: st.tunnel,
        agents: (st.agents ?? []).map((a) => ({ id: a.id, name: a.name, health: a.health })),
      };
    } catch (err) {
      return { ...base, message: message(err) };
    }
  }

  async function consoleCall<T>(verb: string, args?: object): Promise<T> {
    const c = await get_();
    return c.call<T>(verb, args);
  }

  return {
    get: view,
    async install() {
      const s = support();
      if (!s.ok) return view();
      const status = registerDaemon(d.app);
      if (status === "requires-approval") await d.openURL(LOGIN_ITEMS_URL);
      return view();
    },
    async openLoginItems() {
      await d.openURL(LOGIN_ITEMS_URL);
    },
    async identity() {
      const [id, info] = await Promise.all([consoleCall<{ public_key: string }>("host.identity"), d.deviceInfo()]);
      return { publicKey: id.public_key, name: info.name, model: info.model, os: info.os };
    },
    async pairedTo() {
      const { tunnel } = await (await get_()).status();
      return tunnel?.host_id && tunnel.state !== "revoked" && tunnel.state !== "unpaired" ? tunnel.host_id : null;
    },
    async pair(hostId, tunnelUrl, replace = false) {
      if (!UUID_RE.test(hostId) || typeof tunnelUrl !== "string" || !tunnelUrl.startsWith("wss://")) {
        throw new Error("Bad pairing from the server.");
      }
      await consoleCall("host.pair", { host_id: hostId, tunnel_url: tunnelUrl, ...(replace ? { replace } : {}) });
      return view();
    },
    async prepare(image) {
      if (typeof image !== "string" || !IMAGE_RE.test(image)) throw new Error("Bad runtime image.");
      await consoleCall("host.prepare", { image });
      return view();
    },
    async restartIfStale(appVersion) {
      if (!support().ok) return false;
      try {
        if (daemonStatus(d.app) !== "enabled") return false;
        const c = await get_();
        const st = (await c.status()) as StatusResult;
        if (!st.build || st.build === "dev" || st.build === appVersion) return false;
        await c.call("daemon.restart");
        return true;
      } catch {
        return false;
      }
    },
    close() {
      client?.close();
      client = null;
    },
  };
}
