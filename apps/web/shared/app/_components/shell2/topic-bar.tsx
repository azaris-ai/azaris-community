"use client";

import { useState } from "react";
import { Pin, Plus } from "lucide-react";

import { useContextMenu } from "@/app/_components/ui/menu";
import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import {
  sessionLabel,
  useArchivedSessions,
  useChatSessions,
} from "@/app/_hooks/use-chat-sessions";
import type { ChatSessionSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { TopicMenu } from "./topic-menu";

// Telegram-style topics: an agent's conversations as a row of bubbles above
// the chat. Click to switch, "+" for a new one, right-click a bubble to
// rename it, pin it, archive it or delete it.

export function TopicBar({
  agentId,
  activeSessionKey,
  onSelect,
  onNewChat,
  onDeleted,
}: {
  agentId: string;
  activeSessionKey: string;
  onSelect: (sessionKey: string) => void;
  onNewChat: () => void;
  onDeleted: (sessionKey: string) => void;
}) {
  const { sessions, renameSession, togglePin, deleteSession, archiveSession } =
    useChatSessions(agentId);
  const archived = useArchivedSessions(agentId);

  const list = sessions ?? [];
  // A conversation that hasn't had its first turn yet has no row — show it as
  // a temporary active bubble so switching topics never looks like a no-op.
  // An archived one open here is saved, just not in the row.
  const activeIsUnsaved =
    activeSessionKey !== "" &&
    !list.some((s) => s.session_key === activeSessionKey) &&
    !archived?.some((s) => s.session_key === activeSessionKey);

  return (
    // The fade at the scrolling edge is an overlay, NOT a mask on the row: a
    // mask makes its element a stacking context and clips everything inside
    // it, which put each pill's right-click menu behind the conversation and
    // out of sight.
    <div className="relative shrink-0" data-topic-bar>
      <div
        className={cn(
          "flex items-center gap-1.5 overflow-x-auto px-3 py-2",
          "scrollbar-none",
        )}
      >
        {/* New topics land at the left end of the row, so the "+" lives there
          too, and the unsaved pill (the newest conversation) sits first. */}
        <button
          type="button"
          onClick={onNewChat}
          title="New topic"
          className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:border-primary/40 hover:bg-muted/40 hover:text-foreground"
        >
          <Plus className="size-4" />
        </button>

        {activeIsUnsaved && (
          /* Every topic starts as "New chat" — the agent-opened first one
             included — and takes its name from the first question. */
          <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1.5 text-[13px] font-medium text-foreground">
            New chat
          </span>
        )}

        {sessions === null && (
          /* The first fetch in flight: the pills' shape, greyed out, so the
             row does not sit empty and then fill. */
          <SkeletonPage
            label="Loading topics"
            className="flex shrink-0 items-center gap-1.5"
          >
            {[96, 120, 72, 108].map((width, i) => (
              <Skeleton
                key={i}
                className="h-8 shrink-0 rounded-full"
                style={{ width }}
              />
            ))}
          </SkeletonPage>
        )}

        {list.map((s) => (
          <TopicPill
            key={s.id}
            session={s}
            active={s.session_key === activeSessionKey}
            onSelect={() => onSelect(s.session_key)}
            onRename={(title) => void renameSession(s, title)}
            onTogglePin={() => void togglePin(s)}
            onDelete={() => {
              onDeleted(s.session_key);
              void deleteSession(s);
            }}
            // Archiving the open topic leaves it as deleting does.
            onArchive={() => {
              onDeleted(s.session_key);
              void archiveSession(s);
            }}
          />
        ))}
      </div>
      {/* "There is more" reads as intentional instead of a pill sliced in
          half at the panel edge. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-background to-transparent"
      />
    </div>
  );
}

function TopicPill({
  session,
  active,
  onSelect,
  onRename,
  onTogglePin,
  onDelete,
  onArchive,
}: {
  session: ChatSessionSummary;
  active: boolean;
  onSelect: () => void;
  onRename: (title: string) => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onArchive: () => void;
}) {
  const ctx = useContextMenu();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  const label = sessionLabel(session);

  const commitRename = () => {
    setEditing(false);
    const title = draft.trim();
    if (title && title !== label) onRename(title);
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        maxLength={200}
        aria-label="Topic name"
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commitRename}
        onKeyDown={(e) => {
          if (e.key === "Enter") commitRename();
          if (e.key === "Escape") setEditing(false);
        }}
        className="w-52 shrink-0 rounded-full border border-ring/50 bg-input/50 px-3 py-1.5 text-[13px] font-medium text-foreground outline-none"
      />
    );
  }

  return (
    <div {...ctx.props} className="shrink-0">
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors",
          active
            ? "border-primary/40 bg-primary/10 text-foreground"
            : "border-border bg-card/40 text-muted-foreground hover:bg-muted/40 hover:text-foreground",
        )}
      >
        <span className="max-w-52 truncate">{label}</span>
        {session.pinned && (
          <Pin className="size-3 shrink-0 text-muted-foreground/60" />
        )}
        {/* The agent wrote here since the owner last looked (a routine's
            output, a finished turn); the open topic is marked read as it
            arrives, so the dot only ever points elsewhere. */}
        {session.unread && !active && (
          (session.unread_count ?? 0) > 0 ? (
            <span
              aria-label={`${session.unread_count} unread`}
              className="inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground"
            >
              {(session.unread_count ?? 0) > 99 ? "99+" : session.unread_count}
            </span>
          ) : (
            <span
              aria-label="unread"
              className="size-1.5 shrink-0 rounded-full bg-primary"
            />
          )
        )}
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
      />
    </div>
  );
}
