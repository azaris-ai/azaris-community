// Suggested replies: after a reply, a few short things the owner might say
// next sit above the message box as buttons. The agent writes them at the end of the reply
// it is writing anyway, so there is no second
// model call. The platform takes them out of the reply's text and sends one
// "suggestions" frame before the turn ends.
//
// On unless turned off in Settings → Preferences. Like the other rows
// there, the choice belongs to this browser: while it is off, turns ask for
// none (suggest_replies in the run request) and any that come are not shown.

import { useSyncExternalStore } from "react";

import { isFeatureEnabled } from "@/lib/features";

export const SUGGESTED_REPLIES_STORAGE_KEY = "azaris.chat.suggested-replies";
const CHANGE_EVENT = "azaris:suggested-replies";

/** The most buttons shown, as the platform sends at most. */
export const MAX_SUGGESTIONS = 3;
const MAX_SUGGESTION_CHARS = 120;

/** Whether this browser shows suggested replies. On unless turned off,
 * where the suggestedReplies flag is on. */
export function readSuggestedReplies(): boolean {
  if (!isFeatureEnabled("suggestedReplies")) return false;
  try {
    return window.localStorage.getItem(SUGGESTED_REPLIES_STORAGE_KEY) !== "off";
  } catch {
    // Storage unavailable (or no window): keep the default.
    return true;
  }
}

export function writeSuggestedReplies(on: boolean): void {
  try {
    window.localStorage.setItem(SUGGESTED_REPLIES_STORAGE_KEY, on ? "on" : "off");
  } catch {
    // Storage may be unavailable in this browser.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

export function useSuggestedReplies(): boolean {
  return useSyncExternalStore(subscribe, readSuggestedReplies, () => false);
}

/** A frame's suggestions as buttons: strings only, trimmed, no blanks,
 * repeats, slash commands or overlong lines, at most MAX_SUGGESTIONS. */
export function cleanSuggestions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    // A press sends the text through the composer, where "/restart" or
    // "/new" would run a command instead of saying something.
    // Counted in characters, as the platform counts them (not UTF-16 units).
    if (!text || text.startsWith("/") || Array.from(text).length > MAX_SUGGESTION_CHARS) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

/** The buttons to show under a conversation: the last message's
 * suggestions, when it is a finished reply from the agent. */
export function lastReplySuggestions(
  messages: readonly { role: string; streaming?: boolean; suggestions?: string[] }[],
): string[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant" || last.streaming) return [];
  return last.suggestions ?? [];
}

/** messages with no suggested replies on them, for a copy kept to paint
 * the conversation again later: buttons from then would be stale. The
 * same array when none has any. */
export function withoutSuggestions<T extends { suggestions?: string[] }>(messages: T[]): T[] {
  if (!messages.some((m) => m.suggestions)) return messages;
  return messages.map((m) => {
    if (!m.suggestions) return m;
    const { suggestions: _dropped, ...rest } = m;
    return rest as T;
  });
}
