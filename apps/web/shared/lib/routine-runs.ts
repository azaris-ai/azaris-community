import type { CronJob, CronUsageJob, RoutineRunOutcome } from "@/lib/types";

// What a routine's last run did, for its card on the Routines page. The run
// record comes with its last week (last_run and last_session).

/** What came of a run, in the owner's words; null when the machine can't tell. */
export function outcomeWord(outcome?: RoutineRunOutcome | null): string | null {
  switch (outcome) {
    case "found":
      return "had an update";
    case "nothing":
      return "nothing new";
    case "skipped":
      return "checked, nothing new";
    case "failed":
      return "failed";
    case "missed":
      return "missed";
    default:
      return null;
  }
}

/** The card's "Last run" value: the usage read's run when it has landed,
 * else what the job itself records. */
export function lastRunLabel(
  job: CronJob,
  usage: CronUsageJob | undefined,
  when: (iso: string) => string,
): string {
  const run = usage?.last_run;
  if (run?.at) {
    const word = outcomeWord(run.outcome);
    return word ? `${when(run.at)} · ${word}` : when(run.at);
  }
  if (!job.last_run_at) return "never";
  return `${when(job.last_run_at)}${job.last_status ? ` · ${job.last_status}` : ""}`;
}

/** The "Open run" button's label, or null when no run has a conversation.
 * When the newest run was a free check, the newest conversation is an
 * earlier run, named by its time. */
export function openRunLabel(usage: CronUsageJob | undefined, now = new Date()): string | null {
  const session = usage?.last_session;
  if (!session?.id) return null;
  if (!usage?.last_run || usage.last_run.session_id === session.id) return "Open run";
  return `Open ${runClock(session.at, now)} run`;
}

/** A run's time on a clock: "10:32" today, "Tue 10:32" this week, "Sep 19"
 * before that. */
export function runClock(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return time;
  if (now.getTime() - at.getTime() < 6 * 24 * 3600 * 1000) {
    return `${at.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  }
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** When a routine runs next: "in 12m" within the hour, then "today 8:00 AM",
 * "tomorrow 8:00 AM", "Tue 8:00 AM" this week, "Oct 3" after. A time
 * already past (the scheduler is about to fire it) reads "due now". */
export function nextRunLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const ms = at.getTime() - now.getTime();
  if (ms < 60_000) return "due now";
  if (ms < 3600_000) return `in ${Math.round(ms / 60_000)}m`;
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return `today ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  if (ms < 6 * 24 * 3600_000) return `${at.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
