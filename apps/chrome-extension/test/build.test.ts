import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import desktop from "../../desktop/identity.cjs";
import { manifestFor } from "../scripts/build.mjs";
import { HOST_NAME } from "../src/connection";

/** The ID Chrome derives from a manifest's public key. */
const idOf = (key: string) =>
  [...createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32)].map((d) => String.fromCharCode(97 + parseInt(d, 16))).join("");

describe("the two builds", () => {
  it("gives the preview the ID and host name a copy built from source accepts", () => {
    const { extension, nativeHost } = desktop.stampedIdentity("darwin");
    expect(idOf(manifestFor(false).key!)).toBe(extension!.id);
    expect(HOST_NAME).toBe(nativeHost);
  });

  it("leaves the official build's ID to the Chrome Web Store", () => {
    const official = manifestFor(true);
    expect(official.key).toBeUndefined();
    expect(official.name).not.toBe(manifestFor(false).name);
    const names = [false, true].map((azarisOfficialRelease) => desktop.stampedIdentity("darwin", { azarisOfficialRelease }));
    expect(names[0]!.nativeHost).not.toBe(names[1]!.nativeHost);
    expect(names[0]!.extension!.id).not.toBe(names[1]!.extension!.id);
  });

  it("asks for no website access", () => {
    for (const official of [false, true]) {
      const m = manifestFor(official);
      expect(m.host_permissions).toBeUndefined();
      expect(m.permissions).toEqual(["debugger", "tabGroups", "nativeMessaging", "storage", "alarms"]);
      expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});
