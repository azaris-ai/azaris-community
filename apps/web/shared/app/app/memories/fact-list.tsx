"use client";

import { useCallback, useMemo, useState } from "react";
import { type Query, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Loader2, Search, Sparkles, X } from "lucide-react";

import {
  type FactGroup,
  TIME_FILTERS,
  type TimeFilter,
  daySections,
  foldFacts,
  foldNote,
  groupMatches,
  inTimeFilter,
} from "@/lib/memory-facts";
import { type Conclusion, type LearnedState, forgetIds, forgetQuestion, scopeLabel } from "@/lib/learned-facts";
import { forgetLearned } from "@/lib/memory-api";
import { learnedOptions } from "@/lib/queries/memories";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { formatWhen } from "../files/shared";
import { ScrollPane } from "./scroll-pane";

/**
 * What was learned about the owner, for one agent's page. null asks for
 * nothing until the page knows which agent it is on.
 */
export function useLearned(agentId: string | null) {
  const queryClient = useQueryClient();
  // Keyed by agent: a switch to another agent is a fresh single paint, never
  // the previous agent's list lingering under the new name. A failed fetch
  // resolves to null (loaded, section hidden) rather than an error.
  const query = useQuery({
    ...learnedOptions(agentId ?? ""),
    enabled: Boolean(agentId),
  });
  const state = query.data ?? null;
  // Distinct from state===null: the page holds its single paint until every
  // section has answered, so this one can't pop in late and shove the rest.
  const loaded = !query.isPending;

  const removeMutation = useMutation({
    mutationFn: (id: string) => forgetLearned(agentId!, id),
    // Drop it at once from EVERY agent's cached list (they can be the same
    // record) and never refetch this one: the customer just asked for it to
    // be gone, and a list that flickers back before disappearing reads as if
    // the delete failed. Only a failed request brings it back.
    onMutate: async (id) => {
      await queryClient.cancelQueries({ predicate: isLearnedQuery });
      const previous = queryClient.getQueriesData<LearnedState | null>({
        predicate: isLearnedQuery,
      });
      queryClient.setQueriesData<LearnedState | null>(
        { predicate: isLearnedQuery },
        (s) => (s ? { ...s, conclusions: s.conclusions.filter((c) => c.id !== id) } : s),
      );
      return { previous };
    },
    onError: (_err, _id, context) => {
      for (const [key, data] of context?.previous ?? []) {
        queryClient.setQueryData(key, data);
      }
    },
    // The other agents' copies read again when next opened; this one stays
    // as it is, without the fact.
    onSuccess: () => {
      void queryClient.invalidateQueries({
        predicate: (q) =>
          isLearnedQuery(q) && q.queryKey[1] !== agentId,
        refetchType: "none",
      });
    },
  });
  const remove = useCallback(
    async (id: string) => {
      await removeMutation.mutateAsync(id);
    },
    [removeMutation],
  );

  return { state, loaded, remove };
}

/** Every agent's cached list. */
function isLearnedQuery(q: Query): boolean {
  const key = queryKeys.learned("");
  return q.queryKey[0] === key[0] && q.queryKey[2] === key[2];
}

// The list arrives whole, thousands of facts at times, and is shown a page at a time, so
// search covers everything and the first paint stays light.
const SHOWN_AT_ONCE = 100;
const failure = (err: unknown) => (err instanceof Error && err.message ? err.message : "Couldn't remove that.");
const asWritten = (c: Conclusion) => c.content;

/** How many rows the list shows once versions of the same fact are folded:
 * the number beside the column heading. */
export function foldedFactCount(state: LearnedState | null): number {
  return foldFacts(state?.conclusions ?? []).length;
}

/**
 * The facts themselves, with the service's own degraded and empty states.
 * Search and the time filter are always there; versions of the same fact fold
 * into one row.
 *
 * Rendered as two flex children of the pane (a fragment, not a wrapper): the
 * search and chips pin at the top, and the rows scroll under sticky day
 * headers in whatever room is left. The parent is a min-h-0 flex column.
 */
export function ConclusionList({
  state,
  searchLabel = "Search what your agents know",
  emptyText = "Nothing yet. Your agents record something when it's worth keeping: a preference, a constraint, a decision you've made. Have a conversation and check back.",
  showScope = true,
  render = asWritten,
  onRemove,
  removeAll,
}: {
  state: LearnedState;
  searchLabel?: string;
  emptyText?: string;
  /** Says on each fact who reads it, where that differs. */
  showScope?: boolean;
  /** A fact as it reads on screen, where it holds more than its words. */
  render?: (c: Conclusion) => string;
  onRemove?: (id: string) => Promise<void>;
  /** Forgets the whole list, after this question. */
  removeAll?: { question: string; onRemove: () => Promise<void> };
}) {
  const conclusions = useMemo(() => state.conclusions ?? [], [state.conclusions]);
  const [query, setQuery] = useState("");
  const [when, setWhen] = useState<TimeFilter>("all");
  const [shown, setShown] = useState(SHOWN_AT_ONCE);
  const [clearing, setClearing] = useState(false);
  const groups = useMemo(() => foldFacts(conclusions), [conclusions]);
  const needle = query.trim();
  const matches = groups.filter(
    (g) => inTimeFilter(g.newest.created_at, when) && groupMatches(g, needle, render),
  );
  const visible = matches.slice(0, shown);
  const sections = daySections(visible);

  if (conclusions.length === 0 && !state.degraded) {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {emptyText}
      </p>
    );
  }

  return (
    <>
      <div className="shrink-0">
        {/* Its own state: an empty list because the service is unreachable
            must never read as "your agent forgot everything". */}
        {state.degraded && (
          <p className="mb-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">
            Some memories couldn&apos;t be loaded just now. Nothing has been lost.
          </p>
        )}
        <label className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-card/40 px-3 py-1.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground/60" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setShown(SHOWN_AT_ONCE);
            }}
            placeholder={searchLabel}
            aria-label={searchLabel}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/60"
          />
        </label>
        <div role="radiogroup" aria-label="Show facts from" className="mb-2 flex gap-1.5">
          {TIME_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              role="radio"
              aria-checked={when === f.value}
              onClick={() => {
                setWhen(f.value);
                setShown(SHOWN_AT_ONCE);
              }}
              className={cn(
                "inline-flex h-7 items-center rounded-full border px-3 text-[12px] font-medium transition-colors",
                when === f.value
                  ? "border-primary/40 bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        {/* Past the cap the count would read as everything. */}
        {state.truncated && (
          <p className="mb-2 text-[12px] text-muted-foreground">
            Showing the newest {conclusions.length.toLocaleString()}. Older
            ones aren&apos;t listed here.
          </p>
        )}
      </div>
      <ScrollPane>
        {matches.length === 0 ? (
          <p className="pt-1 text-[13px] text-muted-foreground">
            {needle || when !== "all" ? "No memories match." : "Nothing yet."}
          </p>
        ) : (
          sections.map((section) => (
            <section key={section.key} aria-label={section.label}>
              {/* Stays put while its rows scroll under it; the pane's edge
                  fade sits over it. */}
              <h3 className="sticky top-0 z-[1] flex items-baseline gap-1.5 border-b border-border/60 bg-background px-1.5 pb-1.5 pt-2 text-[12px] font-semibold text-muted-foreground">
                {section.label}
                <span className="font-normal tabular-nums text-muted-foreground/60">
                  {section.groups.length.toLocaleString()}
                </span>
              </h3>
              <ul>
                {section.groups.map((g) => (
                  <FactRow key={g.newest.id} group={g} showScope={showScope} render={render} onRemove={onRemove} />
                ))}
              </ul>
            </section>
          ))
        )}
        {matches.length > visible.length && (
          <button
            type="button"
            onClick={() => setShown((n) => n + SHOWN_AT_ONCE)}
            className="mt-3 mb-6 px-1.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Show more ({(matches.length - visible.length).toLocaleString()} more)
          </button>
        )}
        {removeAll && conclusions.length > 0 && (
          <div className="mt-3 mb-6 px-1.5">
            {clearing ? (
              <RemoveAll {...removeAll} onDone={() => setClearing(false)} />
            ) : (
              <button
                type="button"
                onClick={() => setClearing(true)}
                className="text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                Forget everything
              </button>
            )}
          </div>
        )}
      </ScrollPane>
    </>
  );
}

/**
 * One fact as a ruled row, with a way to remove it, and the older ways it was
 * written folded underneath.
 *
 * Deletable because an agent that believes something wrong about you is worse
 * than one that knows nothing. Forget asks once, inside the row, and says who
 * loses the fact ("Remove for all your agents?"): a modal per memory would
 * make correcting a handful of them tedious enough that nobody bothers. "Keep only
 * this one" forgets the older versions the same way, in one go.
 */
function FactRow({
  group,
  showScope,
  render,
  onRemove,
}: {
  group: FactGroup;
  showScope: boolean;
  render: (c: Conclusion) => string;
  onRemove?: (id: string) => Promise<void>;
}) {
  const [showOthers, setShowOthers] = useState(false);
  const [confirming, setConfirming] = useState<"one" | "others" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = group.others;
  const scope = showScope ? scopeLabel(group.newest) : "";

  async function forget(ids: string[]) {
    if (!onRemove) return;
    setBusy(true);
    setError(null);
    try {
      for (const id of ids) await onRemove(id);
      setConfirming(null);
    } catch (err) {
      setError(failure(err));
      setConfirming(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="group border-b border-border/60 px-1.5 py-2">
      <div className="flex items-start gap-2.5">
        <Sparkles className="mt-1 size-3 shrink-0 text-primary/60" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] leading-snug text-foreground">{render(group.newest)}</p>
          {(scope || error) && (
            <p className="mt-0.5 text-[11px] text-muted-foreground/60">
              {scope}
              {error && <span className="text-red-300"> {error}</span>}
            </p>
          )}
          {others.length > 0 && confirming !== "others" && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
              <span>{foldNote(group, formatWhen)}</span>
              <button
                type="button"
                onClick={() => setShowOthers((v) => !v)}
                aria-expanded={showOthers}
                className="inline-flex items-center gap-0.5 font-medium text-foreground/80 transition-colors hover:text-foreground"
              >
                {showOthers ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                {showOthers ? "Hide" : "Show"}
              </button>
              {/* Only once the versions are on screen: nobody forgets what
                  they haven't seen. */}
              {onRemove && showOthers && (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setConfirming("others");
                  }}
                  className="font-medium text-foreground/80 transition-colors hover:text-foreground"
                >
                  Keep only this one
                </button>
              )}
            </p>
          )}
          {confirming && (
            <Confirm
              question={
                confirming === "one"
                  ? forgetQuestion(group.newest)
                  : `Forget ${others.length === 1 ? "this older version" : `these ${others.length} older versions`} ${
                      group.newest.scope === "agent" ? `for ${group.newest.agent_name || "this agent"}` : "for all your agents"
                    }?`
              }
              items={confirming === "others" ? others.map(render) : undefined}
              busy={busy}
              onConfirm={() =>
                void forget(confirming === "one" ? forgetIds(group.newest) : others.flatMap(forgetIds))
              }
              onCancel={() => setConfirming(null)}
            />
          )}
        </div>
        {group.newest.created_at && (
          <span className="shrink-0 pt-0.5 text-[11px] whitespace-nowrap tabular-nums text-muted-foreground/60">
            {formatWhen(group.newest.created_at)}
          </span>
        )}
        {onRemove && confirming !== "one" && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming("one");
            }}
            aria-label="Forget this memory"
            title="Forget this"
            className="-my-1 -mr-1 shrink-0 rounded p-1 text-muted-foreground/40 opacity-0 transition-opacity hover:bg-muted/40 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      {showOthers && others.length > 0 && (
        <ul className="mt-1.5 ml-5.5 space-y-1 border-l border-border/60 pl-3">
          {others.map((c) => (
            <OlderVersion key={c.id} conclusion={c} text={render(c)} onRemove={onRemove} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** An older wording of the fact above, each forgettable on its own. */
function OlderVersion({
  conclusion,
  text,
  onRemove,
}: {
  conclusion: Conclusion;
  text: string;
  onRemove?: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <li className="group/old flex items-start gap-2 py-1">
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">{text}</p>
        <p className="text-[11px] text-muted-foreground/60">
          {formatWhen(conclusion.created_at)}
          {error && <span className="text-red-300"> {error}</span>}
        </p>
      </div>
      {onRemove && (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              for (const id of forgetIds(conclusion)) await onRemove(id);
            } catch (err) {
              setError(failure(err));
            } finally {
              setBusy(false);
            }
          }}
          aria-label="Forget this version"
          title="Forget this version"
          className="shrink-0 rounded p-1 text-muted-foreground/40 opacity-0 transition-opacity hover:bg-muted/40 hover:text-foreground focus-visible:opacity-100 group-hover/old:opacity-100 disabled:opacity-50 [@media(hover:none)]:opacity-100"
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : <X className="size-3" />}
        </button>
      )}
    </li>
  );
}

function RemoveAll({ question, onRemove, onDone }: { question: string; onRemove: () => Promise<void>; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Confirm
        question={question}
        busy={busy}
        onCancel={onDone}
        onConfirm={() => {
          setBusy(true);
          setError(null);
          onRemove().then(onDone, (err) => {
            setBusy(false);
            setError(failure(err));
          });
        }}
      />
      {error && <p role="alert" className="mt-1 text-[12px] text-red-300">{error}</p>}
    </>
  );
}

function Confirm({
  question,
  items,
  busy,
  onConfirm,
  onCancel,
}: {
  question: string;
  /** What exactly goes, named so nothing is forgotten unseen. */
  items?: string[];
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div role="group" aria-label={question} className="mt-2 flex flex-wrap items-center gap-2">
      <span className="text-[12px] text-foreground">{question}</span>
      {items && items.length > 0 && (
        <ul className="basis-full list-disc space-y-0.5 pl-5 text-[12px] text-muted-foreground">
          {items.map((text, i) => (
            <li key={i}>{text}</li>
          ))}
        </ul>
      )}
      {/* The two buttons wrap together, never Cancel alone. */}
      <span className="flex items-center gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          autoFocus
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-red-500/15 px-2.5 text-[12px] font-medium text-red-300 ring-1 ring-inset ring-red-500/30 transition-colors hover:bg-red-500/25 disabled:opacity-50"
        >
          {busy && <Loader2 className="size-3 animate-spin" />}
          Remove
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="inline-flex h-7 items-center rounded-md px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50"
        >
          Cancel
        </button>
      </span>
    </div>
  );
}
