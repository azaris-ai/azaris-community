import { describe, expect, it } from "vitest";

import {
  splitTelegramIds,
  telegramAllowlist,
  telegramGroupIdsProblem,
  telegramGroupList,
  telegramIdsProblem,
} from "./telegram";

describe("telegram allowlist", () => {
  it("splits pasted lists on commas, spaces and new lines", () => {
    expect(splitTelegramIds(" 5487602007, 123456789\n42424242 ;")).toEqual([
      "5487602007",
      "123456789",
      "42424242",
    ]);
    expect(splitTelegramIds("  ")).toEqual([]);
  });

  it("names the first entry that isn't a numeric user ID", () => {
    expect(telegramIdsProblem("5487602007, 123456789")).toBeNull();
    expect(telegramIdsProblem("")).toBeNull();
    expect(telegramIdsProblem("5487602007, @nick")).toContain('"@nick"');
    expect(telegramIdsProblem("+1 512 555 0100")).toContain('"+1"');
  });

  it("keeps the owner first and drops duplicates", () => {
    expect(telegramAllowlist("6137721205", ["5487602007", "6137721205", "5487602007"])).toBe(
      "6137721205,5487602007",
    );
    expect(telegramAllowlist("6137721205", [])).toBe("6137721205");
    expect(telegramAllowlist("", ["5487602007"])).toBe("5487602007");
  });
});

describe("telegram free-response groups", () => {
  it("accepts group and supergroup chat IDs, deduped in order", () => {
    expect(telegramGroupIdsProblem("-5260288274, -1004319537890")).toBeNull();
    expect(telegramGroupIdsProblem("")).toBeNull();
    expect(telegramGroupList(" -5260288274,-1004319537890\n-5260288274 ")).toBe(
      "-5260288274,-1004319537890",
    );
    expect(telegramGroupList("  ")).toBe("");
  });

  it("names an entry that isn't a group chat ID", () => {
    expect(telegramGroupIdsProblem("5260288274")).toContain("minus sign");
    expect(telegramGroupIdsProblem("-5260288274, @orders")).toContain('"@orders"');
  });
});
