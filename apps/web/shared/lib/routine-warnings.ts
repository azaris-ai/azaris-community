import type { CronUsageJob } from "@/lib/types";

/** The warning on a routine's card when it uses a lot, or nearly always wakes
 * the agent for nothing. Null when the routine has no warning. */
export function routineWarningLine(
  usage: Pick<CronUsageJob, "warning" | "warning_fix" | "ai_runs_per_day" | "found"> | null | undefined,
  agentName?: string,
): string | null {
  if (!usage?.warning) return null;
  const who = agentName?.trim() || "your agent";
  const perDay = Math.max(1, Math.round(usage.ai_runs_per_day)).toLocaleString("en-US");
  const fix =
    usage.warning_fix === "none"
      ? ""
      : usage.warning_fix === "tighten"
        ? ` Its check is waking ${who} for things that turn out not to be new; a stricter check would cost far less.`
        : ` A quick check every 5 minutes that only wakes ${who} when something's new would cost far less.`;
  if (usage.warning === "heavy") {
    return `This routine woke ${who} about ${perDay} times a day this past week and is most of what ${who} used.${fix}`;
  }
  const found =
    usage.found <= 0 ? "never found anything new" : usage.found === 1 ? "found something new once" : `found something new ${usage.found.toLocaleString("en-US")} times`;
  return `This routine woke ${who} about ${perDay} times a day this past week and ${found}.${fix}`;
}
