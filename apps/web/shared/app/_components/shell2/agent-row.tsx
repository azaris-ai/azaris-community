"use client";

import { memo, useState } from "react";
import { useRouter } from "next/navigation";
import { MoreHorizontal, SquarePen } from "lucide-react";

import { useAgentActions } from "@/app/_components/shell2/agent-actions";
import { useReviewCount } from "@/app/_components/shell2/use-review-counts";
import { useAgentActivity } from "@/app/_components/shell2/use-working-agents";
import { sessionLabel, useLastSession, useUnreadTotal } from "@/app/_hooks/use-chat-sessions";
import { agentStatusLabel, isBootingAfterCreate } from "@/lib/agent-status";
import { formatWhen } from "@/lib/format-when";
import { markdownToPlain } from "@/lib/markdown-plain";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useLongPress } from "@/app/_components/ui/menu";
import { ShimmerText } from "@/app/_components/ui/shimmer-text";
import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import { AgentAvatar } from "./agent-avatar";
import { useAgentMenu, type AgentSectionsMenu } from "./agent-menu";

// One agent in a list. The sidebar draws it on one line: a small face and the
// name. The phone draws it like a conversation: a larger face, the name, and a
// second line with the latest message (or the status while the agent isn't
// simply running). Right-click, or press and hold, opens its menu.

// Memoized: the workspace around it re-renders as a chat streams. A row only
// needs to when its agent or the selection changes.
export const AgentRow = memo(AgentRowImpl);

/** The open row: the text colour at a low alpha, so it reads as a grey pill on
 * the card in both themes. Hover is the same, fainter. Shared with the
 * conversation rows. */
export const TREE_SELECTED = "bg-foreground/[0.09]";
export const TREE_HOVER = "hover:bg-foreground/[0.05]";

function AgentRowImpl({
  agent,
  active,
  showMainBadge,
  sectionsMenu,
  dragging = false,
  dropIndicator = false,
  dragProps,
  variant = "full",
  onActivate,
  onNewConversation,
  expanded = false,
  expandable = true,
  roomy = false,
  stacked = false,
}: {
  agent: Agent;
  active: boolean;
  /** This row is the main agent and there are others: label it "Main". */
  showMainBadge: boolean;
  sectionsMenu?: AgentSectionsMenu;
  /** This row is the one being dragged (dims it). */
  dragging?: boolean;
  /** A dragged agent would drop BEFORE this row (top indicator line). */
  dropIndicator?: boolean;
  /** draggable + drag handlers, spread on the row root. */
  dragProps?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
  /** "compact": the sidebar's one-line row. "full": the phone's
   * conversation-style row. */
  variant?: "full" | "compact";
  /** Replaces the default click (open this agent's chat). */
  onActivate?: () => void;
  /** Compact rows: the hover button that starts a new conversation. */
  onNewConversation?: () => void;
  /** Compact rows: its conversations show underneath, each with its own
   * count, so the row drops the total. */
  expanded?: boolean;
  /** False for a compact row that opens its chats elsewhere: it says nothing
   * about being expanded. */
  expandable?: boolean;
  /** Compact rows with no chats to make room for: a 28px face and a slightly
   * larger name. */
  roomy?: boolean;
  /** Compact rows in the two-column sidebar's narrow list: the name alone,
   * with "Working…" under it while a turn runs, and no hover buttons. The
   * chats column beside it has the label, the menu and the new-chat button. */
  stacked?: boolean;
}) {
  const compact = variant === "compact";
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const { rename } = useAgentActions(agent);
  // A rename here edits the row in place.
  const menu = useAgentMenu(agent, sectionsMenu, {
    onRename: () => {
      setDraft(agent.name);
      setEditing(true);
    },
  });
  const press = useLongPress(menu.openAt);
  // The tap that ends a hold opened the menu. It must not also open the agent.
  const activate = () => {
    if (press.held.current) {
      press.held.current = false;
      return;
    }
    if (onActivate) onActivate();
    else router.push(`/app/chat/${agent.id}`);
  };
  const activity = useAgentActivity(agent.id);
  const working = activity !== "idle";
  const lastSession = useLastSession(agent.id);
  const unread = useUnreadTotal(agent.id);
  // Drafts waiting on the owner: a pill of its own, so "3 to review" reads
  // apart from "3 unread".
  const review = useReviewCount(agent.id);

  // The main agent shows "Main". Any other has a badge only when it was given
  // a label.
  const kindBadge = showMainBadge ? "Main" : agent.label?.trim() || null;
  // A status beats the preview whenever there is one worth saying. An agent
  // that is simply running shows the newest message on either side.
  const quietStatus = agent.status === "live";
  const latest = lastSession ? markdownToPlain(lastSession.last_message ?? "") : "";
  const secondLine = quietStatus
    ? lastSession
      ? latest
        ? lastSession.last_role === "user"
          ? `You: ${latest}`
          : latest
        : sessionLabel(lastSession)
      : "No conversations yet"
    : isBootingAfterCreate(agent)
      ? "Creating…"
      : agentStatusLabel(agent);
  const when =
    quietStatus && lastSession ? formatWhen(lastSession.updated_at) : null;

  const commitRename = () => {
    setEditing(false);
    rename(draft);
  };

  // A working agent sits at its laptop beside "Working…". One whose turn waits
  // on the owner waves, beside "Needs you".
  const atLaptop = working && quietStatus;
  const needsYou = atLaptop && activity === "needs_you";
  const activityLine = needsYou ? (
    <ShimmerText tone="amber" className="text-[12px] font-medium leading-4">
      Needs you
    </ShimmerText>
  ) : (
    <ShimmerText className="text-[12px] leading-4">Working…</ShimmerText>
  );
  const avatar = compact ? (
    <AgentAvatar
      agent={agent}
      working={atLaptop}
      needsYou={needsYou}
      className={roomy ? "h-7 w-7 rounded-[9px]" : "h-6 w-6 rounded-lg"}
      textClassName={roomy ? "text-[12px]" : "text-[11px]"}
    />
  ) : (
    <AgentAvatar
      agent={agent}
      working={atLaptop}
      needsYou={needsYou}
      className="h-10 w-10 rounded-xl"
      textClassName="text-sm"
    />
  );

  return (
    <div
      {...menu.props}
      {...press.handlers}
      {...dragProps}
      data-agent-id={agent.id}
      // A text-selection drag inside the rename input must not lift the row.
      draggable={Boolean(dragProps?.draggable) && !editing}
      className={cn("relative select-none [-webkit-touch-callout:none]", dragging && "opacity-40")}
    >
      {dropIndicator && (
        <div className="absolute inset-x-1 top-0 h-0.5 rounded bg-primary" />
      )}
      {editing ? (
        // The rename input replaces the clickable row entirely — an <input>
        // may not live inside a <button>.
        <div
          className={cn(
            "flex w-full items-center gap-2.5 bg-muted/30",
            compact ? "rounded-lg px-2.5 py-1 bg-foreground/[0.05]" : "rounded-xl p-2",
          )}
        >
          {!compact && <span className="w-2.5 shrink-0" />}
          {avatar}
          <input
            autoFocus
            value={draft}
            maxLength={60}
            aria-label="Agent name"
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRename();
              if (e.key === "Escape") setEditing(false);
            }}
            className="w-full min-w-0 flex-1 rounded-lg border border-ring/50 bg-input/50 px-2 py-1 text-[13px] font-semibold text-foreground outline-none"
          />
        </div>
      ) : compact ? (
        <div className="group/row relative">
          <button
            type="button"
            onClick={activate}
            aria-current={active ? "true" : undefined}
            aria-expanded={expandable ? expanded : undefined}
            className={cn(
              "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors",
              // Open, the highlight belongs to its conversation below.
              active && !expanded ? TREE_SELECTED : TREE_HOVER,
            )}
          >
            {avatar}
            <span
              className={cn(
                "flex min-w-0 flex-1 overflow-hidden",
                stacked ? "flex-col items-start" : "items-baseline gap-1.5",
              )}
            >
              <span
                className={cn(
                  "max-w-full shrink-0 truncate",
                  roomy ? "text-[14.5px]" : "text-[14px]",
                  stacked && "leading-[18px]",
                  active ? "font-medium text-foreground" : "text-foreground/85",
                )}
              >
                {agent.name}
              </span>
              {kindBadge && !stacked && (
                <span className="min-w-0 max-w-full truncate rounded-full border border-border bg-muted/40 px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-muted-foreground/70">
                  {kindBadge}
                </span>
              )}
              {stacked && atLaptop && activityLine}
            </span>
            {/* Signals yield to the hover actions, which take their place. */}
            <span className={cn("flex shrink-0 items-center gap-1.5", !stacked && "group-hover/row:invisible group-has-focus-visible/row:invisible")}>
              {!quietStatus ? (
                <span className="text-[11px] text-muted-foreground/60">
                  {isBootingAfterCreate(agent) ? "Creating…" : agentStatusLabel(agent)}
                </span>
              ) : (
                working &&
                !stacked && (
                  <span
                    role="img"
                    aria-label={needsYou ? "Needs you" : "Working"}
                    className={cn("size-1.5 animate-pulse rounded-full", needsYou ? "bg-amber-400" : "bg-primary")}
                  />
                )
              )}
              {review > 0 && (
                <span
                  aria-label={`${review} to review`}
                  title={`${review} to review`}
                  className="inline-flex min-w-4 items-center justify-center rounded-full border border-primary/50 bg-primary/10 px-1 text-[10px] font-semibold leading-4 text-primary"
                >
                  {review > 99 ? "99+" : review}
                </span>
              )}
              {!expanded && unread > 0 && (
                <span
                  aria-label={`${unread} unread`}
                  className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-[18px] text-primary-foreground"
                >
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </span>
          </button>
          {!stacked && (
            <span className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 group-hover/row:flex group-has-focus-visible/row:flex">
              <button
                type="button"
                onClick={(e) => menu.props.onContextMenu(e)}
                title="More"
                aria-label={`${agent.name} options`}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <MoreHorizontal className="size-3.5" />
              </button>
              {onNewConversation && (
                <button
                  type="button"
                  onClick={onNewConversation}
                  title="New conversation"
                  aria-label={`New conversation with ${agent.name}`}
                  className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <SquarePen className="size-3.5" />
                </button>
              )}
            </span>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={activate}
          aria-current={active ? "true" : undefined}
          className={cn(
            "flex w-full items-center gap-2.5 rounded-xl p-2 text-left transition-colors",
            active ? "bg-primary/10" : "hover:bg-muted/50",
          )}
        >
          {/* The gutter is always there, so faces line up whether or not a row
              is unread. The count is for a screen reader. */}
          <span className="flex w-2.5 shrink-0 items-center">
            {unread > 0 && (
              <span
                role="img"
                aria-label={`${unread} unread`}
                className="size-2.5 rounded-full bg-primary"
              />
            )}
          </span>
          {avatar}
          <div className="min-w-0 flex-1">
            {/* The name keeps its full width and the badge gives way. */}
            <div className="flex items-baseline justify-between gap-2">
              <span className="flex min-w-0 items-baseline gap-1.5 overflow-hidden">
                <span
                  className={cn(
                    "max-w-full shrink-0 truncate text-[13px] font-semibold",
                    active ? "text-foreground" : "text-foreground/90",
                  )}
                >
                  {agent.name}
                </span>
                {kindBadge && (
                  <span className="min-w-0 truncate rounded-full border border-border bg-muted/40 px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-muted-foreground/70">
                    {kindBadge}
                  </span>
                )}
              </span>
              {(when || review > 0) && (
                <span className="flex shrink-0 items-center gap-1.5">
                  {review > 0 && (
                    <span
                      aria-label={`${review} to review`}
                      title={`${review} to review`}
                      className="inline-flex min-w-4 items-center justify-center rounded-full border border-primary/50 bg-primary/10 px-1 text-[10px] font-semibold leading-4 text-primary"
                    >
                      {review > 99 ? "99+" : review}
                    </span>
                  )}
                  {when && (
                    <span className="text-[10px] text-muted-foreground/50">
                      {when}
                    </span>
                  )}
                </span>
              )}
            </div>
            <div className="truncate text-[12px] text-muted-foreground">
              {atLaptop ? activityLine : secondLine}
            </div>
          </div>
        </button>
      )}

      {menu.element}
    </div>
  );
}

/** The list while it loads: six rows in the full row's own layout. */
const SKELETON_ROWS: Array<[number, number]> = [
  [88, 150],
  [64, 104],
  [76, 132],
  [96, 84],
  [56, 160],
  [72, 116],
];

export function AgentListSkeleton() {
  return (
    <SkeletonPage label="Loading agents" className="space-y-0.5">
      {SKELETON_ROWS.map(([name, line], i) => (
        <div key={i} className="flex w-full items-center gap-2.5 rounded-xl p-2">
          <span className="w-2.5 shrink-0" />
          <Skeleton className="size-10 shrink-0 rounded-xl" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-3" style={{ width: name }} />
              <Skeleton className="h-2.5 w-8" />
            </div>
            <Skeleton className="mt-2 h-2.5" style={{ width: line }} />
          </div>
        </div>
      ))}
    </SkeletonPage>
  );
}
