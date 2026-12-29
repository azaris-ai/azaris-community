"use client";

import { useEffect, useRef, useState } from "react";
import { Bell, CalendarClock, Check, Loader2, Reply, X } from "lucide-react";

import { Markdown } from "@/app/_components/markdown";
import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import { apiErrorMessage } from "@/lib/agent-files";
import { type UpdateCard, feedSections, feedWhen } from "@/lib/updates-feed";
import { cn } from "@/lib/utils";

// The Updates tab: what the agent did on its own, as a feed of cards under
// day headers, with no composer. A reply opens a chat of its own that starts
// with the update as the agent's message, and a card can be cleared. Routine
// failures are on the Routine tab, next to Reconnect and Edit.
//
// Where the updates come from is the host's: it gives the cards and answers
// what the owner does with one. Key it on the agent.
export function UpdatesFeed({
  agentName: name = "your agent",
  cards: all,
  problem,
  note,
  nothing,
  onRead,
  onClear,
  onReply,
}: {
  agentName?: string;
  /** Undefined while the first read is on its way. `unread` is what the
   * server says now. */
  cards?: UpdateCard[];
  /** Why there are no cards to show. */
  problem?: string | null;
  /** Stands in for the feed. */
  note?: string | null;
  /** Said when there are no updates, where the usual line would be wrong. */
  nothing?: string;
  /** The owner is looking at what is new. */
  onRead: () => void;
  onClear: (id: string) => Promise<unknown>;
  /** Opens the chat for answering one update. */
  onReply: (id: string) => Promise<unknown>;
}) {
  // What counts as new: the cards that were unread when they first showed,
  // held while the owner reads (the page marks them read below, which would
  // otherwise clear every highlight at once). "Mark all read" lets go.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const landed = all?.filter((c) => c.unread && !seen.has(c.id) && !fresh.has(c.id)) ?? [];
  if (landed.length > 0) setFresh(new Set([...fresh, ...landed.map((c) => c.id)]));

  const cards = (all ?? [])
    .filter((c) => !cleared.has(c.id))
    .map((c) => ({ ...c, unread: fresh.has(c.id) }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const sections = feedSections(cards);
  const newCount = cards.filter((c) => c.unread).length;

  // What the owner is looking at is read: on open, when a card lands while
  // they watch, and when the tab comes back, so no badge points here.
  const unread = all?.some((c) => c.unread) ?? false;
  const read = useRef(onRead);
  read.current = onRead;
  useEffect(() => {
    if (!unread) return;
    const markRead = () => {
      if (document.visibilityState === "visible") read.current();
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [unread]);

  const [error, setError] = useState<string | null>(null);
  // Clearing takes the card out at once and puts it back if the server
  // refuses.
  async function clear(id: string) {
    setError(null);
    setCleared((prev) => new Set(prev).add(id));
    try {
      await onClear(id);
    } catch (err) {
      setCleared((prev) => new Set([...prev].filter((x) => x !== id)));
      setError(apiErrorMessage(err, "Couldn't clear that."));
    }
  }

  // Reply in chat opens the update's own conversation, where it is the
  // agent's first message.
  const [replyingId, setReplyingId] = useState<string | null>(null);
  async function reply(id: string) {
    if (replyingId) return;
    setError(null);
    setReplyingId(id);
    try {
      await onReply(id);
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't open a chat for that update."));
    }
    setReplyingId(null);
  }

  function markAllRead() {
    setSeen(new Set((all ?? []).map((c) => c.id)));
    setFresh(new Set());
    onRead();
  }

  return (
    <div className="flex h-full flex-col bg-background px-4 pt-4 pb-3 sm:px-6 sm:pt-5 md:px-10 md:pt-7 md:pb-5">
      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
        <header className="mb-4 flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">Updates</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              What {name} did on its own: routine results and notes, newest first.
            </p>
          </div>
          {newCount > 0 && (
            <button
              type="button"
              onClick={markAllRead}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-muted/40"
            >
              <Check className="size-3.5" />
              Mark all read
            </button>
          )}
        </header>

        {note ? (
          <Note>{note}</Note>
        ) : !all && problem ? (
          <Note>{problem}</Note>
        ) : !all ? (
          <FeedSkeleton />
        ) : cards.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-muted/10 px-6 py-10 text-center">
            <Bell className="mx-auto size-6 text-muted-foreground/40" />
            <p className="mt-2 text-[13px] text-muted-foreground">
              {nothing ?? `Nothing yet. When ${name} finishes a routine or has something to tell you, it lands here.`}
            </p>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto pb-4">
            {sections.map((section) => {
              const fresh = section.cards.filter((c) => c.unread).length;
              return (
                <section key={section.key} aria-label={section.label} className="mb-4">
                  <h2 className="mb-2 flex items-baseline gap-2 text-[12px] font-semibold text-muted-foreground">
                    {section.label}
                    {fresh > 0 && (
                      <span className="font-normal text-muted-foreground/60">
                        {fresh} new
                      </span>
                    )}
                  </h2>
                  <ul className="flex flex-col gap-2.5">
                    {section.cards.map((card) => (
                      <Card
                        key={card.id}
                        card={card}
                        replying={replyingId === card.id}
                        onClear={() => void clear(card.id)}
                        onReply={() => void reply(card.id)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}

        {error && <p role="alert" className="mt-2 shrink-0 text-[12px] text-red-400">{error}</p>}
      </div>
    </div>
  );
}

/**
 * One update. Already happened, so the card is a record with two things to
 * do about it: answer the agent in a chat that opens with the update, or
 * clear it. A routine's card is named for the routine; a note
 * for the agent.
 */
function Card({
  card,
  replying,
  onClear,
  onReply,
}: {
  card: UpdateCard;
  replying: boolean;
  onClear: () => void;
  onReply: () => void;
}) {
  const routine = card.kind === "routine";
  return (
    <li
      className={cn(
        "relative grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border px-4 py-3",
        card.unread
          ? "border-primary/35 bg-card/60 before:absolute before:inset-y-4 before:-left-px before:w-[3px] before:rounded-full before:bg-primary before:content-['']"
          : "border-border bg-card/40",
      )}
    >
      <span className="pt-0.5 text-muted-foreground">
        {routine ? <CalendarClock className="size-4" /> : <Bell className="size-4" />}
      </span>
      <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-muted-foreground">
        <span className="truncate font-semibold text-foreground">{card.title}</span>
        {routine && <span className="shrink-0">· routine</span>}
        <time
          dateTime={card.at}
          title={new Date(card.at).toLocaleString()}
          className="ml-auto shrink-0 whitespace-nowrap text-muted-foreground/60"
        >
          {feedWhen(card.at)}
        </time>
        <button
          type="button"
          onClick={onClear}
          aria-label="Clear this update"
          title="Clear"
          className="-my-1 -mr-1.5 shrink-0 rounded p-1 text-muted-foreground/50 transition-colors hover:bg-muted/40 hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="col-start-2 min-w-0">
        <Markdown className="text-[13.5px] leading-relaxed text-foreground/90">{card.body}</Markdown>
      </div>
      <div className="col-start-2 mt-0.5 flex gap-1.5">
        <button
          type="button"
          onClick={onReply}
          disabled={replying}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:opacity-60"
        >
          {replying ? <Loader2 className="size-3.5 animate-spin" /> : <Reply className="size-3.5" />}
          Reply in chat
        </button>
      </div>
    </li>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[13px] text-muted-foreground">
      {children}
    </div>
  );
}

/** Three cards' shapes, greyed out where they will land. */
function FeedSkeleton() {
  return (
    <SkeletonPage label="Loading updates" className="flex flex-col gap-2.5">
      {[72, 56, 64].map((w, i) => (
        <div key={i} className="rounded-xl border border-border bg-card/40 px-4 py-3">
          <Skeleton className="h-3 w-40" />
          <Skeleton className="mt-3 h-3" style={{ width: `${w}%` }} />
          <Skeleton className="mt-2 h-3" style={{ width: `${w - 20}%` }} />
        </div>
      ))}
    </SkeletonPage>
  );
}
