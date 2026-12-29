"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox } from "lucide-react";

import { useToast } from "@/app/_components/toast";
import { ApiError } from "@/lib/api";
import {
  itemInFlight,
  reviewItemOptions,
  reviewItemsOptions,
  reviewRecipientsOptions,
  reviewSummaryOptions,
  reviewWorkflowsOptions,
} from "@/lib/queries/review";
import { queryKeys } from "@/lib/query-keys";
import {
  inQueue,
  isOpenItem,
  markedDone,
  mayHaveRecipients,
  newRecipientsFrom,
  recipientsToConfirm,
  sendTarget,
  type ReviewDecideInput,
  type ReviewItem,
  type ReviewView,
} from "@/lib/review";
import { decideReviewItem, sendReviewItem } from "@/lib/review-api";
import { cn } from "@/lib/utils";
import { ReviewItemPane } from "./review-item";
import { ReviewList } from "./review-list";
import { NewRecipientsDialog } from "./new-recipients-dialog";
import { REVIEW_DRAFT_ID, REVIEW_REVISE_ID, useReviewHotkeys } from "./use-review-hotkeys";

// Review: the drafts the agent staged, one decision at a time. Queue on the
// left grouped by workflow, the item on the right; decide and the next one
// loads. Each app reads and decides through its own review-api.ts.

const UNDO_MS = 10_000;

const failure = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

export function ReviewScreen({
  agentId,
  agentName,
  empty,
  onDecided,
  onOpenChat,
}: {
  agentId: string;
  /** The name of one of the owner's agents, for an item handed to it. */
  agentName?: (id: string) => string | undefined;
  /** What stands on the page before there has been anything to review. */
  empty: ReactNode;
  /** After a decision, for counts the app shows elsewhere. */
  onDecided?: () => void;
  /** Opens the chat an item came from, where the app keeps it. */
  onOpenChat?: (sessionKey: string) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();

  // Needs you: waiting on the owner, failed sends included. In queue:
  // approved and being sent (the Undo window, then the platform or the
  // agent posting it). Done: sent, skipped or expired in the last 24
  // hours; older ones fold into Archived under it.
  const [view, setView] = useState<ReviewView>("needs");
  const [pickedFilter, setWorkflowFilter] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const workflowsQuery = useQuery(reviewWorkflowsOptions(agentId));
  const summaryQuery = useQuery(reviewSummaryOptions(agentId));
  const openQuery = useQuery(reviewItemsOptions(agentId, "open"));
  const doneQuery = useQuery({ ...reviewItemsOptions(agentId, "done"), enabled: view === "done" });
  const archivedQuery = useQuery({
    ...reviewItemsOptions(agentId, "archived"),
    enabled: view === "done" && archivedOpen,
  });
  const workflows = useMemo(() => workflowsQuery.data ?? [], [workflowsQuery.data]);
  // A workflow that is gone filters nothing.
  const workflowFilter = workflows.some((w) => w.id === pickedFilter) ? pickedFilter : null;
  const decided = useRef(onDecided);
  decided.current = onDecided;

  const openItems = useMemo(() => openQuery.data ?? [], [openQuery.data]);
  const needsCount = openItems.filter((it) => !inQueue(it)).length;
  const queueCount = openItems.filter(inQueue).length;
  const list = useMemo(() => {
    const base =
      view === "done"
        ? (doneQuery.data ?? [])
        : openItems.filter((it) => (view === "queue" ? inQueue(it) : !inQueue(it)));
    return workflowFilter ? base.filter((it) => it.workflow_id === workflowFilter) : base;
  }, [view, openItems, doneQuery.data, workflowFilter]);
  const archived = useMemo(() => {
    const base = view === "done" && archivedOpen ? (archivedQuery.data ?? []) : [];
    return workflowFilter ? base.filter((it) => it.workflow_id === workflowFilter) : base;
  }, [view, archivedOpen, archivedQuery.data, workflowFilter]);

  // The selection follows the list: the chosen row, or the first one.
  const selected = useMemo(
    () =>
      list.find((it) => it.id === selectedId) ??
      archived.find((it) => it.id === selectedId) ??
      (view === "done" ? null : (list[0] ?? null)),
    [list, archived, selectedId, view],
  );
  // While the agent or the grace period works on the open item, poll it
  // alone and let the fresher copy win.
  const itemQuery = useQuery({
    ...reviewItemOptions(agentId, selected?.id ?? ""),
    enabled: Boolean(selected),
  });
  const item: ReviewItem | null =
    selected && itemQuery.data && itemQuery.data.id === selected.id && itemQuery.data.updated_at >= selected.updated_at
      ? itemQuery.data
      : selected;
  const wasInFlight = itemInFlight(selected ?? undefined);
  useEffect(() => {
    // A polled item that stopped moving means the lists changed under us.
    if (item && !itemInFlight(item) && wasInFlight) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.reviewAll(agentId) });
      decided.current?.();
    }
  }, [item, wasInFlight, agentId, queryClient]);

  const workflow = item ? (workflows.find((w) => w.id === item.workflow_id) ?? null) : null;

  // Who Send reaches, checked by the server against the real thread. A
  // flagged address makes Send ask first (confirming holds the question).
  const decidable = item?.status === "pending" || item?.status === "stale" || item?.status === "failed";
  // Not stale: a stale draft can't be sent until it's edited or redrafted.
  const checksRecipients = (item?.status === "pending" || item?.status === "failed") && mayHaveRecipients(item);
  const recipientsQuery = useQuery({
    ...reviewRecipientsOptions(agentId, item?.id ?? "", item?.draft_version ?? 0),
    enabled: checksRecipients && !item?.recipients,
  });
  const recipientCheck = item?.recipients ?? recipientsQuery.data;
  const [confirming, setConfirming] = useState<{ itemId: string; addresses: string[]; draft: string } | null>(null);

  // After a decision the row moves on: patch the caches with the server's
  // item (out of the open list once it is no longer open), refresh the
  // header and the badges.
  const settle = useCallback(
    (updated: ReviewItem) => {
      queryClient.setQueryData(queryKeys.reviewItem(agentId, updated.id), updated);
      queryClient.setQueryData<ReviewItem[]>(queryKeys.reviewItems(agentId, "open"), (prev) => {
        if (!prev) return prev;
        const without = prev.filter((it) => it.id !== updated.id);
        return isOpenItem(updated) ? prev.map((it) => (it.id === updated.id ? updated : it)) : without;
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reviewItems(agentId, "done") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reviewSummary(agentId) });
      decided.current?.();
    },
    [agentId, queryClient],
  );

  const onError = (err: Error) => {
    // A Send to someone new is a question for the owner, not an error:
    // send() opens the confirm.
    if (newRecipientsFrom(err)) return;
    setError(failure(err, "That didn't go through."));
    void queryClient.invalidateQueries({ queryKey: queryKeys.reviewAll(agentId) });
  };
  const decide = useMutation({
    mutationFn: ({ itemId, input }: { itemId: string; input: ReviewDecideInput }) => decideReviewItem(agentId, itemId, input),
    onSuccess: settle,
    onError,
  });
  // The text in the box and the decision to send it, together.
  const approve = useMutation({
    mutationFn: ({ from, draft, confirm }: { from: ReviewItem; draft: string; confirm?: string[] }) =>
      sendReviewItem(agentId, from, draft, confirm),
    onSuccess: settle,
    onError,
  });
  const busy = decide.isPending || approve.isPending;

  // Auto-advance: the row after the one just decided, else the one before.
  const advance = useCallback(
    (fromId: string) => {
      const i = list.findIndex((it) => it.id === fromId);
      const next = list[i + 1] ?? list[i - 1] ?? null;
      setSelectedId(next && next.id !== fromId ? next.id : null);
      if (!next) setMobileOpen(false);
    },
    [list],
  );

  const send = useCallback(
    async (draft: string, confirm?: string[]) => {
      if (!item || busy || !draft.trim()) return;
      setError(null);
      // Never straight out to an address the thread doesn't have, whether
      // from the button or the hotkey: ask first.
      const ask = recipientsToConfirm(recipientCheck, confirm);
      if (ask.length > 0) {
        setConfirming({ itemId: item.id, addresses: ask, draft });
        return;
      }
      try {
        const updated = await approve.mutateAsync({ from: item, draft: draft === item.draft ? draft : draft.trimEnd(), confirm });
        if (updated.status === "queued") {
          const target = sendTarget(updated, agentName);
          toast({
            title: target.handoff ? `Handing off to ${target.label}` : `Sending to ${target.label}`,
            description: "Undo within ten seconds.",
            duration: UNDO_MS,
            action: {
              label: "Undo",
              onClick: () => {
                decide.mutate({ itemId: updated.id, input: { action: "undo" } });
                setSelectedId(updated.id);
                setView("needs");
              },
            },
          });
        } else if (markedDone(updated)) {
          toast({ title: "Marked done", description: "Nothing was sent: this workflow has no send action." });
        }
        advance(item.id);
      } catch (err) {
        // The server found a new address first (the check hadn't loaded, or
        // the thread changed): ask about exactly those. Anything else,
        // onError already showed.
        const addresses = newRecipientsFrom(err);
        if (addresses?.length) {
          setConfirming({ itemId: item.id, addresses, draft });
          void recipientsQuery.refetch();
        }
      }
    },
    [item, busy, approve, decide, toast, advance, recipientCheck, recipientsQuery, agentName],
  );

  const skip = useCallback(
    (reason: string) => {
      if (!item || busy) return;
      setError(null);
      decide.mutate(
        { itemId: item.id, input: { action: "skip", draft_version: item.draft_version, button: "skip", reason } },
        { onSuccess: () => advance(item.id) },
      );
    },
    [item, busy, decide, advance],
  );

  const revise = useCallback(
    (instruction: string) => {
      if (!item || busy) return;
      setError(null);
      decide.mutate({ itemId: item.id, input: { action: "revise", draft_version: item.draft_version, instruction } });
    },
    [item, busy, decide],
  );

  const undo = useCallback(() => {
    if (!item || busy) return;
    // It waits for the owner again, so go there with it.
    const back = () => {
      setSelectedId(item.id);
      setView("needs");
    };
    decide.mutate({ itemId: item.id, input: { action: "undo" } }, { onSuccess: back });
  }, [item, busy, decide]);

  const move = useCallback(
    (delta: number) => {
      if (!item) return;
      const i = list.findIndex((it) => it.id === item.id);
      const next = list[i + delta];
      if (next) setSelectedId(next.id);
    },
    [item, list],
  );

  useReviewHotkeys(
    useMemo(
      () => ({
        enabled: Boolean(item),
        onNext: () => move(1),
        onPrev: () => move(-1),
        onSend: () => {
          if (!decidable) return;
          const el = document.getElementById(REVIEW_DRAFT_ID) as HTMLTextAreaElement | null;
          void send(el?.value ?? item?.draft ?? "");
        },
        onRevise: () => document.getElementById(REVIEW_REVISE_ID)?.focus(),
        onSkip: () => {
          if (decidable) skip("");
        },
        onEdit: () => document.getElementById(REVIEW_DRAFT_ID)?.focus(),
      }),
      [item, move, decidable, send, skip],
    ),
  );

  const summary = summaryQuery.data;
  const unread = openQuery.data ? null : (openQuery.error ?? workflowsQuery.error);
  if (unread) return <ReviewEmpty title="Your drafts didn't load." body={failure(unread, "Try again in a moment.")} />;
  if (workflowsQuery.data?.length === 0 && openQuery.data?.length === 0) return empty;

  return (
    <div className="@container/page flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-2.5">
        <h1 className="text-[15px] font-semibold tracking-tight text-foreground">Review</h1>
        {summary && (
          <p className="text-[12px] text-muted-foreground">
            {summary.last_run
              ? `checked ${summary.last_run.checked} · ${summary.pending} need you · ${summary.last_run.handled} handled`
              : `${summary.pending} need you`}
            {summary.done_today > 0 && ` · ${summary.done_today} done today`}
          </p>
        )}
        {/* On a phone the chips get a row of their own that bleeds past the
            padding and scrolls sideways (the last one peeking over
            the edge; on a wide page they wrap. */}
        {workflows.length > 1 && (
          <div role="group" aria-label="Workflow" className="-mx-4 flex w-[calc(100%+2rem)] items-center gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] @3xl/page:mx-0 @3xl/page:ml-auto @3xl/page:w-auto @3xl/page:flex-wrap @3xl/page:gap-1 @3xl/page:overflow-visible @3xl/page:px-0 [&::-webkit-scrollbar]:hidden">
            <FilterChip active={workflowFilter === null} onClick={() => setWorkflowFilter(null)}>
              All {summary ? summary.pending : ""}
            </FilterChip>
            {workflows.map((w) => {
              const n = summary?.by_workflow.find((c) => c.workflow_id === w.id)?.pending ?? 0;
              return (
                <FilterChip key={w.id} active={workflowFilter === w.id} onClick={() => setWorkflowFilter(w.id)}>
                  {w.name} {n > 0 ? n : ""}
                </FilterChip>
              );
            })}
          </div>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col @3xl/page:flex-row">
        <aside
          className={cn(
            "w-full shrink-0 @3xl/page:flex @3xl/page:w-80 @3xl/page:flex-col @3xl/page:border-r @3xl/page:border-border @5xl/page:w-96",
            mobileOpen ? "hidden" : "flex min-h-0 flex-1 flex-col @3xl/page:flex-none",
          )}
        >
          <ReviewList
            items={list}
            workflows={workflows}
            selectedId={item?.id ?? null}
            onSelect={(id) => {
              setSelectedId(id);
              setMobileOpen(true);
              setError(null);
            }}
            view={view}
            onViewChange={(v) => {
              setView(v);
              setSelectedId(null);
            }}
            needsCount={needsCount}
            queueCount={queueCount}
            loading={view === "done" ? doneQuery.isPending : openQuery.isPending}
            archived={archived}
            archivedOpen={archivedOpen}
            archivedLoading={archivedQuery.isPending}
            onToggleArchived={() => setArchivedOpen((v) => !v)}
          />
        </aside>
        <main className={cn("@container min-w-0 flex-1 @3xl/page:block", mobileOpen ? "block min-h-0" : "hidden")}>
          {item ? (
            <ReviewItemPane
              key={item.id}
              item={item}
              workflow={workflow}
              recipients={{
                check: checksRecipients ? recipientCheck : null,
                loading: checksRecipients && !item.recipients && recipientsQuery.isPending && recipientsQuery.fetchStatus !== "idle",
                failed: checksRecipients && !item.recipients && recipientsQuery.isError,
                failedMessage:
                  recipientsQuery.error instanceof ApiError && recipientsQuery.error.status < 500 ? recipientsQuery.error.message : undefined,
              }}
              busy={busy}
              error={error}
              onSend={(d) => void send(d)}
              onSkip={skip}
              onRevise={revise}
              onUndo={undo}
              onBack={() => setMobileOpen(false)}
              onOpenChat={onOpenChat}
              agentName={agentName}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
              <Inbox className="size-8 opacity-40" />
              <p className="text-[13px]">{view === "needs" ? "You're caught up." : view === "queue" ? "Nothing is sending right now." : "Pick an item to see what happened."}</p>
            </div>
          )}
        </main>
      </div>
      {confirming && confirming.itemId === item?.id && createPortal(<div className="tw"><NewRecipientsDialog
        addresses={confirming.addresses}
        busy={busy}
        onCancel={() => setConfirming(null)}
        onSend={() => {
          setConfirming(null);
          void send(confirming.draft, confirming.addresses);
        }}
      /></div>, document.body)}
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full border px-3 text-[12px] transition-colors @3xl/page:h-auto @3xl/page:px-2.5 @3xl/page:py-0.5",
        active ? "border-primary/40 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

export function ReviewEmpty({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <Inbox className="size-8 text-muted-foreground/40" />
      <h1 className="text-[15px] font-semibold text-foreground">{title}</h1>
      <p className="max-w-md text-[13px] leading-relaxed text-muted-foreground">{body}</p>
      {children}
    </div>
  );
}
