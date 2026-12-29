import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";

/** The first read's stand-in: the log pane with a dozen lines of varying
 * length, greyed out, where the tail will land. */
const LOG_LINES = [62, 78, 40, 70, 54, 84, 30, 66, 74, 48, 58, 36];

export function LogsSkeleton() {
  return (
    <SkeletonPage
      label="Reading runtime"
      className="h-full space-y-2 rounded-xl border border-border/80 bg-card p-4 dark:bg-[#0b0f17]"
    >
      {LOG_LINES.map((width, i) => (
        <Skeleton key={i} className="h-3" style={{ width: `${width}%` }} />
      ))}
    </SkeletonPage>
  );
}
