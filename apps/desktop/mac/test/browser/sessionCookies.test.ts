// Session cookies kept across an Agent Chrome quit: saved encrypted
// before Browser.close, set again after the next launch, and never written
// without encryption.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { restoreSessionCookies, saveSessionCookies, SESSION_COOKIES_FILE } from "../../src/browser/sessionCookies";
import { fakeCrypto } from "./fakeCrypto";

const SESSION = { name: "sid", value: "secret-session", domain: "app.example.com", path: "/", secure: true, httpOnly: true, sameSite: "Lax", session: true, size: 20, expires: -1 };
const PERSISTENT = { name: "pref", value: "dark", domain: "app.example.com", path: "/", secure: false, httpOnly: false, session: false, expires: 2e9 };
const OPAQUE = { ...SESSION, name: "opaque", partitionKeyOpaque: true };

function fakeCdp(cookies: Record<string, unknown>[], refuse: (c: Record<string, unknown>) => boolean = () => false) {
  const set: Record<string, unknown>[] = [];
  return {
    set,
    async send(method: string, params: Record<string, unknown> = {}) {
      if (method === "Storage.getCookies") return { cookies };
      if (method === "Storage.setCookies") {
        const batch = params.cookies as Record<string, unknown>[];
        if (batch.some(refuse)) throw new Error("Invalid cookie fields");
        set.push(...batch);
        return {};
      }
      throw new Error(`unexpected ${method}`);
    },
  };
}

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "azsc-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});
const file = () => path.join(dir, SESSION_COOKIES_FILE);

describe("session cookies across a quit", () => {
  it("saves only session cookies, encrypted, and restores them once", async () => {
    expect(await saveSessionCookies(fakeCdp([SESSION, PERSISTENT, OPAQUE]), dir, fakeCrypto)).toBe(1);
    expect(readFileSync(file()).toString()).not.toContain("secret-session");

    const cdp = fakeCdp([]);
    const r = await restoreSessionCookies(cdp, dir, fakeCrypto);
    expect(r).toMatchObject({ restored: 1, failed: 0 });
    expect(cdp.set).toEqual([{ name: "sid", value: "secret-session", domain: "app.example.com", path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
    expect(existsSync(file())).toBe(false);
    expect(await restoreSessionCookies(fakeCdp([]), dir, fakeCrypto)).toBeNull();
  });

  it("writes nothing without encryption, and drops an earlier save when there are none", async () => {
    expect(await saveSessionCookies(fakeCdp([SESSION]), dir, undefined)).toBeNull();
    expect(await saveSessionCookies(fakeCdp([SESSION]), dir, { ...fakeCrypto, isEncryptionAvailable: () => false })).toBeNull();
    expect(existsSync(file())).toBe(false);

    await saveSessionCookies(fakeCdp([SESSION]), dir, fakeCrypto);
    expect(await saveSessionCookies(fakeCdp([PERSISTENT]), dir, fakeCrypto)).toBe(0);
    expect(existsSync(file())).toBe(false);
  });

  it("a cookie Chrome refuses is skipped, not fatal to the others", async () => {
    await saveSessionCookies(fakeCdp([SESSION, { ...SESSION, name: "bad" }]), dir, fakeCrypto);
    const cdp = fakeCdp([], (c) => c.name === "bad");
    expect(await restoreSessionCookies(cdp, dir, fakeCrypto)).toMatchObject({ restored: 1, failed: 1 });
    expect(cdp.set.map((c) => c.name)).toEqual(["sid"]);
  });

  it("a save it can't read is deleted, not retried every launch", async () => {
    await saveSessionCookies(fakeCdp([SESSION]), dir, fakeCrypto);
    await expect(restoreSessionCookies(fakeCdp([]), dir, undefined)).rejects.toThrow(/Keychain/);
    expect(existsSync(file())).toBe(false);
  });
});
