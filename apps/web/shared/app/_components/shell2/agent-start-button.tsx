"use client";

import { useState } from "react";
import { Loader2, Play } from "lucide-react";

import { useAgentActions } from "@/app/_components/shell2/agent-actions";
import type { Agent } from "@/lib/types";

// Starts an agent that is down, right from the header. Draws nothing for one
// that has nothing to start.
export function AgentStartButton({ agent }: { agent: Agent }) {
  const { start } = useAgentActions(agent);
  const [busy, setBusy] = useState(false);
  if (!start) return null;

  return (
    <button
      type="button"
      onClick={() => {
        setBusy(true);
        void start().finally(() => setBusy(false));
      }}
      disabled={busy}
      className="flex h-7 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
    >
      {busy ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
      Start
    </button>
  );
}
