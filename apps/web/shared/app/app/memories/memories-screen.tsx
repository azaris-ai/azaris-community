"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  Loader2,
  MessageSquareText,
  NotebookPen,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";

import { InfoTip } from "@/app/_components/ui/info-tip";
import { apiErrorMessage } from "@/lib/agent-files";
import { actOnLearningEvent } from "@/lib/memory-api";
import { LEARNING_STATUS_LABELS, changeStands, changeText, changeVerb } from "@/lib/memory-facts";
import {
  learningEventsOptions,
  memoriesOptions,
  newestEventsFirst,
} from "@/lib/queries/memories";
import { queryKeys } from "@/lib/query-keys";
import type { NotebookCapacity, NotebookUsage } from "@/lib/memories";
import type { LearningEvent, LearningEventStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SourceBadge, formatWhen } from "../files/shared";
import { NotebookSkeleton } from "./notebook-skeleton";
import { ScrollPane } from "./scroll-pane";

/** The page's second column: what was learned about the owner, where the app
 * has that. */
export interface FactsColumn {
  title: string;
  subtitle: string;
  /** Behind the heading's info button. */
  tip: string;
  /** How many facts; none while the column holds something else. */
  count?: number;
  /** What a narrow page calls the two columns, one of which it shows. */
  tabs: { notebook: string; facts: string };
  /** The last step of How memory works. */
  step: { title: string; body: string };
  body: React.ReactNode;
}

// The agent's memory stores side by side, so the owner can see, and tell
// apart, what each one holds:
//
//   left   what this one agent knows: Hermes' MEMORY.md and USER.md, plain
//          notes the agent writes to itself, how full each file is, and the
//          recent changes the agent made to them (undo, or clear the card).
//          Changes are applied as the agent makes them, so this is a history
//          with undo, not a queue;
//   right  what was learned about the owner from the conversations, where the
//          app does that (FactsColumn).
//
// The page fills the viewport and never scrolls as a whole: each pane pins
// its head and scrolls its own list, so both stores are always in view. On a
// narrow page there is room for one pane, so a segmented control picks which.
export function MemoriesScreen({
  agentId,
  name,
  notice,
  facts,
  factsLoading = false,
}: {
  agentId: string;
  name: string;
  /** Stands in for the memories when they are kept where the app can't read them. */
  notice?: string;
  facts?: FactsColumn | null;
  /** True until the app knows whether there is a second column. */
  factsLoading?: boolean;
}) {
  const queryClient = useQueryClient();
  // Each store has its own cache entry (lib/queries/memories.ts): a revisit
  // paints them all at once and revalidates in the background.
  const eventsQuery = useQuery({
    ...learningEventsOptions(agentId),
    enabled: !notice,
    select: newestEventsFirst,
  });
  const memoriesQuery = useQuery({
    ...memoriesOptions(agentId),
    enabled: !notice,
  });
  const events = eventsQuery.data ?? null;
  const memories = memoriesQuery.data?.entries ?? null;
  const memoriesLive = memoriesQuery.data?.live ?? true;
  const capacity = memoriesQuery.data?.capacity ?? null;
  // Which notebook files were read live this time; null when the query
  // failed, so no card can be judged against a notebook nobody read.
  const notebookFiles = memoriesQuery.isError ? null : (memoriesQuery.data?.files ?? null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [showHow, setShowHow] = useState(false);
  // Which pane a narrow screen shows; wide screens show both.
  const [pane, setPane] = useState<Pane>("agent");
  const error =
    actionError ??
    (eventsQuery.error
      ? apiErrorMessage(eventsQuery.error, "Failed to load learning events.")
      : memoriesQuery.error
        ? apiErrorMessage(memoriesQuery.error, "Failed to load memories.")
        : null);

  // Undo / clear: the card flips at once, snaps back if the request fails,
  // and takes the server's version when it lands. A revert rewrites the
  // notebook file itself, so the notebook is re-read afterwards.
  const actMutation = useMutation({
    mutationFn: ({ eventId, action }: { eventId: string; action: EventAction }) =>
      actOnLearningEvent(agentId, eventId, action),
    onMutate: async ({ eventId, action }) => {
      const key = queryKeys.learningEvents(agentId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<LearningEvent[]>(key);
      const status: LearningEventStatus = action === "dismiss" ? "dismissed" : "reverted";
      queryClient.setQueryData<LearningEvent[]>(key, (prev) =>
        prev?.map((e) => (e.id === eventId ? { ...e, status } : e)),
      );
      return { previous };
    },
    onError: (err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.learningEvents(agentId), context.previous);
      }
      setActionError(apiErrorMessage(err, "Action failed."));
    },
    onSuccess: (updated, { eventId }) => {
      queryClient.setQueryData<LearningEvent[]>(queryKeys.learningEvents(agentId), (prev) =>
        prev?.map((e) => (e.id === eventId ? updated : e)),
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.memories(agentId) });
    },
  });
  const busyId = actMutation.isPending ? actMutation.variables.eventId : null;

  function act(eventId: string, action: EventAction) {
    if (busyId) return;
    setActionError(null);
    actMutation.mutate({ eventId, action });
  }

  const pending = useMemo(
    () => (events ?? []).filter((e) => e.status === "needs_review"),
    [events],
  );
  const reviewed = useMemo(
    () => (events ?? []).filter((e) => e.status !== "needs_review"),
    [events],
  );

  // One paint: waiting for every store keeps a column from arriving late and
  // reflowing the other.
  const loading = eventsQuery.isPending || memoriesQuery.isPending || factsLoading;
  const notes = memories ?? [];
  // One store that can't be read takes nothing else off the page.
  const failed = !loading && !events && !memories && !facts;

  return (
    <div className="@container/page h-full">
      <div className="flex h-full flex-col bg-background px-4 pt-4 pb-3 @xl/page:px-6 @xl/page:pt-5 @3xl/page:px-10 @3xl/page:pt-7 @3xl/page:pb-5">
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
        <header className="mb-4 shrink-0">
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                Memories
              </h1>
              <p className="mt-0.5 text-sm text-muted-foreground">
                What {name} remembers.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowHow((v) => !v)}
              aria-expanded={showHow}
              className="inline-flex items-center gap-1 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {showHow ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              How memory works
            </button>
          </div>
          {showHow && <HowMemoryWorks name={name} facts={facts?.step} />}
        </header>

        {/* Narrow screens: one pane at a time. */}
        {!notice && !loading && !failed && facts && (
          <div
            role="tablist"
            aria-label="Which memories"
            className="mb-3 flex shrink-0 rounded-lg border border-border bg-input/30 p-0.5 @4xl/page:hidden"
          >
            <PaneTab on={pane === "agent"} onClick={() => setPane("agent")} label={facts.tabs.notebook} count={memories?.length} />
            <PaneTab
              on={pane === "all"}
              onClick={() => setPane("all")}
              label={facts.tabs.facts}
              count={facts.count}
            />
          </div>
        )}

        {notice ? (
          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[13px] text-muted-foreground">
            {notice}
          </div>
        ) : failed ? null : loading ? (
          /* The heading is known before the notebook is read; under it the
             notes are ruled lines, greyed out, where they will land. */
          <section aria-labelledby="notebook-heading" className="min-h-0 flex-1 @4xl/page:max-w-[46%]">
            <NotebookHeading name={name} />
            <NotebookSkeleton />
          </section>
        ) : (
          <div
            className={cn(
              // minmax(0, …) on every track: an auto track takes the panes'
              // min-content width, and a strip's one-line text makes that wider
              // than a phone.
              "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]",
              facts &&
                "@4xl/page:grid-cols-[minmax(0,46fr)_minmax(0,54fr)] @4xl/page:divide-x @4xl/page:divide-border/70",
            )}
          >
            {/* Left: the notebook. Ruled lines, not cards — these are the
                agent's own plain notes, and the page should read that way. */}
            <section
              aria-labelledby="notebook-heading"
              className={cn(
                "flex min-h-0 min-w-0 flex-col",
                facts && "@4xl/page:pr-9 @6xl/page:pr-12",
                facts && pane !== "agent" && "@max-4xl/page:hidden",
              )}
            >
              <div className="shrink-0">
                <NotebookHeading name={name} count={memories?.length} />

                {capacity && <CapacityMeter name={name} capacity={capacity} />}

                {pending.length > 0 && (
                  <div className="mb-3">
                    <h3 className="mb-1.5 text-[12.5px] font-medium text-foreground">
                      Recent changes
                      <span className="ml-1.5 text-muted-foreground">
                        {pending.length}
                      </span>
                    </h3>
                    {/* Strips never push the notes down: past three they
                        scroll inside this box, and a fourth peeks to say so. */}
                    <ul className="max-h-32 space-y-1.5 overflow-y-auto overscroll-contain">
                      {pending.map((event) => (
                        <EventStrip
                          key={event.id}
                          event={event}
                          agentName={name}
                          present={changeStands(event, notebookFiles)}
                          busy={busyId === event.id}
                          onAct={act}
                        />
                      ))}
                    </ul>
                    <h3 className="mt-3 text-[12.5px] font-medium text-foreground">
                      Notes
                      <span className="ml-1.5 text-muted-foreground">{notes.length}</span>
                    </h3>
                  </div>
                )}

                {!memoriesLive && (
                  <p className="mb-2 text-[12px] text-muted-foreground">
                    {name} is asleep, so this is the last saved copy. Wake it
                    with a chat message to see the latest.
                  </p>
                )}
              </div>

              <ScrollPane>
                {notes.length === 0 ? (
                  memories && <EmptyNotebook name={name} />
                ) : (
                  <ul className="divide-y divide-border/60 border-y border-border/60">
                    {notes.map((memory, i) => (
                      <li key={i} className="flex items-start gap-3 py-2 pl-1 pr-2">
                        <span
                          aria-hidden
                          className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
                        />
                        <p className="whitespace-pre-wrap text-[13px] leading-snug text-foreground">
                          {memory}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}

                {reviewed.length > 0 && (
                  <div className="mt-4 mb-6">
                    <button
                      type="button"
                      onClick={() => setShowHistory((v) => !v)}
                      aria-expanded={showHistory}
                      className="mb-2 inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {showHistory ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronRight className="size-3.5" />
                      )}
                      Older changes ({reviewed.length})
                    </button>
                    {showHistory && (
                      <ul className="space-y-1.5">
                        {reviewed.map((event) => (
                          <EventStrip
                            key={event.id}
                            event={event}
                            agentName={name}
                            present
                            busy={busyId === event.id}
                            onAct={act}
                          />
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </ScrollPane>
            </section>

            {/* Right: what the agent knows about the customer. */}
            {facts && (
              <section
                aria-labelledby="facts-heading"
                className={cn(
                  "flex min-h-0 min-w-0 flex-col @4xl/page:pl-9 @6xl/page:pl-12",
                  pane !== "all" && "@max-4xl/page:hidden",
                )}
              >
                <ColumnHeading
                  id="facts-heading"
                  icon={<Sparkles className="size-4 text-primary" />}
                  title={facts.title}
                  subtitle={facts.subtitle}
                  count={facts.count}
                  tip={facts.tip}
                  tipLabel={`About ${facts.title.charAt(0).toLowerCase()}${facts.title.slice(1)}`}
                />
                {facts.body}
              </section>
            )}
          </div>
        )}

        {error && <p role="alert" className="mt-2 shrink-0 text-[12px] text-red-400">{error}</p>}
      </div>
      </div>
    </div>
  );
}

type Pane = "agent" | "all";

/** One half of the narrow page's switch. */
function PaneTab({
  on,
  onClick,
  label,
  count,
}: {
  on: boolean;
  onClick: () => void;
  label: string;
  count?: number;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={onClick}
      className={cn(
        "flex h-8 flex-1 items-center justify-center gap-1.5 truncate rounded-md px-3 text-[13px] font-medium transition-colors",
        on ? "bg-muted/60 text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <span className="truncate">{label}</span>
      {count !== undefined && (
        <span className="tabular-nums text-muted-foreground">{count.toLocaleString()}</span>
      )}
    </button>
  );
}

/**
 * The one explanatory moment on the page: the path a memory takes, from a
 * conversation to the notebook to the learned facts. Opened on request, so
 * a returning customer never pays for it.
 */
function HowMemoryWorks({ name, facts }: { name: string; facts?: FactsColumn["step"] }) {
  const steps: { icon: React.ReactNode; title: string; body: string }[] = [
    {
      icon: <MessageSquareText className="size-4 text-muted-foreground" />,
      title: "You talk",
      body: `Every conversation with ${name} is where memory starts.`,
    },
    {
      icon: <NotebookPen className="size-4 text-muted-foreground" />,
      title: `${name} takes notes`,
      body: `${name} writes plain notes to itself as it works. That's the notebook.`,
    },
    ...(facts ? [{ icon: <Sparkles className="size-4 text-primary" />, ...facts }] : []),
  ];
  return (
    <ol className={cn("mt-4 grid gap-4 rounded-xl border border-border bg-card/30 p-4 @3xl/page:gap-6 @3xl/page:p-5", facts ? "@3xl/page:grid-cols-3" : "@3xl/page:grid-cols-2")}>
      {steps.map((step, i) => (
        <li key={step.title} className="relative flex gap-3 @3xl/page:block">
          <span className="mt-0.5 shrink-0 @3xl/page:mb-2.5 @3xl/page:inline-flex">
            {step.icon}
          </span>
          <div>
            <p className="text-[13px] font-medium text-foreground">
              {step.title}
            </p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
              {step.body}
            </p>
          </div>
          {i < steps.length - 1 && (
            <ChevronRight
              aria-hidden
              className="absolute -right-4 top-0 hidden size-3.5 text-muted-foreground/40 @3xl/page:block"
            />
          )}
        </li>
      ))}
    </ol>
  );
}

/** The notebook column's heading, shown while the notebook loads too: that
 * much is known before it is read. */
function NotebookHeading({ name, count }: { name: string; count?: number }) {
  return (
    <ColumnHeading
      id="notebook-heading"
      icon={<NotebookPen className="size-4 text-muted-foreground" />}
      title={`What ${name} knows`}
      subtitle="Its own notes, and what it's learned about you"
      count={count}
      tip={
        <>
          As {name} works, it writes plain notes to itself here: things to
          remember, facts about you, how you like things done. Each file has a size limit; when one fills up,{" "}
          {name} merges or drops older notes to make room. Every change shows
          above the list, and you can undo any of them.
        </>
      }
      tipLabel="About the notebook"
    />
  );
}

function ColumnHeading({
  id,
  icon,
  title,
  subtitle,
  count,
  tip,
  tipLabel,
  align = "end",
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  count?: number;
  tip: React.ReactNode;
  tipLabel: string;
  align?: "start" | "end";
}) {
  return (
    <div className="mb-3 shrink-0">
      <div className="flex items-center gap-2">
        {icon}
        <h2 id={id} className="text-[14px] font-semibold text-foreground">
          {title}
        </h2>
        {count !== undefined && (
          <span className="text-[12px] tabular-nums text-muted-foreground">
            {count.toLocaleString()}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1">
          <InfoTip label={tipLabel} align={align}>
            {tip}
          </InfoTip>
        </span>
      </div>
      {subtitle && (
        <p className="mt-0.5 pl-6 text-[12px] text-muted-foreground">{subtitle}</p>
      )}
    </div>
  );
}

type EventAction = "dismiss" | "revert";

/**
 * One notebook change, on one line. The change is already applied — the
 * agent wrote it as it worked — so the strip is a log line with one real
 * action, Undo, and a clear button. The note is cut to the line; the text opens to its full length on a click.
 */
function EventStrip({
  event,
  agentName,
  present,
  busy,
  onAct,
}: {
  event: LearningEvent;
  agentName: string;
  /** False when the note has since left the notebook (a later merge or a
   * cleared file): the strip says so instead of offering an Undo that would
   * restore an old revision over the current file. */
  present: boolean;
  busy: boolean;
  onAct: (id: string, action: EventAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const reviewed = event.status !== "needs_review";
  const byAgent = event.source === "agent";
  const text = changeText(event.summary, "Updated " + event.display_path);
  return (
    <li
      className={cn(
        "flex gap-2 rounded-lg border border-border bg-card/40 py-1.5 pr-1.5 pl-2.5 text-[12.5px]",
        open ? "items-start" : "items-center",
      )}
    >
      <span className={cn("shrink-0", open && "pt-px")}>
        {byAgent ? (
          <span className="inline-flex items-center rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300 ring-1 ring-inset ring-emerald-500/20">
            {agentName}
          </span>
        ) : (
          <SourceBadge source={event.source} />
        )}
      </span>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={open ? undefined : text}
        className={cn(
          "min-w-0 flex-1 text-left leading-snug text-foreground",
          !open && "truncate",
        )}
      >
        <span className="text-muted-foreground">
          {byAgent ? changeVerb(event.display_path) : `changed ${event.display_path}`} ·{" "}
        </span>
        {text}
      </button>
      {/* The line is the note's: the time fits only on a wide pane, and
          shows whenever the note is opened. */}
      <span
        className={cn(
          "shrink-0 text-[11px] whitespace-nowrap text-muted-foreground/60",
          !open && "@max-6xl/page:hidden",
        )}
      >
        {formatWhen(event.created_at)}
      </span>
      {reviewed ? (
        <StatusChip status={event.status} />
      ) : present ? (
        <button
          type="button"
          onClick={() => onAct(event.id, "revert")}
          disabled={busy}
          title={`Already saved. Undo takes it back out of ${agentName}'s notebook.`}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-foreground/80 transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RotateCcw className="size-3" />
          )}
          Undo
        </button>
      ) : (
        <span className="shrink-0 text-[11.5px] text-muted-foreground">
          No longer in {agentName}&apos;s notebook.
        </span>
      )}
      {!reviewed && (
        <button
          type="button"
          onClick={() => onAct(event.id, "dismiss")}
          disabled={busy}
          aria-label="Clear this change"
          title="Clear"
          className="shrink-0 rounded p-1 text-muted-foreground/50 transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50"
        >
          <X className="size-3.5" />
        </button>
      )}
    </li>
  );
}

function StatusChip({ status }: { status: LearningEventStatus }) {
  const tone =
    status === "pinned"
      ? "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20"
      : status === "reverted"
        ? "bg-amber-500/10 text-amber-300 ring-amber-500/20"
        : "bg-muted/40 text-muted-foreground ring-border";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset",
        tone,
      )}
    >
      {LEARNING_STATUS_LABELS[status]}
    </span>
  );
}

/**
 * How full each notebook file is. Hermes caps them, and past the cap every
 * new note has to displace an old one — the moment an owner's "remember
 * this" can quietly cost an older note. The bar turns at 80%, where the
 * agent is told to start merging, and again at full.
 */
function CapacityMeter({
  name,
  capacity,
}: {
  name: string;
  capacity: NotebookCapacity;
}) {
  const fullest = Math.max(
    capacity.memory.chars / capacity.memory.limit,
    capacity.user.chars / capacity.user.limit,
  );
  const note =
    fullest >= 1
      ? `Full. New notes replace the least useful older ones; every change shows below and can be undone.`
      : fullest >= 0.8
        ? `Getting full. ${name} will start merging older notes to make room.`
        : null;
  return (
    <div className="mb-3 rounded-xl border border-border bg-card/30 px-4 py-2.5">
      <div className="grid gap-2">
        <UsageRow label="About you" usage={capacity.user} />
        <UsageRow label="Its own notes" usage={capacity.memory} />
      </div>
      {note && (
        <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
          {note}
        </p>
      )}
    </div>
  );
}

function UsageRow({ label, usage }: { label: string; usage: NotebookUsage }) {
  const ratio = usage.limit > 0 ? Math.min(usage.chars / usage.limit, 1) : 0;
  const tone =
    ratio >= 1 ? "bg-red-400" : ratio >= 0.8 ? "bg-amber-400" : "bg-primary/70";
  return (
    <div className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-3">
      <span className="text-[12px] font-medium text-foreground">{label}</span>
      <div
        role="progressbar"
        aria-label={`${label}: ${usage.chars.toLocaleString()} of ${usage.limit.toLocaleString()} characters`}
        aria-valuemin={0}
        aria-valuemax={usage.limit}
        aria-valuenow={Math.min(usage.chars, usage.limit)}
        className="h-1.5 overflow-hidden rounded-full bg-muted/50"
      >
        <div
          className={cn("h-full rounded-full transition-[width]", tone)}
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
      </div>
      <span className="text-[11.5px] tabular-nums text-muted-foreground">
        {usage.chars.toLocaleString()} / {usage.limit.toLocaleString()}
      </span>
    </div>
  );
}

function EmptyNotebook({ name }: { name: string }) {
  return (
    <div className="rounded-xl border border-dashed border-border bg-muted/10 px-6 py-10 text-center">
      <NotebookPen className="mx-auto size-6 text-muted-foreground/40" />
      <p className="mt-2 text-[13px] text-muted-foreground">
        Nothing written yet. {name} adds a note when something is worth
        keeping.
      </p>
    </div>
  );
}
