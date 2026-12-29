import { Check, CircleAlert, Loader2 } from "lucide-react";
import type { DelegatedTask } from "@/lib/chat-types";

const labels: Record<DelegatedTask["status"], string> = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  timeout: "Timed out",
  interrupted: "Stopped",
  unknown: "Result unavailable",
};

/** Child outcomes come from lifecycle events, never from parent narration. */
export function InvestigationProgress({ tasks }: { tasks: DelegatedTask[] }) {
  if (!tasks.length) return null;
  return (
    <div className="rounded-lg border border-border/60 px-3 py-2 text-[13px]">
      <div className="mb-1.5 font-medium text-muted-foreground">Investigations</div>
      <div className="flex flex-col gap-2">
        {tasks.map((task, index) => {
          const Icon = task.status === "running" ? Loader2 : task.status === "completed" ? Check : CircleAlert;
          return (
            <div key={task.id} className="min-w-0">
              <div className="flex items-start gap-2">
                <Icon aria-hidden className={`mt-0.5 size-3.5 shrink-0 ${task.status === "running" ? "animate-spin" : ""}`} />
                <span className="min-w-0 flex-1 break-words">{task.goal || `Investigation ${index + 1}`}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {labels[task.status] ?? labels.unknown}
                  {!!task.durationSeconds && ` · ${Math.round(task.durationSeconds)}s`}
                </span>
              </div>
              {task.summary && <p className="mt-1 pl-5.5 whitespace-pre-wrap break-words text-muted-foreground">{task.summary}</p>}
              {task.status === "unknown" && !task.summary && (
                <p className="mt-1 pl-5.5 text-muted-foreground">The turn ended before this investigation reported its result.</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
