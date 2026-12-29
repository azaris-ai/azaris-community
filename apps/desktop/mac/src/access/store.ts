// Persistent app state in userData:
//   state.json      — paired device, owner settings, "always" rules (not secret, sealed: seal.ts)
//   state-key.bin   — the seal's key, encrypted with safeStorage
//   device-key.bin  — PKCS#8 private key, encrypted with safeStorage
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AlwaysRule } from "./approvals";
import { exportPrivateKeyDer, importPrivateKeyDer, type DeviceKeys } from "./deviceIdentity";
import { newSealKey, sealMatches, sealOf } from "./seal";
import { allOff, normaliseSettings, normaliseRules, type Settings } from "./settings";

export interface PairedState {
  device_id: string;
  devgw_url: string;
  account_email: string;
  paired_at: string;
  /** api origin the pairing was made against, so switching env forces a re-pair */
  api_origin: string;
}

export interface AppState {
  paired: PairedState | null;
  paused: boolean;
  /** The owner said no on azaris.ai (another Mac stays the account's one):
   * launch stops asking. Connect this Mac in Settings still pairs. */
  pairingDeclined: boolean;
  settings: Settings;
  rules: AlwaysRule[];
  /** The account this Mac was last connected to, once it's disconnected. */
  lastAccount?: Pick<PairedState, "account_email" | "api_origin">;
  /** Local agents only: the workspace these settings are for. */
  workspace?: string;
}

/**
 * changed: something else wrote state.json. Every switch is off until the
 * owner turns it on again; the pairing stays.
 * locked: macOS won't open the device key (the owner said no to the Keychain
 * prompt, or this isn't the build that saved it). Nothing is deleted, and
 * as the seal can't be checked every switch is off until it opens.
 */
export type StateProblem = "changed" | "locked";

export interface Encryptor {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

function writeAtomic(file: string, data: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * After the base64 in device-key.bin: this Mac's state.json has a seal. In
 * the encrypted file, so deleting state-key.bin can't pass a changed
 * state.json off as one from before seals. (Whitespace: older versions of
 * the app read the key just the same.)
 */
const SEALED_MARK = "\n";

/** The account this Mac is, or was last, connected to. */
export function knownAccount(s: Pick<AppState, "paired" | "lastAccount">): AppState["lastAccount"] {
  return s.paired ?? s.lastAccount;
}

/** Launch pairs on its own only a Mac that isn't paired and whose owner hasn't said no. */
export function pairsAtLaunch(paired: boolean, s: Pick<AppState, "pairingDeclined">): boolean {
  return !paired && !s.pairingDeclined;
}

export class Store {
  private readonly stateFile: string;
  private readonly sealFile: string;
  private readonly keyFile: string;
  private sealKey: string | null = null;
  /** device-key.bin's text, which the seal is bound to; "" without one. */
  private device = "";
  private locked = false;

  constructor(
    private readonly dir: string,
    private readonly crypto: Encryptor,
    /** sealed: this folder never held a file from before seals, so one without a seal isn't ours. */
    private readonly o: { sealed?: boolean } = {},
  ) {
    this.stateFile = path.join(dir, "state.json");
    this.sealFile = path.join(dir, "state-key.bin");
    this.keyFile = path.join(dir, "device-key.bin");
  }

  get activityFile(): string {
    return path.join(this.dir, "activity.jsonl");
  }

  get configFile(): string {
    return path.join(this.dir, "config.json");
  }

  /** The state at launch. A file from before seals is taken as it is, once. */
  load(): { state: AppState; problem: StateProblem | null } {
    let raw: Partial<Record<keyof AppState, unknown>> = {};
    let found = false;
    try {
      raw = JSON.parse(readFileSync(this.stateFile, "utf8")) as typeof raw;
      found = typeof raw === "object" && raw !== null;
    } catch {
      /* none yet, or unreadable: start fresh */
    }
    if (!found) raw = {};
    const last = raw.lastAccount as AppState["lastAccount"];
    const state: AppState = {
      paired: (raw.paired as PairedState | null | undefined) ?? null,
      paused: raw.paused === true,
      pairingDeclined: raw.pairingDeclined === true,
      // No file yet: a new owner, who turns on what they want.
      settings: found ? normaliseSettings(raw.settings) : allOff(),
      rules: normaliseRules(raw.rules),
      ...(last ? { lastAccount: last } : {}),
      ...(typeof raw.workspace === "string" ? { workspace: raw.workspace } : {}),
    };
    const device = this.decrypt(this.keyFile);
    if (device === "unreadable" || !this.crypto.isEncryptionAvailable()) {
      this.locked = true;
      if (device === null && !(this.o.sealed && found)) return { state, problem: null };
      return { state: { ...state, settings: allOff(), rules: [] }, problem: "locked" };
    }
    this.device = (device ?? "").trim();
    const seal = this.decrypt(this.sealFile);
    this.sealKey = seal === "unreadable" ? null : seal;
    const beforeSeals = this.o.sealed ? false : device === null ? this.sealKey === null : !device.endsWith(SEALED_MARK);
    if (found && !beforeSeals && !(this.sealKey && sealMatches(raw, this.sealKey, this.device))) {
      const off: AppState = { ...state, settings: allOff(), rules: [] };
      this.writeState(off);
      return { state: off, problem: "changed" };
    }
    if (beforeSeals && found) this.writeState(state);
    if (device !== null && !device.endsWith(SEALED_MARK)) this.saveKeyText(device);
    return { state, problem: null };
  }

  writeState(s: AppState): void {
    if (!this.sealKey && !this.locked && this.crypto.isEncryptionAvailable()) {
      this.sealKey = newSealKey();
      writeAtomic(this.sealFile, this.crypto.encryptString(this.sealKey));
    }
    // Sealed as it will be read back.
    const o = JSON.parse(JSON.stringify(s)) as object;
    writeAtomic(this.stateFile, JSON.stringify(this.sealKey ? { ...o, seal: sealOf(o, this.sealKey, this.device) } : o, null, 2));
  }

  /** Write the state after this: its seal is bound to the device key. */
  saveKeys(keys: DeviceKeys): void {
    if (!this.crypto.isEncryptionAvailable()) throw new Error("macOS Keychain encryption is unavailable; can't store the device key.");
    // safeStorage encrypts strings; carry the DER as base64.
    this.saveKeyText(exportPrivateKeyDer(keys.privateKey).toString("base64"));
    this.locked = false;
  }

  private saveKeyText(b64: string): void {
    this.device = b64.trim();
    writeAtomic(this.keyFile, this.crypto.encryptString(b64.trim() + SEALED_MARK));
  }

  /** The device key; null when there's none, "unreadable" when macOS won't open it. */
  loadKeys(): DeviceKeys | "unreadable" | null {
    const b64 = this.decrypt(this.keyFile);
    if (b64 === null || b64 === "unreadable") return b64;
    try {
      return importPrivateKeyDer(Buffer.from(b64, "base64"));
    } catch (err) {
      console.error("device key unreadable", err);
      return "unreadable";
    }
  }

  private decrypt(file: string): string | "unreadable" | null {
    if (!existsSync(file)) return null;
    try {
      return this.crypto.decryptString(readFileSync(file));
    } catch (err) {
      console.error(`${path.basename(file)} unreadable`, err);
      return "unreadable";
    }
  }

  /**
   * Local disconnect: drops the device key, the pairing and the "always" rules
   * (they belong to that account's agents). Shared folders and switches stay.
   */
  forgetDevice(s: AppState): AppState {
    rmSync(this.keyFile, { force: true });
    this.device = "";
    this.locked = false;
    const account = knownAccount(s);
    const next: AppState = {
      ...s,
      paired: null,
      rules: [],
      ...(account ? { lastAccount: { account_email: account.account_email, api_origin: account.api_origin } } : {}),
    };
    this.writeState(next);
    return next;
  }
}
