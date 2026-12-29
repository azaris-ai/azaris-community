import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";

/** The tree's first load: the section rail, then a section's pane in its
 * own layout (the title, the one-line blurb, six file rows), greyed out
 * where the files will land; the editor column stays empty as it does
 * before a file is picked. */
const FILE_ROWS: Array<[number, number]> = [
  [72, 150],
  [96, 112],
  [56, 168],
  [88, 96],
  [112, 140],
  [64, 124],
];

export function FilesSkeleton() {
  return (
    <SkeletonPage
      label="Loading files"
      className="flex min-h-0 flex-1 flex-col @2xl:flex-row"
    >
      <div className="flex shrink-0 gap-1 overflow-hidden border-b border-border px-2 py-1.5 @2xl:w-36 @5xl:w-44 @2xl:flex-col @2xl:border-b-0 @2xl:border-r @2xl:py-3">
        {[56, 48, 64, 40, 72].map((width, i) => (
          <div key={i} className="px-2 py-2">
            <Skeleton className="h-3" style={{ width }} />
          </div>
        ))}
      </div>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-full shrink-0 flex-col @2xl:w-60 @5xl:w-80 @2xl:border-r @2xl:border-border">
          <div className="px-4 pb-2 pt-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-2.5 h-3 w-[85%]" />
          </div>
          <ul className="px-2 pb-3">
            {FILE_ROWS.map(([name, purpose], i) => (
              <li key={i} className="flex items-start gap-2.5 px-2 py-2">
                <Skeleton className="mt-0.5 size-3.5 rounded-sm" />
                <span className="min-w-0 flex-1">
                  <Skeleton className="h-3" style={{ width: name }} />
                  <Skeleton className="mt-1.5 h-2.5" style={{ width: purpose }} />
                </span>
              </li>
            ))}
          </ul>
        </aside>
        <main className="hidden min-w-0 flex-1 @2xl:block" />
      </div>
    </SkeletonPage>
  );
}
