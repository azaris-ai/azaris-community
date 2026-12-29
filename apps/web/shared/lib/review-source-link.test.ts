import { expect, it } from "vitest";
import { sourceLinkLabel } from "@/lib/review-source-link";

// The Review item's source link names a service only when the link's own
// host belongs to it: the agent supplies the URL,
// and a workflow's source never vouches for it.

it("names each service by the hosts that belong to it", () => {
  expect(sourceLinkLabel("https://mail.google.com/mail/u/0/#inbox/1182")).toBe("Open in Gmail");
  expect(sourceLinkLabel("https://mail.googlemail.com/mail/u/0/#inbox/1182")).toBe("Open in Gmail");
  expect(sourceLinkLabel("https://www.skool.com/agentic-ai/chat?ch=77")).toBe("Open in Skool");
  expect(sourceLinkLabel("https://skool.com/agentic-ai")).toBe("Open in Skool");
  expect(sourceLinkLabel("https://acme.slack.com/archives/C1/p2")).toBe("Open in Slack");
  expect(sourceLinkLabel("https://slack.com/app_redirect?channel=C1")).toBe("Open in Slack");
  expect(sourceLinkLabel("https://t.me/c/1/2")).toBe("Open in Telegram");
  expect(sourceLinkLabel("https://telegram.me/somebody")).toBe("Open in Telegram");
  expect(sourceLinkLabel("https://web.telegram.org/k/#@somebody")).toBe("Open in Telegram");
});

it("calls any other site the original, whatever the workflow's source", () => {
  // The Gmail workflow's agent links somewhere else: not "Open in Gmail".
  expect(sourceLinkLabel("https://example.com/thread/9")).toBe("Open original");
  expect(sourceLinkLabel("https://google.com/mail/u/0")).toBe("Open original");
  expect(sourceLinkLabel("https://calendar.google.com/event?eid=1")).toBe("Open original");
  // Lookalikes: the service's name inside another host.
  expect(sourceLinkLabel("https://notskool.com/x")).toBe("Open original");
  expect(sourceLinkLabel("https://evil-slack.com/archives/C1")).toBe("Open original");
  expect(sourceLinkLabel("https://mail.google.com.evil.test/inbox")).toBe("Open original");
  expect(sourceLinkLabel("https://slack.com.evil.test/")).toBe("Open original");
  // The service's host as a user name, not the host.
  expect(sourceLinkLabel("https://mail.google.com@evil.test/inbox")).toBe("Open original");
  expect(sourceLinkLabel("https://evil.test/?next=https://mail.google.com/")).toBe("Open original");
});

it("reads http and https alike, any case, and nothing else", () => {
  expect(sourceLinkLabel("http://mail.google.com/mail/u/0")).toBe("Open in Gmail");
  expect(sourceLinkLabel("HTTPS://MAIL.GOOGLE.COM/mail/u/0")).toBe("Open in Gmail");
  expect(sourceLinkLabel("https://acme.slack.com./archives/C1")).toBe("Open in Slack");
  expect(sourceLinkLabel("  https://t.me/c/1/2  ")).toBe("Open in Telegram");
  expect(sourceLinkLabel("ftp://mail.google.com/x")).toBe("Open original");
  expect(sourceLinkLabel("javascript://mail.google.com/%0Aalert(1)")).toBe("Open original");
});

it("calls a link that isn't a URL the original", () => {
  expect(sourceLinkLabel("")).toBe("Open original");
  expect(sourceLinkLabel("mail.google.com/mail/u/0")).toBe("Open original");
  expect(sourceLinkLabel("imessage:+15551234567")).toBe("Open original");
  expect(sourceLinkLabel("https://")).toBe("Open original");
  expect(sourceLinkLabel("not a url")).toBe("Open original");
});
