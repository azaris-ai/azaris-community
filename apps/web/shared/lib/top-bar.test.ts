import { expect, it } from "vitest";

import { TOP_BAR_PAGES, isPinned, splitTopBar } from "./top-bar";

const ids = (list: { id: string }[]) => list.map((p) => p.id);

it("draws both sides in one order, whatever order the pages come in", () => {
  const { bar, more } = splitTopBar([...TOP_BAR_PAGES].reverse().map((id) => ({ id })), undefined);
  expect(ids(bar)).toEqual(["chat", "updates", "review", "documents", "routine", "memories", "channels", "files"]);
  expect(ids(more)).toEqual(["speak", "browser", "activity", "terminal", "logs"]);
});

it("takes the owner's choice either way, but never moves Chat", () => {
  const state = { pages: { activity: true, files: false, chat: false } };
  expect(isPinned("activity", state)).toBe(true);
  expect(isPinned("files", state)).toBe(false);
  expect(isPinned("chat", state)).toBe(true);
  expect(isPinned("memories", state)).toBe(true);
  expect(isPinned("someday", undefined)).toBe(false);
});
