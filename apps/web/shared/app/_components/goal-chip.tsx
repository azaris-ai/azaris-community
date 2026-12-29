"use client";

// While a conversation has an active goal, a strip above the composer says
// so, counts the automatic turns, and stops it.

import { Square, Target } from "lucide-react";

export interface ChatGoal {
  text: string;
  state: "active" | "paused" | "done" | "blocked" | "limit" | "ended";
  turns_used: number;
  max_turns: number;
}

/** The strip above the composer while a goal is active. */
export function GoalChip({ goal, onStop }: { goal: ChatGoal; onStop: () => void }) {
  if (goal.state !== "active") return null;
  return (
    <div className="mx-auto w-full max-w-5xl px-3">
      <div className="mb-2 flex items-center gap-2.5 rounded-xl border border-border bg-card/40 px-3 py-2 text-[13px]">
        <Target className="size-3.5 shrink-0 text-muted-foreground/70" />
        <span className="shrink-0 font-medium text-foreground/90">Goal</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={goal.text}>
          {goal.text}
        </span>
        <span
          className="shrink-0 tabular-nums text-muted-foreground/80"
          title="Automatic turns used so far"
        >
          {goal.turns_used}/{goal.max_turns}
        </span>
        <button
          type="button"
          onClick={onStop}
          title="Stop working on this goal"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
        >
          <Square className="size-3" />
          Stop
        </button>
      </div>
    </div>
  );
}
