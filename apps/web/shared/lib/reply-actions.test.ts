import { describe, expect, it } from "vitest";

import { replyActions, stripActionLines } from "@/lib/reply-actions";

const ORIGIN = "http://127.0.0.1:3212";

describe("a reply's actions", () => {
  it("finds one per place its links point, in order, whatever the link's form", () => {
    const text =
      `Open [your Shopify card](${ORIGIN}/app?open=shopify) and connect it. ` +
      `Your drafts are in [Review](/app/review), and the files at ${ORIGIN}/app/documents.\n\n` +
      "[See your drafts](/app/review)\n\n" +
      "More on [MDN](https://developer.mozilla.org/).";
    expect(replyActions(text, ORIGIN).map((a) => [a.key, a.href])).toEqual([
      ["integrations:shopify", "/app?open=shopify"],
      ["review:", "/app/review"],
      ["documents:", "/app/documents"],
    ]);
  });

  it("leaves code alone, and a reply with no app links has none", () => {
    expect(replyActions("Like this: `[Open Documents](/app/documents)`\n\n```\nhttp://127.0.0.1:3212/app/review\n```", ORIGIN)).toEqual([]);
    expect(replyActions("See https://example.com and [docs](https://docs.example.com).", ORIGIN)).toEqual([]);
  });

  it("drops a line that is only an action's link, and nothing else", () => {
    const text = `Your files are all in one place.\n\n[Open Documents](/app/documents)\n\n[Review](/app/review) has your drafts.\n\n[MDN](https://developer.mozilla.org/)`;
    expect(stripActionLines(text, ORIGIN)).toBe(
      "Your files are all in one place.\n\n[Review](/app/review) has your drafts.\n\n[MDN](https://developer.mozilla.org/)",
    );
    const bare = `Here:\n\n${ORIGIN}/app?open=shopify\n\nThen tell me.`;
    expect(stripActionLines(bare, ORIGIN)).toBe("Here:\n\nThen tell me.");
    const fenced = "```\n[Open Documents](/app/documents)\n```";
    expect(stripActionLines(fenced, ORIGIN)).toBe(fenced);
  });
});
