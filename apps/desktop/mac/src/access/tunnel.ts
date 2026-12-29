// Tunnel client: one outbound WebSocket to the device gateway, signed handshake,
// hello → call/result frames, full-jitter redial, never redial after revocation.

import type { KeyObject } from "node:crypto";
import type { IncomingMessage } from "node:http";
import WebSocket from "ws";
import { BACKOFF_BASE_MS, BACKOFF_CAP_MS, fullJitterDelay, SUPERSEDED_MIN_DELAY_MS } from "./backoff";
import { handshakeHeaders } from "./deviceIdentity";
import { errorResult, parseCallFrame, type CallFrame, type HelloFrame, type ResultFrame } from "./protocol";
import { parseApprovalAnswer, type RemoteAnswer } from "./remoteApprovals";

export const CLOSE_REVOKED = 4401;
export const CLOSE_SUPERSEDED = 4409;

export type TunnelState =
  | { status: "connecting"; attempt: number }
  | { status: "connected"; since: number }
  | { status: "offline"; reason: string; retryAt: number; clockSkewSec?: number }
  | { status: "revoked" }
  | { status: "stopped" };

export interface TunnelOptions {
  devgwUrl: string;
  deviceId: string;
  appVersion: string;
  privateKey: KeyObject;
  hello(): HelloFrame;
  onCall(call: CallFrame): Promise<ResultFrame>;
  onState(state: TunnelState): void;
  /** The gateway's approval_answer frames (remote approvals, remoteApprovals.ts). */
  onApprovalAnswer?(answer: RemoteAnswer): void;
  /** After hello on each new connection (re-offer pending approvals). */
  onOpen?(): void;
  random?: () => number;
  /** Close a connection that has been silent this long (server pings every 20 s). */
  livenessMs?: number;
  pingMs?: number;
  handshakeTimeoutMs?: number;
  baseMs?: number;
  capMs?: number;
  supersededMinMs?: number;
  now?: () => number;
}

/** A connection that stayed up this long resets the backoff. */
const STABLE_MS = 30_000;
const MAX_PAYLOAD = 32 * 1024 * 1024;

export function tunnelUrl(devgwUrl: string): string {
  const u = new URL(devgwUrl);
  if (u.protocol === "https:") u.protocol = "wss:";
  else if (u.protocol === "http:") u.protocol = "ws:";
  else if (u.protocol !== "wss:" && u.protocol !== "ws:") throw new Error(`unsupported devgw_url ${devgwUrl}`);
  u.pathname = u.pathname.replace(/\/+$/, "") + "/v1/tunnel";
  u.search = "";
  u.hash = "";
  return u.toString();
}

/** `server_time` from a 400 body: unix seconds, unix ms, or an ISO string → ms. */
export function parseServerTime(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
  if (typeof v === "string") {
    if (/^\d+(\.\d+)?$/.test(v)) return parseServerTime(Number(v));
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

export class TunnelClient {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = true;
  private revoked = false;
  private readonly random: () => number;
  private readonly now: () => number;

  constructor(private readonly opts: TunnelOptions) {
    this.random = opts.random ?? Math.random;
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (!this.stopped || this.revoked) return;
    this.stopped = false;
    this.attempt = 0;
    this.dial();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on("error", () => undefined);
      ws.close(1000, "client stopping");
      setTimeout(() => ws.terminate(), 2000).unref();
    }
    this.opts.onState({ status: "stopped" });
  }

  /** Re-sends hello, e.g. after the owner changes tool toggles. */
  /** Sends one frame up the tunnel; false when it isn't open. */
  sendFrame(frame: object): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  sendHello(): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(this.opts.hello()));
  }

  isRevoked(): boolean {
    return this.revoked;
  }

  private dial(): void {
    if (this.stopped) return;
    this.opts.onState({ status: "connecting", attempt: this.attempt });
    const headers = handshakeHeaders(this.opts.privateKey, this.opts.deviceId, this.opts.appVersion, this.now());
    const ws = new WebSocket(tunnelUrl(this.opts.devgwUrl), {
      headers: { ...headers },
      handshakeTimeout: this.opts.handshakeTimeoutMs ?? 15_000,
      maxPayload: MAX_PAYLOAD,
      perMessageDeflate: false,
    });
    this.ws = ws;
    let finished = false;
    let openedAt = 0;
    let lastSeen = this.now();
    let liveness: NodeJS.Timeout | null = null;
    let pinger: NodeJS.Timeout | null = null;

    const finish = (next: { kind: "revoked" } | { kind: "retry"; reason: string; minDelay?: number; clockSkewSec?: number }) => {
      if (finished) return;
      finished = true;
      if (liveness) clearInterval(liveness);
      if (pinger) clearInterval(pinger);
      if (this.ws === ws) this.ws = null;
      if (this.stopped) return;
      if (next.kind === "revoked") {
        this.revoked = true;
        this.stopped = true;
        this.opts.onState({ status: "revoked" });
        return;
      }
      if (openedAt && this.now() - openedAt >= STABLE_MS) this.attempt = 0;
      const jitter = fullJitterDelay(this.attempt, this.random, this.opts.baseMs ?? BACKOFF_BASE_MS, this.opts.capMs ?? BACKOFF_CAP_MS);
      this.attempt++;
      const delay = Math.max(jitter, next.minDelay ?? 0);
      this.opts.onState({
        status: "offline",
        reason: next.reason,
        retryAt: this.now() + delay,
        ...(next.clockSkewSec !== undefined ? { clockSkewSec: next.clockSkewSec } : {}),
      });
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.dial();
      }, delay);
    };

    ws.on("unexpected-response", (req, res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size <= 64 * 1024) chunks.push(c);
      });
      const done = () => {
        const status = res.statusCode ?? 0;
        let body: Record<string, unknown> = {};
        try {
          const v: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (v && typeof v === "object") body = v as Record<string, unknown>;
        } catch {
          // non-JSON body
        }
        req.destroy();
        if (status === 401) {
          finish({ kind: "revoked" });
        } else if (status === 400) {
          const serverMs = parseServerTime(body.server_time);
          if (serverMs !== null) {
            const skew = Math.round((this.now() - serverMs) / 1000);
            finish({ kind: "retry", reason: "clock_skew", clockSkewSec: skew });
          } else {
            finish({ kind: "retry", reason: "bad_request" });
          }
        } else if (status === 409) {
          finish({ kind: "retry", reason: "nonce_replay" });
        } else {
          finish({ kind: "retry", reason: `http_${status}` });
        }
      };
      res.on("end", done);
      res.on("error", done);
    });

    ws.on("open", () => {
      openedAt = this.now();
      lastSeen = openedAt;
      this.opts.onState({ status: "connected", since: openedAt });
      ws.send(JSON.stringify(this.opts.hello()));
      this.opts.onOpen?.();
      const livenessMs = this.opts.livenessMs ?? 60_000;
      liveness = setInterval(() => {
        if (this.now() - lastSeen > livenessMs) ws.terminate();
      }, Math.min(10_000, livenessMs));
      pinger = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, this.opts.pingMs ?? 20_000);
    });

    ws.on("ping", () => {
      lastSeen = this.now();
    });
    ws.on("pong", () => {
      lastSeen = this.now();
    });

    ws.on("message", (data, isBinary) => {
      lastSeen = this.now();
      if (isBinary) return;
      const text = Array.isArray(data) ? Buffer.concat(data).toString("utf8") : Buffer.from(data as ArrayBuffer).toString("utf8");
      const answer = parseApprovalAnswer(text);
      if (answer) {
        this.opts.onApprovalAnswer?.(answer);
        return;
      }
      const frame = parseCallFrame(text);
      if (!frame) return;
      if (frame.type === "bad_call") {
        this.send(ws, errorResult(frame.id, "invalid", "Malformed call frame."));
        return;
      }
      this.opts
        .onCall(frame)
        .then((result) => this.send(ws, result))
        .catch((err: unknown) => this.send(ws, errorResult(frame.id, "internal", String((err as Error)?.message ?? err))));
    });

    ws.on("close", (code) => {
      if (code === CLOSE_REVOKED) finish({ kind: "revoked" });
      else if (code === CLOSE_SUPERSEDED) {
        finish({ kind: "retry", reason: "superseded", minDelay: this.opts.supersededMinMs ?? SUPERSEDED_MIN_DELAY_MS });
      } else finish({ kind: "retry", reason: openedAt ? `closed_${code}` : "unreachable" });
    });

    ws.on("error", (err) => {
      // 'close' follows for connection errors; this only covers the case where it doesn't.
      console.warn("tunnel error:", err.message);
      if (ws.readyState === WebSocket.CLOSED) finish({ kind: "retry", reason: "unreachable" });
    });
  }

  private send(ws: WebSocket, result: ResultFrame): void {
    // A result for a connection that has since closed is dropped: the gateway has
    // already failed that call.
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(result));
  }
}
