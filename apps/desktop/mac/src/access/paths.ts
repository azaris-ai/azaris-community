// Comparing, showing and refusing paths. Shared by the settings, the approval
// rules and the files executor, so all three agree on what a folder holds.
import path from "node:path";

export const DEFAULT_ROOTS = ["~/Desktop", "~/Documents", "~/Downloads"];

/**
 * A name or path as APFS compares it: Unicode case folding over decomposed
 * text. toLowerCase() alone leaves "ſ" apart from "s", so "id_rſa" would open
 * id_rsa without looking like it.
 */
export function foldName(s: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(s)) return s.toLowerCase();
  let out = "";
  // "ı" upper-cases to "I" but is a letter of its own on disk.
  for (const c of s.normalize("NFD")) out += c === "ı" ? c : c.toLowerCase().toUpperCase().toLowerCase();
  return out.normalize("NFD");
}

/** foldName where the disk ignores case; `p` itself where it doesn't. */
export function foldPath(p: string, ci: boolean): string {
  return ci ? foldName(p) : p;
}

/** True when `child` is `parent` or inside it (separator-aware prefix check). */
export function isInside(child: string, parent: string, ci: boolean): boolean {
  const c = foldPath(child, ci);
  const p = foldPath(parent, ci);
  if (c === p) return true;
  const prefix = p.endsWith(path.sep) ? p : p + path.sep;
  return c.startsWith(prefix);
}

export function samePath(a: string, b: string, ci: boolean): boolean {
  return foldPath(a, ci) === foldPath(b, ci);
}

/**
 * "deny"  — always hidden (secrets by name);
 * "sniff" — `.key`/`.pem`: hidden only when the file is PEM (see isPemFile);
 * null    — fine.
 */
export function denyClass(name: string): "deny" | "sniff" | null {
  const n = foldName(name);
  if (
    n === ".ssh" ||
    n === ".gnupg" ||
    n === ".aws" ||
    n === "keychains" ||
    n.startsWith(".env") ||
    n.startsWith("id_rsa") ||
    n.startsWith("id_ed25519") ||
    n.startsWith("id_ecdsa") ||
    n.startsWith("id_dsa")
  ) {
    return "deny";
  }
  if (n.endsWith(".pem") || n.endsWith(".key")) return "sniff";
  return null;
}

/** Name-only secrets (a path segment that is always hidden). */
export function isDeniedName(name: string): boolean {
  return denyClass(name) === "deny";
}

/** The segments of `child` below `root`, which holds it (counted, not cut: equal names can differ in length). */
export function segmentsBelow(child: string, root: string): string[] {
  const segs = (p: string) => p.split(path.sep).filter(Boolean);
  return segs(child).slice(segs(root).length);
}

/** macOS's own folders: never a root, and hidden when the whole disk is one. */
export const SYSTEM_DIRS = ["/System", "/Library", "/private", "/usr", "/bin", "/sbin", "/etc", "/var", "/tmp", "/dev", "/cores", "/opt"];

/**
 * Cloud-drive folders live under ~/Library (Dropbox/Google Drive/OneDrive in
 * CloudStorage, iCloud Drive in Mobile Documents); they stay reachable even
 * though ~/Library itself isn't.
 */
export const CLOUD_UNDER_LIBRARY = ["CloudStorage", "Mobile Documents"];

export function displayPath(p: string, home: string, ci: boolean): string {
  return isInside(p, home, ci) ? ["~", ...segmentsBelow(p, home)].join(path.sep) : p;
}
