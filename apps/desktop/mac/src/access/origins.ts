// The Azaris servers this Mac talks to. They get to use whatever macOS
// permissions the owner gave this app, so they are fixed here: no argument,
// environment variable, settings file or page can name another.
//
// Pairing returns the address of the device gateway the Mac then keeps a
// connection to; it must be one of GATEWAY_HOSTS.

/** As cloud-target.cjs names them. */
export type CloudTarget = "production" | "beta";

export interface CloudOrigins {
  /** Serves pairing. */
  api: string;
  /** Serves the page the owner approves the Mac on, and the Cloud window. */
  web: string;
}

const ORIGINS: Record<CloudTarget, CloudOrigins> = {
  production: { api: "https://azaris-prod-api.fly.dev", web: "https://azaris.ai" },
  beta: { api: "https://azaris-beta-api.fly.dev", web: "https://beta.azaris.ai" },
};

export function originsFor(target: CloudTarget): CloudOrigins {
  return { ...ORIGINS[target] };
}

const GATEWAY_HOSTS: ReadonlySet<string> = new Set(["devices.azaris.ai", "azaris-devgw-prod.fly.dev", "devices.beta.azaris.ai", "azaris-devgw-beta.fly.dev"]);

/**
 * Whether the tunnel may dial `raw`: our gateway over TLS and nothing else;
 * from source, also one on this Mac, for tests. Checked when pairing and again
 * when loading.
 */
export function gatewayAllowed(raw: string, packaged: boolean): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return false;
  if (!packaged && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return ["ws:", "wss:", "http:", "https:"].includes(u.protocol);
  return (u.protocol === "wss:" || u.protocol === "https:") && u.port === "" && GATEWAY_HOSTS.has(u.hostname);
}
