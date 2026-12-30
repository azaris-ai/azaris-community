// The task list an agent keeps while it works, as the chat shows it.

import type { PlanItem } from "@/lib/chat-types";

/** How many lines a long list shows before "Show all". */
export const PLAN_LINES = 7;

/** Where the agent is: the item it works on, or else the next one it hasn't
 * done. -1 when nothing is left. */
export function currentItem(plan: PlanItem[]): number {
  const working = plan.findIndex((item) => item.status === "in_progress");
  return working >= 0 ? working : plan.findIndex((item) => item.status === "pending");
}

/** "2/4". What the agent dropped doesn't count. */
export function planCount(plan: PlanItem[]): { done: number; total: number } {
  return {
    done: plan.filter((item) => item.status === "completed").length,
    total: plan.filter((item) => item.status !== "cancelled").length,
  };
}

/** The first line to show of a long list: two that are behind it, then where
 * the agent is and what comes next. */
export function planStart(plan: PlanItem[]): number {
  if (plan.length <= PLAN_LINES) return 0;
  const current = currentItem(plan);
  return Math.min(Math.max((current < 0 ? plan.length : current) - 2, 0), plan.length - PLAN_LINES);
}
