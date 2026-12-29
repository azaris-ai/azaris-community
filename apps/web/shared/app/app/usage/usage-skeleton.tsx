import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";

/** The first read's stand-in: the four tiles, the daily chart's card and one
 * breakdown, in the page's own layout and greyed out. Drawn for the metered
 * arrangement; a flat-rate plan's page has the same four tiles. */
const DAY_HEIGHTS = [30, 55, 40, 80, 50, 35, 70, 45, 60, 25, 65, 50, 85, 40];
const BREAKDOWN_ROWS: Array<[number, number]> = [
  [96, 60],
  [72, 34],
  [120, 18],
];

export function UsageSkeleton() {
  return (
    <SkeletonPage label="Reading usage" className="space-y-8">
      <section className="grid grid-cols-2 gap-3 @xl/page:grid-cols-4">
        {[
          [80, 64, 112],
          [48, 56, 96],
          [56, 32, 0],
          [88, 48, 0],
        ].map(([label, value, hint], i) => (
          <div key={i} className="rounded-xl border border-border bg-card/40 p-4">
            <Skeleton className="h-2.5" style={{ width: label }} />
            <Skeleton className="mt-3 h-5" style={{ width: value }} />
            {hint > 0 && <Skeleton className="mt-2 h-2.5" style={{ width: hint }} />}
          </div>
        ))}
      </section>
      <section>
        <Skeleton className="mb-3 h-2.5 w-44" />
        <div className="rounded-xl border border-border bg-card/40 p-4">
          {/* The scale-top label and the day readout's row. */}
          <div className="mb-1.5 flex h-4 items-end">
            <Skeleton className="h-2.5 w-8" />
          </div>
          <div className="flex h-32 items-end gap-1.5">
            {DAY_HEIGHTS.map((height, i) => (
              <Skeleton
                key={i}
                className="flex-1 rounded-t bg-primary/15"
                style={{ height: `${height}%` }}
              />
            ))}
          </div>
        </div>
      </section>
      <section>
        <Skeleton className="mb-3 h-2.5 w-20" />
        <div className="space-y-3 rounded-xl border border-border bg-card/40 p-4">
          {BREAKDOWN_ROWS.map(([label, bar], i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-3 shrink-0" style={{ width: label }} />
              <Skeleton
                className="h-4 rounded bg-primary/15"
                style={{ width: `${bar}%` }}
              />
            </div>
          ))}
        </div>
      </section>
    </SkeletonPage>
  );
}
