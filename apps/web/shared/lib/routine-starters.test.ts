import { describe, expect, it } from "vitest";

import { routineStarters } from "./routine-starters";

describe("routineStarters", () => {
  it("offers the weekday brief and the defaults to an agent with no description", () => {
    expect(routineStarters("")).toEqual([
      "Brief me every weekday at 8am",
      "Check my inbox twice a day and draft replies for me to approve",
      "Every evening, tell me what's on my calendar tomorrow",
      "Every Friday afternoon, send me a summary of my week",
    ]);
    expect(routineStarters(undefined)).toHaveLength(4);
  });

  it("picks the jobs the description names, in the table's order", () => {
    expect(routineStarters("Handles customer support tickets and our Stripe store orders")).toEqual([
      "Brief me every weekday at 8am",
      "Text me yesterday's sales every morning at 8",
      "Check the support inbox every 30 minutes and flag anything urgent",
      "Check my inbox twice a day and draft replies for me to approve",
    ]);
  });

  it("stops at four and never repeats", () => {
    const all = routineStarters(
      "Email, calendar, sales, leads, support, newsletter, invoices and competitor pricing",
    );
    expect(all).toEqual([
      "Brief me every weekday at 8am",
      "Check my inbox twice a day and draft replies for me to approve",
      "Every evening, tell me what's on my calendar tomorrow",
      "Text me yesterday's sales every morning at 8",
    ]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("matches whole words, not parts of them", () => {
    // "mailing" is not "mail"; "e-mail" is.
    expect(routineStarters("Writes the mailing list")).toContain("Every Friday afternoon, send me a summary of my week");
    expect(routineStarters("Answers e-mail from Leads")[1]).toBe(
      "Check my inbox twice a day and draft replies for me to approve",
    );
    expect(routineStarters("Answers e-mail from Leads")[2]).toBe("Tell me when a new lead comes in");
  });
});
