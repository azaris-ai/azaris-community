// Which of an agent's pages sit on the header's bar and which wait in its ⋯
// menu. The owner moves a page with a right-click ("Remove from top bar" on a
// tab, "Add to top bar" on a ⋯ item). Only moves are kept, so a page with no
// entry follows its default. Both sides draw their pages in one order, so a
// moved page lands in its own slot, never at the end. The phone's row of pages
// follows the same choice.

/** Every page the bar, ⋯ or the phone's More can hold, in canonical order.
 * Ways to talk (channels) and Browser are phone-only pages: the desktop
 * headers draw them as buttons and never pass them in, so they change
 * nothing there. */
export const TOP_BAR_PAGES = [
  "chat",
  "speak",
  "updates",
  "review",
  "documents",
  "routine",
  "memories",
  "channels",
  "files",
  "browser",
  "activity",
  "terminal",
  "logs",
] as const;

export type TopBarPageId = (typeof TOP_BAR_PAGES)[number];

/** On the bar until the owner says otherwise. Chat is always there. The rest
 * waits in ⋯. */
export const DEFAULT_PINNED: ReadonlySet<string> = new Set<TopBarPageId>([
  "updates",
  "review",
  "documents",
  "routine",
  "memories",
  "channels",
  "files",
]);

export interface TopBarState {
  /** Page id → true (on the bar) or false (in ⋯). No entry = the default. */
  pages: Record<string, boolean>;
}

/** Whether the page sits on the bar. `state` is undefined until the
 * owner's choices arrive, and stays so if they can't be read: the defaults. */
export function isPinned(id: string, state: TopBarState | undefined): boolean {
  if (id === "chat") return true;
  const override = state?.pages[id];
  if (typeof override === "boolean") return override;
  return DEFAULT_PINNED.has(id);
}

function rank(id: string): number {
  const i = (TOP_BAR_PAGES as readonly string[]).indexOf(id);
  return i === -1 ? TOP_BAR_PAGES.length : i;
}

/** The pages this account can see, split into the bar and ⋯, each in
 * canonical order. Pages it lacks are not passed in, so they land in neither. */
export function splitTopBar<T extends { id: string }>(
  pages: readonly T[],
  state: TopBarState | undefined,
): { bar: T[]; more: T[] } {
  const bar: T[] = [];
  const more: T[] = [];
  for (const page of [...pages].sort((a, b) => rank(a.id) - rank(b.id))) {
    (isPinned(page.id, state) ? bar : more).push(page);
  }
  return { bar, more };
}
