"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play, RotateCw, ScrollText } from "lucide-react";

import { apiErrorMessage } from "@/lib/agent-files";
import { LogsSkeleton } from "./logs-skeleton";
import { api } from "@/lib/api";
import type { RuntimeLogsResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

const LOG_FILES = [
  { key: "agent", label: "Agent" },
  { key: "errors", label: "Errors" },
  { key: "gateway", label: "Gateway" },
] as const;

const POLL_MS = 3000;
const TAIL_LINES = 500;

// AgentLogs tails the agent's runtime log files (agent / errors / gateway),
// read live off its machine. Polls for a near-live tail when auto-refresh is
// on. Key it on the agent: the tail, the file and the poll are one agent's.
// Backend: GET /api/agents/{id}/runtime/logs.
export function AgentLogs({
  agentId,
  agentName = "your agent",
  loading: agentLoading = false,
}: {
  agentId: string | null;
  agentName?: string;
  loading?: boolean;
}) {
  const [file, setFile] = useState<string>("agent");
  const [data, setData] = useState<RuntimeLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);

  const preRef = useRef<HTMLPreElement>(null);
  // Only follow new lines when the reader is already at the bottom, so
  // scrolling up to read an earlier error isn't yanked back down by the
  // next poll (same guard as the chat transcript).
  const stickRef = useRef(true);
  const onScroll = useCallback(() => {
    const el = preRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }, []);

  // Only the newest read counts: an answer for the file that was open before
  // must not land under this one's name.
  const turn = useRef(0);
  const refresh = useCallback(
    async (opts?: { quiet?: boolean }) => {
      if (!agentId) return;
      const mine = ++turn.current;
      if (!opts?.quiet) setLoading(true);
      try {
        const res = await api<RuntimeLogsResponse>(
          `/api/agents/${encodeURIComponent(agentId)}/runtime/logs?file=${encodeURIComponent(file)}&lines=${TAIL_LINES}`,
        );
        if (mine !== turn.current) return;
        setData(res);
        setError(null);
      } catch (err) {
        // A poll that fails leaves what is there; the next one tries again.
        if (mine !== turn.current || opts?.quiet) return;
        setError(apiErrorMessage(err, "Failed to read logs."));
        setData(null);
      } finally {
        if (mine === turn.current) setLoading(false);
      }
    },
    [agentId, file],
  );

  // Reload when the agent or selected file changes; a fresh file opens
  // pinned to its tail again.
  useEffect(() => {
    stickRef.current = true;
    setData(null);
    setError(null);
    void refresh();
    return () => {
      turn.current++;
    };
  }, [refresh]);

  // Poll while auto-refresh is on and the log is actually available.
  useEffect(() => {
    if (!autoRefresh || !data?.available) return;
    // Not while the tab is hidden: nobody is reading the tail.
    const id = window.setInterval(() => {
      if (!document.hidden) void refresh({ quiet: true });
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [autoRefresh, data?.available, refresh]);

  // Keep the view pinned to the newest lines as content grows — but only
  // while the reader hasn't deliberately scrolled up.
  useEffect(() => {
    const el = preRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [data?.content]);

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="border-b border-border px-6 py-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              Logs
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Live tail of {agentName}&apos;s runtime logs.
            </p>
          </div>
          {agentId && (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-pressed={autoRefresh}
                onClick={() => setAutoRefresh((v) => !v)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors",
                  autoRefresh
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-border bg-input/30 text-foreground hover:bg-muted/40",
                )}
              >
                {autoRefresh ? (
                  <Pause className="size-3.5" />
                ) : (
                  <Play className="size-3.5" />
                )}
                {autoRefresh ? "Live" : "Auto"}
              </button>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={loading}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-50"
              >
                {loading ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RotateCw className="size-3.5" />
                )}
                Refresh
              </button>
            </div>
          )}
        </div>

        {agentId && (
          <div className="mt-3 flex items-center gap-1">
            {LOG_FILES.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={file === f.key}
                onClick={() => setFile(f.key)}
                className={cn(
                  "inline-flex h-7 items-center rounded-lg px-3 text-[12px] font-medium transition-colors",
                  file === f.key
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </header>

      <div className="min-h-0 flex-1 p-4">
        {!agentId && !agentLoading ? (
          <Empty message="No agent is selected." />
        ) : loading && data === null ? (
          <LogsSkeleton />
        ) : error ? (
          <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
            {error}
          </div>
        ) : data && !data.available ? (
          <Empty message={unavailableMessage(data.reason)} />
        ) : (
          <pre
            ref={preRef}
            onScroll={onScroll}
            tabIndex={0}
            className="h-full overflow-auto rounded-xl border border-border/80 bg-card p-4 font-mono text-[12px] leading-5 text-foreground/90 dark:bg-[#0b0f17]"
          >
            {data?.content?.trimEnd()
              ? data.content.trimEnd()
              : "(log file is empty)"}
          </pre>
        )}
      </div>
    </div>
  );
}

function Empty({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-muted/10 px-6 py-12 text-center">
      <ScrollText className="size-7 text-muted-foreground/40" />
      <p className="text-[13px] text-muted-foreground">{message}</p>
    </div>
  );
}

function unavailableMessage(reason?: string): string {
  switch (reason) {
    case "not_running":
      return "Start the runtime to view its logs.";
    case "not_provisioned":
      return "This agent has no runtime yet — start it to provision one.";
    default:
      return "Logs are unavailable right now.";
  }
}
