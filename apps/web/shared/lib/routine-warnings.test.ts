import { describe, expect, it } from "vitest";

import { routineWarningLine } from "./routine-warnings";

describe("routineWarningLine", () => {
  it("says what the flagged routine did, and what would cost less", () => {
    expect(routineWarningLine({ warning: "heavy", ai_runs_per_day: 1440, found: 3 }, "Atlas")).toBe(
      "This routine woke Atlas about 1,440 times a day this past week and is most of what Atlas used. " +
        "A quick check every 5 minutes that only wakes Atlas when something's new would cost far less.",
    );
    expect(routineWarningLine({ warning: "wasteful", ai_runs_per_day: 96.4, found: 0 })).toBe(
      "This routine woke your agent about 96 times a day this past week and never found anything new. " +
        "A quick check every 5 minutes that only wakes your agent when something's new would cost far less.",
    );
    expect(routineWarningLine({ ai_runs_per_day: 1440, found: 0 })).toBeNull();
  });

  it("doesn't offer a gated routine the quick check it already is", () => {
    expect(
      routineWarningLine({ warning: "heavy", warning_fix: "tighten", ai_runs_per_day: 46.3, found: 47 }, "Atlas"),
    ).toBe(
      "This routine woke Atlas about 46 times a day this past week and is most of what Atlas used. " +
        "Its check is waking Atlas for things that turn out not to be new; a stricter check would cost far less.",
    );
    expect(routineWarningLine({ warning: "heavy", warning_fix: "none", ai_runs_per_day: 46.3, found: 300 }, "Atlas")).toBe(
      "This routine woke Atlas about 46 times a day this past week and is most of what Atlas used.",
    );
  });
});
