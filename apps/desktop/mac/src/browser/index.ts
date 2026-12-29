// BrowserService (toolContext.ts): the local_browser_* executors, backed
// by the Azaris Chrome extension when it's connected, else by Agent Chrome
// (the default: a persistent Chrome the app launches) when that setting is on
// and Chrome is installed.

import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { BROWSER_TOOLS, NOT_CONNECTED_MESSAGE, protectOrigins } from "../shared/browser";
import { ToolError } from "../access/protocol";
import type { BrowserService, BrowserServiceOptions } from "../access/toolContext";
import { AgentChromes } from "./agentChromes";
import { createBrowserExecutors, type BrowserBackend } from "./executors";
import { installNativeHost, NativeHostServer } from "./nativeHost";
import { ProfileFallback } from "./profileCopy";

export { BROWSER_TOOLS } from "../shared/browser";

/** Unix socket paths are capped at 104 bytes on macOS. */
const SUN_PATH_MAX = 103;

export function chromeSocketPath(userDataDir: string): string {
  const p = path.join(userDataDir, "chrome.sock");
  if (Buffer.byteLength(p) <= SUN_PATH_MAX) return p;
  // Very long userData paths (unusual): a tmp path instead, one per data
  // folder so two copies of the app never share it.
  return path.join(os.tmpdir(), `azaris-${createHash("sha256").update(userDataDir).digest("hex").slice(0, 12)}-chrome.sock`);
}

interface SharedServer {
  server: NativeHostServer;
  users: number;
  installed: Promise<unknown> | null;
}

/**
 * Chrome's extension connects to one socket, so the agents of Cloud and those
 * of the workspace on this computer use the same one. It closes with the last.
 */
const servers = new Map<string, SharedServer>();

function shareServer(socketPath: string, log: (msg: string) => void): SharedServer {
  let s = servers.get(socketPath);
  if (!s) {
    s = { server: new NativeHostServer({ socketPath, log }), users: 0, installed: null };
    servers.set(socketPath, s);
  }
  s.users++;
  return s;
}

export interface BrowserServiceInternals {
  /** Overrides for tests. */
  home?: string;
  fallback?: ProfileFallback;
  agents?: AgentChromes;
  server?: NativeHostServer;
}

export function createBrowserService(opts: BrowserServiceOptions, internals: BrowserServiceInternals = {}): BrowserService {
  const home = internals.home ?? os.homedir();
  protectOrigins(opts.azarisOrigins ?? []);
  const chromeDir = opts.extensionDir ?? opts.userDataDir;
  const socketPath = chromeSocketPath(chromeDir);
  const shared: SharedServer = internals.server ? { server: internals.server, users: 1, installed: null } : shareServer(socketPath, opts.log);
  const server = shared.server;
  const fallback = internals.fallback ?? new ProfileFallback({ userDataDir: opts.userDataDir, home, log: opts.log, crypto: opts.crypto });
  // Each hosted agent's own Agent Chrome, for its local_browser_* calls and
  // (handed to the CDP relay) its own browser tool.
  const agents = internals.agents ?? new AgentChromes({ userDataDir: opts.userDataDir, home, log: opts.log, crypto: opts.crypto });
  let fallbackEnabled = false;
  void fallback.removeLegacyProfile().catch((err: Error) => opts.log(`couldn't remove the legacy chrome-profile copy: ${err.message}`));
  const listeners: (() => void)[] = [];
  let last = "false/false";

  const available = () => server.connected() || (fallbackEnabled && fallback.chromeBinary() !== null);
  // Fires when available() or the extension's connection changes (the
  // settings window shows which backend agents use).
  const changed = () => {
    const now = `${available()}/${server.connected()}`;
    if (now === last) return;
    last = now;
    for (const cb of listeners) {
      try {
        cb();
      } catch (err) {
        opts.log(`browser onChange listener threw: ${(err as Error).message}`);
      }
    }
  };
  const unhear = server.onChange(changed);
  let stopped = false;
  // The second side finds it open.
  if (shared.users === 1) server.start().catch((err: Error) => opts.log(`couldn't open the Chrome extension socket at ${socketPath}: ${err.message}`));

  const extension: BrowserBackend = {
    kind: "extension",
    call: (tool, args, o) => server.request(tool, args, o),
  };

  const pick = (chromeKey?: string): BrowserBackend => {
    if (server.connected()) return extension;
    if (fallbackEnabled && fallback.chromeBinary() !== null) return chromeKey ? agents.backend(chromeKey) : fallback;
    throw new ToolError("unsupported", NOT_CONNECTED_MESSAGE);
  };

  return {
    executors: createBrowserExecutors(pick),
    available,
    onChange(cb) {
      listeners.push(cb);
    },
    async installNativeHost() {
      shared.installed ??= installNativeHost({
        home,
        userDataDir: chromeDir,
        socketPath,
        hostName: opts.hostName,
        extensionId: opts.extensionId,
      }).then(
        (r) => opts.log(`Chrome native host installed for ${r.manifests.length} browser(s)`),
        (err: unknown) => {
          shared.installed = null;
          throw err;
        },
      );
      await shared.installed;
    },
    chromeInstalled: () => fallback.chromeBinary() !== null,
    extensionConnected: () => server.connected(),
    hosting: { rawCdp: server, agentChromes: agents },
    agentChromeStatus: () => fallback.status(),
    async reimportChromeLogins() {
      if (fallback.chromeBinary() === null) return "Google Chrome isn't installed in /Applications.";
      try {
        // The shared Agent Chrome first: agents' own Chromes that open
        // later seed from it.
        return (await fallback.reimport()) ?? (await agents.reimportAll());
      } catch (err) {
        opts.log(`re-import failed: ${(err as Error).message}`);
        return `Couldn't import your logins: ${(err as Error).message}`;
      }
    },
    setFallbackEnabled(on) {
      if (fallbackEnabled === on) return;
      fallbackEnabled = on;
      if (!on) void fallback.stop().catch(() => {});
      changed();
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      unhear();
      const last = --shared.users === 0;
      if (last && servers.get(socketPath) === shared) servers.delete(socketPath);
      await Promise.allSettled([last && server.stop(), fallback.stop(), agents.stop()]);
    },
  };
}

/** Tool names for hello.capabilities while available() is true. */
export const BROWSER_CAPABILITIES: readonly string[] = BROWSER_TOOLS;
