import { expect, it } from "vitest";

import { cleanTimeZone, searchTimeZones, zoneParts } from "./zones";

it("finds zones by city first, then by region or offset", () => {
  const zones = ["UTC", "Africa/Cairo", "America/New_York", "Asia/Kolkata", "Europe/Paris"];
  const now = new Date("2026-12-23T12:00:00Z");
  expect(searchTimeZones("new y", zones, now)).toEqual(["America/New_York"]);
  expect(searchTimeZones("europe", zones, now)).toEqual(["Europe/Paris"]);
  expect(searchTimeZones("gmt+5:30", zones, now)).toEqual(["Asia/Kolkata"]);
});

it("says a zone as people do, and turns down what isn't one", () => {
  expect(zoneParts("America/Argentina/Buenos_Aires")).toEqual({ city: "Buenos Aires", region: "America / Argentina" });
  expect(cleanTimeZone(" Europe/Paris ")).toBe("Europe/Paris");
  expect(cleanTimeZone("Local")).toBeNull();
  expect(cleanTimeZone("<script>")).toBeNull();
});
