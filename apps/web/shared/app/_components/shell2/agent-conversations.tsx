"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, ChevronDown, ChevronRight, Pin, Sparkles } from "lucide-react";

import {
  useConversationControls,
  useOpenAgent,
  useOpenConversation,
} from "@/app/_components/shell2/conversation-controls";
import { SessionBadge, useChatFilter, useSenderName } from "@/app/_components/shell2/frame-extras";
import { useSessionActivity } from "@/app/_components/shell2/use-working-agents";
import { useAppContext } from "@/app/_hooks/app-context";
import { useChatSearch } from "@/app/_hooks/use-chat-search";
import { sessionLabel, useArchivedSessions, useChatSessions, useSession } from "@/app/_hooks/use-chat-sessions";
import { useContextMenu, useLongPress } from "@/app/_components/ui/menu";
import { ShimmerText } from "@/app/_components/ui/shimmer-text";
import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import { hitLabel, snippetLine, sortSearchHits, type ChatSearchHit } from "@/lib/chat-search";
import { formatWhen } from "@/lib/format-when";
import { markdownToPlain } from "@/lib/markdown-plain";
import type { Agent, ChatSessionSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { AgentSectionsMenu } from "./agent-menu";
import { AgentRow, TREE_HOVER, TREE_SELECTED } from "./agent-row";
import { TopicMenu } from "./topic-menu";

// An agent's conversations in the sidebar: under its row in the tree, five and
// then "Show more", so the sidebar stays short however many agents there are,
// or the whole list as the chats column of the other layouts. The archived ones
// close the list as a folded group. The phone has screens of its own for these
// (mobile-agent-screen.tsx).

const EXPANDED_KEY = "azaris:sidebar-expanded";
/** The agent whose list last opened because it became the open agent. A reload
 * lands on it again, and must not reopen a list the owner closed there. */
const OPENED_FOR_KEY = "azaris:sidebar-expanded:active";
/** Agents whose list is past "Show more". */
const SHOW_ALL_KEY = "azaris:sidebar-show-all";
/** Agents whose Archived group is open. */
const ARCHIVED_OPEN_KEY = "azaris:sidebar-archived-open";
const FOLD = 5;

function readIds(key: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : null;
  } catch {
    // Storage disabled or garbled: nothing remembered.
    return null;
  }
}

function writeIds(key: string, ids: Iterable<string>) {
  try {
    window.localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    // As above: this page still works, the next one starts fresh.
  }
}

/** Which agents have their conversations open, remembered by this browser.
 * Opening an agent opens its list, and its name folds or unfolds it. A list the
 * owner closed stays closed, reloads included, until they open another agent
 * and come back. */
export function useExpandedAgents(activeAgentId: string | null) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [restored, setRestored] = useState(false);
  const openedFor = useRef<string | null>(null);
  // Before paint, so a reload never draws the tree closed for a frame.
  useLayoutEffect(() => {
    const stored = readIds(EXPANDED_KEY);
    try {
      openedFor.current = window.localStorage.getItem(OPENED_FOR_KEY);
    } catch {
      // As above.
    }
    if (stored && stored.length > 0) setExpanded(new Set(stored));
    setRestored(true);
  }, []);
  useEffect(() => {
    if (!restored || !activeAgentId || openedFor.current === activeAgentId) return;
    openedFor.current = activeAgentId;
    try {
      window.localStorage.setItem(OPENED_FOR_KEY, activeAgentId);
    } catch {
      // As above.
    }
    setExpanded((prev) => (prev.has(activeAgentId) ? prev : new Set(prev).add(activeAgentId)));
  }, [restored, activeAgentId]);
  useEffect(() => {
    if (restored) writeIds(EXPANDED_KEY, expanded);
  }, [restored, expanded]);

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const expand = useCallback((id: string) => {
    setExpanded((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, []);
  return { expanded, toggle, expand };
}

/** A per-agent switch remembered per browser alongside which lists are
 * open: whether the list is past "Show more" (SHOW_ALL_KEY), whether its
 * Archived group is open (ARCHIVED_OPEN_KEY). */
function useAgentFlag(storageKey: string, agentId: string): [boolean, (on: boolean) => void] {
  const [flag, setFlagState] = useState(false);
  useLayoutEffect(() => {
    setFlagState(readIds(storageKey)?.includes(agentId) ?? false);
  }, [storageKey, agentId]);
  const setFlag = useCallback(
    (on: boolean) => {
      setFlagState(on);
      const ids = new Set(readIds(storageKey) ?? []);
      if (on) ids.add(agentId);
      else ids.delete(agentId);
      writeIds(storageKey, ids);
    },
    [storageKey, agentId],
  );
  return [flag, setFlag];
}

/** One agent in the tree: its row, and its conversations while open. */
export function TreeAgent({
  agent,
  active,
  expanded,
  onToggle,
  onExpand,
  showMainBadge,
  sectionsMenu,
  dragging,
  dropIndicator,
  dragProps,
}: {
  agent: Agent;
  active: boolean;
  expanded: boolean;
  onToggle: (id: string) => void;
  onExpand: (id: string) => void;
  showMainBadge: boolean;
  sectionsMenu?: AgentSectionsMenu;
  dragging?: boolean;
  dropIndicator?: boolean;
  dragProps?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
}) {
  const controls = useConversationControls(agent.id);
  const openAgent = useOpenAgent();

  // Another agent whose list is folded opens on its latest conversation, and
  // its list unfolds. An open list, or the agent already on screen, folds or
  // unfolds and nothing else, so closing a list is one click.
  const activate = () => {
    if (active || expanded) {
      onToggle(agent.id);
      return;
    }
    onExpand(agent.id);
    void openAgent(agent.id);
  };
  const startNew = () => {
    onExpand(agent.id);
    controls.startNew();
  };

  return (
    <div>
      <AgentRow
        agent={agent}
        active={active}
        showMainBadge={showMainBadge}
        sectionsMenu={sectionsMenu}
        dragging={dragging}
        dropIndicator={dropIndicator}
        dragProps={dragProps}
        variant="compact"
        expanded={expanded}
        onActivate={activate}
        onNewConversation={startNew}
      />
      {expanded && (
        <AgentConversations
          agentId={agent.id}
          activeKey={controls.activeKey}
          highlight={active}
          onSelect={controls.select}
          onRemove={controls.remove}
          onNew={startNew}
        />
      )}
    </div>
  );
}

/** An agent's conversations: indented under its row ("tree"), or two-line rows
 * filtered by `query` ("column"). */
export function AgentConversations({
  agentId,
  activeKey,
  highlight,
  onSelect,
  onRemove,
  onNew,
  variant = "tree",
  query = "",
}: {
  agentId: string;
  activeKey: string;
  highlight: boolean;
  onSelect: (key: string) => void;
  onRemove: (key: string) => void;
  onNew: () => void;
  variant?: "tree" | "column";
  query?: string;
}) {
  const {
    sessions,
    failed,
    retry,
    renameSession,
    togglePin,
    deleteSession,
    archiveSession,
    unarchiveSession,
  } = useChatSessions(agentId);
  const archived = useArchivedSessions(agentId);
  const openSession = useSession(agentId, activeKey);
  const [showAll, setShowAll] = useAgentFlag(SHOW_ALL_KEY, agentId);
  const [archivedOpen, setArchivedOpen] = useAgentFlag(ARCHIVED_OPEN_KEY, agentId);
  const column = variant === "column";
  const needle = query.trim().toLowerCase();
  const { agents } = useAppContext();
  const openConversation = useOpenConversation();

  const all = useMemo(() => sessions ?? [], [sessions]);
  const { list, picker, none } = useChatFilter(all, highlight ? activeKey : "");
  const activeIndex = highlight
    ? list.findIndex((s) => s.session_key === activeKey)
    : -1;
  // The column's search: at once, what the rows show (the title and the newest
  // message as plain text). A moment later the server's answer adds chats
  // matched further back in their messages, with the text around the match as
  // their second line, and other agents' chats.
  const search = useChatSearch(column ? query : "", agentId);
  const found = useMemo(
    () => (search.hits ? sortSearchHits(search.hits, agentId, list, archived ?? [], query) : null),
    [search.hits, agentId, list, archived, query],
  );
  const matches = useCallback(
    (s: ChatSessionSummary) =>
      sessionLabel(s).toLowerCase().includes(needle) ||
      markdownToPlain(s.last_message ?? "").toLowerCase().includes(needle) ||
      Boolean(found?.matched.has(s.session_key)),
    [needle, found],
  );
  // A row matched in its messages rather than its title shows the match.
  const snippetFor = (s: ChatSessionSummary) =>
    needle && !sessionLabel(s).toLowerCase().includes(needle)
      ? found?.snippets.get(s.session_key)
      : undefined;
  const elsewhere = column && needle ? (found?.elsewhere ?? []) : [];
  const unlisted = column && needle ? (found?.unlisted ?? []) : [];
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? "Another agent";
  // Five, then "Show more". The open conversation stays in view even when
  // it sits past the fold. The column lists everything and scrolls.
  const shown = useMemo(() => {
    if (column) return needle ? list.filter(matches) : list;
    if (showAll || list.length <= FOLD) return list;
    const head = list.slice(0, FOLD);
    return activeIndex >= FOLD ? [...head, list[activeIndex]] : head;
  }, [column, needle, matches, list, showAll, activeIndex]);
  // A search finds archived chats too, after the rest, each marked so.
  const archivedMatches = useMemo(
    () => (column && needle ? (archived ?? []).filter(matches) : []),
    [column, needle, matches, archived],
  );
  const activeArchived = highlight
    ? (archived?.find((s) => s.session_key === activeKey) ?? null)
    : null;
  // A conversation that has not had its first turn has no row yet. It shows as
  // "New chat" at the top, so starting one never looks like nothing happened.
  const activeIsUnsaved = highlight && sessions !== null && activeKey !== "" && openSession === null && !needle;
  const indent = column ? "px-3" : "pl-11 pr-2";
  const archivedRow = (s: ChatSessionSummary, labelled = false) => (
    <ConversationItem
      key={s.id}
      agentId={agentId}
      variant={variant}
      session={s}
      active={highlight && s.session_key === activeKey}
      archivedLabel={labelled}
      snippet={snippetFor(s)}
      onSelect={() => onSelect(s.session_key)}
      onRename={() => {}}
      onTogglePin={() => {}}
      onUnarchive={() => void unarchiveSession(s)}
      onDelete={() => {
        onRemove(s.session_key);
        void deleteSession(s);
      }}
    />
  );

  return (
    <div
      role="group"
      aria-label="Conversations"
      className={column ? "space-y-px" : "space-y-px pb-1.5 pt-0.5"}
    >
      {picker && all.length > 0 && !needle && <div className={cn("pb-1", indent)}>{picker}</div>}
      {activeIsUnsaved && (
        <div
          aria-current="true"
          className={cn(
            "flex w-full items-center rounded-lg py-1.5 text-[13.5px] text-foreground",
            column && "rounded-xl py-2.5 font-medium",
            indent,
            TREE_SELECTED,
          )}
        >
          New chat
        </div>
      )}
      {sessions === null && failed && (
        <button
          type="button"
          onClick={retry}
          className={cn(
            "flex w-full rounded-lg py-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground",
            indent,
            TREE_HOVER,
          )}
        >
          Couldn&rsquo;t load the conversations. Try again
        </button>
      )}
      {sessions === null && !failed && (
        <SkeletonPage
          label="Loading conversations"
          className={cn("space-y-2 py-1.5", column ? "px-3" : "pl-11 pr-4")}
        >
          {[140, 112, 128].map((w, i) => (
            <Skeleton key={i} className="h-3" style={{ width: w }} />
          ))}
        </SkeletonPage>
      )}
      {shown.map((s) => (
        <ConversationItem
          key={s.id}
          agentId={agentId}
          variant={variant}
          session={s}
          active={highlight && s.session_key === activeKey}
          snippet={snippetFor(s)}
          onSelect={() => onSelect(s.session_key)}
          onRename={(title) => void renameSession(s, title)}
          onTogglePin={() => void togglePin(s)}
          onDelete={() => {
            onRemove(s.session_key);
            void deleteSession(s);
          }}
          // Archiving the open conversation leaves it as deleting does.
          onArchive={() => {
            onRemove(s.session_key);
            void archiveSession(s);
          }}
        />
      ))}
      {archivedMatches.map((s) => archivedRow(s, true))}
      {unlisted.map((h) => (
        <SearchHitRow
          key={h.session_key}
          hit={h}
          query={query}
          active={highlight && h.session_key === activeKey}
          onSelect={() => onSelect(h.session_key)}
        />
      ))}
      {none && all.length > 0 && list.length === 0 && !needle && (
        <p className={cn("py-1.5 text-[12.5px] text-muted-foreground/70", indent)}>{none}</p>
      )}
      {sessions !== null && all.length === 0 && !activeIsUnsaved && !needle && (
        <button
          type="button"
          onClick={onNew}
          className={cn(
            "flex w-full rounded-lg py-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground",
            indent,
            TREE_HOVER,
          )}
        >
          Start a conversation
        </button>
      )}
      {column &&
        needle &&
        sessions !== null &&
        shown.length + archivedMatches.length + unlisted.length === 0 &&
        (search.searching ? (
          <p className="px-3 py-2 text-[12.5px] text-muted-foreground/70">Searching messages…</p>
        ) : (
          elsewhere.length === 0 && (
            <p className="px-3 py-2 text-[12.5px] text-muted-foreground/70">
              No chats match &ldquo;{query.trim()}&rdquo;.
            </p>
          )
        ))}
      {elsewhere.length > 0 && (
        <div role="group" aria-label="Matches in other agents" className="space-y-px pt-2">
          <p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/60">
            In other agents
          </p>
          {elsewhere.map((h) => (
            <SearchHitRow
              key={`${h.agent_id}:${h.session_key}`}
              hit={h}
              query={query}
              agentName={agentName(h.agent_id)}
              active={false}
              onSelect={() => openConversation(h.agent_id, h.session_key)}
            />
          ))}
        </div>
      )}
      {!column && list.length > FOLD && (
        <button
          type="button"
          onClick={() => setShowAll(!showAll)}
          className={cn(
            "flex w-full rounded-lg py-1.5 pl-11 pr-2 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground",
            TREE_HOVER,
          )}
        >
          {showAll ? "Show less" : "Show more"}
        </button>
      )}
      {/* The archived ones, folded. The open one still shows, as "Show more"
          keeps the open conversation in view. */}
      {!needle && archived !== null && archived.length > 0 && (
        <div role="group" aria-label="Archived conversations">
          <button
            type="button"
            onClick={() => setArchivedOpen(!archivedOpen)}
            aria-expanded={archivedOpen}
            className={cn(
              "flex w-full items-center gap-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground",
              // The icon sits in the gutter, so the word starts on the
              // titles' edge.
              column ? "rounded-xl px-3 py-2" : "rounded-lg py-1.5 pl-6 pr-2",
              TREE_HOVER,
            )}
          >
            <Archive className="size-3.5 shrink-0" />
            <span className="truncate">Archived</span>
            {archivedOpen ? (
              <ChevronDown className="size-3 shrink-0 text-muted-foreground/70" />
            ) : (
              <ChevronRight className="size-3 shrink-0 text-muted-foreground/70" />
            )}
            <span className="ml-auto shrink-0 text-[12px] tabular-nums text-muted-foreground/70">
              {archived.length}
            </span>
          </button>
          {archivedOpen
            ? archived.map((s) => archivedRow(s))
            : activeArchived && archivedRow(activeArchived)}
        </div>
      )}
    </div>
  );
}

function ConversationItem({
  agentId,
  variant = "tree",
  session,
  active,
  archivedLabel = false,
  snippet,
  onSelect,
  onRename,
  onTogglePin,
  onDelete,
  onArchive,
  onUnarchive,
}: {
  agentId: string;
  variant?: "tree" | "column";
  session: ChatSessionSummary;
  active: boolean;
  /** A search's archived match: says "Archived" beside its time. */
  archivedLabel?: boolean;
  /** A search's match in the messages: the column's second line. */
  snippet?: string;
  onSelect: () => void;
  onRename: (title: string) => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onArchive?: () => void;
  /** An archived row: muted, and its menu is Unarchive and Delete. */
  onUnarchive?: () => void;
}) {
  const ctx = useContextMenu();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const press = useLongPress(ctx.openAt);
  // The tap that ends a hold opened the menu. It must not also open the chat.
  const open = () => {
    if (press.held.current) press.held.current = false;
    else onSelect();
  };
  const label = sessionLabel(session);
  const archived = Boolean(onUnarchive);
  // The open conversation is marked read as it arrives; a count on it would
  // only flicker. Archived ones are out of sight on purpose, so they keep
  // quiet too.
  const unread = !active && !archived && Boolean(session.unread);
  const unreadCount = Math.max(1, session.unread_count ?? 0);
  // A turn in flight here: the row says so, as the agent's row does.
  const activity = useSessionActivity(agentId, session.session_key);

  const commitRename = () => {
    setEditing(false);
    const title = draft.trim();
    if (title && title !== label) onRename(title);
  };

  const column = variant === "column";
  const senderName = useSenderName();

  if (editing) {
    return (
      <div className={column ? "px-1.5 py-1" : "py-0.5 pl-10 pr-2"}>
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
          className="w-full rounded-md border border-ring/50 bg-input/50 px-1.5 py-1 text-[13.5px] text-foreground outline-none"
        />
      </div>
    );
  }

  const badge = unread && (
    <span
      aria-label={`${unreadCount} unread`}
      className="inline-flex min-w-[18px] shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-[18px] text-primary-foreground"
    >
      {unreadCount > 99 ? "99+" : unreadCount}
    </span>
  );
  const pin = !unread && session.pinned && !archived && (
    <Pin aria-label="Pinned" className="size-3 shrink-0 text-muted-foreground/60" />
  );
  const started = session.agent_started && (
    <Sparkles aria-label="Started by the agent" className="size-3 shrink-0 text-muted-foreground/60" />
  );

  if (column) {
    // Title and when on top, the newest message under it.
    const latest = markdownToPlain(session.last_message ?? "");
    const preview = snippet
      ? snippet
      : latest
        ? session.last_role === "user"
          ? `${senderName(session)}: ${latest}`
          : latest
        : "No messages yet";
    return (
      <div {...ctx.props} {...press.handlers} className="select-none [-webkit-touch-callout:none]">
        <button
          type="button"
          onClick={open}
          aria-current={active ? "true" : undefined}
          className={cn(
            "flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 text-left transition-colors",
            active ? TREE_SELECTED : TREE_HOVER,
          )}
        >
          <span className="flex w-full min-w-0 items-center gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[13.5px]",
                active || unread
                  ? "font-medium text-foreground"
                  : archived
                    ? "text-foreground/65"
                    : "text-foreground/85",
              )}
            >
              {label}
            </span>
            <SessionBadge session={session} />
            {pin}
            {started}
            {archivedLabel && (
              <span className="shrink-0 rounded bg-foreground/[0.06] px-1 text-[10.5px] font-medium text-muted-foreground">
                Archived
              </span>
            )}
            <span className="shrink-0 text-[11px] text-muted-foreground/70">
              {formatWhen(session.updated_at)}
            </span>
          </span>
          <span className="flex w-full min-w-0 items-center gap-2">
            {activity === "needs_you" ? (
              <ShimmerText tone="amber" className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                Needs you
              </ShimmerText>
            ) : activity === "working" ? (
              <ShimmerText className="min-w-0 flex-1 truncate text-[12.5px]">Working…</ShimmerText>
            ) : (
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[12.5px]",
                  archived ? "text-muted-foreground/70" : "text-muted-foreground",
                )}
              >
                {preview}
              </span>
            )}
            {badge}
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

  return (
    <div {...ctx.props} {...press.handlers} className="select-none [-webkit-touch-callout:none]">
      <button
        type="button"
        onClick={open}
        aria-current={active ? "true" : undefined}
        className={cn(
          // Titles start on the agent name's edge (44px).
          "flex w-full items-center gap-2 rounded-lg py-1.5 pl-11 pr-2 text-left text-[13.5px] transition-colors",
          active
            ? cn(TREE_SELECTED, "text-foreground")
            : cn(
                TREE_HOVER,
                unread
                  ? "font-medium text-foreground"
                  : archived
                    ? "text-foreground/55 hover:text-foreground"
                    : "text-foreground/75 hover:text-foreground",
              ),
        )}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <SessionBadge session={session} />
        {started}
        {/* One line, so the agent row's dot rather than the word. */}
        {activity !== "idle" && (
          <span
            role="img"
            aria-label={activity === "needs_you" ? "Needs you" : "Working"}
            className={cn(
              "size-1.5 shrink-0 animate-pulse rounded-full",
              activity === "needs_you" ? "bg-amber-400" : "bg-primary",
            )}
          />
        )}
        {badge || pin}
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

/** A chat only the server's search found: another agent's, named
 * beside its time, or one of this agent's past the list's cap. Its second
 * line is the text around the match. */
function SearchHitRow({
  hit,
  query,
  agentName,
  active,
  onSelect,
}: {
  hit: ChatSearchHit;
  query: string;
  /** Another agent's chat: whose. */
  agentName?: string;
  active: boolean;
  onSelect: () => void;
}) {
  const line = hit.snippet
    ? snippetLine(hit.snippet, query)
    : markdownToPlain(hit.preview) || "No messages yet";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-xl px-3 py-2 text-left transition-colors",
        active ? TREE_SELECTED : TREE_HOVER,
      )}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[13.5px] text-foreground/85">{hitLabel(hit)}</span>
        {agentName && (
          <span className="max-w-[7rem] shrink-0 truncate rounded bg-foreground/[0.06] px-1 text-[10.5px] font-medium text-muted-foreground">
            {agentName}
          </span>
        )}
        {hit.archived && (
          <span className="shrink-0 rounded bg-foreground/[0.06] px-1 text-[10.5px] font-medium text-muted-foreground">
            Archived
          </span>
        )}
        <span className="shrink-0 text-[11px] text-muted-foreground/70">{formatWhen(hit.updated_at)}</span>
      </span>
      <span className="min-w-0 truncate text-[12.5px] text-muted-foreground">{line}</span>
    </button>
  );
}
