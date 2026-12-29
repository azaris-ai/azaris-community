// Session cookies across Agent Chrome's quits. Chrome drops cookies with no expiry whenever it shuts down cleanly, and
// Agent Chrome does: an agent's Chrome quits after ten idle minutes
// (agentChromes.ts), and every Agent Chrome quits with Azaris. Each
// quit signed the agent out of any site that keeps its login in one, so the
// next task met a sign-in page. They're saved just before Browser.close and
// set again right after the next launch, before any agent reaches it.
//
// Chrome keeps cookie values encrypted with a Keychain key, so the saved copy
// is encrypted too (safeStorage, also a Keychain key). Without encryption
// nothing is saved: a sign-out beats session tokens in plain text on disk.

import { promises as fsp } from "node:fs";
import path from "node:path";
import { ownCookie } from "../shared/browser";
import type { Encryptor } from "../access/store";

/** In Agent Chrome's user-data folder; a re-import replaces the folder, and the file with it. */
export const SESSION_COOKIES_FILE = "azaris-session-cookies.bin";

/** The Network.Cookie fields Storage.setCookies takes back as a CookieParam. */
const COOKIE_PARAM_KEYS = ["name", "value", "domain", "path", "secure", "httpOnly", "sameSite", "priority", "sourceScheme", "sourcePort", "partitionKey"] as const;

interface Cdp {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

/**
 * Writes Chrome's session cookies to the profile. Returns how many; 0 also
 * removes an earlier save. Not saved (null) without encryption.
 */
export async function saveSessionCookies(cdp: Cdp, userDataDir: string, crypto: Encryptor | undefined): Promise<number | null> {
  if (!crypto?.isEncryptionAvailable()) return null;
  const { cookies } = (await cdp.send("Storage.getCookies")) as { cookies?: Record<string, unknown>[] };
  const session = (cookies ?? [])
    .filter((c) => c.session && !c.partitionKeyOpaque && !ownCookie(c))
    .map((c) => Object.fromEntries(COOKIE_PARAM_KEYS.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])));
  const file = path.join(userDataDir, SESSION_COOKIES_FILE);
  if (!session.length) {
    await fsp.rm(file, { force: true });
    return 0;
  }
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, crypto.encryptString(JSON.stringify({ at: new Date().toISOString(), cookies: session })), { mode: 0o600 });
  await fsp.rename(tmp, file);
  return session.length;
}

/**
 * Sets the session cookies saved at the last quit, then deletes the file, so
 * one save restores once. Null when there was nothing to restore. A cookie
 * Chrome refuses is skipped, not fatal to the others.
 */
export async function restoreSessionCookies(cdp: Cdp, userDataDir: string, crypto: Encryptor | undefined): Promise<{ restored: number; failed: number; savedAt: string | null } | null> {
  const file = path.join(userDataDir, SESSION_COOKIES_FILE);
  let raw: Buffer;
  try {
    raw = await fsp.readFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  try {
    if (!crypto?.isEncryptionAvailable()) throw new Error("Keychain encryption is unavailable");
    const saved = JSON.parse(crypto.decryptString(raw));
    const cookies: unknown[] = Array.isArray(saved?.cookies) ? saved.cookies : [];
    let restored = 0;
    let failed = 0;
    try {
      await cdp.send("Storage.setCookies", { cookies });
      restored = cookies.length;
    } catch {
      // One bad cookie fails the whole batch: retry them one at a time.
      for (const c of cookies) {
        try {
          await cdp.send("Storage.setCookies", { cookies: [c] });
          restored++;
        } catch {
          failed++;
        }
      }
    }
    return { restored, failed, savedAt: typeof saved?.at === "string" ? saved.at : null };
  } finally {
    await fsp.rm(file, { force: true });
  }
}
