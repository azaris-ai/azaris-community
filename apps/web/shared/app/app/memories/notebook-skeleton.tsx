import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";

/** The notebook before it is read: five ruled note lines, greyed out where
 * the notes will land, under the column's real heading. */
const NOTE_WIDTHS = [86, 54, 92, 40, 72];

export function NotebookSkeleton() {
  return (
    <SkeletonPage label="Loading memories">
      <ul className="divide-y divide-border/60 border-y border-border/60">
        {NOTE_WIDTHS.map((width, i) => (
          <li key={i} className="flex items-start gap-3 py-3 pl-1 pr-2">
            <span className="mt-2.25 size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
            <Skeleton className="h-3.5" style={{ width: `${width}%` }} />
          </li>
        ))}
      </ul>
    </SkeletonPage>
  );
}
