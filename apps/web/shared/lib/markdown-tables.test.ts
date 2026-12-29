import { describe, expect, it } from "vitest";

import { repairPipeTables } from "./markdown-tables";

describe("repairPipeTables", () => {
  it("adds the missing delimiter row to bare pipe rows", () => {
    const md = [
      "Here you go:",
      "Name | Monthly revenue",
      "Dana Example | $250k–$1M",
      "Alex Example | $10k–$50k",
    ].join("\n");
    expect(repairPipeTables(md)).toBe(
      [
        "Here you go:",
        "",
        "Name | Monthly revenue",
        "| --- | --- |",
        "Dana Example | $250k–$1M",
        "Alex Example | $10k–$50k",
      ].join("\n"),
    );
  });

  it("leaves real tables alone", () => {
    const md = "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |";
    expect(repairPipeTables(md)).toBe(md);
  });

  it("leaves a table with empty cells alone", () => {
    const cases = [
      "| | Dec 17-19 | Dec 21-23 |\n| --- | --- | --- |\n| Average sleep | 4h 18m | 6h 14m |\n| Time in bed | 6h 30m | 9h 20m |\n| HRV | 22 | 51 |",
      "| a | b |\n|---|---|\n| 1 | |\n| 2 | 3 |\n| 4 | 5 |\n| 6 | 7 |",
    ];
    for (const md of cases) expect(repairPipeTables(md)).toBe(md);
  });

  it("still repairs rows that follow a real table", () => {
    const table = "| | b |\n|---|---|\n| 1 | 2 |\n\n";
    expect(repairPipeTables(`${table}x | y\n1 | 2\n3 | 4`)).toBe(`${table}x | y\n| --- | --- |\n1 | 2\n3 | 4`);
  });

  it("ignores short runs, code fences, lists, and mismatched rows", () => {
    const cases = [
      "Pros | Cons\nfast | pricey",
      "```\nx | y\n1 | 2\n3 | 4\n```",
      "- a | b\n- c | d\n- e | f",
      "a | b\nc | d | e\nf | g",
      "use `a|b` here\nand `c|d`\nand `e|f`",
    ];
    for (const md of cases) expect(repairPipeTables(md)).toBe(md);
  });
});
