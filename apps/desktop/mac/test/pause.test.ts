import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostedAgentsMay } from "../src/access/pause";
import { Store } from "../src/access/store";

const dir = mkdtempSync(path.join(os.tmpdir(), "azaris-pause-"));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a pause and the agents that run on this Mac", () => {
  it("keeps them off Chrome and the shell, also once the Mac is disconnected", () => {
    const store = new Store(dir, { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" });
    const { state } = store.load();
    const on = { ...state, paused: false, settings: { ...state.settings, chrome: true, terminal: true } };
    expect([hostedAgentsMay("chrome", on), hostedAgentsMay("terminal", on)]).toEqual([true, true]);
    const paused = { ...on, paused: true, paired: { device_id: "d", devgw_url: "wss://x", account_email: "t@x.com", paired_at: "", api_origin: "https://x" } };
    for (const s of [paused, store.forgetDevice(paused)]) {
      expect(s.paused).toBe(true);
      expect([hostedAgentsMay("chrome", s), hostedAgentsMay("terminal", s)]).toEqual([false, false]);
    }
    expect(hostedAgentsMay("chrome", { ...on, settings: { ...on.settings, chrome: false } })).toBe(false);
  });
});
