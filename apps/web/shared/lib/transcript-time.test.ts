import { expect, it } from "vitest";
import { transcriptTimeLabel } from "@/lib/transcript-time";

// Local-time dates, so the labels hold in any time zone the tests run in.
const now = new Date(2026, 8, 28, 18, 30); // Monday, Sep 28 2026
const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m, d, h, min).getTime();

it("heads today's and yesterday's messages by the day's name", () => {
  expect(transcriptTimeLabel(at(2026, 8, 28, 11, 40), now, "en-US")).toBe("Today 11:40 AM");
  expect(transcriptTimeLabel(at(2026, 8, 27, 21, 2), now, "en-US")).toBe("Yesterday 9:02 PM");
});

it("names the weekday within the week", () => {
  expect(transcriptTimeLabel(at(2026, 8, 22, 15, 7), now, "en-US")).toBe("Tuesday 3:07 PM");
});

it("gives the date after that, with the year only when it isn't this one", () => {
  expect(transcriptTimeLabel(at(2026, 8, 3, 15, 7), now, "en-US")).toBe("Sep 3 at 3:07 PM");
  expect(transcriptTimeLabel(at(2025, 8, 3, 15, 7), now, "en-US")).toBe("Sep 3, 2025 at 3:07 PM");
});

it("counts calendar days, not 24-hour spans", () => {
  // 11:50 PM yesterday is still yesterday at 12:10 AM today.
  const justAfterMidnight = new Date(2026, 8, 28, 0, 10);
  expect(transcriptTimeLabel(at(2026, 8, 27, 23, 50), justAfterMidnight, "en-US")).toBe("Yesterday 11:50 PM");
});
