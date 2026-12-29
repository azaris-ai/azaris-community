// Device identity: a P-256 keypair that proves "this is the paired Mac" to the
// device gateway. The private key is kept as PKCS#8 DER, encrypted at rest with
// Electron's safeStorage (a Keychain-held key).

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";

export const SIGNATURE_CONTEXT = "azaris-device-v1";

export interface DeviceKeys {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export function generateDeviceKeys(): DeviceKeys {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { privateKey, publicKey };
}

/** base64(SPKI DER) — the `public_key` sent to pair/start. */
export function publicKeySpkiBase64(publicKey: KeyObject): string {
  return publicKey.export({ type: "spki", format: "der" }).toString("base64");
}

/** First 16 hex chars of sha256(SPKI DER), grouped 4-4-4-4 (what the web page shows). */
export function fingerprint(publicKey: KeyObject): string {
  const der = publicKey.export({ type: "spki", format: "der" });
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 16);
  return hex.match(/.{4}/g)!.join("-");
}

export function exportPrivateKeyDer(privateKey: KeyObject): Buffer {
  return privateKey.export({ type: "pkcs8", format: "der" });
}

export function importPrivateKeyDer(der: Buffer): DeviceKeys {
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

/** The exact string the gateway verifies: "azaris-device-v1\n<device_id>\n<ts>\n<nonce>". */
export function signaturePayload(deviceId: string, ts: number | string, nonce: string): string {
  return `${SIGNATURE_CONTEXT}\n${deviceId}\n${ts}\n${nonce}`;
}

/** base64url, no padding. */
export function base64url(buf: Buffer): string {
  return buf.toString("base64url");
}

export function newNonce(): string {
  return base64url(randomBytes(16));
}

/** base64(ASN.1 DER ECDSA-P256-SHA256). Node emits DER for EC keys by default. */
export function signPayload(privateKey: KeyObject, payload: string): string {
  return cryptoSign("sha256", Buffer.from(payload, "utf8"), { key: privateKey, dsaEncoding: "der" }).toString("base64");
}

export function verifyPayload(publicKey: KeyObject, payload: string, sigB64: string): boolean {
  return cryptoVerify(
    "sha256",
    Buffer.from(payload, "utf8"),
    { key: publicKey, dsaEncoding: "der" },
    Buffer.from(sigB64, "base64"),
  );
}

/** Says "I started this pairing": the account's server checks it against the pairing's key. */
export function pairProof(privateKey: KeyObject, pairingId: string): string {
  return signPayload(privateKey, `azaris-pair-v1\n${pairingId}`);
}

export interface HandshakeHeaders {
  "X-Azaris-Device": string;
  "X-Azaris-Ts": string;
  "X-Azaris-Nonce": string;
  "X-Azaris-App-Version": string;
  "X-Azaris-Sig": string;
}

/** Headers for GET <devgw_url>/v1/tunnel. */
export function handshakeHeaders(
  privateKey: KeyObject,
  deviceId: string,
  appVersion: string,
  nowMs: number = Date.now(),
  nonce: string = newNonce(),
): HandshakeHeaders {
  const ts = String(Math.floor(nowMs / 1000));
  const sig = signPayload(privateKey, signaturePayload(deviceId, ts, nonce));
  return {
    "X-Azaris-Device": deviceId,
    "X-Azaris-Ts": ts,
    "X-Azaris-Nonce": nonce,
    "X-Azaris-App-Version": appVersion,
    "X-Azaris-Sig": sig,
  };
}

/** PKCE: 32 random bytes base64url, challenge = base64url(sha256(verifier)). */
export function newPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return base64url(createHash("sha256").update(verifier, "ascii").digest());
}
