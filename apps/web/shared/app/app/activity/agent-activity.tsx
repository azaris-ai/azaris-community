"use client";

import { Activity } from "lucide-react";

import { RuntimeSessionBrowser, RuntimeSessionBrowserSkeleton } from "@/app/_components/runtime-sessions";

// AgentActivity is every session the agent has run, across ALL channels:
// the sidebar only shows the web conversations. Read-only.
export function AgentActivity({
  agentId,
  agentName = "your agent",
  loading = false,
}: {
  agentId: string | null;
  agentName?: string;
  loading?: boolean;
}) {
  return (
    <div className="flex h-full flex-col bg-background">
      <header className="border-b border-border px-6 py-4">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          Activity
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every session {agentName} has run — across all
          channels. Read-only.
        </p>
      </header>
      {!agentId ? (
        loading ? (
          <div className="min-h-0 flex-1 p-4">
            <RuntimeSessionBrowserSkeleton />
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <Activity className="size-7 text-muted-foreground/40" />
            <p className="text-[13px]">No agent is selected.</p>
          </div>
        )
      ) : (
        <div className="min-h-0 flex-1 p-4">
          <RuntimeSessionBrowser agentId={agentId} />
        </div>
      )}
    </div>
  );
}
