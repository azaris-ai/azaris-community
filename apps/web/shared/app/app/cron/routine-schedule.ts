import type { CronJob } from "@/lib/types";
import { formatWhen } from "../files/shared";

// scheduleLabel prefers the computed display string, then falls back to
// reconstructing one from the structured schedule.
export function scheduleLabel(job: CronJob): string {
  const display = job.schedule_display || job.schedule?.display;
  if (display) return display;
  const s = job.schedule;
  if (!s) return "—";
  switch (s.kind) {
    case "cron":
      return s.expr ?? "cron";
    case "interval":
      return s.minutes ? `every ${s.minutes}m` : "interval";
    case "once":
      return s.run_at ? `once · ${formatWhen(s.run_at)}` : "once";
    default:
      return "—";
  }
}

// editableSchedule reconstructs a schedule string the runtime can re-parse on
// edit (unlike scheduleLabel, whose "once · <pretty date>" form doesn't parse).
export function editableSchedule(job: CronJob): string {
  const s = job.schedule;
  if (!s) return job.schedule_display ?? "";
  switch (s.kind) {
    case "cron":
      return s.expr ?? "";
    case "interval":
      return s.minutes ? `every ${s.minutes}m` : s.display ?? "";
    case "once":
      return s.run_at ?? "";
    default:
      return job.schedule_display ?? "";
  }
}
