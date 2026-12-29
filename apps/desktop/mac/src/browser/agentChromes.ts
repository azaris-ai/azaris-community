// One Agent Chrome per agent on this Mac. Agents that shared the one
// Agent Chrome took each other's tabs, and one agent's logins were every
// agent's.
//
// The platform names each agent's Chrome with a key: a secret only that agent's cdp_url, its live view and its
// local_browser_* calls carry. Each key gets a Chrome profile of its own at
// <userData>/agent-browsers/<hash of the key>/, seeded once from the shared
// Agent Chrome (the logins the owner already made for agents), or from the
// owner's own Chrome when there's none. A Chrome nobody has used for a while
// quits; its logins stay on disk, and the next call opens it again in a few
// seconds.

import { createHash } from "node:crypto";
import { existsSync, promises as fsp, readdirSync } from "node:fs";
import path from "node:path";
import type { ContentBlock } from "../access/protocol";
import type { Encryptor } from "../access/store";
import type { BrowserBackend } from "./executors";
import { AGENT_CHROME_DIR, AGENT_CHROME_STATUS_FILE, chromeUserDataDir, isChromeRunning, ProfileFallback, type ProfileFallbackOptions } from "./profileCopy";

export const AGENT_BROWSERS_DIR = "agent-browsers";
/** The platform's keys (32 URL-safe base64 characters), with room to spare. */
const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
/** An agent's Chrome quits after this long with no agent or viewer on it. */
export const IDLE_QUIT_MS = 10 * 60_000;

export function validChromeKey(v: unknown): v is string {
  return typeof v === "string" && KEY_RE.test(v);
}

export interface AgentChromesOptions {
  userDataDir: string;
  home: string;
  log(msg: string): void;
  idleMs?: number;
  now?: () => number;
  /** Keeps each Chrome's session cookies across its quits (sessionCookies.ts). */
  crypto?: Encryptor;
  /** Builds each agent's Chrome (tests: a headless one, or a fake). */
  make?: (opts: ProfileFallbackOptions) => Pick<ProfileFallback, "endpoint" | "call" | "stop" | "reimport">;
}

interface Slot {
  chrome: Pick<ProfileFallback, "endpoint" | "call" | "stop" | "reimport">;
  holds: number;
  last: number;
  open: boolean;
}

export class AgentChromes {
  private slots = new Map<string, Slot>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: AgentChromesOptions) {}

  /** The agent's Chrome profile folder: named by a hash, never the key. */
  dirFor(key: string): string {
    return path.join(this.opts.userDataDir, AGENT_BROWSERS_DIR, createHash("sha256").update(key).digest("hex").slice(0, 24));
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  private slot(key: string): Slot {
    if (!validChromeKey(key)) throw new Error("not an agent's Chrome key");
    let s = this.slots.get(key);
    if (!s) {
      const shared = path.join(this.opts.userDataDir, AGENT_CHROME_DIR);
      const o: ProfileFallbackOptions = {
        userDataDir: this.dirFor(key),
        home: this.opts.home,
        log: (msg) => this.opts.log(`agent Chrome ${this.dirFor(key).slice(-6)}: ${msg}`),
        // The logins the owner made in the shared Agent Chrome come along;
        // without one, the owner's own Chrome's.
        seedFrom: () => (existsSync(path.join(shared, "Default")) ? shared : chromeUserDataDir(this.opts.home)),
        crypto: this.opts.crypto,
      };
      s = { chrome: (this.opts.make ?? ((x) => new ProfileFallback(x)))(o), holds: 0, last: this.now(), open: false };
      this.slots.set(key, s);
      this.timer ??= setInterval(() => this.sweep(), 60_000);
      this.timer.unref?.();
    }
    return s;
  }

  /** The agent's Chrome's browser-level DevTools URL, opening it if needed. */
  async endpoint(key: string): Promise<string> {
    const s = this.slot(key);
    s.last = this.now();
    s.open = true;
    return s.chrome.endpoint();
  }

  /** Keeps the agent's Chrome open while an agent or a viewer is on it. */
  hold(key: string): () => void {
    const s = this.slot(key);
    s.holds++;
    s.last = this.now();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      s.holds--;
      s.last = this.now();
    };
  }

  touch(key: string): void {
    const s = this.slots.get(key);
    if (s) s.last = this.now();
  }

  /** local_browser_* on the agent's own Chrome. */
  backend(key: string): BrowserBackend {
    return {
      kind: "fallback",
      call: async (tool: string, args: Record<string, unknown>): Promise<ContentBlock[]> => {
        const s = this.slot(key);
        const release = this.hold(key);
        s.open = true;
        try {
          return await s.chrome.call(tool, args);
        } finally {
          release();
        }
      },
    };
  }

  /** Quits the Chromes no agent or viewer has used for a while. */
  sweep(): void {
    const idle = this.opts.idleMs ?? IDLE_QUIT_MS;
    for (const [key, s] of this.slots) {
      if (!s.open || s.holds > 0 || this.now() - s.last < idle) continue;
      s.open = false;
      this.opts.log(`agent Chrome ${this.dirFor(key).slice(-6)} quits: idle`);
      void s.chrome.stop({ quitAgentChrome: true }).catch((err: Error) => this.opts.log(`couldn't quit an idle agent Chrome: ${err.message}`));
    }
  }

  /**
   * "Re-import my logins" for every agent's Chrome: each one quits and gets
   * a fresh copy of the owner's Chrome profile, the same as the shared
   * Agent Chrome. Resolves null, or the first refusal (Chrome still open).
   */
  async reimportAll(): Promise<string | null> {
    const base = path.join(this.opts.userDataDir, AGENT_BROWSERS_DIR);
    let dirs: string[];
    try {
      dirs = readdirSync(base);
    } catch {
      return null;
    }
    const known = new Map([...this.slots.entries()].map(([key, s]) => [path.basename(this.dirFor(key)), s]));
    for (const d of dirs) {
      const s = known.get(d);
      if (s) {
        const refused = await s.chrome.reimport();
        if (refused) return refused;
        s.open = false;
        continue;
      }
      // An agent this session hasn't opened yet: its profile seeds again
      // when it next opens, from the freshly imported shared Agent Chrome.
      const dir = path.join(base, d);
      if (isChromeRunning(path.join(dir, AGENT_CHROME_DIR))) continue;
      await fsp.writeFile(path.join(dir, AGENT_CHROME_STATUS_FILE), JSON.stringify({ seeded: false, reason: "copy_failed" }) + "\n", { mode: 0o600 }).catch(() => {});
    }
    return null;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([...this.slots.values()].map((s) => s.chrome.stop()));
  }
}
