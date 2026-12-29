import { describe, expect, it } from "vitest";

import {
  makeFreeAsk,
  offersMakeFree,
  routineBadge,
  routineCostLine,
  routineKind,
} from "./routine-cost";
import type { CronJob, CronUsageJob } from "@/lib/types";

function job(extra: Partial<CronJob> = {}): CronJob {
  return {
    id: "a1a1a1a1a1a1",
    name: "Inbox check",
    prompt: "Check the inbox and tell me what is new.",
    schedule: { kind: "interval", minutes: 15, display: "every 15m" },
    enabled: true,
    state: "scheduled",
    ...extra,
  };
}

function usage(extra: Partial<CronUsageJob> = {}): CronUsageJob {
  return {
    id: "a1a1a1a1a1a1",
    enabled: true,
    ai_runs: 672,
    found: 2,
    found_nothing: 670,
    ai_runs_per_day: 96,
    tokens: 13_448_064,
    wasteful: true,
    ...extra,
  };
}

describe("routineKind", () => {
  it("reads how a job wakes the agent from its settings", () => {
    expect(routineKind(job())).toBe("plain");
    expect(routineKind(job({ script: "inbox.py" }))).toBe("gated");
    expect(routineKind(job({ monitor_url: "https://example.com/pricing" }))).toBe("gated");
    expect(routineKind(job({ monitor_script: "prices.py" }))).toBe("gated");
    expect(routineKind(job({ script: "sales.py", no_agent: true }))).toBe("script_only");
    expect(routineKind(job({ script: "  " }))).toBe("plain");
  });

  it("badges only the jobs that do not wake the agent every run", () => {
    expect(routineBadge("plain")).toBeNull();
    expect(routineBadge("gated")).toBe("Wakes your agent only when something's new");
    expect(routineBadge("script_only")).toBe("Never wakes your agent");
  });
});

describe("routineCostLine", () => {
  it("says what a plain job woke the agent for, and what it spent", () => {
    expect(routineCostLine("plain", usage())).toBe(
      "Woke your agent 672 times in the last 7 days and found something twice · 13.4M tokens",
    );
    expect(routineCostLine("plain", usage({ found: 0, spent: "340 AI credits" }))).toBe(
      "Woke your agent 672 times in the last 7 days and found nothing new · 340 AI credits",
    );
    expect(routineCostLine("plain", usage({ ai_runs: 7, found: 7, found_nothing: 0, tokens: 140_084, spent: "under 1 AI credit" }))).toBe(
      "Woke your agent 7 times in the last 7 days · under 1 AI credit",
    );
    expect(routineCostLine("plain", usage({ ai_runs: 1, found: 1, found_nothing: 0, tokens: 900 }))).toBe(
      "Woke your agent once in the last 7 days · 900 tokens",
    );
    expect(routineCostLine("plain", usage({ ai_runs: 0, found: 0, found_nothing: 0, tokens: 0 }))).toBeNull();
  });

  it("counts a gated job's checks when the machine kept them all", () => {
    expect(routineCostLine("gated", usage({ runs: 672, ai_runs: 3, found: 2, found_nothing: 1, tokens: 60_036 }))).toBe(
      "Checked 672 times in the last 7 days and woke your agent 3 times · 60k tokens",
    );
    expect(routineCostLine("gated", usage({ runs: 1344, ai_runs: 0, found: 0, found_nothing: 0, tokens: 0 }))).toBe(
      "Checked 1,344 times in the last 7 days and never needed to wake your agent",
    );
    expect(routineCostLine("gated", usage({ ai_runs: 2, found: 2, found_nothing: 0, tokens: 40_000 }))).toBe(
      "Woke your agent twice in the last 7 days · 40k tokens",
    );
  });

  it("says how often a script-only job ran", () => {
    expect(routineCostLine("script_only", usage({ runs: 7, ai_runs: 0, found: 0, found_nothing: 0, tokens: 0 }))).toBe(
      "Ran 7 times in the last 7 days",
    );
    expect(routineCostLine("script_only", usage({ ai_runs: 0, tokens: 0 }))).toBeNull();
  });
});

describe("Make it free", () => {
  it("is offered on a running plain job flagged as waste, where the agent can rebuild it", () => {
    expect(offersMakeFree("plain", usage(), true)).toBe(true);
    expect(offersMakeFree("plain", usage(), false)).toBe(false);
    expect(offersMakeFree("plain", usage({ wasteful: false }), true)).toBe(false);
    expect(offersMakeFree("plain", usage({ enabled: false }), true)).toBe(false);
    expect(offersMakeFree("gated", usage(), true)).toBe(false);
    expect(offersMakeFree("plain", undefined, true)).toBe(false);
  });

  it("asks in the owner's words and leaves how often to check to the agent", () => {
    const ask = makeFreeAsk(job(), usage());
    expect(ask).toBe(
      "My “Inbox check” routine woke you 672 times in the last 7 days and only found something new twice. " +
        "Could you change it so it only wakes you when there's something new, and keep everything else about it the same?",
    );
    expect(makeFreeAsk(job(), usage({ found: 0 }))).toContain("and never found anything new.");
    expect(makeFreeAsk(job({ name: "" }), usage())).toContain("My “Check the inbox and tell me what is new.” routine");
    // No schedule and no claim that checking costs nothing.
    for (const text of [ask, makeFreeAsk(job({ name: "" }), usage({ found: 0 }))]) {
      expect(text).not.toMatch(/every \d|minute|hour|free|cost/i);
    }
  });
});
