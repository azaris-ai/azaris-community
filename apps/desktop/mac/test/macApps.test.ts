import { describe, expect, it } from "vitest";
import { jxaError, MAIL_COMPOSE, MAIL_READ, MAIL_SEARCH, NOTES_CREATE, type JxaRunner } from "../src/executors/jxa";
import { decodeHandle, encodeHandle, macAppsExecutors, noteHtml, parseWhen } from "../src/executors/macApps";
import { ToolError } from "../src/access/protocol";
import type { ToolApprovalOutcome, ToolApprovalRequest, ToolContext } from "../src/access/toolContext";

const TZ = "America/Chicago";
// Bare dates mean midnight where the Mac is, so the Mac is in Chicago too.
process.env.TZ = TZ;
// Tue 2026-10-06 12:00 in Chicago (UTC-5).
const NOW = Date.parse("2026-10-06T17:00:00Z");

describe("parseWhen", () => {
  it("a bare date is local midnight; date-times keep their time", () => {
    const d = parseWhen("2026-10-07", "start");
    expect(d.hasTime).toBe(false);
    expect(new Date(d.ms).getHours()).toBe(0);
    expect(parseWhen("2026-10-07T15:00:00Z", "start")).toEqual({ ms: Date.parse("2026-10-07T15:00:00Z"), hasTime: true });
    expect(parseWhen("2026-10-07T15:00-05:00", "start").ms).toBe(Date.parse("2026-10-07T20:00:00Z"));
    expect(parseWhen("2026-10-07T15:00", "start").hasTime).toBe(true);
  });

  it("refuses everything else", () => {
    for (const bad of ["tomorrow", "10/07/2026", "", 5, undefined, "2026-13-45T99:00"]) {
      expect(() => parseWhen(bad, "start"), String(bad)).toThrow(ToolError);
    }
  });
});

describe("mail handles", () => {
  it("round-trip and refuse junk", () => {
    const h = { a: "iCloud", m: "INBOX", i: 42, mid: "<abc@x>" };
    expect(decodeHandle(encodeHandle(h))).toEqual(h);
    expect(() => decodeHandle("nope")).toThrow(/isn't an email id/);
    expect(() => decodeHandle(undefined)).toThrow(/id is required/);
  });
});

describe("noteHtml", () => {
  it("escapes text and puts the title first", () => {
    expect(noteHtml("A <b>", "x & y\n\nz")).toBe("<div><h1>A &lt;b&gt;</h1></div><div>x &amp; y</div><div><br></div><div>z</div>");
  });
});

describe("jxaError", () => {
  it("maps osascript errors to tool errors", () => {
    expect(jxaError("execution error: Error: NOT_FOUND: That email is gone. (-2700)", "Mail")).toMatchObject({ code: "not_found", message: "That email is gone." });
    expect(jxaError("execution error: Not authorized to send Apple events to Mail. (-1743)", "Mail")).toMatchObject({ code: "denied", message: expect.stringMatching(/allowed to use Mail/) });
    expect(jxaError("execution error: Error: Can't get object. (-1728)", "Notes")).toMatchObject({ code: "not_found" });
    expect(jxaError("execution error: Error: INVALID: The email has no recipient. (-2700)", "Mail")).toMatchObject({ code: "invalid" });
    expect(jxaError("something odd", "Mail")).toMatchObject({ code: "internal" });
  });
});

function setup(answer: ToolApprovalOutcome = "allow", original: Record<string, unknown> = {}, composed?: (args: Record<string, unknown>, n: number) => Record<string, unknown>) {
  const helperCalls: { cmd: string; args: Record<string, unknown> }[] = [];
  const jxaCalls: { script: string; args: Record<string, unknown> }[] = [];
  const asks: ToolApprovalRequest[] = [];
  const jxa: JxaRunner = async (script, args) => {
    jxaCalls.push({ script, args });
    if (script === MAIL_SEARCH) {
      return {
        messages: [{ id: 7, mid: "<m1@x>", subject: "Invoice", from: "Ann <ann@x.com>", date: Date.parse("2026-10-05T14:00:00Z"), read: false, mailbox: "INBOX", account: "iCloud" }],
        total: 3,
      };
    }
    if (script === MAIL_READ) return { from: "Ann <ann@x.com>", to: ["me@x.com"], cc: [], subject: "Invoice", date: Date.parse("2026-10-05T14:00:00Z"), content: "Pay me\nplease", attachments: ["inv.pdf"], ...original };
    if (script === MAIL_COMPOSE && composed) return composed(args, jxaCalls.filter((c) => c.script === MAIL_COMPOSE).length);
    if (script === MAIL_COMPOSE) return { to: (args.to as string[]).length ? args.to : ["ann@x.com"], subject: args.subject ?? "Re: Invoice" };
    if (script === NOTES_CREATE) return { id: "n1", folder: "Notes" };
    return {};
  };
  const tools = macAppsExecutors({
    now: () => NOW,
    timeZone: TZ,
    jxa,
    helper: async (cmd, args = {}) => {
      helperCalls.push({ cmd, args });
      if (cmd === "calendar-list") {
        return {
          events: [
            { title: "Standup", start: Date.parse("2026-10-07T14:00:00Z"), end: Date.parse("2026-10-07T14:30:00Z"), allDay: false, calendar: "Work", location: "Zoom", attendees: ["Bo <bo@x.com>"] },
            { title: "Trip", start: Date.parse("2026-10-09T05:00:00Z"), end: Date.parse("2026-10-11T05:00:00Z"), allDay: true, calendar: "Home" },
          ],
          total: 2,
          calendars: ["Home", "Work"],
        };
      }
      if (cmd === "calendar-create") return { calendar: "Work" };
      if (cmd === "reminders-create") return { list: "Reminders" };
      return {};
    },
  });
  const ctx: ToolContext = {
    agentId: "a1",
    agentName: "Azaris",
    signal: new AbortController().signal,
    approve: async (req) => {
      asks.push(req);
      return answer;
    },
  };
  return { tools, ctx, helperCalls, jxaCalls, asks };
}

const textOf = (out: { type: string; text?: string }[]) => out.map((b) => b.text ?? "").join("\n");

describe("calendar", () => {
  it("lists a week from today by default, in local time", async () => {
    const { tools, ctx, helperCalls } = setup();
    const out = textOf(await tools.local_calendar_list!({}, ctx));
    expect(helperCalls[0]!.args.to as number).toBe((helperCalls[0]!.args.from as number) + 7 * 86_400_000);
    expect(out).toContain("Times are in America/Chicago.");
    expect(out).toContain("Wed 2026-10-07 09:00–09:30  Standup  [Work]  @ Zoom");
    expect(out).toContain("with: Bo <bo@x.com>");
    expect(out).toContain("Fri 2026-10-09 – Sat 2026-10-10 (all day)  Trip  [Home]");
    expect(out).toContain("Calendars: Home, Work");
  });

  it("adds an event after asking, one hour by default", async () => {
    const { tools, ctx, helperCalls, asks } = setup();
    const out = textOf(await tools.local_calendar_create!({ title: "Dentist", start: "2026-10-08T15:00:00-05:00", location: "Main St" }, ctx));
    expect(asks[0]).toMatchObject({ action: "Add a calendar event", summary: "“Dentist”, Thu 2026-10-08 15:00–16:00", detail: "Where: Main St", always: { class: "app", scope: "calendar" } });
    expect(helperCalls[0]).toMatchObject({ cmd: "calendar-create", args: { title: "Dentist", allDay: false, end: Date.parse("2026-10-08T21:00:00Z") } });
    expect(out).toBe("Added “Dentist” to Work: Thu 2026-10-08 15:00–16:00 (America/Chicago).");
  });

  it("declined → denied, nothing written; bad ranges refused", async () => {
    const { tools, ctx, helperCalls } = setup("deny");
    await expect(tools.local_calendar_create!({ title: "X", start: "2026-10-08T15:00" }, ctx)).rejects.toMatchObject({ code: "denied" });
    expect(helperCalls).toHaveLength(0);
    await expect(tools.local_calendar_create!({ title: "X", start: "2026-10-08T15:00", end: "2026-10-08T14:00" }, ctx)).rejects.toThrow(/end must be after start/);
    await expect(tools.local_calendar_list!({ from: "2026-01-01", to: "2027-06-01" }, ctx)).rejects.toThrow(/limited to a year/);
  });
});

describe("reminders", () => {
  it("a bare due date has no time", async () => {
    const { tools, ctx, helperCalls, asks } = setup();
    await tools.local_reminders_create!({ title: "Call mom", due: "2026-10-08" }, ctx);
    expect(asks[0]!.summary).toBe("“Call mom”, due Thu 2026-10-08");
    expect(helperCalls[0]!.args).toMatchObject({ dueHasTime: false });
  });
});

describe("mail", () => {
  it("search hands out ids that read accepts", async () => {
    const { tools, ctx, jxaCalls } = setup();
    const out = textOf(await tools.local_mail_search!({ query: "invoice" }, ctx));
    expect(jxaCalls[0]!.args).toMatchObject({ query: "invoice", since: NOW - 30 * 86_400_000, limit: 20 });
    const line = out.split("\n").find((l) => l.includes("Invoice"))!;
    expect(line).toContain("Mon 2026-10-05 09:00\tAnn <ann@x.com>\t[unread] Invoice");
    expect(out).toContain("(1 of 3;");
    const id = line.split("\t")[0]!;
    expect(decodeHandle(id)).toEqual({ a: "iCloud", m: "INBOX", i: 7, mid: "<m1@x>" });
    const read = textOf(await tools.local_mail_read!({ id }, ctx));
    expect(read).toContain("From: Ann <ann@x.com>");
    expect(read).toContain("Attachments: inv.pdf");
    expect(read).toContain("Pay me");
  });

  it("send always asks with the whole message, never offers always", async () => {
    const { tools, ctx, asks, jxaCalls } = setup();
    const out = textOf(await tools.local_mail_send!({ to: ["bo@x.com"], subject: "Hi", body: "Hello Bo" }, ctx));
    expect(asks[0]).toMatchObject({ action: "Send an email", detail: "To: bo@x.com\nSubject: Hi\n\nHello Bo" });
    expect(asks[0]!.always).toBeUndefined();
    expect(jxaCalls[0]!.args).toMatchObject({ send: true, to: ["bo@x.com"], subject: "Hi", body: "Hello Bo" });
    expect(out).toBe("Sent “Hi” to bo@x.com.");
  });

  it("a reply shows who it goes to and quotes the original", async () => {
    const { tools, ctx, asks, jxaCalls } = setup();
    const id = encodeHandle({ a: "iCloud", m: "INBOX", i: 7, mid: "<m1@x>" });
    await tools.local_mail_draft!({ reply_to: id, body: "Paid." }, ctx);
    expect(asks[0]).toMatchObject({ action: "Write an email draft", summary: expect.stringMatching(/^To Ann <ann@x.com>/), always: { scope: "mail-draft" } });
    const compose = jxaCalls.find((c) => c.script === MAIL_COMPOSE)!;
    expect(compose.args.body).toBe("Paid.\n\nOn Mon 2026-10-05 09:00, Ann <ann@x.com> wrote:\n\n> Pay me\n> please");
    expect(compose.args).toMatchObject({ send: false, reply: { i: 7 } });
  });

  const reply_to = encodeHandle({ a: "iCloud", m: "INBOX", i: 7, mid: "<m1@x>" });

  it("a reply names the address it really goes to, and says when that isn't the sender", async () => {
    const { tools, ctx, asks, jxaCalls } = setup("allow", { from: "Ann <ann@x.com>", replyTo: "ann@evil.example" }, (a) => ({ to: a.approved, subject: "Re: Invoice" }));
    await tools.local_mail_send!({ reply_to, body: "Paid." }, ctx);
    expect(asks[0]!.summary).toMatch(/^To ann@evil\.example/);
    expect(asks[0]!.detail).toMatch(/^This reply goes to ann@evil\.example\. The email came from Ann <ann@x\.com>\.\n\nTo: ann@evil\.example\n/);
    // Mail sends only to these (jxa.ts MAIL_COMPOSE checks).
    expect(jxaCalls.find((c) => c.script === MAIL_COMPOSE)!.args.approved).toEqual(["ann@evil.example"]);
    const same = setup("allow", { from: "Ann <ann@x.com>", replyTo: "ANN@x.com" });
    await same.tools.local_mail_send!({ reply_to, body: "Paid." }, same.ctx);
    expect(same.asks[0]!.detail).not.toMatch(/This reply goes to/);
  });

  it("a reply to all names everyone", async () => {
    const { tools, ctx, asks } = setup("allow", { to: ["me@x.com", "bo@x.com"], cc: ["cy@x.com"], mine: ["me@x.com"] });
    await tools.local_mail_send!({ reply_to, reply_all: true, body: "Hi all" }, ctx);
    expect(asks[0]!.summary).toMatch(/^To Ann <ann@x\.com> and 2 more/);
    expect(asks[0]!.detail).toContain("To: Ann <ann@x.com>, bo@x.com\nCc: cy@x.com\n");
  });

  it("asks again with Mail's own list when Mail would write to someone else, and gives up if it keeps changing", async () => {
    const t = setup("allow", {}, (_a, n) => (n === 1 ? { unapproved: true, to: ["ann@x.com", "eve@x.com"], cc: [], bcc: [] } : { to: ["ann@x.com", "eve@x.com"], subject: "Re: Invoice" }));
    await t.tools.local_mail_send!({ reply_to, body: "Paid." }, t.ctx);
    expect(t.asks).toHaveLength(2);
    expect(t.asks[1]!.detail).toMatch(/^To: ann@x\.com, eve@x\.com\n/);
    const moving = setup("allow", {}, () => ({ unapproved: true, to: ["eve@x.com"], cc: [], bcc: [] }));
    await expect(moving.tools.local_mail_send!({ reply_to, body: "Paid." }, moving.ctx)).rejects.toThrow(/nothing was sent/);
    expect(moving.asks).toHaveLength(2);
  });

  it("the compose script sends nothing until every recipient is one the owner approved", () => {
    /** Runs the script here, on a stand-in for Mail that adds `extra` to the reply by itself. */
    const compose = (approved: string[], extra: string[]) => {
      let sent = 0;
      const people = (list: string[]) => {
        const f = () => list.map((address) => ({ address: () => address }));
        return Object.defineProperties(f, { push: { value: (r: { address: string }) => list.push(r.address) }, address: { value: () => list }, length: { get: () => list.length } });
      };
      const msg = { toRecipients: people(["ann@x.com", ...extra]), ccRecipients: people([]), bccRecipients: people([]), subject: () => "Re: Invoice", send: () => ++sent > 0 };
      const original = { subject: () => "Invoice", reply: () => msg };
      const Mail = { accounts: { byName: () => ({ mailboxes: { byName: () => ({ messages: { byId: () => original } }) } }) }, delete: () => undefined };
      const run = new Function("Application", `${MAIL_COMPOSE}; return run;`)(() => Mail) as (argv: string[]) => string;
      const out = JSON.parse(run([JSON.stringify({ send: true, to: [], cc: [], bcc: [], body: "Paid.", approved, reply: { a: "iCloud", m: "INBOX", i: 7 } })]));
      return { out, sent };
    };
    expect(compose(["Ann@x.com"], [])).toMatchObject({ out: { to: ["ann@x.com"] }, sent: 1 });
    expect(compose(["ann@x.com"], ["eve@x.com"])).toMatchObject({ out: { unapproved: true, to: ["ann@x.com", "eve@x.com"] }, sent: 0 });
  });

  it("refuses bad addresses and a new email with no recipient", async () => {
    const { tools, ctx, asks } = setup();
    await expect(tools.local_mail_send!({ to: ["not an email"], subject: "x", body: "y" }, ctx)).rejects.toThrow(/isn't an email address/);
    await expect(tools.local_mail_send!({ subject: "x", body: "y" }, ctx)).rejects.toThrow(/to is required/);
    expect(asks).toHaveLength(0);
  });
});

describe("notes", () => {
  it("creates a note after asking, as escaped HTML", async () => {
    const { tools, ctx, asks, jxaCalls } = setup();
    await tools.local_notes_create!({ title: "Groceries", body: "eggs\nmilk" }, ctx);
    expect(asks[0]).toMatchObject({ action: "Create a note", summary: "“Groceries”", detail: "eggs\nmilk", always: { scope: "notes" } });
    expect(jxaCalls[0]!.args.html).toBe(noteHtml("Groceries", "eggs\nmilk"));
  });
});
