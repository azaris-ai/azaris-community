import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";

/** The first read's stand-in: three cards in the card's own layout (title,
 * schedule, state, prompt, the meta row, the actions), greyed out, where the
 * routines will land. */
const ROUTINE_CARDS: Array<[number, number, number]> = [
  [160, 96, 60],
  [112, 84, 0],
  [200, 100, 76],
];

export function RoutinesSkeleton() {
  return (
    <SkeletonPage label="Reading routines" className="space-y-3">
      {ROUTINE_CARDS.map(([name, line1, line2], i) => (
        <div key={i} className="rounded-xl border border-border bg-card/40 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Skeleton className="h-3.5" style={{ width: name }} />
              <Skeleton className="mt-2.5 h-3 w-36" />
            </div>
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <div className="mt-3 space-y-2">
            <Skeleton className="h-3" style={{ width: `${line1}%` }} />
            {line2 > 0 && <Skeleton className="h-3" style={{ width: `${line2}%` }} />}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-28" />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-3">
            {[68, 60, 52, 64].map((width, j) => (
              <Skeleton key={j} className="h-7 rounded-lg" style={{ width }} />
            ))}
          </div>
        </div>
      ))}
    </SkeletonPage>
  );
}
