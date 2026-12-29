import type { CronJob, CronUsageJob } from "@/lib/types";

// What a routine cost over the last week, in the owner's words, for the
// Routines page. The badge comes from the job's own settings, so it shows
// even when the week could not be read.

export type RoutineKind = "plain" | "gated" | "script_only";

/** How a job wakes the agent, from its settings. */
export function routineKind(job: CronJob): RoutineKind {
  if (job.no_agent) return "script_only";
  const set = (v?: string | null) => Boolean(v && v.trim());
  if (set(job.script) || set(job.monitor_script) || set(job.monitor_url)) return "gated";
  return "plain";
}

/** The badge a job wears, or null for one that wakes the agent every run. */
export function routineBadge(kind: RoutineKind): string | null {
  switch (kind) {
    case "gated":
      return "Wakes your agent only when something's new";
    case "script_only":
      return "Never wakes your agent";
    default:
      return null;
  }
}

function times(n: number): string {
  if (n === 1) return "once";
  if (n === 2) return "twice";
  return `${n.toLocaleString("en-US")} times`;
}

function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M tokens`;
  if (n >= 1000) return `${Math.round(n / 1000)}k tokens`;
  return `${n} tokens`;
}

/**
 * One line on what the routine did over the window, with what the agent's
 * runs spent, or null when there is nothing to say. For example: "Woke your
 * agent 672 times in the last 7 days and found something twice · 13.4M
 * tokens".
 */
export function routineCostLine(kind: RoutineKind, usage: CronUsageJob, windowDays = 7): string | null {
  const period = `in the last ${windowDays} days`;
  let line: string | null = null;
  if (kind === "script_only") {
    if (usage.runs) line = `Ran ${times(usage.runs)} ${period}`;
  } else if (kind === "gated") {
    if (usage.runs) {
      line = usage.ai_runs
        ? `Checked ${times(usage.runs)} ${period} and woke your agent ${times(usage.ai_runs)}`
        : `Checked ${times(usage.runs)} ${period} and never needed to wake your agent`;
    } else if (usage.ai_runs) {
      line = `Woke your agent ${times(usage.ai_runs)} ${period}`;
    }
  } else if (usage.ai_runs) {
    line = `Woke your agent ${times(usage.ai_runs)} ${period}`;
    if (usage.found_nothing > 0) {
      line += usage.found ? ` and found something ${times(usage.found)}` : " and found nothing new";
    }
  }
  if (!line) return null;
  if (usage.ai_runs > 0) {
    if (usage.spent) line += ` · ${usage.spent}`;
    else if (usage.tokens > 0) line += ` · ${tokens(usage.tokens)}`;
  }
  return line;
}

/** Offer "Make it free" on this job: the agent can rebuild it, and it is a
 * running job that wakes the agent every time for nothing. */
export function offersMakeFree(kind: RoutineKind, usage: CronUsageJob | undefined, makeFree: boolean): boolean {
  return makeFree && kind === "plain" && Boolean(usage?.wasteful && usage.enabled);
}

/**
 * The message "Make it free" leaves in the chat box, the owner's own words
 * to send. It names the routine and what it did, and leaves how and how
 * often to check to the agent.
 */
export function makeFreeAsk(job: CronJob, usage: CronUsageJob, windowDays = 7): string {
  const prompt = job.prompt?.trim() ?? "";
  const name = job.name?.trim() || (prompt.length > 40 ? `${prompt.slice(0, 40).trimEnd()}…` : prompt) || "untitled";
  const found = usage.found
    ? `only found something new ${times(usage.found)}`
    : "never found anything new";
  return (
    `My “${name}” routine woke you ${times(usage.ai_runs)} in the last ${windowDays} days and ${found}. ` +
    "Could you change it so it only wakes you when there's something new, and keep everything else about it the same?"
  );
}
