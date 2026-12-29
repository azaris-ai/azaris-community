import { describe, expect, it } from "vitest";

import { linkTokens } from "./text-links";

describe("linkTokens", () => {
  it("links a pasted address and keeps the prose around it", () => {
    const drive = "https://drive.google.com/file/d/1OSVSKH_PrLsdffYolluXuaHdG-O0XHES/view?usp=sharing";
    expect(linkTokens(`document what you're learning.\n\n${drive}`)).toEqual([
      { kind: "text", text: "document what you're learning.\n\n" },
      { kind: "url", href: drive, text: drive },
    ]);
  });
  it("leaves sentence punctuation and wrapping parens out of the link", () => {
    expect(linkTokens("see (https://example.com/a), then https://example.com/b.")).toEqual([
      { kind: "text", text: "see (" },
      { kind: "url", href: "https://example.com/a", text: "https://example.com/a" },
      { kind: "text", text: "), then " },
      { kind: "url", href: "https://example.com/b", text: "https://example.com/b" },
      { kind: "text", text: "." },
    ]);
  });
  it("links a bare www. only at a word start", () => {
    expect(linkTokens("try www.example.com\nawww.so")).toEqual([
      { kind: "text", text: "try " },
      { kind: "url", href: "https://www.example.com", text: "www.example.com" },
      { kind: "text", text: "\nawww.so" },
    ]);
  });
  it("returns plain text untouched", () => {
    expect(linkTokens("no links here")).toEqual([{ kind: "text", text: "no links here" }]);
    expect(linkTokens("")).toEqual([]);
  });
});
