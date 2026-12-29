// Seals the parts of state.json that decide what this app does (the pairing,
// the switches, the shared folders, the "always" rules, and the workspace all
// of that is for): another program of the owner's can write the file, but not a
// seal that matches. It could otherwise turn on what the owner never did and
// borrow the app's macOS permissions.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const newSealKey = (): string => randomBytes(32).toString("base64");

/** What the seal covers, in this order, after `device`; a field the file doesn't have is left out. */
const SEALED = ["paired", "paused", "pairingDeclined", "settings", "rules", "lastAccount", "workspace"] as const;

/**
 * `device`: this Mac's device key as stored, "" without one. A state sealed
 * while the device key was away (moved aside to pass for a new install)
 * doesn't match once it's back.
 */
export function sealOf(state: object, key: string, device: string): string {
  const o = state as Record<string, unknown>;
  const covered = SEALED.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]);
  return createHmac("sha256", Buffer.from(key, "base64")).update(`azaris state v1\n${device}\n${JSON.stringify(covered)}`).digest("base64");
}

export function sealMatches(state: object, key: string, device: string): boolean {
  const got = (state as { seal?: unknown }).seal;
  if (typeof got !== "string") return false;
  const a = Buffer.from(got);
  const b = Buffer.from(sealOf(state, key, device));
  return a.length === b.length && timingSafeEqual(a, b);
}
