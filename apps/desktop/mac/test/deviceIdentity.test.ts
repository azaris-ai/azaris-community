import { createHash, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  exportPrivateKeyDer,
  fingerprint,
  generateDeviceKeys,
  handshakeHeaders,
  importPrivateKeyDer,
  newNonce,
  newPkce,
  pkceChallenge,
  publicKeySpkiBase64,
  signaturePayload,
  signPayload,
  verifyPayload,
} from "../src/access/deviceIdentity";

describe("device identity", () => {
  it("payload string is exact", () => {
    expect(signaturePayload("dev-123", 1759250000, "abc_-")).toBe("azaris-device-v1\ndev-123\n1759250000\nabc_-");
  });

  it("sign → verify round-trips with the exported SPKI public key", () => {
    const keys = generateDeviceKeys();
    const payload = signaturePayload("d1", "1759250000", newNonce());
    const sig = signPayload(keys.privateKey, payload);
    // Verify the way the gateway will: SPKI DER from base64, DER ECDSA signature.
    const pub = createPublicKey({ key: Buffer.from(publicKeySpkiBase64(keys.publicKey), "base64"), format: "der", type: "spki" });
    expect(verify("sha256", Buffer.from(payload), pub, Buffer.from(sig, "base64"))).toBe(true);
    expect(verifyPayload(keys.publicKey, payload + "x", sig)).toBe(false);
    // DER ECDSA: SEQUENCE tag, 70-72 bytes typical.
    const raw = Buffer.from(sig, "base64");
    expect(raw[0]).toBe(0x30);
    expect(raw.length).toBeGreaterThanOrEqual(8);
    expect(raw.length).toBeLessThanOrEqual(72);
  });

  it("public key is P-256 SPKI DER (91 bytes)", () => {
    const keys = generateDeviceKeys();
    const der = Buffer.from(publicKeySpkiBase64(keys.publicKey), "base64");
    expect(der.length).toBe(91);
    expect(keys.publicKey.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
  });

  it("private key survives export/import", () => {
    const keys = generateDeviceKeys();
    const again = importPrivateKeyDer(exportPrivateKeyDer(keys.privateKey));
    expect(publicKeySpkiBase64(again.publicKey)).toBe(publicKeySpkiBase64(keys.publicKey));
    const sig = signPayload(again.privateKey, "x");
    expect(verifyPayload(keys.publicKey, "x", sig)).toBe(true);
  });

  it("handshake headers sign exactly the documented payload", () => {
    const keys = generateDeviceKeys();
    const h = handshakeHeaders(keys.privateKey, "dev-9", "0.1.0", 1_759_250_000_999, "bm9uY2U");
    expect(h["X-Azaris-Device"]).toBe("dev-9");
    expect(h["X-Azaris-Ts"]).toBe("1759250000");
    expect(h["X-Azaris-Nonce"]).toBe("bm9uY2U");
    expect(h["X-Azaris-App-Version"]).toBe("0.1.0");
    expect(verifyPayload(keys.publicKey, "azaris-device-v1\ndev-9\n1759250000\nbm9uY2U", h["X-Azaris-Sig"])).toBe(true);
  });

  it("nonce is base64url of 16 bytes", () => {
    const n = newNonce();
    expect(n).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(n, "base64url").length).toBe(16);
  });

  it("PKCE: 32-byte base64url verifier, challenge = base64url(sha256(verifier))", () => {
    const { verifier, challenge } = newPkce();
    expect(Buffer.from(verifier, "base64url").length).toBe(32);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("fingerprint = first 16 hex of sha256(SPKI DER), 4-4-4-4", () => {
    const keys = generateDeviceKeys();
    const der = keys.publicKey.export({ type: "spki", format: "der" });
    const hex = createHash("sha256").update(der).digest("hex").slice(0, 16);
    expect(fingerprint(keys.publicKey)).toBe(`${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`);
  });
});
