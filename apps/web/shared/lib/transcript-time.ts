/**
 * When a message was written, as the apps' message menu heads it: "Today 11:40 AM", "Yesterday 9:02 PM",
 * "Monday 3:07 PM" within the week, "Sep 3 at 3:07 PM" earlier this year,
 * "Sep 3, 2025 at 3:07 PM" before that. Days are the viewer's calendar
 * days, counted by date, so a daylight-saving change never shifts one.
 */
export function transcriptTimeLabel(at: number, now: Date = new Date(), locale?: string): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const dayOf = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const daysAgo = Math.round((dayOf(now) - dayOf(date)) / 86_400_000);
  if (daysAgo === 0) return `Today ${time}`;
  if (daysAgo === 1) return `Yesterday ${time}`;
  if (daysAgo >= 2 && daysAgo <= 6) {
    return `${date.toLocaleDateString(locale, { weekday: "long" })} ${time}`;
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  const day = date.toLocaleDateString(
    locale,
    sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
  );
  return `${day} at ${time}`;
}
