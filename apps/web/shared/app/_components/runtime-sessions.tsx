"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCw,
} from "lucide-react";

import { Skeleton, SkeletonPage } from "@/app/_components/ui/skeleton";
import { Markdown } from "@/app/_components/markdown";
import { apiErrorMessage } from "@/lib/agent-files";
import { api } from "@/lib/api";
import { isListedSession, isPlatformChannel, sessionChannel } from "@/lib/session-channels";
import type {
  RuntimeSession,
  RuntimeSessionMessage,
  RuntimeSessionsResponse,
  RuntimeTranscriptResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { formatWhen } from "@/app/app/files/shared";

// RuntimeSessionBrowser browses an agent's sessions across ALL channels, read
// live from the Hermes runtime (web/iMessage/phone/Discord/Slack/cron/
// subagent). Read-only.
// Backend: GET /api/agents/{id}/runtime/sessions[/{key}].
export function RuntimeSessionBrowser({
  agentId,
  showSessionIds = false,
}: {
  agentId: string | null | undefined;
  /** The raw session id under a transcript's title: support's handle on a
   * session, bookkeeping to the owner. */
  showSessionIds?: boolean;
}) {
  const [data, setData] = useState<RuntimeSessionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [selected, setSelected] = useState<RuntimeSession | null>(null);
  // Collapsed tree nodes (expanded by default).
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const toggleCollapse = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const refresh = useCallback(async () => {
    if (!agentId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api<RuntimeSessionsResponse>(
        `/api/agents/${encodeURIComponent(agentId)}/runtime/sessions?limit=300`,
      );
      setData(res);
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to read sessions."));
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    setSelected(null);
    void refresh();
  }, [refresh]);

  // A plain-words routine draft runs in a hidden session of its own: the
  // platform asking, not a conversation.
  const sessions = useMemo(
    () => (data?.sessions ?? []).filter(isListedSession),
    [data],
  );

  // Channels actually present, for the filter chips.
  const channels = useMemo(() => {
    const set = new Set<string>();
    for (const s of sessions) set.add(sessionChannel(s));
    return Array.from(set).sort((a, b) =>
      a === "api_server" ? -1 : b === "api_server" ? 1 : sourceLabel(a).localeCompare(sourceLabel(b)),
    );
  }, [sessions]);

  const visible = useMemo(
    () =>
      filter === "all"
        ? sessions
        : sessions.filter((s) => sessionChannel(s) === filter),
    [sessions, filter],
  );

  // On "All", nest sub-agent runs under the parent that spawned them
  // (parent_session_id). A specific channel filter shows a flat focused list.
  const tree = useMemo(() => buildTree(sessions), [sessions]);

  const renderNodes = useCallback(
    (nodes: TreeNode[], depth: number): React.ReactNode =>
      nodes.map((node) => {
        const hasChildren = node.children.length > 0;
        const isOpen = !collapsed.has(node.session.id);
        return (
          <Fragment key={node.session.id}>
            <SessionRow
              session={node.session}
              depth={depth}
              active={selected?.id === node.session.id}
              onClick={() => setSelected(node.session)}
              hasChildren={hasChildren}
              expanded={isOpen}
              onToggle={() => toggleCollapse(node.session.id)}
              subtree={hasChildren ? subtreeTotals(node) : undefined}
            />
            {hasChildren && isOpen && renderNodes(node.children, depth + 1)}
          </Fragment>
        );
      }),
    [collapsed, selected, toggleCollapse],
  );

  // Body: the loading/error/unavailable states replace the master/detail split.
  let body: React.ReactNode;
  if (!agentId) {
    body = <Empty message="No agent is selected." />;
  } else if (loading && data === null) {
    body = <SessionsSkeleton />;
  } else if (error && data === null) {
    body = (
      <div role="alert" className="m-6 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
        {error}
      </div>
    );
  } else if (data && !data.available) {
    body = <Empty message={unavailableMessage(data.reason)} />;
  } else {
    body = (
      <div className="flex min-h-0 flex-1">
        {/* Narrow screens show the list or a transcript, not both. */}
        <aside
          className={cn(
            "w-full shrink-0 flex-col @xl:flex @xl:w-64 @3xl:w-80 @xl:border-r @xl:border-border",
            selected ? "hidden" : "flex",
          )}
        >
          <div className="flex flex-wrap gap-1 border-b border-border px-3 py-2.5">
            <Chip
              active={filter === "all"}
              onClick={() => setFilter("all")}
              label="All"
              count={sessions.length}
            />
            {channels.map((c) => (
              <Chip
                key={c}
                active={filter === c}
                onClick={() => setFilter(c)}
                label={sourceLabel(c)}
                count={sessions.filter((s) => sessionChannel(s) === c).length}
              />
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {(filter === "all" ? tree.length : visible.length) === 0 ? (
              <p className="px-2 py-3 text-[12px] text-muted-foreground/70">
                No sessions yet.
              </p>
            ) : (
              <ul className="space-y-1">
                {filter === "all"
                  ? renderNodes(tree, 0)
                  : visible.map((s) => (
                      <SessionRow
                        key={s.id}
                        session={s}
                        active={selected?.id === s.id}
                        onClick={() => setSelected(s)}
                      />
                    ))}
              </ul>
            )}
          </div>
        </aside>
        <main className={cn("min-w-0 flex-1 @xl:block", selected ? "block" : "hidden")}>
          {selected ? (
            <Transcript
              agentId={agentId}
              session={selected}
              showSessionId={showSessionIds}
              onBack={() => setSelected(null)}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
              <Activity className="size-8 opacity-40" />
              <p className="text-[13px]">
                Select a session to view its transcript.
              </p>
            </div>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card/40">
      <div className="flex items-center justify-end gap-3 border-b border-border px-3 py-2">
        {(error && data !== null ? error : data?.note) && (
          <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
            {error && data !== null ? error : data?.note}
          </p>
        )}
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading || !agentId}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <RotateCw className="size-3.5" />
          )}
          Refresh
        </button>
      </div>
      <div className="@container flex min-h-0 flex-1 flex-col">{body}</div>
    </div>
  );
}

function SessionRow({
  session,
  active,
  onClick,
  depth = 0,
  hasChildren = false,
  expanded = false,
  onToggle,
  subtree,
}: {
  session: RuntimeSession;
  active: boolean;
  onClick: () => void;
  depth?: number;
  hasChildren?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  subtree?: { tokens: number; cost: number | null; count: number };
}) {
  const isSub = Boolean(session.parent_session_id);
  const label = sessionTitle(session);
  const when = lastActive(session);
  const tokens = subtree ? subtree.tokens : tokenTotal(session);
  const c = subtree ? subtree.cost : sessionCost(session);
  const descendants = subtree ? subtree.count - 1 : 0;
  return (
    <li style={{ paddingLeft: depth * 14 }}>
      <div className="flex items-stretch gap-0.5">
        {hasChildren ? (
          <button
            type="button"
            onClick={onToggle}
            aria-label={expanded ? "Collapse" : "Expand"}
            aria-expanded={expanded}
            className="flex w-5 shrink-0 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:text-foreground"
          >
            {expanded ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}
        <button
          type="button"
          onClick={onClick}
          aria-current={active || undefined}
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors",
            active
              ? "bg-primary/10 text-foreground"
              : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
          )}
        >
          <div className="flex items-center gap-1.5">
            <SourceBadge source={sessionChannel(session)} />
            {isSub && sessionChannel(session) !== "subagent" && (
              <span className="rounded bg-emerald-500/10 px-1 py-0.5 text-[9px] font-medium uppercase tracking-wide text-emerald-300/80 ring-1 ring-inset ring-emerald-500/20">
                sub-agent
              </span>
            )}
            <span className="ml-auto text-[10px] text-muted-foreground/60">
              {when ? formatEpoch(when) : ""}
            </span>
          </div>
          <span className="truncate text-[13px] font-medium">{label}</span>
          <span className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground/60">
            {descendants > 0 ? (
              <span className="text-emerald-300/70">
                +{descendants} sub-agent{descendants === 1 ? "" : "s"}
              </span>
            ) : (
              session.message_count != null && <span>{session.message_count} msg</span>
            )}
            {tokens > 0 && <span>{formatTokens(tokens)} tok</span>}
            {c != null && <span>{formatCost(c)}</span>}
            {session.model && <span className="truncate">{session.model}</span>}
          </span>
        </button>
      </div>
    </li>
  );
}

// --- tree -------------------------------------------------------------------

interface TreeNode {
  session: RuntimeSession;
  children: TreeNode[];
}

// buildTree nests child runs under the parent that spawned them (via
// parent_session_id). Sessions whose parent isn't in the fetched set are treated
// as roots (orphans). A per-root visited set guards against cycles. Most
// recently active first: an iMessage thread texted today is one session
// started weeks ago.
function buildTree(sessions: RuntimeSession[]): TreeNode[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const kids = new Map<string, RuntimeSession[]>();
  const roots: RuntimeSession[] = [];
  for (const s of sessions) {
    const pid = s.parent_session_id;
    if (pid && byId.has(pid)) {
      const arr = kids.get(pid) ?? [];
      arr.push(s);
      kids.set(pid, arr);
    } else {
      roots.push(s);
    }
  }
  const byActive = (a: RuntimeSession, b: RuntimeSession) =>
    lastActive(b) - lastActive(a);
  const build = (s: RuntimeSession, seen: Set<string>): TreeNode => {
    seen.add(s.id);
    const children = (kids.get(s.id) ?? [])
      .filter((c) => !seen.has(c.id))
      .sort(byActive)
      .map((c) => build(c, seen));
    return { session: s, children };
  };
  return roots.sort(byActive).map((r) => build(r, new Set()));
}

// subtreeTotals rolls a node's own tokens/cost up with all of its descendants'.
function subtreeTotals(node: TreeNode): {
  tokens: number;
  /** Null when none of them has one. */
  cost: number | null;
  count: number;
} {
  let tokens = tokenTotal(node.session);
  let costSum = sessionCost(node.session);
  let count = 1;
  for (const child of node.children) {
    const t = subtreeTotals(child);
    tokens += t.tokens;
    if (t.cost != null) costSum = (costSum ?? 0) + t.cost;
    count += t.count;
  }
  return { tokens, cost: costSum, count };
}

function Transcript({
  agentId,
  session,
  showSessionId,
  onBack,
}: {
  agentId: string;
  session: RuntimeSession;
  showSessionId: boolean;
  /** Narrow screens: return to the list. */
  onBack: () => void;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-border px-5 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to the sessions"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground @xl:hidden"
          >
            <ArrowLeft className="size-3.5" />
          </button>
          <SourceBadge source={sessionChannel(session)} />
          <p className="truncate text-[14px] font-medium text-foreground">
            {sessionTitle(session)}
          </p>
        </div>
        {showSessionId && (
          <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
            {session.id}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <TranscriptMessages agentId={agentId} sessionId={session.id} />
      </div>
    </div>
  );
}

// TranscriptMessages reads one session's messages and lists them: the body
// of the Activity transcript, and of a routine run opened from its card.
export function TranscriptMessages({
  agentId,
  sessionId,
  roleLabels,
}: {
  agentId: string;
  sessionId: string;
  /** Names for the roles where the raw ones read oddly: a routine's run
   * opens with its instructions, not with something the owner said. */
  roleLabels?: { user?: string; assistant?: string };
}) {
  const [messages, setMessages] = useState<RuntimeSessionMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setMessages(null);
    setError(null);
    void (async () => {
      try {
        const res = await api<RuntimeTranscriptResponse>(
          `/api/agents/${encodeURIComponent(agentId)}/runtime/sessions/${encodeURIComponent(sessionId)}`,
        );
        if (cancelled) return;
        if (res.available === false) {
          setError(unavailableMessage(res.reason));
          setMessages([]);
        } else {
          setMessages(res.messages ?? []);
        }
      } catch (err) {
        if (!cancelled) {
          setError(apiErrorMessage(err, "Failed to read the transcript."));
          setMessages([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [agentId, sessionId]);

  if (messages === null) return <TranscriptSkeleton />;
  if (error) {
    return (
      <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
        {error}
      </div>
    );
  }
  if (messages.length === 0) {
    return <p className="text-[13px] text-muted-foreground">No messages.</p>;
  }
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      {messages.map((m) => (
        <MessageBlock key={m.id} message={m} roleLabels={roleLabels} />
      ))}
    </div>
  );
}

function MessageBlock({
  message,
  roleLabels,
}: {
  message: RuntimeSessionMessage;
  roleLabels?: { user?: string; assistant?: string };
}) {
  const role = message.role;
  const roleLabel =
    role === "tool"
      ? `tool${message.tool_name ? ` · ${message.tool_name}` : ""}`
      : (role === "user" || role === "assistant" ? roleLabels?.[role] : undefined) ?? role;
  const content = message.content?.trim() ?? "";
  return (
    <div>
      <div className="mb-1 flex items-center gap-2">
        <span
          className={cn(
            "rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ring-1 ring-inset",
            role === "user"
              ? "bg-primary/10 text-primary ring-primary/20"
              : role === "assistant"
                ? "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20"
                : "bg-muted/40 text-muted-foreground ring-border",
          )}
        >
          {roleLabel}
        </span>
        {message.timestamp != null && (
          <span className="text-[10px] text-muted-foreground/50">
            {formatEpoch(message.timestamp)}
          </span>
        )}
      </div>
      {content ? (
        <div className="rounded-xl border border-border/70 bg-card/40 px-3.5 py-2.5">
          <Markdown>{content}</Markdown>
        </div>
      ) : (
        <p className="px-1 text-[12px] italic text-muted-foreground/60">
          (no text content)
        </p>
      )}
    </div>
  );
}

// --- source/channel metadata -------------------------------------------------

const SOURCE_META: Record<string, { label: string; cls: string }> = {
  api_server: { label: "Web", cls: "bg-primary/10 text-primary ring-primary/20" },
  cli: { label: "CLI", cls: "bg-muted/40 text-muted-foreground ring-border" },
  telegram: { label: "Telegram", cls: "bg-sky-500/10 text-sky-300 ring-sky-500/20" },
  discord: { label: "Discord", cls: "bg-indigo-500/10 text-indigo-300 ring-indigo-500/20" },
  slack: { label: "Slack", cls: "bg-violet-500/10 text-violet-300 ring-violet-500/20" },
  whatsapp: { label: "WhatsApp", cls: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20" },
  teams: { label: "Teams", cls: "bg-indigo-500/10 text-indigo-300 ring-indigo-500/20" },
  signal: { label: "Signal", cls: "bg-blue-500/10 text-blue-300 ring-blue-500/20" },
  sms: { label: "SMS", cls: "bg-teal-500/10 text-teal-300 ring-teal-500/20" },
  email: { label: "Email", cls: "bg-orange-500/10 text-orange-300 ring-orange-500/20" },
  imessage: { label: "iMessage", cls: "bg-blue-500/10 text-blue-300 ring-blue-500/20" },
  imessage_call: { label: "iMessage call", cls: "bg-blue-500/10 text-blue-300 ring-blue-500/20" },
  phone: { label: "Phone call", cls: "bg-teal-500/10 text-teal-300 ring-teal-500/20" },
  webhook: { label: "Webhook", cls: "bg-orange-500/10 text-orange-300 ring-orange-500/20" },
  agent_message: { label: "From an agent", cls: "bg-fuchsia-500/10 text-fuchsia-300 ring-fuchsia-500/20" },
  documents: { label: "Documents", cls: "bg-muted/40 text-muted-foreground ring-border" },
  // The business's customers on its WhatsApp number (whatsapp_cloud).
  whatsapp_cloud: { label: "WhatsApp customers", cls: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20" },
  cron: { label: "Scheduled", cls: "bg-amber-500/10 text-amber-300 ring-amber-500/20" },
  subagent: { label: "Sub-agent", cls: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20" },
  gateway: { label: "Gateway", cls: "bg-muted/40 text-muted-foreground ring-border" },
};

export function sourceLabel(source: string): string {
  return SOURCE_META[source]?.label ?? source.charAt(0).toUpperCase() + source.slice(1);
}

// A session's title: Hermes's when it has one. A platform channel's session
// without one is named for its channel and start, not its raw id
// ("imessage-…"), which means nothing to the owner.
function sessionTitle(session: RuntimeSession): string {
  const title = session.title?.trim();
  if (title) return title;
  const channel = sessionChannel(session);
  if (!isPlatformChannel(channel)) return session.id;
  const label = sourceLabel(channel);
  return session.started_at ? `${label} · ${formatEpoch(session.started_at)}` : label;
}

function SourceBadge({ source }: { source: string }) {
  const meta = SOURCE_META[source] ?? {
    label: sourceLabel(source),
    cls: "bg-muted/40 text-muted-foreground ring-border",
  };
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ring-1 ring-inset",
        meta.cls,
      )}
    >
      {meta.label}
    </span>
  );
}

function Chip({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors",
        active
          ? "border-primary/40 bg-primary/10 text-primary"
          : "border-border bg-input/30 text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
      <span className="text-[10px] text-muted-foreground/60">{count}</span>
    </button>
  );
}

function Empty({ message }: { message: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
      <Activity className="size-7 text-muted-foreground/40" />
      <p className="text-[13px] text-muted-foreground">{message}</p>
    </div>
  );
}

// --- formatting --------------------------------------------------------------

// When a session last saw a message; its start before the first.
function lastActive(s: RuntimeSession): number {
  return s.last_active_at ?? s.started_at ?? 0;
}

function tokenTotal(s: RuntimeSession): number {
  return (s.input_tokens ?? 0) + (s.output_tokens ?? 0);
}

function sessionCost(s: RuntimeSession): number | null {
  return s.actual_cost_usd ?? s.estimated_cost_usd ?? null;
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatCost(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function formatEpoch(sec: number): string {
  return formatWhen(new Date(sec * 1000).toISOString());
}

function unavailableMessage(reason?: string): string {
  switch (reason) {
    case "not_running":
      return "Start the runtime to view its session history.";
    case "not_provisioned":
      return "This agent has no runtime yet — start it to provision one.";
    default:
      return "Session history is unavailable right now.";
  }
}

/** The first read's stand-in: the filter row and six session rows in the
 * list's own layout, greyed out, so the page has its shape while the machine
 * answers (it may be waking, which is what takes the time). */
const SESSION_ROWS = [150, 96, 128, 176, 72, 112];

export function SessionsSkeleton() {
  return (
    <SkeletonPage label="Reading runtime" className="flex min-h-0 flex-1">
      <aside className="flex w-full shrink-0 flex-col @xl:w-64 @3xl:w-80 @xl:border-r @xl:border-border">
        <div className="flex flex-wrap gap-1 border-b border-border px-3 py-2.5">
          {[52, 68, 80].map((width, i) => (
            <Skeleton key={i} className="h-7 rounded-lg" style={{ width }} />
          ))}
        </div>
        <ul className="space-y-1 p-2">
          {SESSION_ROWS.map((width, i) => (
            <li key={i} className="flex items-stretch gap-0.5">
              <span className="w-5 shrink-0" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-2.5 py-2">
                <div className="flex items-center gap-1.5">
                  <Skeleton className="h-4 w-12 rounded" />
                  <Skeleton className="ml-auto h-2.5 w-14" />
                </div>
                <Skeleton className="h-3" style={{ width }} />
                <div className="flex items-center gap-2">
                  <Skeleton className="h-2.5 w-10" />
                  <Skeleton className="h-2.5 w-14" />
                  <Skeleton className="h-2.5 w-10" />
                </div>
              </div>
            </li>
          ))}
        </ul>
      </aside>
      <main className="hidden min-w-0 flex-1 @xl:block" />
    </SkeletonPage>
  );
}

/** The browser's frame around the skeleton, for the Activity page while the
 * agent itself is still loading and there is no browser yet. */
export function RuntimeSessionBrowserSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card/40">
      <div className="flex items-center justify-end border-b border-border px-3 py-2">
        <Skeleton className="h-8 w-20 rounded-lg" />
      </div>
      <div className="@container flex min-h-0 flex-1 flex-col">
        <SessionsSkeleton />
      </div>
    </div>
  );
}

/** A transcript's first load: three blocks in the block's own layout (the
 * role tag, a time, the prose), greyed out. */
export function TranscriptSkeleton() {
  return (
    <SkeletonPage
      label="Loading transcript"
      className="mx-auto flex max-w-2xl flex-col gap-4"
    >
      {[
        [1, 40],
        [3, 92],
        [1, 64],
      ].map(([lines, width], i) => (
        <div key={i}>
          <div className="mb-1 flex items-center gap-2">
            <Skeleton className="h-4 w-14 rounded" />
            <Skeleton className="h-2.5 w-10" />
          </div>
          <div className="space-y-2 rounded-lg border border-border/70 bg-card/40 px-3 py-2.5">
            {Array.from({ length: lines }, (_, j) => (
              <Skeleton
                key={j}
                className="h-3"
                style={{ width: `${j === lines - 1 ? width : 100}%` }}
              />
            ))}
          </div>
        </div>
      ))}
    </SkeletonPage>
  );
}
