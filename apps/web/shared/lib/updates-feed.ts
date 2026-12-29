// Pure helpers behind the Updates tab: the feed of what an agent did on its
// own. A card is one proactive message: a routine's output or a note the
// agent sent its owner.

export type UpdateKind = "routine" | "note";

export interface UpdateCard {
  id: string;
  kind: UpdateKind;
  /** The routine's name, or "Note from <Agent>". */
  title: string;
  body: string;
  /** When it happened: the routine's fire time when known, else when the
   * message landed. ISO. */
  at: string;
  /** Written after the owner last looked. */
  unread: boolean;
}

// The feed is grouped by day so a long one has a shape: Today, Yesterday,
// the rest of the week, then older by month.
export type FeedDayKey = "today" | "yesterday" | "week" | "older";

export interface FeedSection {
  key: FeedDayKey;
  label: string;
  cards: UpdateCard[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

function localMidnight(d: Date): number {
  const m = new Date(d);
  m.setHours(0, 0, 0, 0);
  return m.getTime();
}

/** Which header a card sits under. An unreadable date is older: it can't
 * claim to be today. */
export function feedDayOf(at: string, now: Date = new Date()): FeedDayKey {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return "older";
  const midnight = localMidnight(now);
  if (t >= midnight) return "today";
  if (t >= midnight - DAY_MS) return "yesterday";
  if (t >= midnight - 6 * DAY_MS) return "week";
  return "older";
}

const FEED_LABELS: Record<FeedDayKey, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "Earlier this week",
  older: "Older",
};

/** The cards under their day headers, in order, keeping the cards' own
 * order inside each; a day with no cards has no header. */
export function feedSections(cards: ReadonlyArray<UpdateCard>, now: Date = new Date()): FeedSection[] {
  const byDay: Record<FeedDayKey, UpdateCard[]> = { today: [], yesterday: [], week: [], older: [] };
  for (const card of cards) byDay[feedDayOf(card.at, now)].push(card);
  return (["today", "yesterday", "week", "older"] as const)
    .filter((key) => byDay[key].length > 0)
    .map((key) => ({ key, label: FEED_LABELS[key], cards: byDay[key] }));
}

/** The time a card shows: the clock for today and yesterday (the header
 * says which day), the weekday and clock this week, the date before. */
export function feedWhen(at: string, now: Date = new Date()): string {
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return "";
  const time = t.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  switch (feedDayOf(at, now)) {
    case "today":
    case "yesterday":
      return time;
    case "week":
      return `${t.toLocaleDateString(undefined, { weekday: "short" })}, ${time}`;
    default:
      return t.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
}
