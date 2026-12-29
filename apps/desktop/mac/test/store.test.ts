import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportPrivateKeyDer, generateDeviceKeys } from "../src/access/deviceIdentity";
import { originsFor } from "../src/access/origins";
import { DEFAULT_SETTINGS } from "../src/access/settings";
import { knownAccount, pairsAtLaunch, Store, type AppState, type Encryptor } from "../src/access/store";

/** safeStorage's stand-in: what another program writes itself doesn't open. */
const keychain = (id = "ours"): Encryptor => ({
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`${id}:${s}`),
  decryptString: (b) => {
    const s = b.toString();
    if (!s.startsWith(`${id}:`)) throw new Error("can't decrypt");
    return s.slice(id.length + 1);
  },
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "azaris-store-"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { force: true, recursive: true });
});

const file = (n: string) => path.join(dir, n);
const launch = (e: Encryptor = keychain()) => new Store(dir, e);
const paired = { device_id: "d1", devgw_url: "wss://devices.azaris.ai", account_email: "owner@example.com", paired_at: "2026-12-01T00:00:00Z", api_origin: originsFor("production").api };
const rule = { id: "r1", agent_id: "a1", agent_name: "Alfred", class: "write" as const, scope: "/Users/x/Projects", label: "in ~/Projects", created_at: "2026-12-01T00:00:00Z" };

/** What the app wrote before seals. */
function oldInstall(over: Record<string, unknown> = {}) {
  const keys = generateDeviceKeys();
  writeFileSync(file("device-key.bin"), keychain().encryptString(exportPrivateKeyDer(keys.privateKey).toString("base64")));
  writeFileSync(file("state.json"), JSON.stringify({ paired, paused: false, settings: { ...DEFAULT_SETTINGS, readFiles: true, terminal: true }, rules: [rule], ...over }));
}

/** Someone else edits the file. */
function edit(change: (o: Record<string, unknown>) => void) {
  const o = JSON.parse(readFileSync(file("state.json"), "utf8")) as Record<string, unknown>;
  change(o);
  writeFileSync(file("state.json"), JSON.stringify(o));
}

describe("store", () => {
  it("starts a new owner with every switch off, and keeps an existing owner's", () => {
    const fresh = launch().load().state.settings;
    expect(Object.entries(fresh).filter(([k, v]) => v === true && k !== "everydayChromePicked")).toEqual([["askFirst", true]]);
    expect(fresh.roots).toEqual(DEFAULT_SETTINGS.roots);
    // Settings an older version never wrote read as they did then.
    writeFileSync(file("state.json"), JSON.stringify({ paired, settings: { changeFiles: false } }));
    expect(launch().load().state.settings).toMatchObject({ readFiles: true, chrome: true, remoteApprovals: true, askFirst: true, changeFiles: false, screen: false });
  });

  it("a folder that always had seals takes no file without one", () => {
    const sealed = () => new Store(dir, keychain(), { sealed: true });
    expect(sealed().load()).toMatchObject({ problem: null, state: { settings: { readFiles: false } } });
    // Another program writes one the way an app from before seals did.
    writeFileSync(file("state.json"), JSON.stringify({ paired: null, paused: false, settings: { ...DEFAULT_SETTINGS, terminal: true }, rules: [rule] }));
    const taken = sealed().load();
    expect(taken.problem).not.toBeNull();
    expect(taken.state).toMatchObject({ settings: { terminal: false, readFiles: false }, rules: [] });
    // The app's own file is read back.
    const s = sealed();
    const { state } = s.load();
    s.writeState({ ...state, settings: { ...state.settings, readFiles: true } });
    expect(sealed().load()).toMatchObject({ problem: null, state: { settings: { readFiles: true, terminal: false } } });
    edit((o) => ((o.settings as Record<string, unknown>).terminal = true));
    expect(sealed().load()).toMatchObject({ state: { settings: { readFiles: false, terminal: false } } });
  });

  it("keeps the owner's no to pairing across launches and a local disconnect", () => {
    const s = launch();
    s.writeState({ ...s.load().state, pairingDeclined: true });
    expect(launch().load().state.pairingDeclined).toBe(true);
    s.forgetDevice(s.load().state);
    expect(launch().load().state.pairingDeclined).toBe(true);
  });

  it("a state file from before the flag reads as not declined", () => {
    writeFileSync(file("state.json"), JSON.stringify({ paired: null, paused: false, settings: {}, rules: [] }));
    expect(launch().load().state.pairingDeclined).toBe(false);
  });

  it("remembers the account a disconnected Mac belonged to", () => {
    oldInstall();
    const s = launch();
    const next = s.forgetDevice(s.load().state);
    expect(next.paired).toBeNull();
    expect(next.rules).toEqual([]);
    expect(knownAccount(launch().load().state)).toEqual({ account_email: "owner@example.com", api_origin: originsFor("production").api });
  });
});

describe("the seal on state.json", () => {
  it("adopts an install from before seals once, pairing and settings kept", () => {
    oldInstall();
    const first = launch().load();
    expect(first.problem).toBeNull();
    expect(first.state).toMatchObject({ paired, settings: { readFiles: true, terminal: true }, rules: [rule] });
    expect(statSync(file("state-key.bin")).mode & 0o777).toBe(0o600);
    const again = launch().load();
    expect(again).toEqual(first);
    // The device key still reads the same, here and in an app from before.
    const key = keychain().decryptString(readFileSync(file("device-key.bin")));
    expect(Buffer.from(key, "base64").length).toBeGreaterThan(30);
    expect(launch().loadKeys()).not.toBe("unreadable");
  });

  it.each<[string, (o: Record<string, unknown>) => void]>([
    ["a switch turned on", (o) => ((o.settings as Record<string, unknown>).messages = true)],
    ["a rule added", (o) => (o.rules as unknown[]).push({ ...rule, scope: "/Users/x" })],
    ["pause lifted", (o) => (o.paused = !o.paused)],
    ["a tunnel address changed", (o) => (o.paired = { ...paired, devgw_url: "wss://evil.example" })],
    ["the seal removed", (o) => delete o.seal],
  ])("turns every switch off after %s, and stays paired", (_what, change) => {
    oldInstall();
    launch().load();
    edit(change);
    const { state, problem } = launch().load();
    expect(problem).toBe("changed");
    expect(state.paired).not.toBeNull();
    expect(state.rules).toEqual([]);
    const s = state.settings;
    expect([s.readFiles, s.changeFiles, s.chrome, s.agentChrome, s.everydayChrome, s.screen, s.macApps, s.messages, s.code, s.terminal, s.remoteApprovals]).toEqual(Array(11).fill(false));
    // Said once: the next launch starts from what was saved.
    expect(launch().load()).toMatchObject({ problem: null, state: { settings: s } });
  });

  it("isn't fooled by deleting or replacing the seal's key", () => {
    oldInstall();
    launch().load();
    edit((o) => {
      (o.settings as Record<string, unknown>).messages = true;
      delete o.seal;
    });
    rmSync(file("state-key.bin"));
    expect(launch().load()).toMatchObject({ problem: "changed", state: { settings: { messages: false } } });
    edit((o) => ((o.settings as Record<string, unknown>).messages = true));
    writeFileSync(file("state-key.bin"), "made up");
    expect(launch().load()).toMatchObject({ problem: "changed", state: { settings: { messages: false } } });
  });

  it("isn't fooled by a changed file sealed while the device key was moved aside", () => {
    oldInstall();
    launch().load();
    const key = readFileSync(file("device-key.bin"));
    edit((o) => {
      (o.settings as Record<string, unknown>).messages = true;
      delete o.seal;
    });
    rmSync(file("device-key.bin"));
    rmSync(file("state-key.bin"));
    launch().load(); // reads as an install from before seals, and seals it
    writeFileSync(file("device-key.bin"), key);
    expect(launch().load()).toMatchObject({ problem: "changed", state: { settings: { messages: false } } });
  });

  it("gives another workspace none of what the owner allowed this one", () => {
    const s = launch();
    s.writeState({ ...s.load().state, workspace: "w1", settings: { ...DEFAULT_SETTINGS, terminal: true }, rules: [rule] });
    expect(launch().load()).toMatchObject({ problem: null, state: { workspace: "w1", settings: { terminal: true } } });
    edit((o) => (o.workspace = "w2"));
    expect(launch().load()).toMatchObject({ problem: "changed", state: { settings: { terminal: false }, rules: [] } });
  });

  it("stays valid when this Mac is connected again or disconnected", () => {
    oldInstall();
    const s = launch();
    const { state } = s.load();
    s.saveKeys(generateDeviceKeys());
    s.writeState(state);
    expect(launch().load()).toEqual({ state, problem: null });
    const next = s.forgetDevice(state);
    expect(launch().load()).toEqual({ state: next, problem: null });
  });

  it("deletes nothing when macOS won't open the device key, and keeps every switch off", () => {
    oldInstall();
    launch().load();
    const { state, problem } = launch(keychain("another build")).load();
    expect(problem).toBe("locked");
    expect(state.paired).toEqual(paired);
    expect(state.settings).toMatchObject({ terminal: false, everydayChrome: false, readFiles: false });
    expect(state.rules).toEqual([]);
    expect(launch().load()).toMatchObject({ problem: null, state: { settings: { terminal: true }, rules: [rule] } });
    expect(launch(keychain("another build")).loadKeys()).toBe("unreadable");
    // What that launch saves doesn't replace the key, or pass for ours.
    const other = launch(keychain("another build"));
    other.writeState({ ...(other.load().state as AppState), paused: true });
    expect(existsSync(file("device-key.bin"))).toBe(true);
    expect(launch().loadKeys()).not.toBe("unreadable");
  });
});

describe("pairsAtLaunch", () => {
  it("pairs an unpaired Mac at launch unless the owner said no", () => {
    expect(pairsAtLaunch(false, { pairingDeclined: false })).toBe(true);
    expect(pairsAtLaunch(false, { pairingDeclined: true })).toBe(false);
    expect(pairsAtLaunch(true, { pairingDeclined: false })).toBe(false);
  });
});
