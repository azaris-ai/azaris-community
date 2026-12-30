import { useState } from "react";
import { ChevronRight, Circle, CircleCheck, CircleMinus, CirclePause, Loader2 } from "lucide-react";
import type { PlanItem } from "@/lib/chat-types";
import { PLAN_LINES, currentItem, planCount, planStart } from "@/lib/plan";
import { cn } from "@/lib/utils";

/** working: the agent is on it. waiting: it needs the owner first. over: the
 * reply is done. cut: it was stopped, or it failed. */
export type PlanState = "working" | "waiting" | "over" | "cut";

type Mark = "done" | "working" | "waiting" | "next" | "left";
const marks = {
  done: { Icon: CircleCheck, says: "Done" },
  working: { Icon: Loader2, says: "In progress" },
  waiting: { Icon: CirclePause, says: "Waiting for you" },
  next: { Icon: Circle, says: "Not started" },
  left: { Icon: CircleMinus, says: "Not done" },
};

function MarkIcon({ mark }: { mark: Mark }) {
  const { Icon } = marks[mark];
  return (
    <Icon
      aria-hidden
      strokeWidth={1.5}
      className={cn(
        "size-4 shrink-0",
        mark === "working" ? "animate-spin text-primary motion-reduce:animate-none" : "text-muted-foreground",
        mark === "next" && "opacity-50",
      )}
    />
  );
}

/**
 * The agent's own task list: one card per reply, which changes in place. Open
 * while the agent works, one line once the reply is there, and open again
 * where a reply was cut off, since it shows how far it got.
 */
export function PlanCard({ plan, state }: { plan: PlanItem[]; state: PlanState }) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const { done, total } = planCount(plan);
  if (total === 0) return null;
  const finished = done === total;
  const open = chosen ?? (state !== "over" && !(state === "cut" && finished));
  const live = state === "working" || state === "waiting";
  const current = live ? currentItem(plan) : -1;
  const start = all ? 0 : planStart(plan);
  const shown = all ? plan : plan.slice(start, start + PLAN_LINES);
  const markOf = (item: PlanItem, i: number): Mark =>
    item.status === "completed" ? "done"
      : item.status === "cancelled" || !live ? "left"
        : i === current ? (state === "waiting" ? "waiting" : "working") : "next";
  return (
    <section aria-label="Tasks" className="w-full max-w-[460px] rounded-xl border border-border bg-surface text-[14px] leading-5">
      <button
        type="button"
        onClick={() => setChosen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-left"
      >
        {/* Open and going on, the list below has the marks. */}
        {(!open || !live) && <MarkIcon mark={finished ? "done" : state === "working" ? "working" : state === "waiting" ? "waiting" : "left"} />}
        <span className="font-medium">Tasks</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{!open && current >= 0 && plan[current].text}</span>
        <span className="text-[13px] tabular-nums text-muted-foreground" aria-label={`${done} of ${total} done`}>
          {done}/{total}
        </span>
        <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <ul className="flex flex-col gap-2 px-3.5 pb-3">
          {shown.map((item, i) => {
            const mark = markOf(item, start + i);
            return (
              <li
                key={start + i}
                aria-current={start + i === current ? "step" : undefined}
                className={cn("flex items-start gap-2.5", start + i !== current && "text-muted-foreground")}
              >
                <span className="mt-0.5"><MarkIcon mark={mark} /></span>
                <span className="sr-only">{marks[mark].says}: </span>
                <span className={cn("min-w-0 wrap-anywhere", mark === "left" && "line-through")}>{item.text}</span>
              </li>
            );
          })}
        </ul>
      )}
      {open && plan.length > PLAN_LINES && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="px-3.5 pb-3 pl-10 text-left text-[12.5px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {all ? "Show fewer" : `Show all ${plan.length}`}
        </button>
      )}
    </section>
  );
}
