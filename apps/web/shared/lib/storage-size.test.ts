import { describe, expect, it } from "vitest";
import { formatStorage, usedPercent } from "./storage-size";

const MB = 2 ** 20;
const GB = 2 ** 30;

describe("formatStorage", () => {
  it.each([
    [0, "0 KB"],
    [640 * MB, "640 MB"],
    [15.1 * GB, "15.1 GB"],
    [16 * GB, "16 GB"],
    [250.4 * GB, "250 GB"],
  ])("%d is %s", (bytes, text) => expect(formatStorage(bytes)).toBe(text));

  it("moves up a unit instead of saying 1024", () => {
    expect(formatStorage(MB - 1)).toBe("1 MB");
    expect(formatStorage(GB - 1)).toBe("1 GB");
  });

  it("says nothing without a size", () => {
    for (const none of [null, undefined, -1, NaN]) expect(formatStorage(none)).toBe("");
  });
});

it("usedPercent needs both numbers", () => {
  expect(usedPercent(8 * GB, 16 * GB)).toBe(50);
  expect(usedPercent(20 * GB, 16 * GB)).toBe(100);
  expect(usedPercent(8 * GB, null)).toBeNull();
});
