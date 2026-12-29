"use client";

import { ChevronRight } from "lucide-react";

import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import { formatWhen } from "@/app/app/files/shared";
import { markedDone, reviewStatusLabel, type ReviewItem, type ReviewView, type ReviewWorkflow } from "@/lib/review";
import { cn } from "@/lib/utils";

// The queue: items grouped by workflow, sorted by the agent's score, each
// row showing who wrote, what they said, and how the draft opens, so the
// obvious ones can be decided from the row.

export function ReviewList({
  items,
  workflows,
  selectedId,
  onSelect,
  view,
  onViewChange,
  needsCount,
  queueCount,
  loading,
  archived,
  archivedOpen,
  archivedLoading,
  onToggleArchived,
}: {
  items: ReviewItem[];
  workflows: ReviewWorkflow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  view: ReviewView;
  onViewChange: (view: ReviewView) => void;
  needsCount: number;
  queueCount: number;
  loading: boolean;
  /** Done's fold: items finished more than a day ago, loaded on opening. */
  archived: ReviewItem[];
  archivedOpen: boolean;
  archivedLoading: boolean;
  onToggleArchived: () => void;
}) {
  // Group in workflow order; items from a workflow that was archived still
  // show, under their own name, at the end.
  const order = new Map<string, number>(workflows.map((w, i) => [w.id, i]));
  const groups = new Map<string, { name: string; items: ReviewItem[] }>();
  for (const it of items) {
    const g = groups.get(it.workflow_id) ?? { name: it.workflow_name || "Review", items: [] };
    g.items.push(it);
    groups.set(it.workflow_id, g);
  }
  const ordered = [...groups.entries()].sort(
    ([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999),
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2">
        <ViewTab active={view === "needs"} onClick={() => onViewChange("needs")}>
          Needs you{needsCount > 0 && <span className="ml-1 text-muted-foreground">{needsCount}</span>}
        </ViewTab>
        <ViewTab active={view === "queue"} onClick={() => onViewChange("queue")}>
          In queue
          {queueCount > 0 && (
            // Keyed by the count so it pops each time something is sent.
            <span key={queueCount} className="review-count-pop ml-1 inline-block text-primary">
              {queueCount}
            </span>
          )}
        </ViewTab>
        <ViewTab active={view === "done"} onClick={() => onViewChange("done")}>
          Done
        </ViewTab>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <ReviewListSkeleton />
        ) : items.length === 0 ? (
          <p className="px-4 py-10 text-center text-[13px] text-muted-foreground">
            {view === "needs" ? "Nothing waiting on you." : view === "queue" ? "Nothing is sending right now." : "Nothing finished in the last day."}
          </p>
        ) : (
          ordered.map(([wid, g]) => (
            <section key={wid}>
              <h3 className="sticky top-0 z-10 flex items-center justify-between bg-background/95 px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">
                <span className="truncate">{g.name}</span>
                <span className="ml-2 shrink-0 tabular-nums">{g.items.length}</span>
              </h3>
              <ul>
                {g.items.map((it) => (
                  <Row key={it.id} item={it} active={it.id === selectedId} onSelect={() => onSelect(it.id)} view={view} />
                ))}
              </ul>
            </section>
          ))
        )}
        {view === "done" && !loading && (
          <section className="border-t border-border/60">
            <button
              type="button"
              onClick={onToggleArchived}
              aria-expanded={archivedOpen}
              className="flex w-full items-center justify-between px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground transition-colors hover:text-foreground"
            >
              <span className="flex items-center gap-1">
                <ChevronRight className={cn("size-3.5 transition-transform", archivedOpen && "rotate-90")} />
                Archived
              </span>
              <span className="font-normal normal-case tracking-normal tabular-nums">
                {archivedOpen && !archivedLoading ? archived.length : "Older than a day"}
              </span>
            </button>
            {archivedOpen &&
              (archivedLoading ? (
                <ReviewListSkeleton />
              ) : archived.length === 0 ? (
                <p className="px-4 pb-6 pt-1 text-center text-[13px] text-muted-foreground">Nothing archived yet.</p>
              ) : (
                <ul>
                  {archived.map((it) => (
                    <Row key={it.id} item={it} active={it.id === selectedId} onSelect={() => onSelect(it.id)} view={view} />
                  ))}
                </ul>
              ))}
          </section>
        )}
      </div>
    </div>
  );
}

/** One of the three lists: 36px tall on a phone for a thumb, the compact
 * pill where the list stands beside the item. */
function ViewTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-9 items-center whitespace-nowrap rounded-full px-3.5 text-[12px] font-medium transition-colors @3xl/page:h-auto @3xl/page:px-3 @3xl/page:py-1",
        active ? "bg-primary/10 text-foreground ring-1 ring-primary/30" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function firstLine(text: string, max = 90): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

function Row({ item, active, onSelect, view }: { item: ReviewItem; active: boolean; onSelect: () => void; view: ReviewView }) {
  const who = item.sender_name || item.sender_ref || item.title || "Someone";
  const chip = item.status !== "pending" ? reviewStatusLabel(item) : null;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? "true" : undefined}
        className={cn(
          "block w-full border-l-2 px-4 py-2.5 text-left transition-colors",
          active ? "border-l-primary bg-primary/5" : "border-l-transparent hover:bg-muted/30",
        )}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-[13px] font-semibold text-foreground">{who}</span>
          <span className="shrink-0 text-[10px] text-muted-foreground/60">{formatWhen(item.created_at)}</span>
        </div>
        {item.title && item.title !== who && (
          <div className="mt-0.5 truncate text-[12px] text-foreground/80">{item.title}</div>
        )}
        {item.original_text && <div className="mt-0.5 truncate text-[12px] text-muted-foreground">{firstLine(item.original_text)}</div>}
        <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-foreground/70">
          <span className="shrink-0">↳</span>
          <span className="min-w-0 truncate">{firstLine(item.draft)}</span>
        </div>
        {(chip || item.score !== undefined) && (
          <div className="mt-1.5 flex items-center gap-1.5">
            {chip && (
              <span className={cn("rounded-md px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-inset", itemTone(item))}>
                {chip}
              </span>
            )}
            {item.score !== undefined && view === "needs" && (
              <span className="rounded-md bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground ring-1 ring-inset ring-border">
                Score {item.score}
              </span>
            )}
          </div>
        )}
      </button>
    </li>
  );
}

/** The item's chip color: an item that was only marked done is grey, not
 * the green of a send. */
export function itemTone(item: ReviewItem): string {
  return markedDone(item) ? statusTone("skipped") : statusTone(item.status);
}

export function statusTone(status: ReviewItem["status"]): string {
  switch (status) {
    case "sent":
      return "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20";
    case "stale":
    case "revising":
    case "queued":
    case "sending":
      return "bg-amber-500/10 text-amber-300 ring-amber-500/20";
    case "failed":
      return "bg-red-500/10 text-red-300 ring-red-500/20";
    default:
      return "bg-muted/40 text-muted-foreground ring-border";
  }
}

/** The list's first load: a workflow heading and five rows in the row's own
 * layout (who, when, the message, the draft), greyed out where the items
 * will land. */
const REVIEW_ROWS: Array<[number, number, number]> = [
  [104, 84, 70],
  [72, 62, 88],
  [128, 90, 54],
  [88, 48, 76],
  [96, 76, 60],
];

export function ReviewListSkeleton() {
  return (
    <SkeletonPage label="Loading review items">
      <div className="flex items-center justify-between px-4 pb-1 pt-3">
        <Skeleton className="h-2.5 w-24" />
        <Skeleton className="h-2.5 w-4" />
      </div>
      {REVIEW_ROWS.map(([who, original, draft], i) => (
        <div key={i} className="border-l-2 border-l-transparent px-4 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3" style={{ width: who }} />
            <Skeleton className="h-2.5 w-8" />
          </div>
          <Skeleton className="mt-2 h-2.5" style={{ width: `${original}%` }} />
          <Skeleton className="mt-2 h-2.5" style={{ width: `${draft}%` }} />
        </div>
      ))}
    </SkeletonPage>
  );
}
