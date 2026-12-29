"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Archive, ChevronLeft, ChevronRight, Pin, Search, SquarePen } from "lucide-react";

import { useConversationControls, useOpenConversation } from "@/app/_components/shell2/conversation-controls";
import { useSenderName } from "@/app/_components/shell2/frame-extras";
import { useAgentActivity, useSessionActivity } from "@/app/_components/shell2/use-working-agents";
import { useAppContext, useCurrentAgent } from "@/app/_hooks/app-context";
import { useChatSearch } from "@/app/_hooks/use-chat-search";
import { sessionLabel, useArchivedSessions, useChatSessions } from "@/app/_hooks/use-chat-sessions";
import { useContextMenu, useLongPress } from "@/app/_components/ui/menu";
import { ShimmerText } from "@/app/_components/ui/shimmer-text";
import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import { agentStatusLabel, isBootingAfterCreate } from "@/lib/agent-status";
import { hitLabel, snippetLine, sortSearchHits, type ChatSearchHit } from "@/lib/chat-search";
import { markdownToPlain } from "@/lib/markdown-plain";
import type { ChatSessionSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./agent-avatar";
import { TopicMenu } from "./topic-menu";

// The phone's middle screen: one agent's conversations, between the agent list
// and the chat. A phone shows one level per screen, as messaging apps do. Rows
// are messenger rows, and a press and hold (a right click elsewhere) renames,
// pins, archives or deletes. Nothing is marked as the open conversation: this
// is a menu to pass through, not a list beside the chat. The archived ones are
// one row at the bottom that opens a screen of their own.

export function MobileAgentScreen({
  onBack,
  onOpened,
  onOpenArchived,
  shortcuts,
}: {
  onBack: () => void;
  /** After a conversation is opened or started: the phone shows the chat. */
  onOpened?: () => void;
  /** The Archived row: the phone shows the archived conversations. */
  onOpenArchived: () => void;
  /** The agent's pages (MobilePageChips): the list's first row, hidden while
   * searching. */
  shortcuts?: React.ReactNode;
}) {
  const router = useRouter();
  const { agent, agentId } = useCurrentAgent();
  const controls = useConversationControls(agentId ?? "");
  const { sessions, failed, retry, renameSession, togglePin, deleteSession, archiveSession, unarchiveSession } =
    useChatSessions(agentId ?? "");
  const archived = useArchivedSessions(agentId ?? "");
  const activity = useAgentActivity(agentId ?? "");
  const working = activity !== "idle";
  const [query, setQuery] = useState("");
  const { agents } = useAppContext();
  const openConversation = useOpenConversation();

  const list = useMemo(() => sessions ?? [], [sessions]);
  const q = query.trim().toLowerCase();
  // The search, as the desktop column's: the list's own filter at
  // once, then the server's matches in every message and in other agents.
  const search = useChatSearch(query, agentId ?? "");
  const found = useMemo(
    () => (search.hits ? sortSearchHits(search.hits, agentId ?? "", list, archived ?? [], query) : null),
    [search.hits, agentId, list, archived, query],
  );
  const hit = (s: ChatSessionSummary) => rowMatches(s, q) || Boolean(found?.matched.has(s.session_key));
  const shown = q ? list.filter(hit) : list;
  // A search finds archived conversations too, after the rest, each marked.
  const archivedShown = q ? (archived ?? []).filter(hit) : [];
  const snippetFor = (s: ChatSessionSummary) =>
    q && !sessionLabel(s).toLowerCase().includes(q) ? found?.snippets.get(s.session_key) : undefined;
  const unlisted = q ? (found?.unlisted ?? []) : [];
  const elsewhere = q ? (found?.elsewhere ?? []) : [];
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? "Another agent";
  if (!agent || !agentId) return null;

  const open = (key: string) => {
    controls.select(key);
    onOpened?.();
  };
  const startNew = () => {
    controls.startNew();
    onOpened?.();
  };

  const count = list.length;
  const live = agent.status === "live";
  const needsYou = live && activity === "needs_you";
  const status =
    !live ? (
      isBootingAfterCreate(agent) ? "Creating…" : agentStatusLabel(agent)
    ) : needsYou ? (
      <ShimmerText tone="amber" className="text-[12px] font-medium">
        Needs you
      </ShimmerText>
    ) : working ? (
      <ShimmerText className="text-[12px]">Working…</ShimmerText>
    ) : sessions === null ? (
      " "
    ) : (
      `${count} ${count === 1 ? "conversation" : "conversations"}`
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background md:hidden">
      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-card/50 px-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to agents"
          className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors active:bg-muted/50"
        >
          <ChevronLeft className="size-5" />
        </button>
        <button
          type="button"
          onClick={() => router.push("/app/settings/agent")}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1 py-1 text-left"
        >
          <AgentAvatar
            agent={agent}
            working={live && working}
            needsYou={needsYou}
            className="h-9 w-9 rounded-xl"
            textClassName="text-[14px]"
          />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-[16px] font-semibold text-foreground">
              {agent.name}
            </span>
            <span className="truncate text-[12px] leading-tight text-muted-foreground">
              {status}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={startNew}
          title="New conversation"
          aria-label="New conversation"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20"
        >
          <SquarePen className="size-[18px]" />
        </button>
      </div>

      <div className="px-4 pb-2 pt-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/60" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats and messages"
            aria-label="Search conversations"
            className="h-10 w-full rounded-xl border border-border bg-card/40 pl-9 pr-3 text-[15px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        {!q && shortcuts}
        {sessions === null &&
          (failed ? (
            <button
              type="button"
              onClick={retry}
              className="w-full px-3 py-6 text-center text-[14px] text-muted-foreground"
            >
              Couldn&rsquo;t load the conversations. Try again
            </button>
          ) : (
            <ListSkeleton />
          ))}
        {shown.map((s) => (
          <ConversationRow
            key={s.id}
            agentId={agentId}
            session={s}
            open={s.session_key === controls.activeKey}
            snippet={snippetFor(s)}
            onOpen={() => open(s.session_key)}
            onRename={(title) => void renameSession(s, title)}
            onTogglePin={() => void togglePin(s)}
            onDelete={() => {
              controls.remove(s.session_key);
              void deleteSession(s);
            }}
            onArchive={() => {
              controls.remove(s.session_key);
              void archiveSession(s);
            }}
          />
        ))}
        {archivedShown.map((s) => (
          <ConversationRow
            key={s.id}
            agentId={agentId}
            session={s}
            open={s.session_key === controls.activeKey}
            archivedLabel
            snippet={snippetFor(s)}
            onOpen={() => open(s.session_key)}
            onRename={() => {}}
            onTogglePin={() => {}}
            onUnarchive={() => void unarchiveSession(s)}
            onDelete={() => {
              controls.remove(s.session_key);
              void deleteSession(s);
            }}
          />
        ))}
        {!q && sessions !== null && list.length === 0 && (
          <div className="px-3 py-6 text-center text-[14px] text-muted-foreground">
            No conversations with {agent.name} yet.
            <button
              type="button"
              onClick={startNew}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-primary/10 py-3 text-[15px] font-medium text-primary ring-1 ring-primary/20"
            >
              <SquarePen className="size-4" />
              Start a conversation
            </button>
          </div>
        )}
        {unlisted.map((h) => (
          <MobileHitRow key={h.session_key} hit={h} query={query} onOpen={() => open(h.session_key)} />
        ))}
        {q &&
          sessions !== null &&
          shown.length + archivedShown.length + unlisted.length === 0 &&
          (search.searching ? (
            <div className="px-3 py-4 text-[14px] text-muted-foreground/70">Searching messages…</div>
          ) : (
            elsewhere.length === 0 && (
              <div className="px-3 py-4 text-[14px] text-muted-foreground/70">
                No conversations match &ldquo;{query.trim()}&rdquo;.
              </div>
            )
          ))}
        {elsewhere.length > 0 && (
          <div role="group" aria-label="Matches in other agents" className="space-y-0.5 pt-2">
            <p className="px-3 pb-1 text-[12px] font-medium uppercase tracking-wide text-muted-foreground/60">
              In other agents
            </p>
            {elsewhere.map((h) => (
              <MobileHitRow
                key={`${h.agent_id}:${h.session_key}`}
                hit={h}
                query={query}
                agentName={agentName(h.agent_id)}
                onOpen={() => {
                  openConversation(h.agent_id, h.session_key);
                  onOpened?.();
                }}
              />
            ))}
          </div>
        )}
        {!q && archived !== null && archived.length > 0 && (
          <button
            type="button"
            onClick={onOpenArchived}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors active:bg-foreground/[0.05]"
          >
            <Archive className="size-[18px] shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-foreground/90">
              Archived
            </span>
            <span className="shrink-0 text-[14px] tabular-nums text-muted-foreground">
              {archived.length}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
          </button>
        )}
      </div>
    </div>
  );
}

/** The agent's archived conversations: the same rows, muted a little. A press
 * and hold offers Unarchive and Delete. */
export function MobileArchivedScreen({
  onBack,
  onOpened,
}: {
  onBack: () => void;
  /** After a conversation is opened: the phone shows the chat. */
  onOpened?: () => void;
}) {
  const { agent, agentId } = useCurrentAgent();
  const controls = useConversationControls(agentId ?? "");
  const { deleteSession, unarchiveSession } = useChatSessions(agentId ?? "");
  const archived = useArchivedSessions(agentId ?? "");
  if (!agent || !agentId) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background md:hidden">
      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-card/50 px-2 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to conversations"
          className="flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors active:bg-muted/50"
        >
          <ChevronLeft className="size-5" />
        </button>
        <span className="flex min-w-0 flex-1 flex-col px-1 py-1">
          <span className="truncate text-[16px] font-semibold text-foreground">Archived</span>
          <span className="truncate text-[12px] leading-tight text-muted-foreground">
            {agent.name}
          </span>
        </span>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2 pt-2">
        {archived === null && <ListSkeleton />}
        {archived?.map((s) => (
          <ConversationRow
            key={s.id}
            agentId={agentId}
            session={s}
            open={s.session_key === controls.activeKey}
            onOpen={() => {
              controls.select(s.session_key);
              onOpened?.();
            }}
            onRename={() => {}}
            onTogglePin={() => {}}
            onUnarchive={() => void unarchiveSession(s)}
            onDelete={() => {
              controls.remove(s.session_key);
              void deleteSession(s);
            }}
          />
        ))}
        {archived !== null && archived.length === 0 && (
          <div className="px-3 py-6 text-center text-[14px] text-muted-foreground">
            No archived conversations.
          </div>
        )}
      </div>
    </div>
  );
}

function rowMatches(s: ChatSessionSummary, q: string): boolean {
  return `${sessionLabel(s)} ${s.last_message ?? ""}`.toLowerCase().includes(q);
}

/** The newest message on either side, as one plain line. */
function previewLine(s: ChatSessionSummary, sender: (s: ChatSessionSummary) => string): string {
  const last = markdownToPlain(s.last_message ?? "");
  if (!last) return "No messages yet";
  return s.last_role === "user" ? `${sender(s)}: ${last}` : last;
}

/** A row's time the way a messenger's chat list shows it: the clock today,
 * the weekday within the week, the date before that. */
function listWhen(iso: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const now = new Date();
  if (then.toDateString() === now.toDateString()) {
    return then.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  const days = (now.getTime() - then.getTime()) / 86_400_000;
  if (days < 6) return then.toLocaleDateString(undefined, { weekday: "short" });
  return then.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

function ConversationRow({
  agentId,
  session,
  open,
  archivedLabel = false,
  snippet,
  onOpen,
  onRename,
  onTogglePin,
  onDelete,
  onArchive,
  onUnarchive,
}: {
  agentId: string;
  session: ChatSessionSummary;
  /** The conversation open in the chat behind this screen. */
  open: boolean;
  /** A search's archived match: says "Archived" beside its time. */
  archivedLabel?: boolean;
  /** A search's match in the messages, in place of the last message. */
  snippet?: string;
  onOpen: () => void;
  onRename: (title: string) => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onArchive?: () => void;
  /** An archived row: muted, and its menu is Unarchive and Delete. */
  onUnarchive?: () => void;
}) {
  const ctx = useContextMenu();
  const press = useLongPress(ctx.openAt);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const label = sessionLabel(session);
  const archived = Boolean(onUnarchive);
  // The open conversation is marked read as it arrives; a count on it would
  // only flicker. Archived ones are out of sight on purpose and keep quiet.
  const unread = !open && !archived && Boolean(session.unread);
  const unreadCount = Math.max(1, session.unread_count ?? 0);
  // A turn in flight here says so in place of the last message.
  const activity = useSessionActivity(agentId, session.session_key);
  const senderName = useSenderName();

  const commitRename = () => {
    setEditing(false);
    const title = draft.trim();
    if (title && title !== label) onRename(title);
  };

  if (editing) {
    return (
      <div className="px-2 py-1.5">
        <input
          autoFocus
          value={draft}
          maxLength={200}
          aria-label="Conversation name"
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitRename();
            if (e.key === "Escape") setEditing(false);
          }}
          className="h-11 w-full rounded-xl border border-ring/50 bg-input/50 px-3 text-[15px] text-foreground outline-none"
        />
      </div>
    );
  }

  return (
    <div {...ctx.props} {...press.handlers} className="select-none [-webkit-touch-callout:none]">
      <button
        type="button"
        onClick={() => {
          if (press.held.current) {
            press.held.current = false;
            return;
          }
          onOpen();
        }}
        className="flex w-full flex-col rounded-xl px-3 py-3 text-left transition-colors active:bg-foreground/[0.05]"
      >
        <span className="flex items-baseline justify-between gap-3">
          <span
            className={cn(
              "min-w-0 truncate text-[15px]",
              unread
                ? "font-semibold text-foreground"
                : archived
                  ? "font-medium text-foreground/70"
                  : "font-medium text-foreground/90",
            )}
          >
            {label}
          </span>
          <span className="flex shrink-0 items-baseline gap-1.5 text-[12px] text-muted-foreground/60">
            {archivedLabel && (
              <span className="rounded bg-foreground/[0.06] px-1 text-[11px] font-medium text-muted-foreground">
                Archived
              </span>
            )}
            {listWhen(session.updated_at)}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          {activity === "needs_you" ? (
            <ShimmerText tone="amber" className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
              Needs you
            </ShimmerText>
          ) : activity === "working" ? (
            <ShimmerText className="min-w-0 flex-1 truncate text-[13.5px]">Working…</ShimmerText>
          ) : (
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[13.5px]",
                unread
                  ? "text-foreground/75"
                  : archived
                    ? "text-muted-foreground/75"
                    : "text-muted-foreground",
              )}
            >
              {snippet ?? previewLine(session, senderName)}
            </span>
          )}
          {unread ? (
            <span
              aria-label={`${unreadCount} unread`}
              className="inline-flex min-w-[20px] shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-5 text-primary-foreground"
            >
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : (
            session.pinned &&
            !archived && (
              <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground/60" />
            )
          )}
        </span>
      </button>
      <TopicMenu
        ctx={ctx}
        session={session}
        onStartRename={() => {
          setDraft(label);
          setEditing(true);
        }}
        onTogglePin={onTogglePin}
        onDelete={onDelete}
        onArchive={onArchive}
        onUnarchive={onUnarchive}
      />
    </div>
  );
}

const SKELETON_ROWS: Array<[number, number]> = [
  [120, 220],
  [96, 180],
  [140, 200],
  [84, 160],
];

function ListSkeleton() {
  return (
    <SkeletonPage label="Loading conversations" className="space-y-0.5">
      {SKELETON_ROWS.map(([title, line], i) => (
        <div key={i} className="px-3 py-3">
          <div className="flex items-center justify-between">
            <Skeleton className="h-3.5" style={{ width: title }} />
            <Skeleton className="h-3 w-10" />
          </div>
          <Skeleton className="mt-2 h-3" style={{ width: line }} />
        </div>
      ))}
    </SkeletonPage>
  );
}

/** A conversation only the server's search found: another agent's,
 * named beside its time, or one of this agent's past the list's cap. */
function MobileHitRow({
  hit,
  query,
  agentName,
  onOpen,
}: {
  hit: ChatSearchHit;
  query: string;
  agentName?: string;
  onOpen: () => void;
}) {
  const line = hit.snippet
    ? snippetLine(hit.snippet, query)
    : markdownToPlain(hit.preview) || "No messages yet";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full flex-col rounded-xl px-3 py-3 text-left transition-colors active:bg-foreground/[0.05]"
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-[15px] font-medium text-foreground/90">{hitLabel(hit)}</span>
        <span className="flex shrink-0 items-baseline gap-1.5 text-[12px] text-muted-foreground/60">
          {agentName && (
            <span className="max-w-[8rem] truncate rounded bg-foreground/[0.06] px-1 text-[11px] font-medium text-muted-foreground">
              {agentName}
            </span>
          )}
          {hit.archived && (
            <span className="rounded bg-foreground/[0.06] px-1 text-[11px] font-medium text-muted-foreground">
              Archived
            </span>
          )}
          {listWhen(hit.updated_at)}
        </span>
      </span>
      <span className="mt-0.5 min-w-0 truncate text-[13.5px] text-muted-foreground">{line}</span>
    </button>
  );
}
