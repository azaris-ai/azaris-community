// The app side of the Chrome extension bridge:
//   • NativeHostServer — Unix socket at <userData>/chrome.sock (0600). The
//     native host (spawned by Chrome) connects and relays the extension's
//     frames. One active extension at a time; the newest connection wins.
//   • installNativeHost — writes the launcher script and the host manifest
//     into every present Chromium-family NativeMessagingHosts dir.
//
// The native host is macOS's own `/usr/bin/nc -U`: it copies bytes between
// Chrome's stdio and this socket and exits when either side closes. The app
// itself can't be the host: running it as plain Node needs the RunAsNode fuse
// on, and that lends the app's signature (and its macOS permissions) to any
// local process. So everything is checked here: oversized frames from Chrome drop the connection (the decoder),
// and nothing over Chrome's 1 MiB limit is ever written to it (send()).

import { promises as fsp, existsSync, unlinkSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { encodeFrame, FrameDecoder, MAX_FRAME, MAX_TO_CHROME } from "../native-host/framing";
import { ToolError, type ContentBlock, type ErrorCode } from "../access/protocol";

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

const CODES: ReadonlySet<string> = new Set(["denied", "invalid", "not_found", "forbidden_path", "timeout", "internal", "unsupported"]);

export interface ExtensionInfo {
  extension_version: string;
  chrome_version: string;
}

interface Pending {
  resolve(c: ContentBlock[]): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
  cleanup(): void;
}

interface Conn {
  sock: net.Socket;
  decoder: FrameDecoder;
  hello: ExtensionInfo | null;
  pending: Map<string, Pending>;
  raw: Map<string, RawPending>;
}

interface RawPending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
}

/** Unasked raw-CDP frames from the extension (rawCdp.ts there). */
export type RawEvent =
  | { type: "raw_event"; tabId: number; sessionId?: string; method: string; params: unknown }
  | { type: "raw_detached"; tabId: number; reason: string }
  | { type: "raw_tabs" }
  | { type: "raw_gone" };

export interface NativeHostServerOptions {
  socketPath: string;
  log(msg: string): void;
  requestTimeoutMs?: number;
}

export class NativeHostServer {
  private server: net.Server | null = null;
  private active: Conn | null = null;
  private seq = 0;
  private listeners: (() => void)[] = [];
  private rawListeners = new Set<(e: RawEvent) => void>();

  constructor(private readonly opts: NativeHostServerOptions) {}

  /** Raw-CDP frames from the extension; raw_gone when it disconnects. */
  onRaw(cb: (e: RawEvent) => void): () => void {
    this.rawListeners.add(cb);
    return () => this.rawListeners.delete(cb);
  }

  private emitRaw(e: RawEvent): void {
    for (const cb of [...this.rawListeners]) {
      try {
        cb(e);
      } catch (err) {
        this.opts.log(`raw CDP listener threw: ${(err as Error).message}`);
      }
    }
  }

  /** One raw-CDP operation on the extension (rawCdp.ts there). Rejects with its message. */
  rawRequest(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    const conn = this.active;
    if (!conn || !conn.hello) return Promise.reject(new Error("Chrome isn't connected."));
    const id = `x${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.raw.delete(id);
        reject(new Error(`Chrome didn't answer ${op} within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      conn.raw.set(id, { resolve, reject, timer });
      try {
        this.send(conn, { ...args, id, type: "raw", op });
      } catch (err) {
        conn.raw.delete(id);
        clearTimeout(timer);
        reject(err as Error);
      }
    });
  }

  async start(): Promise<void> {
    if (this.server) return;
    const p = this.opts.socketPath;
    await fsp.mkdir(path.dirname(p), { recursive: true });
    // A stale socket from a crashed run blocks listen(); nobody else owns this path.
    try {
      await fsp.unlink(p);
    } catch {
      /* not there */
    }
    const server = net.createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(p, () => {
        server.off("error", reject);
        resolve();
      });
    });
    await fsp.chmod(p, 0o600);
    server.on("error", (err) => this.opts.log(`chrome socket error: ${err.message}`));
    this.server = server;
  }

  async stop(): Promise<void> {
    const c = this.active;
    this.active = null;
    if (c) this.drop(c, "Azaris is shutting down.");
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
    try {
      unlinkSync(this.opts.socketPath);
    } catch {
      /* gone */
    }
    if (c?.hello) this.emit();
  }

  /** True once the extension has said hello on the current connection. */
  connected(): boolean {
    return this.active?.hello != null;
  }

  info(): ExtensionInfo | null {
    return this.active?.hello ?? null;
  }

  onChange(cb: () => void): () => void {
    this.listeners.push(cb);
    return () => void (this.listeners = this.listeners.filter((l) => l !== cb));
  }

  private emit(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch (err) {
        this.opts.log(`browser onChange listener threw: ${(err as Error).message}`);
      }
    }
  }

  private accept(sock: net.Socket): void {
    const prev = this.active;
    const conn: Conn = { sock, decoder: new FrameDecoder(MAX_FRAME), hello: null, pending: new Map(), raw: new Map() };
    this.active = conn;
    if (prev) {
      // Newest wins. Tell the old extension so it backs off instead of fighting.
      this.opts.log("a newer Chrome extension connection replaced the old one");
      this.drop(prev, "Chrome reconnected; try again.", { type: "superseded" });
      if (prev.hello) this.emit();
    }
    sock.on("data", (chunk: Buffer) => {
      let frames: Buffer[];
      try {
        frames = conn.decoder.push(chunk);
      } catch (err) {
        this.opts.log(`bad frame from Chrome: ${(err as Error).message}`);
        sock.destroy();
        return;
      }
      for (const f of frames) this.onFrame(conn, f);
    });
    sock.on("error", () => {});
    sock.on("close", () => {
      if (this.active !== conn) return;
      this.active = null;
      const had = conn.hello != null;
      this.drop(conn, "Chrome disconnected while handling the request.");
      if (had) {
        this.opts.log("Chrome extension disconnected");
        this.emit();
      }
    });
  }

  /** Fails the connection's in-flight calls and closes it (after flushing `farewell`, if any). */
  private drop(conn: Conn, why: string, farewell?: object): void {
    for (const [, p] of conn.pending) {
      p.cleanup();
      p.reject(new ToolError("unsupported", why));
    }
    conn.pending.clear();
    for (const [, p] of conn.raw) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    if (conn.raw.size > 0 || conn.hello) this.emitRaw({ type: "raw_gone" });
    conn.raw.clear();
    if (farewell && !conn.sock.destroyed) {
      conn.sock.end(encodeFrame(farewell));
      setTimeout(() => conn.sock.destroy(), 1000).unref();
    } else {
      conn.sock.destroy();
    }
  }

  private onFrame(conn: Conn, body: Buffer): void {
    let msg: Record<string, unknown>;
    try {
      const v = JSON.parse(body.toString("utf8"));
      if (typeof v !== "object" || v === null || Array.isArray(v)) return;
      msg = v as Record<string, unknown>;
    } catch {
      this.opts.log("unparseable frame from Chrome");
      return;
    }
    switch (msg.type) {
      case "hello": {
        const first = conn.hello == null;
        conn.hello = {
          extension_version: typeof msg.extension_version === "string" ? msg.extension_version : "",
          chrome_version: typeof msg.chrome_version === "string" ? msg.chrome_version : "",
        };
        this.opts.log(`Chrome extension connected (v${conn.hello.extension_version}, Chrome ${conn.hello.chrome_version})`);
        this.send(conn, { type: "ping" });
        if (first && this.active === conn) this.emit();
        return;
      }
      case "ping":
        return;
      case "cdp_result": {
        const id = typeof msg.id === "string" ? msg.id : "";
        const p = conn.pending.get(id);
        if (!p) return;
        conn.pending.delete(id);
        p.cleanup();
        if (msg.ok === true) {
          p.resolve(Array.isArray(msg.content) ? (msg.content as ContentBlock[]) : []);
        } else {
          const e = (msg.error ?? {}) as { code?: unknown; message?: unknown };
          const code = typeof e.code === "string" && CODES.has(e.code) ? (e.code as ErrorCode) : "internal";
          p.reject(new ToolError(code, typeof e.message === "string" && e.message ? e.message : "Chrome couldn't do that."));
        }
        return;
      }
      case "raw_result": {
        const id = typeof msg.id === "string" ? msg.id : "";
        const p = conn.raw.get(id);
        if (!p) return;
        conn.raw.delete(id);
        clearTimeout(p.timer);
        if (msg.ok === true) p.resolve(msg.result ?? {});
        else p.reject(new Error(String((msg.error as { message?: unknown } | undefined)?.message ?? "Chrome couldn't do that.")));
        return;
      }
      case "raw_event":
        if (typeof msg.tabId === "number" && typeof msg.method === "string")
          this.emitRaw({
            type: "raw_event",
            tabId: msg.tabId,
            method: msg.method,
            params: msg.params ?? {},
            ...(typeof msg.sessionId === "string" ? { sessionId: msg.sessionId } : {}),
          });
        return;
      case "raw_detached":
        if (typeof msg.tabId === "number") this.emitRaw({ type: "raw_detached", tabId: msg.tabId, reason: String(msg.reason ?? "") });
        return;
      case "raw_tabs":
        this.emitRaw({ type: "raw_tabs" });
        return;
      default:
        return;
    }
  }

  /** Chrome kills the host for a message over 1 MiB, so refuse it here instead. */
  private send(conn: Conn, obj: object): void {
    const frame = encodeFrame(obj);
    if (frame.length - 4 > MAX_TO_CHROME) {
      throw new ToolError("invalid", `That request is too large for Chrome (${frame.length - 4} bytes; the limit is ${MAX_TO_CHROME}).`);
    }
    conn.sock.write(frame);
  }

  /** Sends one tool call to the extension. Rejects with ToolError. */
  request(tool: string, args: Record<string, unknown>, o: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<ContentBlock[]> {
    const conn = this.active;
    if (!conn || !conn.hello) return Promise.reject(new ToolError("unsupported", "Chrome isn't connected."));
    if (o.signal?.aborted) return Promise.reject(new ToolError("timeout", "The call was cancelled."));
    const id = `r${++this.seq}`;
    const timeoutMs = o.timeoutMs ?? this.opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    return new Promise<ContentBlock[]>((resolve, reject) => {
      const onAbort = () => {
        conn.pending.delete(id);
        clearTimeout(timer);
        reject(new ToolError("timeout", "The call was cancelled."));
      };
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        o.signal?.removeEventListener("abort", onAbort);
        reject(new ToolError("timeout", `Chrome didn't answer ${tool} within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      o.signal?.addEventListener("abort", onAbort, { once: true });
      conn.pending.set(id, {
        resolve,
        reject,
        timer,
        cleanup: () => {
          clearTimeout(timer);
          o.signal?.removeEventListener("abort", onAbort);
        },
      });
      try {
        this.send(conn, { id, type: "cdp_call", tool, args });
      } catch (err) {
        conn.pending.delete(id);
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", onAbort);
        reject(err instanceof ToolError ? err : new ToolError("unsupported", `Couldn't reach Chrome: ${(err as Error).message}`));
      }
    });
  }
}

// ── Host manifest + launcher ────────────────────────────────────────────────

/** Browser user-data dirs (under ~/Library/Application Support) that read NativeMessagingHosts. */
export const CHROMIUM_FAMILY_DIRS = [
  "Google/Chrome",
  "Google/Chrome Beta",
  "Google/Chrome Dev",
  "Google/Chrome Canary",
  "Chromium",
  "BraveSoftware/Brave-Browser",
  "BraveSoftware/Brave-Browser-Beta",
  "Microsoft Edge",
  "Microsoft Edge Beta",
  "Arc/User Data",
] as const;

export interface InstallOptions {
  home: string;
  userDataDir: string;
  socketPath: string;
  /** The name the extension asks Chrome for (identity.cjs nativeHost). */
  hostName: string;
  /** The one extension that may connect (identity.cjs extension.id). */
  extensionId: string;
}

/** POSIX sh single-quoting. */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The binary the launcher execs: a plain byte relay, present on every Mac. */
export const NC = "/usr/bin/nc";

/** Chrome passes the caller's origin (and a window id) as arguments; nc must not see them. */
export function launcherScript(o: { socketPath: string }): string {
  return [
    "#!/bin/sh",
    "# Azaris native messaging host launcher, written by Azaris; rewritten on every launch.",
    `exec ${NC} -U ${shQuote(o.socketPath)}`,
    "",
  ].join("\n");
}

export function hostManifest(launcherPath: string, o: Pick<InstallOptions, "hostName" | "extensionId">): object {
  if (!/^[a-p]{32}$/.test(o.extensionId)) throw new Error("Bad extension id");
  return {
    name: o.hostName,
    description: "Lets your Azaris agent use this Chrome",
    path: launcherPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${o.extensionId}/`],
  };
}

export interface InstallResult {
  launcher: string;
  manifests: string[];
}

async function writeIfChanged(file: string, content: string, mode: number): Promise<void> {
  const same = await fsp.readFile(file, "utf8").then(
    (cur) => cur === content,
    () => false,
  );
  if (!same) {
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, content, { mode });
    await fsp.rename(tmp, file);
  }
  await fsp.chmod(file, mode);
}

/** Idempotent: writes the launcher + a manifest into every installed Chromium-family browser. */
export async function installNativeHost(o: InstallOptions): Promise<InstallResult> {
  const launcherDir = path.join(o.userDataDir, "native-host");
  await fsp.mkdir(launcherDir, { recursive: true });
  const launcher = path.join(launcherDir, "azaris-native-host");
  await writeIfChanged(launcher, launcherScript(o), 0o755);

  const manifest = JSON.stringify(hostManifest(launcher, o), null, 2) + "\n";
  const manifests: string[] = [];
  const support = path.join(o.home, "Library", "Application Support");
  for (const rel of CHROMIUM_FAMILY_DIRS) {
    const base = path.join(support, rel);
    if (!existsSync(base)) continue;
    const dir = path.join(base, "NativeMessagingHosts");
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${o.hostName}.json`);
    await writeIfChanged(file, manifest, 0o644);
    manifests.push(file);
  }
  return { launcher, manifests };
}
