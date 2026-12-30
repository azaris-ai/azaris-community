// A settled reply's work, folded. While the agent works its steps stay open
// on the rail; once the reply is over they fold into one line above the
// answer — "Worked for 42s · checked your email and ran a command" — that
// opens them again. Only the steps fold. The agent's own text stays
// where it is, so a line it wrote between two tool calls is never hidden,
// and a reopened reply (steps kept, offsets not) folds the same way.

import type { SegmentGroup } from "@/lib/chat-segments";
import { donePhrase } from "@/lib/tool-narration";

export type TraceItem = Extract<SegmentGroup, { kind: "trace" }>["items"][number];

/** "7s" / "1m 12s" / "1h 5m". */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

/**
 * The groups with every trace group lifted out: `before` is what came ahead
 * of the first step, `after` everything else in order (text, approvals,
 * questions), and `items` the steps as one rail. Null when there are none.
 */
export function foldWork(groups: SegmentGroup[]): {
  before: SegmentGroup[];
  items: TraceItem[];
  after: SegmentGroup[];
} | null {
  const first = groups.findIndex((g) => g.kind === "trace");
  if (first < 0) return null;
  return {
    before: groups.slice(0, first),
    items: groups.flatMap((g) => (g.kind === "trace" ? g.items : [])),
    after: groups.slice(first).filter((g) => g.kind !== "trace"),
  };
}

/** Calls a long run of steps shows at its end. */
const BRIEF_CALLS = 4;

/**
 * A run of steps cut to what matters while it goes on: its latest calls, and
 * any earlier one that is still running or failed. `hidden` holds the ids of
 * the other calls. Thoughts from before the last of those go with them. A
 * single call is never hidden: the button for it takes the same room.
 */
export function briefWork(items: TraceItem[], brief: boolean): { shown: TraceItem[]; hidden: Set<string> } {
  const calls = items.flatMap((item) => (item.kind === "tools" ? item.calls : []));
  const over = calls.slice(0, -BRIEF_CALLS).filter((call) => call.status !== "running" && !call.failed);
  if (!brief || over.length < 2) return { shown: items, hidden: new Set() };
  const hidden = new Set(over.map((call) => call.id));
  const cut = Math.max(...items.map((item, i) => (item.kind === "tools" && item.calls.some((call) => hidden.has(call.id)) ? i : -1)));
  return {
    shown: items.filter((item, i) => (item.kind === "thought" ? i > cut : item.calls.some((call) => !hidden.has(call.id)))),
    hidden,
  };
}

/** "a", "a and b", "a, b and c", "a, b and 3 more". */
function joinPhrases(phrases: string[]): string {
  if (phrases.length <= 1) return phrases[0] ?? "";
  if (phrases.length > 3) return `${phrases[0]}, ${phrases[1]} and ${phrases.length - 2} more`;
  return `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * The folded line: how long the turn took, then what it did in the trace's
 * own receipt words, each named once. Call by call, not batch by batch: a
 * batch is titled by its last call, which would leave out the email a
 * command followed. A turn that only thought says so.
 */
export function workSummary(items: TraceItem[], seconds?: number): string {
  const seen = new Set<string>();
  const phrases: string[] = [];
  for (const item of items) {
    if (item.kind !== "tools") continue;
    for (const call of item.calls) {
      const phrase = donePhrase([call]);
      if (!seen.has(phrase)) {
        seen.add(phrase);
        phrases.push(phrase);
      }
    }
  }
  const did = phrases.length > 0 ? joinPhrases(phrases.map((p, i) => (i === 0 ? p : lowerFirst(p)))) : "";
  const lead = seconds && seconds > 0 ? `${did ? "Worked" : "Thought"} for ${formatElapsed(seconds)}` : "";
  if (lead && did) return `${lead} · ${lowerFirst(did)}`;
  return lead || did || "Thought";
}

/** Longest gap read as one turn's work; past it the reply was something
 * else (a late recovery, a message that sat unanswered). */
const MAX_TURN_SECONDS = 6 * 60 * 60;

/**
 * How long a stored reply worked: from the message it answered to the
 * reply's own save, both server times. Unknown (undefined) when it did not
 * answer a message the customer sent, or the gap is not one turn's.
 */
export function storedWorkSeconds(askedAt: number | undefined, repliedAt: number | undefined): number | undefined {
  if (!askedAt || !repliedAt) return undefined;
  const seconds = Math.round((repliedAt - askedAt) / 1000);
  return seconds > 0 && seconds <= MAX_TURN_SECONDS ? seconds : undefined;
}
