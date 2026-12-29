import { expect, it } from "vitest";

import { markdownToPlain } from "./markdown-plain";

it("turns Markdown into one plain line", () => {
  expect(
    markdownToPlain("### Plan\n- **Water:** the _seedlings_\n\n1. [ ] one\n2. two\n\n```js\nrun()\n```\n> quoted\n---"),
  ).toBe("Plan Water: the seedlings one two run() quoted");
});

it("keeps link labels, code and table cells", () => {
  expect(markdownToPlain("See [the report](https://x.example/r.pdf) and `q3.csv`.")).toBe("See the report and q3.csv.");
  expect(markdownToPlain("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("a b 1 2");
  expect(markdownToPlain("![chart](/data/c.png) ~~old~~ new")).toBe("chart old new");
});

it("drops the platform's own markers", () => {
  expect(
    markdownToPlain('Here you go.\nMEDIA:/data/report.pdf\n[User attached a file saved at /data/x.png]\nDECISION: {"prompt":"?"}'),
  ).toBe("Here you go.");
});

it("leaves ordinary punctuation alone", () => {
  expect(markdownToPlain("2 * 3 = 6, snake_case_name, a - b, 50% off!")).toBe("2 * 3 = 6, snake_case_name, a - b, 50% off!");
});
