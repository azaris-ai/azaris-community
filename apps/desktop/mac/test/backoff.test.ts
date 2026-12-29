import { describe, expect, it } from "vitest";
import { backoffCeiling, fullJitterDelay } from "../src/access/backoff";

describe("full-jitter backoff", () => {
  it("ceiling doubles from 1 s and caps at 60 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 100, 10_000].map((a) => backoffCeiling(a))).toEqual([
      1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000,
    ]);
  });

  it("delay is within [0, ceiling)", () => {
    for (let a = 0; a < 50; a++) {
      expect(fullJitterDelay(a, () => 0)).toBe(0);
      const hi = fullJitterDelay(a, () => 0.999999);
      expect(hi).toBeLessThan(backoffCeiling(a));
      expect(hi).toBeGreaterThanOrEqual(backoffCeiling(a) * 0.99);
      for (let i = 0; i < 20; i++) {
        const d = fullJitterDelay(a);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(60_000);
      }
    }
  });

  it("negative / fractional attempts are clamped", () => {
    expect(backoffCeiling(-3)).toBe(1000);
    expect(backoffCeiling(1.7)).toBe(2000);
  });
});
