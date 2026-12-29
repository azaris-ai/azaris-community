// Client for azarisd's local IPC (hosting mode). Newline-delimited JSON over a
// Unix socket; the daemon identifies this process by its audit token, code
// signature and Electron fuses, so nothing here carries a credential.

import net from "node:net";

/** Where azarisd listens on a hosting Mac. */
export const HOST_SOCKET = "/Library/Application Support/Azaris Host/run/azarisd.sock";
/** The daemon's own limit (a boot bundle is the largest frame). */
export const MAX_FRAME = 8 << 20;
export const DEFAULT_TIMEOUT_MS = 15_000;

export type HostErrorCode = "forbidden" | "unknown_verb" | "invalid" | "busy" | "unavailable" | "internal" | "timeout";

export class HostError extends Error {
  constructor(
    readonly code: HostErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HostError";
  }
}

const CODES: ReadonlySet<string> = new Set(["forbidden", "unknown_verb", "invalid", "busy", "unavailable", "internal"]);

export interface HelloResult {
  protocol: number;
  build: string;
  role: "status" | "console";
}

/** azarisd's status verb. */
export interface HostAgentStatus {
  id: string;
  name: string;
  slot: number;
  rev: string;
  health: "healthy" | "starting";
}

export interface HostPrepare {
  state: "idle" | "running" | "done" | "error";
  step?: "vm" | "guest" | "image";
  image?: string;
  error?: string;
}

export interface StatusResult {
  build: string;
  mode: string;
  /** The root supervisor's last setup attempt (setup.json). */
  setup: { step: string; error?: string; at?: string };
  vm: "running" | "stopped" | "being created" | "unknown" | string;
  vm_log?: string;
  /** The tunnel to Azaris: unpaired | connecting | connected | offline | revoked. */
  tunnel?: { state: string; error?: string; host_id?: string; tunnel_url?: string };
  prepare: HostPrepare;
  agents: HostAgentStatus[];
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
  /** Streaming calls: each event frame, and the idle timer it resets. */
  onEvent?: (event: unknown) => void;
  rearm?: () => void;
}

export class HostClient {
  private seq = 0;
  private pending = new Map<string, Pending>();
  private buf: Buffer = Buffer.alloc(0);
  private failure: HostError | null = null;
  private closeListeners: ((err: HostError) => void)[] = [];

  private constructor(private readonly sock: net.Socket) {
    sock.on("data", (chunk: Buffer) => this.onData(chunk));
    sock.on("error", () => {});
    sock.on("close", () => this.fail(this.failure ?? new HostError("unavailable", "The connection to the Azaris daemon closed.")));
  }

  /** Connects; rejects with HostError("unavailable") if azarisd isn't running. */
  static connect(socketPath = HOST_SOCKET, connect: (p: string) => net.Socket = net.connect): Promise<HostClient> {
    return new Promise((resolve, reject) => {
      const sock = connect(socketPath);
      const onError = (err: Error) => {
        sock.destroy();
        reject(new HostError("unavailable", `Azaris daemon isn't running (${err.message}).`));
      };
      sock.once("error", onError);
      sock.once("connect", () => {
        sock.off("error", onError);
        resolve(new HostClient(sock));
      });
    });
  }

  onClose(cb: (err: HostError) => void): void {
    this.closeListeners.push(cb);
  }

  close(): void {
    this.sock.destroy();
  }

  hello(): Promise<HelloResult> {
    return this.call<HelloResult>("hello");
  }

  status(): Promise<StatusResult> {
    return this.call<StatusResult>("status");
  }

  call<T>(verb: string, args?: object, o: { timeoutMs?: number } = {}): Promise<T> {
    return this.send<T>(verb, args, o.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  }

  /**
   * A streaming verb: onEvent gets each event frame in order, then the
   * promise settles with the result. The timeout is an idle timeout, reset by
   * every event (a long agent run streams for minutes).
   */
  callStream<T>(verb: string, args: object | undefined, onEvent: (event: unknown) => void, o: { idleTimeoutMs?: number } = {}): Promise<T> {
    return this.send<T>(verb, args, o.idleTimeoutMs ?? 5 * 60_000, onEvent);
  }

  private send<T>(verb: string, args: object | undefined, timeoutMs: number, onEvent?: (event: unknown) => void): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    const id = String(++this.seq);
    const frame = Buffer.from(JSON.stringify(args === undefined ? { id, verb } : { id, verb, args }) + "\n", "utf8");
    if (frame.length > MAX_FRAME) return Promise.reject(new HostError("invalid", "That request is too large for the Azaris daemon."));
    return new Promise<T>((resolve, reject) => {
      const expire = () => {
        this.pending.delete(id);
        reject(new HostError("timeout", `The Azaris daemon didn't answer ${verb} within ${Math.round(timeoutMs / 1000)} s.`));
      };
      const p: Pending = { resolve: resolve as (v: unknown) => void, reject, timer: setTimeout(expire, timeoutMs) };
      if (onEvent) {
        p.onEvent = onEvent;
        p.rearm = () => {
          clearTimeout(p.timer);
          p.timer = setTimeout(expire, timeoutMs);
        };
      }
      this.pending.set(id, p);
      this.sock.write(frame);
    });
  }

  private onData(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    for (;;) {
      const nl = this.buf.indexOf(0x0a);
      if (nl < 0) {
        if (this.buf.length > MAX_FRAME) this.abort(new HostError("internal", "The Azaris daemon sent an oversized frame."));
        return;
      }
      const line = this.buf.subarray(0, nl).toString("utf8").trim();
      this.buf = this.buf.subarray(nl + 1);
      if (line) this.onFrame(line);
    }
  }

  private onFrame(line: string): void {
    let msg: { id?: unknown; ok?: unknown; result?: unknown; event?: unknown; error?: { code?: unknown; message?: unknown } };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const err = (): HostError => {
      const code = typeof msg.error?.code === "string" && CODES.has(msg.error.code) ? (msg.error.code as HostErrorCode) : "internal";
      const message = typeof msg.error?.message === "string" && msg.error.message ? msg.error.message : "The Azaris daemon refused that.";
      return new HostError(code, message);
    };
    if (msg.id === "" || msg.id === undefined) {
      // Connection-level refusal (this app failed verification).
      this.abort(err());
      return;
    }
    const p = typeof msg.id === "string" ? this.pending.get(msg.id) : undefined;
    if (!p) return;
    if ("event" in msg) {
      p.rearm?.();
      try {
        p.onEvent?.(msg.event);
      } catch {
        /* a listener's bug never breaks the stream */
      }
      return;
    }
    this.pending.delete(msg.id as string);
    clearTimeout(p.timer);
    if (msg.ok === true) p.resolve(msg.result);
    else p.reject(err());
  }

  private abort(e: HostError): void {
    this.failure = e;
    this.sock.destroy();
    this.fail(e);
  }

  private fail(e: HostError): void {
    if (!this.failure) this.failure = e;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(this.failure);
    }
    const had = this.pending.size > 0 || this.closeListeners.length > 0;
    this.pending.clear();
    if (had) {
      const listeners = this.closeListeners.splice(0);
      for (const cb of listeners) cb(this.failure);
    }
  }
}
