// The Review item's link to the original message, named for where it goes
// ("Open in Gmail") as the iPhone app's ReviewSourceLink does. The agent
// supplies the URL, so only the link's own host may name a service: a
// Gmail workflow's link to some other site reads "Open original", never
// "Open in Gmail".

/** The services a review source has a web page on, by the hosts that
 * really belong to them; a subdomain of one counts (acme.slack.com). An
 * iMessage has no web page, so it has none. */
export const SOURCE_LINK_SERVICES: { name: string; hosts: string[] }[] = [
  { name: "Gmail", hosts: ["mail.google.com", "googlemail.com"] },
  { name: "Skool", hosts: ["skool.com"] },
  { name: "Slack", hosts: ["slack.com"] },
  { name: "Telegram", hosts: ["t.me", "telegram.me", "telegram.org"] },
];

/** "Open in <service>" when the link is http(s) on a host that belongs to
 * the service, else "Open original" (an unknown site, another scheme, or
 * a string that isn't a URL). */
export function sourceLinkLabel(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return "Open original";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "Open original";
  // URL lowercases the host; a trailing dot is the same host.
  const host = parsed.hostname.replace(/\.$/, "");
  const service = SOURCE_LINK_SERVICES.find((s) => s.hosts.some((h) => host === h || host.endsWith("." + h)));
  return service ? `Open in ${service.name}` : "Open original";
}
