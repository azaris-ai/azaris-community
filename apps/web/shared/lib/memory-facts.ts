// Pure helpers behind the Memories page: the learned facts' time filter, the
// folding of near-duplicates into one row, and the notebook change card's
// wording.

import type { NotebookFiles } from "@/lib/memories";
import type { Conclusion } from "@/lib/learned-facts";
import type { LearningEvent, LearningEventStatus } from "@/lib/types";

export type TimeFilter = "all" | "today" | "week";

export const TIME_FILTERS: ReadonlyArray<{ value: TimeFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "today", label: "Today" },
  { value: "week", label: "This week" },
];

/** "Today" is since local midnight; "This week" is the last seven days. */
export function inTimeFilter(createdAt: string, filter: TimeFilter, now: Date = new Date()): boolean {
  if (filter === "all") return true;
  const then = new Date(createdAt).getTime();
  if (Number.isNaN(then)) return false;
  if (filter === "today") return then >= localMidnight(now);
  return then >= now.getTime() - WEEK_MS;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function localMidnight(now: Date): number {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return midnight.getTime();
}

// The list can run to hundreds of facts, so it is shown under three day
// headers that stay put while the list scrolls: where you are in it is always
// on screen. The cuts are the time filter's: Today since local
// midnight, This week the last seven days, Earlier the rest.
export type DayKey = "today" | "week" | "earlier";

export const DAY_LABELS: Readonly<Record<DayKey, string>> = {
  today: "Today",
  week: "This week",
  earlier: "Earlier",
};

/** Which header a fact sits under. An unreadable date is Earlier: it can't
 * claim to be recent. */
export function dayOf(createdAt: string, now: Date = new Date()): DayKey {
  const then = new Date(createdAt).getTime();
  if (Number.isNaN(then)) return "earlier";
  if (then >= localMidnight(now)) return "today";
  if (then >= now.getTime() - WEEK_MS) return "week";
  return "earlier";
}

export interface DaySection {
  key: DayKey;
  label: string;
  groups: FactGroup[];
}

/** The rows under their day headers, in order, keeping the rows' own order
 * inside each; a day with no rows has no header. A row's day is its newest
 * version's: that is the date shown on it. */
export function daySections(groups: ReadonlyArray<FactGroup>, now: Date = new Date()): DaySection[] {
  const byDay: Record<DayKey, FactGroup[]> = { today: [], week: [], earlier: [] };
  for (const group of groups) byDay[dayOf(group.newest.created_at, now)].push(group);
  return (["today", "week", "earlier"] as const)
    .filter((key) => byDay[key].length > 0)
    .map((key) => ({ key, label: DAY_LABELS[key], groups: byDay[key] }));
}

/** The line under a row that has older versions folded into it: "Said 2
 * other ways since 52m ago". Nothing when the row is the only version. */
export function foldNote(group: FactGroup, when: (iso: string) => string): string | null {
  const n = group.others.length;
  if (n === 0) return null;
  return `Said ${n} other ${n === 1 ? "way" : "ways"} since ${when(oldestOf(group).created_at)}`;
}

// A corrected or rephrased fact is added instead of updating the old one, so
// the same thing shows up several ways within an hour ("Fernway has a free
// tier", then the same with the Plus plan and its price). Folding
// compares the words that carry meaning: short words and these function words
// are dropped before comparing.
const STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "from", "this", "has", "have", "are", "was",
  "per", "month", "year", "owner", "user", "their", "they", "its", "into", "about",
]);

/** The comparable words of a fact, peer ids and punctuation gone. Prices keep
 * their digits ("$7.99", "$59"): a fact about the same thing at a different
 * price is a different fact. */
export function factTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    // The owner's and the agents' ids, which say who, not what. A contact's
    // id stays: two colleagues are two people, and their facts never fold.
    .replace(/\b(user|agent|owner)-[0-9a-f]{12}\b/g, " ")
    .replace(/[^\p{L}\p{N}$.,]+/gu, " ");
  const out = new Set<string>();
  for (const raw of cleaned.split(/\s+/)) {
    const word = raw.replace(/^[.,]+|[.,]+$/g, "");
    if (word.length < 3 || STOPWORDS.has(word)) continue;
    out.add(word);
  }
  return out;
}

const MIN_SHARED_WORDS = 3;

/**
 * Whether an older fact can sit folded under a shown row without hiding
 * anything: every content word of the older fact must already be in the row,
 * and they must share at least three. So a version never says something the
 * visible row doesn't, a one-word swap ("Tuesdays" / "Thursdays", "Denver" /
 * "Austin", "soccer" / "violin") can never fold, and a two-word fact ("Uses
 * Asana.") stays its own row. Rewordings that each add a word stay as two
 * rows: when unsure, the list shows both.
 */
export function foldsUnder(older: Set<string>, shown: Set<string>): boolean {
  if (older.size < MIN_SHARED_WORDS) return false;
  for (const word of older) if (!shown.has(word)) return false;
  return true;
}

export interface FactGroup {
  /** The row shown: the newest version. */
  newest: Conclusion;
  /** Older versions of the same fact, newest first. */
  others: Conclusion[];
}

function createdMs(c: Conclusion): number {
  const t = new Date(c.created_at).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/** Newest first: each fact joins the first shown row that already says
 * everything it says (foldsUnder), else starts its own row. The row a
 * customer sees is the newest wording, and never hides a detail. */
export function foldFacts(facts: ReadonlyArray<Conclusion>): FactGroup[] {
  const sorted = [...facts].sort((a, b) => createdMs(b) - createdMs(a));
  const groups: { group: FactGroup; tokens: Set<string> }[] = [];
  for (const fact of sorted) {
    const tokens = factTokens(fact.content);
    // Never across views: a shared fact and one agent's own are different
    // records, forgotten apart.
    const home = groups.find(
      (g) =>
        g.group.newest.scope === fact.scope &&
        g.group.newest.agent_id === fact.agent_id &&
        foldsUnder(tokens, g.tokens),
    );
    if (home) home.group.others.push(fact);
    else groups.push({ group: { newest: fact, others: [] }, tokens });
  }
  return groups.map((g) => g.group);
}

/** A group shows when any of its versions matches the search. */
export function groupMatches(group: FactGroup, needle: string, render: (c: Conclusion) => string): boolean {
  if (!needle) return true;
  const n = needle.toLowerCase();
  return [group.newest, ...group.others].some((c) => render(c).toLowerCase().includes(n));
}

/** The oldest version's timestamp, for "since 52m ago". */
export function oldestOf(group: FactGroup): Conclusion {
  return group.others.length ? group.others[group.others.length - 1] : group.newest;
}

// The runtime logs a notebook write as `Saved user profile: “…”` or
// `Saved memory: “…”`. The card already says who wrote what and where, so the
// text alone is what the customer reads.
const SUMMARY_PREFIX_RE = /^\s*Saved (?:user profile|memory)\s*:\s*/i;

export function changeText(summary: string | undefined, fallback: string): string {
  if (!summary) return fallback;
  let text = summary.replace(SUMMARY_PREFIX_RE, "").trim();
  if (/^[“"']/.test(text) && /[”"'…]$/.test(text)) {
    text = text.replace(/^[“"']/, "").replace(/[”"']$/, "");
  }
  return text || fallback;
}

// Named after the buttons that put them there: an undone change reads
// "Undone" and a cleared one "Cleared". "Kept" is history.
export const LEARNING_STATUS_LABELS: Record<LearningEventStatus, string> = {
  needs_review: "Applied",
  pinned: "Kept",
  dismissed: "Cleared",
  reverted: "Undone",
};

/** What the agent did, by the file it wrote to. */
export function changeVerb(displayPath: string): string {
  const lower = displayPath.toLowerCase();
  if (lower.endsWith("user.md")) return "noted about you";
  if (lower.endsWith("memory.md")) return "wrote a note";
  return `updated ${displayPath}`;
}

/**
 * Whether the note a change card describes is still in the notebook. A later
 * write can remove it (the agent merging older notes to make room, or the
 * owner clearing a file), and the card would go on saying "Already saved"
 * with an Undo that restores an old revision over the current file. The
 * runtime's summary can be cut short with an ellipsis, so a shortened text
 * matches on what is left of it. No summary means nothing to check: present.
 */
export function noteStillPresent(text: string, notes: ReadonlyArray<string>): boolean {
  const wanted = normalizeNote(text.replace(/(\.\.\.|…)\s*$/, ""));
  if (!wanted) return true;
  return notes.some((note) => normalizeNote(note).includes(wanted));
}

function normalizeNote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[“”"']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether a change card's note is still in the file it was written to. Only
 * a card that names one saved note ("Saved memory: …", "Saved user profile:
 * …") is judged: "Removed memory: …" is meant to be gone and its Undo puts
 * the note back, and "Saved 3 entries" or "Updated … (+1 −1)" name nothing to
 * look for. Only that note's own file counts: a USER.md note is looked for in
 * USER.md, a MEMORY.md note in MEMORY.md. A file that wasn't read live (null),
 * an unknown file, or no files at all (the notebook query failed) means the
 * note is taken as present, so a partial read never costs a card its Undo
 *.
 */
export function notePresentIn(displayPath: string, summary: string | undefined, files: NotebookFiles | null): boolean {
  if (!files || !summary || !SUMMARY_PREFIX_RE.test(summary)) return true;
  const lower = displayPath.toLowerCase();
  const entries = lower.endsWith("user.md") ? files.user : lower.endsWith("memory.md") ? files.memory : undefined;
  if (entries === undefined || entries === null) return true;
  return noteStillPresent(changeText(summary, ""), entries);
}

/**
 * Whether there is still something for a change card's Undo to undo. An app
 * that keeps the notes a change added and removed is judged by them, else by
 * the one note the summary names.
 */
export function changeStands(event: LearningEvent, files: NotebookFiles | null): boolean {
  if (!event.added && !event.removed) return notePresentIn(event.display_path, event.summary, files);
  const entries = event.display_path.toLowerCase().endsWith("user.md") ? files?.user : files?.memory;
  if (!entries || event.removed?.length || !event.added?.length) return true;
  return event.added.some((note) => noteStillPresent(note, entries));
}
