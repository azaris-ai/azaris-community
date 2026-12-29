// Pairing client. No loopback redirect: the app polls the exchange.

export interface PairStartRequest {
  public_key: string;
  code_challenge: string;
  name: string;
  model: string;
  os: string;
  app_version: string;
}

export interface PairStartResponse {
  pairing_id: string;
  user_code: string;
  approve_url: string;
  expires_at: string;
}

export interface PairedDevice {
  device_id: string;
  devgw_url: string;
  account_email: string;
}

export type ExchangeOutcome =
  | { kind: "paired"; device: PairedDevice }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "bad_verifier" }
  | { kind: "cancelled" }
  | { kind: "timeout" };

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

export class PairingError extends Error {}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function startPairing(fetchFn: FetchLike, apiOrigin: string, req: PairStartRequest): Promise<PairStartResponse> {
  const res = await fetchFn(`${apiOrigin}/api/devices/pair/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(req),
  });
  const body = parseJson(await res.text());
  if (res.status === 429) throw new PairingError("Too many pairing attempts from this network. Try again in an hour.");
  if (res.status < 200 || res.status >= 300 || !isRecord(body)) {
    throw new PairingError(`Azaris couldn't start pairing (HTTP ${res.status}).`);
  }
  const { pairing_id, user_code, approve_url, expires_at } = body;
  if (typeof pairing_id !== "string" || typeof user_code !== "string" || typeof approve_url !== "string" || typeof expires_at !== "string") {
    throw new PairingError("Azaris sent an unexpected pairing response.");
  }
  return { pairing_id, user_code, approve_url, expires_at };
}

/**
 * The URL to open in the browser. Only an approve_url on the configured web
 * origin is used as-is; anything else (a compromised or misconfigured API) is
 * replaced by `<web>/app/devices/pair?p=<pairing_id>`.
 */
export function approveUrlFor(resp: Pick<PairStartResponse, "approve_url" | "pairing_id">, webOrigin: string): string {
  const fallback = `${new URL(webOrigin).origin}/app/devices/pair?p=${encodeURIComponent(resp.pairing_id)}`;
  try {
    const u = new URL(resp.approve_url);
    if (u.origin === new URL(webOrigin).origin && u.pathname === "/app/devices/pair") return u.toString();
  } catch {
    // fall through
  }
  return fallback;
}

export interface PollOptions {
  intervalMs?: number;
  /** Absolute give-up time (ms since epoch); defaults to expires_at. */
  deadline: number;
  signal?: AbortSignal;
  /** Whether the tunnel may dial a devgw_url (origins.ts gatewayAllowed). */
  gatewayAllowed(url: string): boolean;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

/** Polls POST /api/devices/pair/exchange every 2 s until a final answer. */
export async function pollExchange(
  fetchFn: FetchLike,
  apiOrigin: string,
  pairingId: string,
  codeVerifier: string,
  opts: PollOptions,
): Promise<ExchangeOutcome> {
  const interval = opts.intervalMs ?? 2000;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  for (;;) {
    if (opts.signal?.aborted) return { kind: "cancelled" };
    if (now() >= opts.deadline) return { kind: "timeout" };
    let status = 0;
    let body: unknown = null;
    try {
      const res = await fetchFn(`${apiOrigin}/api/devices/pair/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ pairing_id: pairingId, code_verifier: codeVerifier }),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      status = res.status;
      body = parseJson(await res.text());
    } catch {
      // Network blip: keep polling until the deadline.
      if (opts.signal?.aborted) return { kind: "cancelled" };
    }
    if (status === 200 && isRecord(body)) {
      const { device_id, devgw_url, account_email } = body;
      if (typeof device_id === "string" && typeof devgw_url === "string") {
        if (!opts.gatewayAllowed(devgw_url)) throw new PairingError("Azaris sent an address this app doesn't connect to. Update Azaris, then try again.");
        return {
          kind: "paired",
          device: { device_id, devgw_url, account_email: typeof account_email === "string" ? account_email : "" },
        };
      }
      throw new PairingError("Azaris sent an unexpected exchange response.");
    }
    if (status === 403) return { kind: "denied" };
    if (status === 410) return { kind: "expired" };
    if (status === 400) return { kind: "bad_verifier" };
    // 202 pending, 5xx, 429, network error → wait and retry.
    await sleep(interval, opts.signal);
  }
}
