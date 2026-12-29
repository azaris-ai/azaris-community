// Mail and Notes have no framework API, only scripting: these are the fixed
// JavaScript-for-Automation scripts the local_mail_* / local_notes_* tools run
// through /usr/bin/osascript. Each takes one JSON argument (argv[0]) and
// returns one JSON object; nothing the agent sends is ever spliced into script
// text. The JSON goes over stdin, not the command line: any process on the
// Mac can list another's arguments. Raw AppleScript is never exposed.
import { execFile } from "node:child_process";
import { ToolError } from "../access/protocol";
import { parseHelperOutput } from "./helper";

export type JxaRunner = (script: string, args: Record<string, unknown>, opts: { signal?: AbortSignal; timeoutMs?: number; app: "Mail" | "Notes" }) => Promise<Record<string, unknown>>;

const AUTOMATION_PANE = "System Settings → Privacy & Security → Automation → Azaris";

/** osascript's stderr → the agent's error. */
export function jxaError(stderr: string, app: string): ToolError {
  const m = /NOT_FOUND: ([^\n(]*)/.exec(stderr);
  if (m) return new ToolError("not_found", m[1]!.trim());
  const bad = /INVALID: ([^\n(]*)/.exec(stderr);
  if (bad) return new ToolError("invalid", bad[1]!.trim());
  if (/-1743\b|Not authori[sz]ed to send Apple events/i.test(stderr)) {
    return new ToolError("denied", `Azaris isn't allowed to use ${app}. Ask the owner to allow it in Azaris: Settings → Your computer → Mac apps (or ${AUTOMATION_PANE} → ${app}).`);
  }
  if (/-1712\b|timed out/i.test(stderr)) return new ToolError("timeout", `${app} didn't answer in time.`);
  if (/-600\b|isn['’]t running/i.test(stderr)) return new ToolError("unsupported", `${app} couldn't be started on this Mac.`);
  if (/-1728\b|Can['’]t get object/i.test(stderr)) return new ToolError("not_found", `${app} couldn't find that item; it may have been moved or deleted.`);
  const line = stderr.trim().split("\n").pop() ?? "";
  return new ToolError("internal", `${app} failed: ${line.replace(/^.*execution error: /, "").slice(0, 300)}`);
}

/** Calls the script's run() with what stdin holds as its one argument. */
const STDIN_ARGS = `
ObjC.import("Foundation");
var azScript = run;
run = function () {
  var d = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  return azScript([ObjC.unwrap($.NSString.alloc.initWithDataEncoding(d, $.NSUTF8StringEncoding))]);
};`;

export const runJxa: JxaRunner = (script, args, opts) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script, "-e", STDIN_ARGS],
      { timeout: opts.timeoutMs ?? 50_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8", ...(opts.signal ? { signal: opts.signal } : {}) },
      (err, stdout, stderr) => {
        if (err) {
          if (opts.signal?.aborted) return reject(new ToolError("timeout", "Cancelled."));
          if ((err as NodeJS.ErrnoException & { killed?: boolean }).killed) return reject(new ToolError("timeout", `${opts.app} didn't answer in time.`));
          return reject(jxaError(stderr || err.message, opts.app));
        }
        try {
          resolve(parseHelperOutput(stdout));
        } catch (e) {
          reject(e);
        }
      },
    );
    child.stdin?.on("error", () => undefined); // it died first: the callback says why
    child.stdin?.end(JSON.stringify(args));
  });

// Shared by the Mail scripts: a message from search's handle (account,
// mailbox, id), falling back to its Message-ID in the inbox.
const MAIL_FIND = `
function findMessage(Mail, h) {
  try {
    if (h.a && h.m) {
      var m = Mail.accounts.byName(h.a).mailboxes.byName(h.m).messages.byId(h.i);
      m.subject();
      return m;
    }
  } catch (e) {}
  if (h.mid) {
    var r = Mail.inbox.messages.whose({ messageId: h.mid });
    if (r.length > 0) return r[0];
  }
  throw new Error("NOT_FOUND: That email is gone or was moved. Search again.");
}
function addrs(list) {
  try { return list.address(); } catch (e) { return []; }
}
`;

export const MAIL_SEARCH = `
function run(argv) {
  var a = JSON.parse(argv[0]);
  var Mail = Application("Mail");
  var boxes = [];
  if (a.mailbox && a.mailbox.toLowerCase() !== "inbox") {
    var want = a.mailbox.toLowerCase();
    Mail.accounts().forEach(function (acc) {
      acc.mailboxes().forEach(function (mb) { if (mb.name().toLowerCase() === want) boxes.push(mb); });
    });
    if (!boxes.length) throw new Error("NOT_FOUND: There's no mailbox called " + a.mailbox + ".");
  } else {
    boxes = [Mail.inbox];
  }
  var clauses = [{ dateReceived: { ">": new Date(a.since) } }];
  if (a.query) clauses.push({ _or: [{ subject: { _contains: a.query } }, { sender: { _contains: a.query } }] });
  if (a.unreadOnly) clauses.push({ readStatus: false });
  var hits = [];
  boxes.forEach(function (box) {
    var msgs = box.messages.whose({ _and: clauses });
    var ids = msgs.id(), subjects = msgs.subject(), senders = msgs.sender(), dates = msgs.dateReceived(), reads = msgs.readStatus(), mids = msgs.messageId();
    for (var i = 0; i < ids.length; i++) {
      hits.push({ ref: msgs[i], id: ids[i], subject: subjects[i], from: senders[i], date: dates[i].getTime(), read: reads[i], mid: mids[i] });
    }
  });
  hits.sort(function (x, y) { return y.date - x.date; });
  var rows = hits.slice(0, a.limit).map(function (h) {
    var box = "", acct = "";
    try { var mb = h.ref.mailbox(); box = mb.name(); acct = mb.account().name(); } catch (e) {}
    return { id: h.id, mid: h.mid, subject: h.subject, from: h.from, date: h.date, read: h.read, mailbox: box, account: acct };
  });
  return JSON.stringify({ ok: true, messages: rows, total: hits.length });
}`;

export const MAIL_READ = `${MAIL_FIND}
function myAddresses(Mail) {
  try { return [].concat.apply([], Mail.accounts.emailAddresses()); } catch (e) { return []; }
}
function run(argv) {
  var a = JSON.parse(argv[0]);
  var Mail = Application("Mail");
  var m = findMessage(Mail, a.handle);
  var content = "";
  try { content = m.content() || ""; } catch (e) {}
  var files = [];
  try { files = m.mailAttachments.name(); } catch (e) {}
  return JSON.stringify({
    ok: true,
    from: m.sender(),
    to: addrs(m.toRecipients),
    cc: addrs(m.ccRecipients),
    replyTo: m.replyTo(),
    mine: a.mine ? myAddresses(Mail) : [],
    subject: m.subject(),
    date: m.dateReceived().getTime(),
    read: m.readStatus(),
    content: content.slice(0, a.maxChars),
    truncated: content.length > a.maxChars,
    attachments: files,
  });
}`;

// Drafts open in a visible compose window for the owner; sends go straight out.
// Mail picks a reply's recipients itself, so what it composed is checked
// against the addresses the owner approved: any other, and it stops there and
// says who they are.
export const MAIL_COMPOSE = `${MAIL_FIND}
function run(argv) {
  var a = JSON.parse(argv[0]);
  var Mail = Application("Mail");
  var msg;
  if (a.reply) {
    var orig = findMessage(Mail, a.reply);
    msg = orig.reply({ openingWindow: false, replyToAll: !!a.replyAll });
    msg.content = a.body;
  } else {
    msg = Mail.OutgoingMessage({ subject: a.subject, content: a.body, visible: false });
    Mail.outgoingMessages.push(msg);
  }
  if (a.subject && a.reply) msg.subject = a.subject;
  (a.to || []).forEach(function (x) { msg.toRecipients.push(Mail.ToRecipient({ address: x })); });
  (a.cc || []).forEach(function (x) { msg.ccRecipients.push(Mail.CcRecipient({ address: x })); });
  (a.bcc || []).forEach(function (x) { msg.bccRecipients.push(Mail.BccRecipient({ address: x })); });
  var to = addrs(msg.toRecipients);
  if (!to.length) throw new Error("INVALID: The email has no recipient.");
  var cc = addrs(msg.ccRecipients), bcc = addrs(msg.bccRecipients);
  if ((msg.ccRecipients.length && !cc.length) || (msg.bccRecipients.length && !bcc.length)) throw new Error("INVALID: Mail didn't say who this email goes to.");
  var approved = a.approved.map(function (x) { return x.toLowerCase(); });
  var others = to.concat(cc, bcc).filter(function (x) { return approved.indexOf(String(x).toLowerCase()) < 0; });
  if (others.length) {
    try { Mail.delete(msg); } catch (e) {}
    return JSON.stringify({ ok: true, unapproved: true, to: to, cc: cc, bcc: bcc });
  }
  if (a.send) {
    if (!msg.send()) throw new Error("Mail didn't send the message.");
  } else {
    msg.visible = true;
    Mail.activate();
  }
  return JSON.stringify({ ok: true, to: to, subject: msg.subject() });
}`;

export const NOTES_SEARCH = `
function run(argv) {
  var a = JSON.parse(argv[0]);
  var Notes = Application("Notes");
  var notes = Notes.notes;
  var names = notes.name(), ids = notes.id(), dates = notes.modificationDate();
  var q = (a.query || "").toLowerCase();
  var texts = null;
  var hits = [];
  for (var i = 0; i < ids.length; i++) {
    var snippet = "";
    var hit = !q || names[i].toLowerCase().indexOf(q) >= 0;
    if (!hit) {
      texts = texts || notes.plaintext();
      var t = texts[i] || "";
      var k = t.toLowerCase().indexOf(q);
      if (k >= 0) { hit = true; snippet = t.slice(Math.max(0, k - 80), k + 160).replace(/\\s+/g, " "); }
    }
    if (hit) hits.push({ id: ids[i], name: names[i], modified: dates[i].getTime(), snippet: snippet });
  }
  hits.sort(function (x, y) { return y.modified - x.modified; });
  return JSON.stringify({ ok: true, notes: hits.slice(0, a.limit), total: hits.length });
}`;

export const NOTES_READ = `
function run(argv) {
  var a = JSON.parse(argv[0]);
  var Notes = Application("Notes");
  var n;
  try { n = Notes.notes.byId(a.id); n.name(); } catch (e) { throw new Error("NOT_FOUND: There's no note with that id. Search again."); }
  var text = n.plaintext() || "";
  var folder = "";
  try { folder = n.container().name(); } catch (e) {}
  return JSON.stringify({ ok: true, name: n.name(), folder: folder, modified: n.modificationDate().getTime(), text: text.slice(0, a.maxChars), truncated: text.length > a.maxChars });
}`;

export const NOTES_CREATE = `
function run(argv) {
  var a = JSON.parse(argv[0]);
  var Notes = Application("Notes");
  var folder;
  if (a.folder) {
    var found = Notes.folders.whose({ name: a.folder });
    if (!found.length) throw new Error("NOT_FOUND: There's no Notes folder called " + a.folder + ". Folders: " + Notes.folders.name().join(", ") + ".");
    folder = found[0];
  } else {
    folder = Notes.defaultAccount().defaultFolder();
  }
  var note = Notes.Note({ body: a.html });
  folder.notes.push(note);
  return JSON.stringify({ ok: true, id: note.id(), folder: folder.name() });
}`;
