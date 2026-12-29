// URL guard: the agent may only open http/https pages. No file://,
// chrome://, chrome-extension://, data:, javascript:, …
//
// Never Azaris's own pages either: there, signed in as the owner, an agent
// could answer its own approvals. And pages on this Mac or its network are
// only opened once the owner says so (executors.ts).

import { BrowserError } from "./cdp";

export const AZARIS_PAGE_MESSAGE = "Agents can't open Azaris's own pages. Ask the owner to do this one themselves.";
export const OWN_PORT_MESSAGE = "That address belongs to Azaris on this Mac. Agents can't open it.";

/** Azaris's web, API and sign-in hosts, whichever environment this app uses. */
const AZARIS_HOSTS = [/^(.+\.)?azaris\.ai$/, /^azaris-[a-z0-9-]+\.fly\.dev$/, /^bofqzyecilxjymhixyms\.supabase\.co$/];
/** host:port of the servers this app was configured with, when they're other ones. */
const configured = new Set<string>();
const configuredOrigins = new Set<string>();
/** hostChrome.ts's relay and live view, and macShell.ts. */
const OWN_PORTS = new Set(["39222", "39223", "39224"]);

/** Lower case, no brackets, no trailing dot ("azaris.ai." is azaris.ai). */
function bare(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** Treats these origins as Azaris's own too. */
export function protectOrigins(origins: readonly string[]): void {
  for (const o of origins) {
    const u = parse(o);
    if (!u) continue;
    configured.add(`${bare(u.hostname)}:${u.port}`);
    configuredOrigins.add(u.origin);
  }
}

export function isAzarisHost(hostname: string): boolean {
  const h = bare(hostname);
  return AZARIS_HOSTS.some((re) => re.test(h));
}

/** An Azaris page, `blob:` and `view-source:` ones included. */
export function isAzarisUrl(url: string): boolean {
  const u = parse(url.replace(/^\s*(view-source:|blob:)+/i, ""));
  return u !== null && u.hostname !== "" && (isAzarisHost(u.hostname) || configured.has(`${bare(u.hostname)}:${u.port}`));
}

/** Origins whose saved data is worth clearing from a copied profile. */
export function azarisOrigins(): string[] {
  const hosts = ["azaris.ai", "www.azaris.ai", "app.azaris.ai", "api.azaris.ai", "beta.azaris.ai", "memory.azaris.ai", "partners.azaris.ai", "launch.azaris.ai"];
  return [...new Set([...hosts.map((h) => `https://${h}`), ...configuredOrigins])];
}

/** Chrome's --host-resolver-rules for a Chrome that can't reach Azaris at all. */
export function azarisResolverRules(): string {
  return ["azaris.ai", "*.azaris.ai", "azaris-*.fly.dev", "bofqzyecilxjymhixyms.supabase.co", ...[...configured].map((h) => h.replace(/:$/, ""))].map((h) => `MAP ${h} ~NOTFOUND`).join(", ");
}

/**
 * The same addresses as Fetch.enable URL patterns (they may catch others:
 * check with isAzarisUrl). Chrome matches the address as it was written, so
 * https://me@azaris.ai/ needs its own.
 */
export function azarisUrlPatterns(): string[] {
  const hosts = ["azaris.ai", "*.azaris.ai", "azaris-*.fly.dev", "bofqzyecilxjymhixyms.supabase.co"];
  const places = [...hosts.flatMap((h) => [h, `${h}.`, `${h}:*`]), ...[...configured].map((h) => h.replace(/:$/, ""))];
  return places.flatMap((h) => [`*://${h}/*`, `*://*@${h}/*`]);
}

/** This Mac itself. */
export function isLoopbackHost(hostname: string): boolean {
  const h = bare(hostname);
  const v4 = mappedV4(h) ?? h;
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "::" || /^(127|0)\.\d+\.\d+\.\d+$/.test(v4);
}

/** ::ffff:7f00:1 (as URL writes ::ffff:127.0.0.1) → 127.0.0.1. */
function mappedV4(h: string): string | null {
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (dotted) return dotted[1]!;
  const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (!m) return null;
  const hi = parseInt(m[1]!, 16);
  const lo = parseInt(m[2]!, 16);
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

/** This Mac or the network it's on: loopback, private and link-local addresses, .local names, bare names. */
export function isLocalHost(hostname: string): boolean {
  if (isLoopbackHost(hostname)) return true;
  const h = bare(hostname);
  if (h.includes(":")) {
    const v4 = mappedV4(h);
    return v4 !== null ? isLocalHost(v4) : /^(f[cd]|fe[89ab])/.test(h);
  }
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b < 128);
  }
  return h !== "" && (!h.includes(".") || /\.(local|lan|home|internal|intranet|home\.arpa)$/.test(h));
}

/** The relay, live view or Terminal port of this app. */
export function isOwnPort(url: string): boolean {
  const u = parse(url);
  return u !== null && OWN_PORTS.has(u.port) && isLoopbackHost(u.hostname);
}

/** Returns the normalised URL, or throws BrowserError("invalid"). */
export function checkAgentUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") throw new BrowserError("invalid", "url must be a non-empty string.");
  let text = raw.trim();
  // "example.com/path" → https://example.com/path (agents often drop the scheme).
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = "https://" + text;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new BrowserError("invalid", `Not a valid URL: ${raw}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new BrowserError("invalid", `Only http and https pages can be opened (got ${u.protocol.replace(/:$/, "")}:).`);
  }
  if (!u.hostname) throw new BrowserError("invalid", `Not a valid URL: ${raw}`);
  if (isAzarisUrl(u.href)) throw new BrowserError("denied", AZARIS_PAGE_MESSAGE);
  if (isOwnPort(u.href)) throw new BrowserError("denied", OWN_PORT_MESSAGE);
  return u.toString();
}

/** Pages the engine may drive: http(s) but Azaris's own, plus about:blank (a fresh tab before navigation). */
export function isControllableUrl(url: string): boolean {
  if (url === "about:blank" || url === "") return true;
  if (isAzarisUrl(url) || isOwnPort(url)) return false;
  try {
    const p = new URL(url).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
}

/** "https://admin.shopify.com" for http(s) URLs, "" otherwise. */
export function originOf(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.origin;
  } catch {
    return "";
  }
}

export function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}
