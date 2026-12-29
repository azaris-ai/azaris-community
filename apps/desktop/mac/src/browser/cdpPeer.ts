// A browser-level CDP connection with flattened target sessions, whatever
// carries it: a WebSocket (cdpSocket.ts) or Chromium's own pipe
// (../agent-browser). Each attached page becomes a CdpSession for the shared
// engine.

import { BrowserError, type CdpSession } from "../shared/browser";

interface Waiter {
  resolve(v: unknown): void;
  reject(e: Error): void;
}

type Listener = (params: unknown) => void;

/** A command Chrome didn't answer in time (a hung page, as a rule: see liveView.ts). */
export class CdpTimeout extends Error {
  constructor(method: string, ms: number) {
    super(`Chrome didn't answer ${method} within ${Math.round(ms / 100) / 10} s.`);
  }
}

export abstract class CdpPeer {
  private seq = 0;
  private waiters = new Map<number, Waiter>();
  /** `${sessionId}\n${event}` → listeners ("" = browser session). */
  private listeners = new Map<string, Set<Listener>>();
  /** event → listeners for every attached page. */
  private everywhere = new Map<string, Set<(params: unknown, sessionId: string) => void>>();
  private closed = false;
  private closeCbs: (() => void)[] = [];

  constructor(private readonly gone = "The Azaris Chrome window closed.") {}

  protected abstract write(text: string): void;
  protected abstract hangUp(): void;

  isClosed(): boolean {
    return this.closed;
  }

  onClosed(cb: () => void): void {
    this.closeCbs.push(cb);
  }

  protected handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, w] of this.waiters) w.reject(new BrowserError("unsupported", this.gone));
    this.waiters.clear();
    for (const c of this.closeCbs) c();
  }

  close(): void {
    try {
      this.hangUp();
    } catch {
      /* already */
    }
    this.handleClose();
  }

  protected onMessage(raw: string): void {
    let msg: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: unknown; sessionId?: string };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const w = this.waiters.get(msg.id);
      if (!w) return;
      this.waiters.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message ?? "CDP error"));
      else w.resolve(msg.result ?? {});
      return;
    }
    if (typeof msg.method === "string") {
      const set = this.listeners.get(`${msg.sessionId ?? ""}\n${msg.method}`);
      if (set) for (const cb of [...set]) cb(msg.params ?? {});
      if (msg.sessionId) for (const cb of this.everywhere.get(msg.method) ?? []) cb(msg.params ?? {}, msg.sessionId);
    }
  }

  /**
   * One command; with timeoutMs it rejects with CdpTimeout when Chrome hasn't
   * answered by then (and a late answer is dropped).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs?: number): Promise<any> {
    if (this.closed) return Promise.reject(new BrowserError("unsupported", this.gone));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      if (!timeoutMs) {
        this.waiters.set(id, { resolve, reject });
      } else {
        const timer = setTimeout(() => {
          this.waiters.delete(id);
          reject(new CdpTimeout(method, timeoutMs));
        }, timeoutMs);
        const done = () => clearTimeout(timer);
        this.waiters.set(id, { resolve: (v) => (done(), resolve(v)), reject: (e) => (done(), reject(e)) });
      }
      this.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(event: string, cb: Listener, sessionId = ""): () => void {
    const key = `${sessionId}\n${event}`;
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  }

  /** The same event from any attached page. */
  onAny(event: string, cb: (params: unknown, sessionId: string) => void): void {
    this.everywhere.set(event, (this.everywhere.get(event) ?? new Set()).add(cb));
  }

  /** A CdpSession bound to one flattened target session. */
  session(sessionId: string): CdpSession {
    return {
      send: (method, params) => this.send(method, params ?? {}, sessionId),
      on: (event, cb) => this.on(event, cb, sessionId),
    };
  }
}
