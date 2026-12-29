import { describe, expect, it } from "vitest";

import {
  lastRunLabel,
  nextRunLabel,
  openRunLabel,
  outcomeWord,
  runClock,
} from "./routine-runs";
import type { CronJob, CronUsageJob } from "@/lib/types";

function job(extra: Partial<CronJob> = {}): CronJob {
  return {
    id: "a1a1a1a1a1a1",
    name: "Morning brief",
    prompt: "Brief me.",
    schedule: { kind: "cron", expr: "0 8 * * 1-5", display: "0 8 * * 1-5" },
    enabled: true,
    state: "scheduled",
    ...extra,
  };
}

function usage(extra: Partial<CronUsageJob> = {}): CronUsageJob {
  return {
    id: "a1a1a1a1a1a1",
    enabled: true,
    ai_runs: 5,
    found: 5,
    found_nothing: 0,
    ai_runs_per_day: 1,
    tokens: 100_000,
    wasteful: false,
    ...extra,
  };
}

const when = (iso: string) => `<${iso}>`;
const session = "cron_a1a1a1a1a1a1_20260927_080000";

describe("outcomeWord", () => {
  it("names every outcome and nothing else", () => {
    expect(outcomeWord("found")).toBe("had an update");
    expect(outcomeWord("nothing")).toBe("nothing new");
    expect(outcomeWord("skipped")).toBe("checked, nothing new");
    expect(outcomeWord("failed")).toBe("failed");
    expect(outcomeWord(undefined)).toBeNull();
    expect(outcomeWord("missed")).toBe("missed");
  });
});

describe("lastRunLabel", () => {
  it("prefers the usage read's run and says what came of it", () => {
    const u = usage({ last_run: { at: "2026-09-27T08:00:04Z", outcome: "found", session_id: session } });
    expect(lastRunLabel(job({ last_run_at: "2026-09-26T08:00:00Z", last_status: "ok" }), u, when)).toBe(
      "<2026-09-27T08:00:04Z> · had an update",
    );
  });

  it("shows only the time when the machine can't tell", () => {
    const u = usage({ last_run: { at: "2026-09-27T08:00:04Z" } });
    expect(lastRunLabel(job(), u, when)).toBe("<2026-09-27T08:00:04Z>");
  });

  it("falls back to the job's own record before the usage lands", () => {
    expect(lastRunLabel(job({ last_run_at: "2026-09-26T08:00:00Z", last_status: "ok" }), undefined, when)).toBe(
      "<2026-09-26T08:00:00Z> · ok",
    );
    expect(lastRunLabel(job(), undefined, when)).toBe("never");
  });
});

describe("openRunLabel", () => {
  it("is null when no run woke the agent", () => {
    expect(openRunLabel(undefined)).toBeNull();
    expect(openRunLabel(usage({ last_run: { at: "2026-09-27T08:00:04Z", outcome: "skipped" } }))).toBeNull();
  });

  it("opens the last run when it had a conversation", () => {
    const u = usage({
      last_run: { at: "2026-09-27T08:00:04Z", outcome: "found", session_id: session },
      last_session: { id: session, at: "2026-09-27T08:00:00Z", outcome: "found" },
    });
    expect(openRunLabel(u)).toBe("Open run");
  });

  it("names an earlier run when the last one was a free check", () => {
    const now = new Date(2026, 8, 27, 12, 0);
    const earlier = new Date(2026, 8, 27, 10, 32).toISOString();
    const u = usage({
      last_run: { at: new Date(2026, 8, 27, 11, 45).toISOString(), outcome: "skipped" },
      last_session: { id: session, at: earlier, outcome: "found" },
    });
    expect(openRunLabel(u, now)).toBe(`Open ${runClock(earlier, now)} run`);
    expect(runClock(earlier, now)).toMatch(/10:32/);
  });
});

describe("runClock", () => {
  const now = new Date(2026, 8, 27, 12, 0);
  it("gives the time today, the weekday this week, the date before", () => {
    expect(runClock(new Date(2026, 8, 27, 8, 5).toISOString(), now)).toMatch(/8:05/);
    const tuesday = runClock(new Date(2026, 8, 22, 8, 5).toISOString(), now);
    expect(tuesday).toMatch(/8:05/);
    expect(tuesday).not.toBe(runClock(new Date(2026, 8, 27, 8, 5).toISOString(), now));
    expect(runClock(new Date(2026, 8, 1, 8, 5).toISOString(), now)).not.toMatch(/8:05/);
  });
});

describe("nextRunLabel", () => {
  const now = new Date(2026, 8, 28, 9, 0);
  const at = (d: number, h: number, m = 0) => new Date(2026, 8, d, h, m).toISOString();
  it("says when, never 'just now' for a time ahead", () => {
    expect(nextRunLabel(at(28, 9, 12), now)).toBe("in 12m");
    expect(nextRunLabel(at(28, 17), now)).toMatch(/^today .*5:00/);
    expect(nextRunLabel(at(29, 8), now)).toMatch(/^tomorrow .*8:00/);
    expect(nextRunLabel(at(1 + 30, 8), now)).not.toMatch(/^(today|tomorrow)/);
    expect(nextRunLabel(at(28, 8, 59), now)).toBe("due now");
    expect(nextRunLabel(new Date(2026, 9, 20, 8).toISOString(), now)).not.toMatch(/8:00/);
  });
});
