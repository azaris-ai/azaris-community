// The app's connection to the workspace on this computer (services/local/mac.go).
// One long request brings the calls, and each answer is a request of its own.
// It opens with a sign-in code that works once, which main gets from Docker.
// The app never sends the code, because another program may have taken the
// workspace's port. It names it by a hash, and says and does nothing more until
// the server has proved that it knows the code too.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { CallFrame, ResultFrame } from "../access/protocol";
import { parseCallFrame } from "../access/protocol";

export interface MacOffer {
  name: string;
  tools: string[];
  roots: string[];
}

/** offline: the workspace isn't running, or is too old for this. */
export type LinkState = "connecting" | "connected" | "offline";

export interface WorkspaceLinkOptions {
  /** The workspace's address and a fresh code; null while it isn't running. */
  workspace(): Promise<{ origin: string; code: string } | null>;
  offer(): MacOffer;
  onCall(call: CallFrame, signal: AbortSignal): Promise<ResultFrame>;
  onState(state: LinkState): void;
  /** Which workspace answered, before any call. It stays the same for as long as its data does. */
  onWorkspace(id: string): void;
  log?(msg: string): void;
  /** Waits between tries, in ms: the first, and the longest. */
  retry?: { first: number; most: number };
  /** The server sends something at least every 20 s. */
  silentMs?: number;
}

const MAX_LINE = 8 * 1024 * 1024;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** macProof in services/local/mac.go. */
export const macProof = (code: string, what: "key" | "server", about: string) => createHmac("sha256", sha256(code)).update(`azaris-mac-${what}:${about}`).digest("hex");

interface Connection {
  origin: string;
  code: string;
  nonce: string;
  /** For the answers; "" until the server has proved itself. */
  key: string;
  abort: AbortController;
}

export class WorkspaceLink {
  private stopped = false;
  private wake: (() => void) | null = null;
  private wait: number;
  private current: Connection | null = null;
  private sent = "";
  private readonly calls = new Map<string, AbortController>();
  private state: LinkState | null = null;

  constructor(private readonly o: WorkspaceLinkOptions) {
    this.wait = this.first();
  }

  private first = () => this.o.retry?.first ?? 2_000;

  /** The workspace's address while it is connected and proved: the only one files go to and come from. */
  get origin(): string | null {
    return this.current?.key ? this.current.origin : null;
  }

  start(): void {
    void this.run();
  }

  stop(): void {
    this.stopped = true;
    this.current?.abort.abort();
    this.endCalls();
    this.wake?.();
  }

  private endCalls(): void {
    for (const c of this.calls.values()) c.abort();
    this.calls.clear();
  }

  /** The workspace has just opened: don't wait for the next try. */
  nudge(): void {
    this.wait = this.first();
    this.wake?.();
  }

  /** A switch changed. */
  update(): void {
    const c = this.current;
    if (!c) return;
    const offer = this.o.offer();
    const text = JSON.stringify(offer);
    if (text === this.sent) return;
    this.sent = text;
    void this.post(c, { offer });
  }

  private setState(s: LinkState): void {
    if (this.stopped || s === this.state) return;
    this.state = s;
    this.o.onState(s);
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      this.setState(this.state === null ? "connecting" : "offline");
      try {
        const w = await this.o.workspace();
        if (w && !this.stopped) await this.connect(w.origin, w.code);
      } catch (err) {
        this.o.log?.(`local link: ${(err as Error).message}`);
      }
      this.endCalls();
      this.current = null;
      if (this.stopped) return;
      this.setState("offline");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.wait);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wake = null;
      this.wait = Math.min(this.wait * 2, this.o.retry?.most ?? 30_000);
    }
  }

  private headers(origin: string, key?: string): Record<string, string> {
    return { "Content-Type": "application/json", Origin: origin, ...(key ? { Authorization: `Bearer ${key}` } : {}) };
  }

  private async connect(origin: string, code: string): Promise<void> {
    const abort = new AbortController();
    const silent = () => setTimeout(() => abort.abort(new Error("the workspace went quiet")), this.o.silentMs ?? 60_000);
    let timer = silent();
    // stop() has to end this too, before there is a key.
    const c: Connection = { origin, code, nonce: randomBytes(32).toString("base64url"), key: "", abort };
    this.current = c;
    try {
      const res = await fetch(origin + "/api/mac/link", {
        method: "POST",
        headers: this.headers(origin),
        body: JSON.stringify({ id: sha256(sha256(code)), nonce: c.nonce }),
        redirect: "error",
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        throw new Error(`refused with ${res.status}`);
      }
      const decoder = new TextDecoder();
      let rest = "";
      for await (const chunk of res.body) {
        clearTimeout(timer);
        timer = silent();
        rest += decoder.decode(chunk as Uint8Array, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop()!;
        if (rest.length > MAX_LINE) throw new Error("a line without an end");
        for (const line of lines) if (line.startsWith("data: ")) this.heard(c, line.slice(6));
      }
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }

  private heard(c: Connection, raw: string): void {
    if (c.abort.signal.aborted) return; // what was already on its way
    if (!c.key) {
      const first = JSON.parse(raw) as { type?: unknown; workspace?: unknown; proof?: unknown };
      if (first.type !== "ready" || typeof first.workspace !== "string" || !first.workspace || typeof first.proof !== "string") throw new Error("not a workspace");
      const proof = Buffer.from(macProof(c.code, "server", `${c.nonce}:${first.workspace}`));
      const got = Buffer.from(first.proof);
      if (got.length !== proof.length || !timingSafeEqual(got, proof)) throw new Error("something else answered on the workspace's address");
      this.o.onWorkspace(first.workspace);
      c.key = macProof(c.code, "key", c.nonce);
      this.wait = this.first();
      this.sent = "";
      this.setState("connected");
      this.update();
      return;
    }
    const call = parseCallFrame(raw);
    if (call?.type === "bad_call") {
      void this.post(c, { result: { id: call.id, ok: false, error: { code: "invalid", message: "The request wasn't valid." } } });
      return;
    }
    if (!call) {
      const other = JSON.parse(raw) as { type?: unknown; id?: unknown };
      if (other.type === "cancel" && typeof other.id === "string") this.calls.get(other.id)?.abort();
      return;
    }
    if (this.calls.has(call.id)) return;
    const stop = new AbortController();
    this.calls.set(call.id, stop);
    void this.o
      .onCall(call, stop.signal)
      .then((result) => this.post(c, { result }))
      .catch((err: Error) => this.o.log?.(`local link: ${err.message}`))
      .finally(() => this.calls.delete(call.id));
  }

  private async post(c: Connection, body: unknown): Promise<void> {
    if (!c.key || c.abort.signal.aborted) return;
    try {
      const res = await fetch(c.origin + "/api/mac/answer", {
        method: "POST",
        headers: this.headers(c.origin, c.key),
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.any([c.abort.signal, AbortSignal.timeout(120_000)]),
      });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`an answer was refused with ${res.status}`);
    } catch (err) {
      if (!c.abort.signal.aborted) this.o.log?.(`local link: ${(err as Error).message}`);
    }
  }
}
