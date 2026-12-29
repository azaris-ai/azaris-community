// local_mail_* / local_calendar_* / local_contacts_search / local_notes_* /
// local_reminders_*. Calendar, Reminders and
// Contacts go through native/azaris-helper (EventKit, Contacts); Mail and
// Notes through the fixed JXA scripts in jxa.ts. Reads are free; every write
// asks, and sending an email never gets an "always".
import type { ContentBlock } from "../access/protocol";
import { ToolError } from "../access/protocol";
import type { ToolApprovalRequest, ToolContext, ToolExecutor } from "../access/toolContext";
import type { MacAppTool } from "../access/tools";
import type { HelperRunner } from "./helper";
import { MAIL_COMPOSE, MAIL_READ, MAIL_SEARCH, NOTES_CREATE, NOTES_READ, NOTES_SEARCH, type JxaRunner } from "./jxa";

export interface MacAppsDeps {
  helper: HelperRunner;
  jxa: JxaRunner;
  now?(): number;
  /** IANA zone for formatting (tests pin it). */
  timeZone?: string;
}

const DAY = 86_400_000;
const text = (t: string): ContentBlock[] => [{ type: "text", text: t }];

// ---------- args ----------

function str(args: Record<string, unknown>, k: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const v = args[k];
  if (v === undefined || v === null || v === "") {
    if (opts.required) throw new ToolError("invalid", `${k} is required.`);
    return undefined;
  }
  if (typeof v !== "string") throw new ToolError("invalid", `${k} must be a string.`);
  if (opts.max !== undefined && v.length > opts.max) throw new ToolError("invalid", `${k} is limited to ${opts.max} characters.`);
  return v;
}

function int(args: Record<string, unknown>, k: string, dflt: number, min: number, max: number): number {
  const v = args[k];
  if (v === undefined || v === null) return dflt;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ToolError("invalid", `${k} must be a number.`);
  return Math.min(max, Math.max(min, Math.round(v)));
}

export interface When {
  ms: number;
  /** False for a bare date ("2026-10-07"), which means local midnight. */
  hasTime: boolean;
}

/**
 * ISO 8601: a date ("2026-10-07", local midnight), a local date-time
 * ("2026-10-07T15:00") or one with an offset ("…T15:00:00-05:00", "…Z").
 */
export function parseWhen(v: unknown, k: string): When {
  if (typeof v !== "string" || v.trim() === "") throw new ToolError("invalid", `${k} is required: an ISO date or date-time, e.g. 2026-10-07 or 2026-10-07T15:00.`);
  const s = v.trim();
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (d) {
    const ms = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3])).getTime();
    if (Number.isFinite(ms)) return { ms, hasTime: false };
  }
  // A date-time without an offset is local time (ECMAScript says so too).
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(s)) {
    const ms = new Date(s).getTime();
    if (Number.isFinite(ms)) return { ms, hasTime: true };
  }
  throw new ToolError("invalid", `${k} “${s}” isn't an ISO date or date-time, e.g. 2026-10-07 or 2026-10-07T15:00.`);
}

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

function emails(args: Record<string, unknown>, k: string): string[] {
  const v = args[k];
  if (v === undefined || v === null) return [];
  const list = typeof v === "string" ? v.split(/[,;]\s*/).filter(Boolean) : v;
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) throw new ToolError("invalid", `${k} must be a list of email addresses.`);
  const out = (list as string[]).map((x) => x.trim());
  const bad = out.find((x) => !EMAIL.test(x));
  if (bad) throw new ToolError("invalid", `“${bad}” in ${k} isn't an email address.`);
  if (out.length > 50) throw new ToolError("invalid", `${k} is limited to 50 addresses.`);
  return out;
}

/** The addresses in a From or Reply-To: “Boss <boss@corp.com>”, or bare ones. */
export function addressesIn(header: string): string[] {
  const angled = [...header.matchAll(/<([^\s<>]+@[^\s<>]+)>/g)].map((m) => m[1]!);
  return angled.length ? angled : (header.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? []);
}

// ---------- mail handles ----------

/** What local_mail_search hands out as an email's id: where it lives, plus its Message-ID. */
export interface MailHandle {
  a: string;
  m: string;
  i: number;
  mid: string;
}

export function encodeHandle(h: MailHandle): string {
  return Buffer.from(JSON.stringify(h), "utf8").toString("base64url");
}

export function decodeHandle(v: unknown): MailHandle {
  if (typeof v !== "string" || v === "" || v.length > 4000) throw new ToolError("invalid", "id is required: an email id from local_mail_search.");
  try {
    const o = JSON.parse(Buffer.from(v, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof o.a === "string" && typeof o.m === "string" && typeof o.i === "number" && typeof o.mid === "string") return { a: o.a, m: o.m, i: o.i, mid: o.mid };
  } catch {
    // falls through
  }
  throw new ToolError("invalid", "That isn't an email id from local_mail_search.");
}

// ---------- formatting ----------

function settle(outcome: "allow" | "deny" | "timeout"): void {
  if (outcome === "deny") throw new ToolError("denied", "The owner declined on their Mac.");
  if (outcome === "timeout") throw new ToolError("timeout", "The owner didn't answer on their Mac within 2 minutes.");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A note's HTML body: the title as its first line (Notes names a note after it), then the text. */
export function noteHtml(title: string, body: string): string {
  const lines = body.split(/\r?\n/).map((l) => `<div>${l === "" ? "<br>" : escapeHtml(l)}</div>`);
  return [`<div><h1>${escapeHtml(title)}</h1></div>`, ...lines].join("");
}

export function macAppsExecutors(deps: MacAppsDeps): Record<MacAppTool, ToolExecutor> {
  const now = deps.now ?? Date.now;
  const tz = deps.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit" });
  const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });

  /** "Tue 2026-10-07" */
  function day(ms: number): string {
    const p = Object.fromEntries(dayFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return `${p.weekday} ${p.year}-${p.month}-${p.day}`;
  }
  const time = (ms: number) => timeFmt.format(new Date(ms));
  /** "Tue 2026-10-07 15:00" or "Tue 2026-10-07" */
  const when = (ms: number, withTime = true) => (withTime ? `${day(ms)} ${time(ms)}` : day(ms));

  function span(start: number, end: number, allDay: boolean): string {
    if (allDay) {
      const last = end - 1;
      return day(last) === day(start) ? `${day(start)} (all day)` : `${day(start)} – ${day(last)} (all day)`;
    }
    return day(end) === day(start) ? `${when(start)}–${time(end)}` : `${when(start)} – ${when(end)}`;
  }

  const zoneLine = () => `Times are in ${tz}.`;

  async function ask(ctx: ToolContext, req: ToolApprovalRequest): Promise<void> {
    settle(await ctx.approve(req));
  }

  /** The original of a reply, read so the approval can say who it goes to. */
  async function peek(handle: MailHandle, signal: AbortSignal) {
    return deps.jxa(MAIL_READ, { handle, maxChars: 4000, mine: true }, { signal, app: "Mail" });
  }

  async function compose(args: Record<string, unknown>, ctx: ToolContext, send: boolean): Promise<ContentBlock[]> {
    const reply = args.reply_to === undefined || args.reply_to === null || args.reply_to === "" ? undefined : decodeHandle(args.reply_to);
    const replyAll = args.reply_all === true;
    const to = emails(args, "to");
    const cc = emails(args, "cc");
    const bcc = emails(args, "bcc");
    const subject = str(args, "subject", { required: !reply, max: 500 });
    let body = str(args, "body", { required: true, max: 100_000 })!;
    let shownTo = to;
    let shownCc = cc;
    let shownBcc = bcc;
    let approved = [...to, ...cc, ...bcc];
    let warning = "";
    if (reply) {
      const orig = await peek(reply, ctx.signal);
      const from = String(orig.from ?? "");
      // Mail answers the Reply-To address, which the sender sets, not From.
      const replyTo = String(orig.replyTo ?? "").trim() || from;
      const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
      const lower = (l: string[]) => new Set(l.map((x) => x.toLowerCase()));
      const mine = list(orig.mine);
      const others = (l: string[]) => l.filter((x) => !lower(mine).has(x.toLowerCase()));
      const senders = lower(addressesIn(from));
      if (addressesIn(replyTo).some((x) => !senders.has(x.toLowerCase()))) warning = `This reply goes to ${replyTo}. The email came from ${from}.`;
      shownTo = [replyTo, ...(replyAll ? others(list(orig.to)) : []), ...to];
      shownCc = [...(replyAll ? others(list(orig.cc)) : []), ...cc];
      approved = [...addressesIn(replyTo), ...shownTo.slice(1), ...shownCc, ...bcc, ...mine];
      // Mail's reply() leaves the body empty when it opens no window: quote it here.
      const quoted = String(orig.content ?? "")
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join("\n");
      body = `${body}\n\nOn ${when(Number(orig.date))}, ${from} wrote:\n\n${quoted}`;
    } else if (to.length === 0) {
      throw new ToolError("invalid", "to is required: at least one email address.");
    }
    const subjectShown = subject ?? "(reply)";
    const attempt = async () => {
      const people = shownTo.length + shownCc.length + shownBcc.length;
      const summary = `To ${shownTo[0]}${people > 1 ? ` and ${people - 1} more` : ""}`;
      const detail = [
        ...(warning ? [warning, ""] : []),
        `To: ${shownTo.join(", ")}`,
        ...(shownCc.length ? [`Cc: ${shownCc.join(", ")}`] : []),
        ...(shownBcc.length ? [`Bcc: ${shownBcc.join(", ")}`] : []),
        `Subject: ${subjectShown}`,
        "",
        body,
      ].join("\n");
      if (send) {
        // Sends data off the Mac: always asks, shows everything.
        await ask(ctx, { action: "Send an email", summary: `${summary} — this sends it right away`, detail });
      } else {
        await ask(ctx, { action: "Write an email draft", summary: `${summary} — opens in Mail for you to send`, detail, always: { class: "app", scope: "mail-draft", label: "to open email drafts" } });
      }
      return deps.jxa(
        MAIL_COMPOSE,
        { send, to, cc, bcc, body, approved, ...(subject !== undefined ? { subject } : {}), ...(reply ? { reply, replyAll } : {}) },
        { signal: ctx.signal, app: "Mail", timeoutMs: 120_000 },
      );
    };
    let r = await attempt();
    if (r.unapproved === true) {
      // Mail addressed it to someone the owner wasn't shown: ask again with its list.
      [shownTo, shownCc, shownBcc] = [r.to, r.cc, r.bcc].map((v) => (Array.isArray(v) ? v.map(String) : [])) as [string[], string[], string[]];
      approved = [...shownTo, ...shownCc, ...shownBcc];
      r = await attempt();
      if (r.unapproved === true) throw new ToolError("internal", "Mail kept changing who this email goes to, so nothing was sent.");
    }
    const sentTo = Array.isArray(r.to) ? (r.to as string[]).join(", ") : shownTo.join(", ");
    return text(send ? `Sent “${String(r.subject ?? subjectShown)}” to ${sentTo}.` : `The draft to ${sentTo} is open in Mail for the owner to review and send.`);
  }

  return {
    local_mail_search: async (args, ctx) => {
      const query = str(args, "query", { max: 200 });
      const mailbox = str(args, "mailbox", { max: 200 });
      const days = int(args, "days", query ? 30 : 7, 1, 365);
      const limit = int(args, "limit", 20, 1, 50);
      const r = await deps.jxa(MAIL_SEARCH, { query: query ?? "", mailbox: mailbox ?? "", since: now() - days * DAY, unreadOnly: args.unread_only === true, limit }, { signal: ctx.signal, app: "Mail" });
      const rows = (Array.isArray(r.messages) ? r.messages : []) as Record<string, unknown>[];
      if (rows.length === 0) return text(`No emails${query ? ` matching “${query}”` : ""} in the last ${days} days${mailbox ? ` in ${mailbox}` : " in the inbox"}.`);
      const lines = [zoneLine(), "id\tdate\tfrom\tsubject"];
      for (const m of rows) {
        const id = encodeHandle({ a: String(m.account ?? ""), m: String(m.mailbox ?? ""), i: Number(m.id), mid: String(m.mid ?? "") });
        lines.push(`${id}\t${when(Number(m.date))}\t${String(m.from ?? "")}\t${m.read === false ? "[unread] " : ""}${String(m.subject ?? "")}`);
      }
      const total = Number(r.total ?? rows.length);
      if (total > rows.length) lines.push(`(${rows.length} of ${total}; narrow the query or days for the rest.)`);
      return text(lines.join("\n"));
    },

    local_mail_read: async (args, ctx) => {
      const handle = decodeHandle(args.id);
      const maxChars = int(args, "max_chars", 20_000, 500, 100_000);
      const m = await deps.jxa(MAIL_READ, { handle, maxChars }, { signal: ctx.signal, app: "Mail" });
      const list = (v: unknown) => (Array.isArray(v) ? (v as string[]).join(", ") : "");
      const lines = [
        `From: ${String(m.from ?? "")}`,
        `To: ${list(m.to)}`,
        ...(list(m.cc) ? [`Cc: ${list(m.cc)}`] : []),
        `Date: ${when(Number(m.date))} (${tz})`,
        `Subject: ${String(m.subject ?? "")}`,
        ...(list(m.attachments) ? [`Attachments: ${list(m.attachments)}`] : []),
        "",
        String(m.content ?? ""),
        ...(m.truncated === true ? [`\n(Cut at ${maxChars} characters; pass a larger max_chars for more.)`] : []),
      ];
      return text(lines.join("\n"));
    },

    local_mail_draft: (args, ctx) => compose(args, ctx, false),
    local_mail_send: (args, ctx) => compose(args, ctx, true),

    local_calendar_list: async (args, ctx) => {
      const from = args.from === undefined ? { ms: new Date(new Date(now()).setHours(0, 0, 0, 0)).getTime(), hasTime: false } : parseWhen(args.from, "from");
      // Default: a week, ending exactly 7 days later.
      const to = args.to === undefined ? { ms: from.ms + 7 * DAY, hasTime: true } : parseWhen(args.to, "to");
      // A bare end date includes that whole day.
      const end = to.hasTime ? to.ms : to.ms + DAY;
      if (end <= from.ms) throw new ToolError("invalid", "to must be after from.");
      if (end - from.ms > 366 * DAY) throw new ToolError("invalid", "The range is limited to a year.");
      const limit = int(args, "limit", 100, 1, 300);
      const r = await deps.helper("calendar-list", { from: from.ms, to: end, calendar: str(args, "calendar", { max: 200 }) ?? "", query: str(args, "query", { max: 200 }) ?? "", limit }, { signal: ctx.signal, timeoutMs: 55_000 });
      const events = (Array.isArray(r.events) ? r.events : []) as Record<string, unknown>[];
      const lines = [`${zoneLine()} ${when(from.ms, from.hasTime)} to ${when(end, to.hasTime)}.`];
      if (events.length === 0) lines.push("No events.");
      for (const e of events) {
        const where = e.location ? `  @ ${String(e.location)}` : "";
        lines.push(`${span(Number(e.start), Number(e.end), e.allDay === true)}  ${String(e.title ?? "")}  [${String(e.calendar ?? "")}]${where}`);
        if (Array.isArray(e.attendees) && e.attendees.length) lines.push(`  with: ${(e.attendees as string[]).join(", ")}`);
        if (e.url) lines.push(`  link: ${String(e.url)}`);
        if (e.notes) lines.push(`  notes: ${String(e.notes).replace(/\s+/g, " ")}`);
      }
      const total = Number(r.total ?? events.length);
      if (total > events.length) lines.push(`(${events.length} of ${total} events; narrow the range or pass a query for the rest.)`);
      if (Array.isArray(r.calendars)) lines.push(`Calendars: ${(r.calendars as string[]).join(", ")}`);
      return text(lines.join("\n"));
    },

    local_calendar_create: async (args, ctx) => {
      const title = str(args, "title", { required: true, max: 500 })!;
      const start = parseWhen(args.start, "start");
      const allDay = args.all_day === true || !start.hasTime;
      let endMs: number;
      if (args.end === undefined || args.end === null) {
        endMs = allDay ? start.ms + DAY : start.ms + 3_600_000;
      } else {
        const e = parseWhen(args.end, "end");
        endMs = allDay && !e.hasTime ? e.ms + DAY : e.ms;
      }
      if (endMs <= start.ms) throw new ToolError("invalid", "end must be after start.");
      const calendar = str(args, "calendar", { max: 200 });
      const location = str(args, "location", { max: 1000 });
      const notes = str(args, "notes", { max: 20_000 });
      const shown = span(start.ms, endMs, allDay);
      await ask(ctx, {
        action: "Add a calendar event",
        summary: `“${title}”, ${shown}${calendar ? ` in ${calendar}` : ""}`,
        ...(location || notes ? { detail: [location ? `Where: ${location}` : "", notes ?? ""].filter(Boolean).join("\n\n") } : {}),
        always: { class: "app", scope: "calendar", label: "to add calendar events" },
      });
      const r = await deps.helper(
        "calendar-create",
        { title, start: start.ms, end: endMs, allDay, ...(calendar ? { calendar } : {}), ...(location ? { location } : {}), ...(notes ? { notes } : {}) },
        { signal: ctx.signal },
      );
      return text(`Added “${title}” to ${String(r.calendar ?? "the calendar")}: ${shown} (${tz}).`);
    },

    local_reminders_list: async (args, ctx) => {
      const limit = int(args, "limit", 50, 1, 300);
      const r = await deps.helper("reminders-list", { list: str(args, "list", { max: 200 }) ?? "", includeCompleted: args.include_completed === true, limit }, { signal: ctx.signal, timeoutMs: 55_000 });
      const items = (Array.isArray(r.reminders) ? r.reminders : []) as Record<string, unknown>[];
      const lines = [zoneLine()];
      if (items.length === 0) lines.push("No reminders.");
      for (const x of items) {
        const due = x.due !== undefined ? ` (due ${when(Number(x.due), x.dueHasTime === true)})` : "";
        lines.push(`- [${x.completed === true ? "x" : " "}] ${String(x.title ?? "")}${due}  [${String(x.list ?? "")}]${x.notes ? `  — ${String(x.notes).replace(/\s+/g, " ")}` : ""}`);
      }
      const total = Number(r.total ?? items.length);
      if (total > items.length) lines.push(`(${items.length} of ${total})`);
      if (Array.isArray(r.lists)) lines.push(`Lists: ${(r.lists as string[]).join(", ")}`);
      return text(lines.join("\n"));
    },

    local_reminders_create: async (args, ctx) => {
      const title = str(args, "title", { required: true, max: 500 })!;
      const due = args.due === undefined || args.due === null ? undefined : parseWhen(args.due, "due");
      const list = str(args, "list", { max: 200 });
      const notes = str(args, "notes", { max: 10_000 });
      const dueText = due ? `, due ${when(due.ms, due.hasTime)}` : "";
      await ask(ctx, {
        action: "Add a reminder",
        summary: `“${title}”${dueText}${list ? ` in ${list}` : ""}`,
        ...(notes ? { detail: notes } : {}),
        always: { class: "app", scope: "reminders", label: "to add reminders" },
      });
      const r = await deps.helper(
        "reminders-create",
        { title, ...(due ? { due: due.ms, dueHasTime: due.hasTime } : {}), ...(list ? { list } : {}), ...(notes ? { notes } : {}) },
        { signal: ctx.signal },
      );
      return text(`Added the reminder “${title}”${dueText} to ${String(r.list ?? "Reminders")}.`);
    },

    local_contacts_search: async (args, ctx) => {
      const query = str(args, "query", { required: true, max: 200 })!;
      const limit = int(args, "limit", 10, 1, 50);
      const r = await deps.helper("contacts-search", { query, limit }, { signal: ctx.signal, timeoutMs: 55_000 });
      const people = (Array.isArray(r.contacts) ? r.contacts : []) as Record<string, unknown>[];
      if (people.length === 0) return text(`No contacts match “${query}”.`);
      const pairs = (v: unknown) => (Array.isArray(v) ? (v as { label?: string; value?: string }[]).map((x) => (x.label ? `${x.value} (${x.label})` : String(x.value))) : []);
      const blocks = people.map((p) =>
        [
          String(p.name || "(no name)"),
          ...(p.organization || p.jobTitle ? [`  ${[p.jobTitle, p.organization].filter(Boolean).join(", ")}`] : []),
          ...pairs(p.emails).map((e) => `  email: ${e}`),
          ...pairs(p.phones).map((e) => `  phone: ${e}`),
          ...pairs(p.addresses).map((e) => `  address: ${e}`),
          ...(p.birthday ? [`  birthday: ${String(p.birthday)}`] : []),
        ].join("\n"),
      );
      return text(blocks.join("\n\n"));
    },

    local_notes_search: async (args, ctx) => {
      const query = str(args, "query", { max: 200 });
      const limit = int(args, "limit", 20, 1, 100);
      const r = await deps.jxa(NOTES_SEARCH, { query: query ?? "", limit }, { signal: ctx.signal, app: "Notes" });
      const notes = (Array.isArray(r.notes) ? r.notes : []) as Record<string, unknown>[];
      if (notes.length === 0) return text(query ? `No notes match “${query}”.` : "There are no notes.");
      const lines = ["id\tmodified\ttitle"];
      for (const n of notes) {
        lines.push(`${String(n.id)}\t${when(Number(n.modified))}\t${String(n.name ?? "")}`);
        if (n.snippet) lines.push(`  …${String(n.snippet)}…`);
      }
      const total = Number(r.total ?? notes.length);
      if (total > notes.length) lines.push(`(${notes.length} of ${total})`);
      return text(lines.join("\n"));
    },

    local_notes_read: async (args, ctx) => {
      const id = str(args, "id", { required: true, max: 500 })!;
      const maxChars = int(args, "max_chars", 50_000, 500, 200_000);
      const n = await deps.jxa(NOTES_READ, { id, maxChars }, { signal: ctx.signal, app: "Notes" });
      return text(
        [`${String(n.name ?? "")}`, `Folder: ${String(n.folder ?? "")} · modified ${when(Number(n.modified))}`, "", String(n.text ?? ""), ...(n.truncated === true ? [`\n(Cut at ${maxChars} characters.)`] : [])].join("\n"),
      );
    },

    local_notes_create: async (args, ctx) => {
      const title = str(args, "title", { required: true, max: 300 })!;
      const body = str(args, "body", { max: 100_000 }) ?? "";
      const folder = str(args, "folder", { max: 200 });
      await ask(ctx, {
        action: "Create a note",
        summary: `“${title}”${folder ? ` in ${folder}` : ""}`,
        ...(body ? { detail: body } : {}),
        always: { class: "app", scope: "notes", label: "to create notes" },
      });
      const r = await deps.jxa(NOTES_CREATE, { html: noteHtml(title, body), ...(folder ? { folder } : {}) }, { signal: ctx.signal, app: "Notes", timeoutMs: 60_000 });
      return text(`Created the note “${title}” in ${String(r.folder ?? "Notes")}.`);
    },
  };
}
