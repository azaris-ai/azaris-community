import { markdownToPlain } from "@/lib/markdown-plain";
import type { ChatSessionSummary } from "@/lib/types";

// Search chats. The sidebar's box filters the list it has at once: the open
// agent's chats, by title and newest message. A moment later the server's
// search adds what the list can't see: chats matched anywhere in their
// messages, this agent's and every other agent's, each with the text around
// its match.

/** The shortest query the server searches (it refuses one character). */
export const CHAT_SEARCH_MIN = 2;
/** Keystrokes settle this long before the server is asked. */
export const CHAT_SEARCH_DEBOUNCE_MS = 250;

/** One conversation the server matched. */
export interface ChatSearchHit {
  agent_id: string;
  session_key: string;
  title: string;
  /** Its first message: the label of an untitled chat. */
  preview: string;
  updated_at: string;
  archived: boolean;
  title_match: boolean;
  /** The text around the match in the newest matching message. Absent when
   * only the title matched. */
  snippet?: string;
  snippet_role?: "user" | "assistant" | string;
}

/** A hit's row label, as sessionLabel reads a listed chat. */
export function hitLabel(h: Pick<ChatSearchHit, "title" | "preview">): string {
  return h.title.trim() || markdownToPlain(h.preview).trim() || "Conversation";
}

/** The match, as one plain line that starts just before it: the sidebar's
 * second line is narrow, so the word must come early or it is cut off. */
export function snippetLine(snippet: string, query: string, lead = 24): string {
  const text = markdownToPlain(snippet).replace(/\s+/g, " ").trim();
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (at <= lead) return text;
  // Start on a word boundary inside the lead, when there is one.
  let from = at - lead;
  const space = text.indexOf(" ", from);
  if (space !== -1 && space < at) from = space + 1;
  return `…${text.slice(from)}`;
}

/** The server's hits sorted against the lists the sidebar has for the open
 * agent. `matched` is every listed chat the server matched (its word may
 * be further back than the newest message the list carries), `snippets`
 * the line around the match for those, by session key; `unlisted` are this
 * agent's hits no list holds (past the list's cap); `elsewhere` are other
 * agents' hits, as the server ordered them (newest first). */
export function sortSearchHits(
  hits: ChatSearchHit[],
  agentId: string,
  list: ChatSessionSummary[],
  archived: ChatSessionSummary[],
  query: string,
): {
  snippets: Map<string, string>;
  matched: Set<string>;
  unlisted: ChatSearchHit[];
  elsewhere: ChatSearchHit[];
} {
  const snippets = new Map<string, string>();
  const matched = new Set<string>();
  const unlisted: ChatSearchHit[] = [];
  const elsewhere: ChatSearchHit[] = [];
  const listed = new Set([...list, ...archived].map((s) => s.session_key));
  for (const h of hits) {
    if (h.agent_id !== agentId) {
      elsewhere.push(h);
      continue;
    }
    if (!listed.has(h.session_key)) {
      unlisted.push(h);
      continue;
    }
    matched.add(h.session_key);
    if (h.snippet) snippets.set(h.session_key, snippetLine(h.snippet, query));
  }
  return { snippets, matched, unlisted, elsewhere };
}
