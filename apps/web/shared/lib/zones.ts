// Time zones as people say them.

/** An IANA zone name as browsers report them, or null. */
export function cleanTimeZone(zone: unknown): string | null {
  if (typeof zone !== "string") return null;
  const z = zone.trim();
  return /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(z) && z !== "Local" ? z : null;
}

/** The browser's zone, or null when it can't say. */
export function browserTimeZone(): string | null {
  try {
    return cleanTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return null;
  }
}

/** The clock an account's agents go by. `zone` is what they use, `chosen` the
 * one the owner fixed ("" follows their devices), `captured` the last one a
 * device reported. `agents` says what a save did to them. */
export type AccountTimeZone = {
  zone: string;
  chosen: string;
  captured: string;
  agents?: { updating: number; stopped: number };
};

/** Every zone this browser knows, sorted, with UTC first. */
export function listTimeZones(): string[] {
  let zones: string[] = [];
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    zones = intl.supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  if (zones.length === 0) zones = FALLBACK_ZONES;
  const rest = zones.filter((z) => z !== "UTC").sort();
  return ["UTC", ...rest];
}

// For a browser without Intl.supportedValuesOf: one zone per common offset.
const FALLBACK_ZONES = [
  "Pacific/Honolulu", "America/Anchorage", "America/Los_Angeles", "America/Denver", "America/Chicago",
  "America/New_York", "America/Sao_Paulo", "Europe/London", "Europe/Paris", "Europe/Stockholm",
  "Europe/Berlin", "Europe/Madrid", "Europe/Athens", "Africa/Johannesburg", "Europe/Moscow", "Asia/Dubai",
  "Asia/Kolkata", "Asia/Bangkok", "Asia/Singapore", "Asia/Shanghai", "Asia/Tokyo", "Australia/Brisbane",
  "Australia/Sydney", "Pacific/Auckland",
];

/** A zone as people say it: "Stockholm", and the region it sits in. */
export function zoneParts(zone: string): { city: string; region: string } {
  if (zone === "UTC") return { city: "UTC", region: "Coordinated Universal Time" };
  const parts = zone.split("/");
  const city = (parts[parts.length - 1] ?? zone).replace(/_/g, " ");
  const region = parts.slice(0, -1).join(" / ").replace(/_/g, " ");
  return { city, region };
}

/** The zone's offset from UTC at `at`, like "GMT+1" (or "GMT"). */
export function zoneOffset(zone: string, at: Date = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName");
    const value = part?.value ?? "";
    return value === "GMT+0" || value === "UTC" ? "GMT" : value;
  } catch {
    return "";
  }
}

/** The time in `zone` at `at`, in the reader's own clock style. */
export function zoneTime(zone: string, at: Date = new Date(), locale?: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at);
  } catch {
    return "";
  }
}

/** The weekday and date in `zone` at `at`: "Sunday, 15 November". */
export function zoneDate(zone: string, at: Date = new Date(), locale?: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: "long", day: "numeric", month: "long" }).format(at);
  } catch {
    return "";
  }
}

/**
 * The zones matching what someone typed: a city, a region, the zone's own
 * name or its offset ("gmt+1"). Cities that start with the query come
 * first, then other matches, each group in list order.
 */
export function searchTimeZones(query: string, zones: string[], at: Date = new Date()): string[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return zones;
  const first: string[] = [];
  const rest: string[] = [];
  for (const zone of zones) {
    const { city, region } = zoneParts(zone);
    const c = city.toLowerCase();
    if (c.startsWith(q)) {
      first.push(zone);
      continue;
    }
    const hay = `${c} ${region.toLowerCase()} ${zone.toLowerCase().replace(/_/g, " ")} ${zoneOffset(zone, at).toLowerCase()}`;
    if (hay.includes(q)) rest.push(zone);
  }
  return [...first, ...rest];
}
