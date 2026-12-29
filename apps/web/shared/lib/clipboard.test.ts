import { describe, expect, it } from "vitest";

import { copyText } from "./clipboard";

describe("copyText", () => {
  it("uses the clipboard API when it works", async () => {
    let written = "";
    let legacy = 0;
    const ok = await copyText("hello", {
      writeText: async (t) => {
        written = t;
      },
      execCopy: () => {
        legacy++;
        return true;
      },
    });
    expect(ok).toBe(true);
    expect(written).toBe("hello");
    expect(legacy).toBe(0);
  });
  it("falls back to the copy command when the API refuses", async () => {
    let legacyText = "";
    const ok = await copyText("hello", {
      writeText: async () => {
        throw new Error("NotAllowedError");
      },
      execCopy: (t) => {
        legacyText = t;
        return true;
      },
    });
    expect(ok).toBe(true);
    expect(legacyText).toBe("hello");
  });
  it("falls back when the API is missing, and reports an honest failure", async () => {
    expect(await copyText("x", { execCopy: () => true })).toBe(true);
    expect(await copyText("x", { execCopy: () => false })).toBe(false);
    expect(
      await copyText("x", {
        writeText: async () => {
          throw new Error("no");
        },
        execCopy: () => {
          throw new Error("no");
        },
      }),
    ).toBe(false);
    expect(await copyText("x", {})).toBe(false);
  });
});
