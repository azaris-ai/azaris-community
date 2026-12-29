// Native messaging link to the Azaris app on this Mac. connectNative spawns the
// app's native host, which relays to the tray app's socket; if the app isn't
// running the host exits at once and we retry with full-jitter backoff (1 s
// base, 60 s cap). An open native port keeps the MV3 service worker alive
// (Chrome ≥ 105), and a chrome.alarms tick wakes a sleeping worker to retry.

/** The host name of the app this build belongs to. build.mjs takes it from apps/desktop/identity.cjs. */
declare const __AZARIS_NATIVE_HOST__: string;
export const HOST_NAME = __AZARIS_NATIVE_HOST__;
export const PING_MS = 20_000;
export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_CAP_MS = 60_000;
/** After the app says a newer extension took over (another profile/browser). */
export const SUPERSEDED_WAIT_MS = 60_000;

type Chrome = typeof chrome;

export interface ConnectionStatus {
  /** The app answered on the current port. */
  connected: boolean;
  lastError: string | null;
  superseded: boolean;
}

export interface ConnectionOptions {
  random?: () => number;
  now?: () => number;
  onStatus?: (s: ConnectionStatus) => void;
}

export function chromeVersion(ua: string): string {
  return /Chrome\/([\d.]+)/.exec(ua)?.[1] ?? "";
}

export class NativeConnection {
  private port: chrome.runtime.Port | null = null;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private answered = false;
  private superseded = false;
  private lastError: string | null = null;

  constructor(
    private readonly c: Chrome,
    private readonly onMessage: (msg: unknown) => void,
    private readonly opts: ConnectionOptions = {},
  ) {}

  status(): ConnectionStatus {
    return { connected: this.port !== null && this.answered, lastError: this.lastError, superseded: this.superseded };
  }

  private report(): void {
    this.opts.onStatus?.(this.status());
  }

  /** Connects now unless a port is open or a retry is scheduled. */
  ensure(): void {
    if (this.port || this.retryTimer) return;
    this.connect();
  }

  connect(): void {
    if (this.port) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    let port: chrome.runtime.Port;
    try {
      port = this.c.runtime.connectNative(HOST_NAME);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.schedule();
      return;
    }
    this.port = port;
    this.answered = false;
    port.onMessage.addListener((msg: unknown) => {
      if (this.port !== port) return;
      if (!this.answered) {
        this.answered = true;
        this.attempt = 0;
        this.superseded = false;
        this.lastError = null;
        this.report();
      }
      if (typeof msg === "object" && msg !== null && (msg as { type?: unknown }).type === "superseded") {
        this.superseded = true;
        return;
      }
      this.onMessage(msg);
    });
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.lastError = this.c.runtime.lastError?.message ?? "Azaris closed the connection.";
      this.port = null;
      this.answered = false;
      this.stopPing();
      this.report();
      this.schedule();
    });
    port.postMessage({ type: "hello", extension_version: this.c.runtime.getManifest().version, chrome_version: chromeVersion(globalThis.navigator?.userAgent ?? "") });
    this.stopPing();
    this.pingTimer = setInterval(() => this.post({ type: "ping" }), PING_MS);
  }

  /** Next retry delay: full jitter over 1 s · 2^attempt, capped at 60 s; 60 s after being superseded. */
  nextDelay(): number {
    if (this.superseded) return SUPERSEDED_WAIT_MS;
    const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** this.attempt);
    return Math.max(250, Math.floor((this.opts.random ?? Math.random)() * ceiling));
  }

  private schedule(): void {
    if (this.retryTimer) return;
    const delay = this.nextDelay();
    this.attempt = Math.min(this.attempt + 1, 16);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  post(msg: object): boolean {
    if (!this.port) return false;
    try {
      this.port.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }
}
