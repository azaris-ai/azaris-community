// What the chat composer remembers per agent, in the viewer's browser: the
// unsent draft (so leaving for another tab and coming back doesn't lose
// it) and the prompts already sent (so the arrow keys can walk back through
// them, shell-style). Both are conveniences, never blocking: every read
// and write tolerates missing or blocked storage.

const DRAFT_PREFIX = "azaris:chat:draft:";
const HISTORY_PREFIX = "azaris:chat:history:";
export const HISTORY_LIMIT = 50;

export function draftKey(agentId: string): string {
  return DRAFT_PREFIX + agentId;
}

export function historyKey(agentId: string): string {
  return HISTORY_PREFIX + agentId;
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readDraft(agentId: string): string {
  try {
    return storage()?.getItem(draftKey(agentId)) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(agentId: string, text: string): void {
  try {
    const s = storage();
    if (!s) return;
    if (text === "") s.removeItem(draftKey(agentId));
    else s.setItem(draftKey(agentId), text);
  } catch {
    // Private mode or a full store: the draft simply doesn't persist.
  }
}

export function parseHistory(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && x !== "");
  } catch {
    return [];
  }
}

/** Oldest first; the last entry is the most recent prompt. */
export function readHistory(agentId: string): string[] {
  try {
    return parseHistory(storage()?.getItem(historyKey(agentId)));
  } catch {
    return [];
  }
}

/** Appends a sent prompt: trimmed, empty skipped, a repeat of the latest
 * collapsed, and the list capped at HISTORY_LIMIT from the old end. */
export function pushHistory(list: string[], prompt: string): string[] {
  const trimmed = prompt.trim();
  if (trimmed === "") return list;
  if (list[list.length - 1] === trimmed) return list;
  const next = [...list, trimmed];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

export function recordPrompt(agentId: string, prompt: string): void {
  try {
    const s = storage();
    if (!s) return;
    const next = pushHistory(parseHistory(s.getItem(historyKey(agentId))), prompt);
    s.setItem(historyKey(agentId), JSON.stringify(next));
  } catch {
    // As above.
  }
}

/** Is the caret on the first visual line's text row (no newline before it)? */
export function caretOnFirstLine(value: string, caret: number): boolean {
  return !value.slice(0, Math.max(0, caret)).includes("\n");
}

/** Is the caret on the last line (no newline after it)? */
export function caretOnLastLine(value: string, caret: number): boolean {
  return !value.slice(Math.max(0, caret)).includes("\n");
}

export interface HistoryStep {
  /** -1 = not browsing (the live draft); 0 = most recent prompt; higher = older. */
  index: number;
  text: string;
}

/** One step through history. `stash` is the draft that was in the box when
 * browsing began; stepping past the newest entry returns to it. */
export function stepHistory(
  history: string[],
  index: number,
  direction: "older" | "newer",
  stash: string,
): HistoryStep | null {
  if (history.length === 0) return null;
  if (direction === "older") {
    const next = Math.min(index + 1, history.length - 1);
    if (next === index) return null;
    return { index: next, text: history[history.length - 1 - next] };
  }
  if (index < 0) return null;
  const next = index - 1;
  if (next < 0) return { index: -1, text: stash };
  return { index: next, text: history[history.length - 1 - next] };
}
