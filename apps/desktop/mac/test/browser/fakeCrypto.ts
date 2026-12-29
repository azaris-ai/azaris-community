import type { Encryptor } from "../../src/access/store";

/** Reversible stand-in for safeStorage: the plaintext never appears in what it writes. */
export const fakeCrypto: Encryptor = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s).toString("base64")).reverse(),
  decryptString: (b) => Buffer.from(Buffer.from(b).reverse().toString(), "base64").toString(),
};
