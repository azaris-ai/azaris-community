import { cn } from "@/lib/utils";

// What the agent's pages carry for the owner, wherever a page is drawn: the
// header's tabs and ⋯, the phone's chips and its More sheet.

export interface TabSignals {
  /** Review items waiting on the owner. */
  reviewCount: number;
  /** Updates the owner hasn't seen. */
  updatesCount: number;
  /** A routine that is on and whose last run failed. */
  routineNeedsYou: boolean;
}

const COUNT_BADGE =
  "inline-flex items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground";

// The phone's chips and rows have larger text, so their badge is a size up.
const SIZES = {
  tab: { count: "min-w-4 px-1 text-[10px] leading-4", dot: "size-1.5" },
  chip: { count: "min-w-[18px] px-1.5 text-[11px] leading-[18px]", dot: "size-2" },
} as const;

/** The words for a page's signal, or null when it has none. */
export function signalLabel(id: string, s: TabSignals): string | null {
  if (id === "review" && s.reviewCount > 0) return `${s.reviewCount} to review`;
  if (id === "updates" && s.updatesCount > 0) return `${s.updatesCount} new`;
  if (id === "routine" && s.routineNeedsYou) return "A routine failed";
  return null;
}

/** What a page carries for the owner, on the bar or in ⋯: Review's count of
 * items waiting, Updates' count of new ones, Routine's dot for a failure. */
export function TabSignal({
  id,
  reviewCount,
  updatesCount,
  routineNeedsYou,
  size = "tab",
}: TabSignals & { id: string; size?: keyof typeof SIZES }) {
  const label = signalLabel(id, { reviewCount, updatesCount, routineNeedsYou });
  if (!label) return null;
  if (id === "routine") {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={cn("shrink-0 rounded-full bg-red-400", SIZES[size].dot)}
      />
    );
  }
  const count = id === "review" ? reviewCount : updatesCount;
  return (
    <span aria-label={label} className={cn(COUNT_BADGE, SIZES[size].count)}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** What ⋯ (the phone's More) carries for the pages inside it, so moving
 * Review, Updates or Routine off the bar never hides what's waiting there:
 * a dot, blue for a count and red for a failed routine, and its words. */
export function moreSignal(
  inside: readonly { id: string }[],
  s: TabSignals,
): { dot: string | null; label: string } {
  const has = (id: string) => inside.some((p) => p.id === id);
  const review = has("review") ? s.reviewCount : 0;
  const updates = has("updates") ? s.updatesCount : 0;
  const routineFailed = s.routineNeedsYou && has("routine");
  return {
    dot: review > 0 || updates > 0 ? "bg-primary" : routineFailed ? "bg-red-400" : null,
    label: [
      "More pages",
      review > 0 && `${review} to review`,
      updates > 0 && `${updates} new updates`,
      routineFailed && "a routine failed",
    ]
      .filter(Boolean)
      .join(", "),
  };
}
