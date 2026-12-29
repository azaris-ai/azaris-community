import { describe, expect, it } from "vitest";

import {
  addUp,
  axisMax,
  barHeight,
  barName,
  chartFigure,
  shortDay,
  spokenDay,
  type UsageSession,
} from "./usage-sums";

describe("axisMax", () => {
  it("is 0 for an empty fortnight, so no scale is drawn", () => {
    expect(axisMax([])).toBe(0);
    expect(axisMax([0, 0, 0])).toBe(0);
  });

  it("rounds the busiest day up to a round top", () => {
    expect(axisMax([0.1, 0.37, 0.2])).toBe(0.4);
    expect(axisMax([3.2])).toBe(4);
    expect(axisMax([12.4])).toBe(15);
    expect(axisMax([0.0123])).toBe(0.015);
    expect(axisMax([45_000])).toBe(60_000);
    expect(axisMax([1_234_567])).toBe(1_500_000);
    expect(axisMax([9])).toBe(10);
  });

  it("keeps an exact round value as the top without float dust", () => {
    expect(axisMax([0.3])).toBe(0.3);
    expect(axisMax([100])).toBe(100);
  });

  it("never sits below the busiest day", () => {
    for (const v of [0.0007, 0.049, 0.51, 1, 7, 83, 999, 25_001, 3_300_000]) {
      const max = axisMax([v]);
      expect(max).toBeGreaterThanOrEqual(v);
      expect(v / max).toBeGreaterThan(2 / 3);
    }
  });

  it("ignores values that are not numbers", () => {
    expect(axisMax([Number.NaN, 2, Number.POSITIVE_INFINITY])).toBe(2);
  });
});

describe("barHeight", () => {
  it("scales against the axis max", () => {
    expect(barHeight(2, 4)).toBe("50%");
    expect(barHeight(4, 4)).toBe("100%");
  });

  it("keeps a sliver for a small day and a tick for an empty one", () => {
    expect(barHeight(0.001, 10)).toBe("3%");
    expect(barHeight(0, 10)).toBe("2px");
    expect(barHeight(5, 0)).toBe("2px");
  });
});

describe("day labels", () => {
  it("prints the chart's short day", () => {
    expect(shortDay("2026-09-21")).toBe("09-21");
  });

  it("names the calendar day", () => {
    expect(spokenDay("2026-09-21", "en-US")).toBe("Sep 21");
    expect(spokenDay("2026-01-01", "en-US")).toBe("Jan 1");
    expect(spokenDay("not-a-day", "en-US")).toBe("not-a-day");
  });
});

describe("chart figures", () => {
  it("marks the cost chart's dollars as estimates", () => {
    expect(chartFigure("$0.119", true)).toBe("est. $0.119");
    expect(chartFigure("$0.150", true)).toBe("est. $0.150");
  });

  it("leaves token counts as they are", () => {
    expect(chartFigure("1.5k", false)).toBe("1.5k");
  });

  it("names a bar with its day and figure", () => {
    expect(barName("2026-09-27", "$0.119", true, "en-US")).toBe("Sep 27: est. $0.119");
    expect(barName("2026-09-27", "1.5k", false, "en-US")).toBe("Sep 27: 1.5k");
  });
});

describe("addUp", () => {
  const now = new Date(2026, 8, 21, 15);
  const session = (from: Partial<UsageSession>): UsageSession => ({ channel: "Web", input: 0, output: 0, cost: 0, startedAt: now.getTime(), ...from });

  it("adds up models, channels and days", () => {
    const sum = addUp(
      [
        session({ model: "gpt-6-luna", input: 900, output: 100, cost: 0.25 }),
        session({ model: "gpt-6-luna", channel: "Sub-agent", input: 400, output: 100, cost: 0.5 }),
        session({ channel: "Telegram", startedAt: now.getTime() - 40 * 86_400_000, input: 50 }),
      ],
      now,
    );
    expect(sum).toMatchObject({ count: 3, input: 1350, output: 200, tokens: 1550, cost: 0.75 });
    expect(sum.models.map((m) => [m.label, m.sessions, m.cost])).toEqual([
      ["gpt-6-luna", 2, 0.75],
      ["unknown", 1, 0],
    ]);
    expect(sum.channels.map((c) => c.label)).toEqual(["Web", "Sub-agent", "Telegram"]);
    expect(sum.days).toHaveLength(14);
    expect(sum.days[13]).toEqual({ day: "2026-09-21", cost: 0.75, tokens: 1500 });
    expect(sum.days[0].day).toBe("2026-09-08");
  });

  it("keeps two routines with one name apart, and their runs together", () => {
    const run = (routine: string) => session({ channel: "Scheduled · Report", routine, run: true, note: "using a lot", input: 1 });
    expect(addUp([run("a"), run("b"), run("a")], now).channels).toMatchObject([
      { label: "Scheduled · Report", sessions: 2, run: true, note: "using a lot" },
      { label: "Scheduled · Report", sessions: 1 },
    ]);
  });
});
