// The web Terminal tab of an agent that runs on this Mac opens the owner's
// own shell here, as them, instead of the agent's sandbox. Served on
// loopback to our platform only, through this Mac's tunnel (azarisd's
// mac-shell target), the way the live view is: its marker header, no Origin,
// a loopback Host, and this launch's key. Agents in the VM can reach this
// port (Lima's host address) and forge headers; the key they can't: it lives
// in this process and in azarisd, which adds it to the platform's requests
// (shellKey.ts hands it over). Only while the owner has Terminal on
// (Settings → Your computer); each session is the owner's login shell on a
// new terminal (azaris-helper pty), and it ends with the tab.
//
// Same frames as a cloud agent's terminal:
// text both ways, and {"__azaris__":…,"type":"resize","rows":…,"cols":…}
// from the page.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import os from "node:os";
import { StringDecoder } from "node:string_decoder";
import type { Writable } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";

/** Fixed: azarisd is set up to reach it. */
export const MAC_SHELL_PORT = 39224;
/** The platform proxy's marker. */
export const MAC_SHELL_HEADER = "x-azaris-mac-shell";
/** The key azarisd adds to the platform's requests. */
export const MAC_SHELL_KEY_HEADER = "x-azaris-mac-shell-key";
const MAX_SESSIONS = 4;

/** A key for this launch: in memory only. */
export function newShellKey(): string {
  return randomBytes(32).toString("base64url");
}

export function fromShellProxy(headers: http.IncomingHttpHeaders, key: string): boolean {
  return (
    headers[MAC_SHELL_HEADER] === "1" &&
    headers.origin === undefined &&
    /^(127\.0\.0\.1|localhost):\d+$/.test(headers.host ?? "") &&
    sameKey(headers[MAC_SHELL_KEY_HEADER], key)
  );
}

export function sameKey(got: string | string[] | undefined, key: string): boolean {
  if (typeof got !== "string" || !key) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface MacShellOptions {
  helperPath: string;
  /** The Terminal switch, while the owner hasn't paused. */
  enabled(): boolean;
  log(msg: string): void;
  /** Told when a session opens, so the owner knows. */
  opened?(): void;
  /** Default: a new one (newShellKey). */
  key?: string;
  shell?: string;
  home?: string;
  port?: number;
  /** Tests swap the helper for a plain process. */
  spawnPty?(cols: number, rows: number): ChildProcess;
}

export interface MacShell {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Ends every open Terminal tab, with whatever runs in it: the owner paused or turned Terminal off. */
  closeSessions(): void;
  port(): number;
  /** What azarisd must add to every request (shell.key). */
  key(): string;
  /** Open Terminal tab sessions. */
  sessions(): number;
}

/** A resize frame's size, or null when the text is keystrokes. */
export function resizeOf(text: string): { rows: number; cols: number } | null {
  if (!text.startsWith('{"__azaris__"')) return null;
  try {
    const c = JSON.parse(text) as { type?: string; rows?: unknown; cols?: unknown };
    if (c.type !== "resize") return null;
    const rows = Number(c.rows);
    const cols = Number(c.cols);
    return Number.isInteger(rows) && Number.isInteger(cols) && rows > 0 && cols > 0 && rows < 1000 && cols < 1000 ? { rows, cols } : null;
  } catch {
    return null;
  }
}

export function createMacShell(o: MacShellOptions): MacShell {
  const key = o.key ?? newShellKey();
  const sessions = new Set<{ ws: WebSocket; child: ChildProcess }>();
  const spawnPty =
    o.spawnPty ??
    ((cols: number, rows: number) =>
      spawn(o.helperPath, ["pty", JSON.stringify({ shell: o.shell ?? (process.env.SHELL || "/bin/zsh"), cwd: o.home ?? os.homedir(), rows, cols })], {
        stdio: ["pipe", "pipe", "ignore", "pipe"],
      }));

  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  server.on("upgrade", (req, socket, head) => {
    if (!fromShellProxy(req.headers, key)) {
      socket.destroy();
      return;
    }
    if (!o.enabled()) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nTerminal is off on this Mac: turn it on in Azaris, Settings → Your computer.");
      return;
    }
    if (sessions.size >= MAX_SESSIONS) {
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => attach(ws));
  });

  function attach(ws: WebSocket): void {
    const child = spawnPty(80, 24);
    const s = { ws, child };
    sessions.add(s);
    o.log("terminal: a session opened from the web");
    o.opened?.();
    const decoder = new StringDecoder("utf8");
    child.stdout?.on("data", (b: Buffer) => {
      const text = decoder.write(b);
      if (text && ws.readyState === ws.OPEN) ws.send(text);
    });
    const control = child.stdio[3] as Writable | null;
    // Keys still arriving as a session ends have no shell to go to.
    child.stdin?.on("error", () => undefined);
    control?.on("error", () => undefined);
    ws.on("message", (data, isBinary) => {
      if (!sessions.has(s)) return;
      const text = isBinary ? null : String(data);
      const size = text === null ? null : resizeOf(text);
      if (size) {
        control?.write(`${size.rows} ${size.cols}\n`);
        return;
      }
      child.stdin?.write(isBinary ? (data as Buffer) : text!);
    });
    const end = () => {
      sessions.delete(s);
      child.stdin?.end();
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 3_000).unref();
    };
    ws.on("close", end);
    ws.on("error", end);
    child.on("exit", () => {
      sessions.delete(s);
      if (ws.readyState === ws.OPEN) ws.close(1000, "the shell exited");
    });
    child.on("error", (err) => {
      o.log(`terminal: couldn't start the shell: ${err.message}`);
      if (ws.readyState === ws.OPEN) ws.close(1011, "couldn't start the shell");
    });
  }

  return {
    start: () =>
      new Promise<void>((resolve) => {
        server.once("error", (err) => {
          o.log(`couldn't open the Terminal tab's shell on 127.0.0.1:${o.port ?? MAC_SHELL_PORT}: ${err.message}`);
          resolve();
        });
        server.listen(o.port ?? MAC_SHELL_PORT, "127.0.0.1", () => resolve());
      }),
    async stop() {
      for (const s of sessions) s.ws.close(1001, "Azaris is closing");
      await new Promise((r) => server.close(r));
    },
    closeSessions() {
      for (const s of [...sessions]) {
        sessions.delete(s);
        s.ws.close(1008, "The owner turned Terminal off or paused this Mac.");
        // The helper holds the terminal: with it gone, macOS hangs up what runs there.
        s.child.kill("SIGHUP");
      }
    },
    sessions: () => sessions.size,
    port: () => {
      const a = server.address();
      return a && typeof a === "object" ? a.port : 0;
    },
    key: () => key,
  };
}
