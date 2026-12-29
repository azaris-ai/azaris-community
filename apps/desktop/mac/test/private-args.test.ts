// Message text, email bodies and what's typed never go on a command line,
// which any process on the Mac can list: they go over stdin.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHelperRunner } from "../src/executors/helper";
import { runJxa } from "../src/executors/jxa";
import { osascriptSender, READ_PAYLOAD, SEND_SCRIPT } from "../src/executors/messages";
import { HELPER } from "./repo";

const ran = vi.hoisted(() => ({ osascript: null as null | { args: string[]; stdin: string } }));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  // Messages is never told anything in a test: only what it would be told is read.
  const execFile = ((file: string, args: string[], opts: object, cb: (e: null, out: string, err: string) => void) => {
    if (file !== "/usr/bin/osascript" || !args[1]?.includes('tell application "Messages"')) return real.execFile(file, args, opts, cb as never);
    ran.osascript = { args, stdin: "" };
    setTimeout(() => cb(null, "AZ_RESULT\tok\t\n", ""), 0);
    return { stdin: { on: () => undefined, end: (s: string) => (ran.osascript!.stdin = s) } };
  }) as unknown as typeof real.execFile;
  return { ...real, execFile };
});

const mac = process.platform === "darwin";
const helperBin = HELPER;
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "azargs-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("private arguments", () => {
  it("the helper gets them on stdin", async () => {
    const stub = path.join(dir, "stub");
    writeFileSync(stub, `#!${process.execPath}\nlet s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.stringify({argv:process.argv.slice(2),got:JSON.parse(s)})));\n`);
    chmodSync(stub, 0o755);
    expect(await createHelperRunner(stub)("type", { text: "a secret “é”\n" })).toEqual({ argv: ["type", "-"], got: { text: "a secret “é”\n" } });
  });

  it.runIf(mac && existsSync(helperBin))("the real helper reads them there", async () => {
    const helper = createHelperRunner(helperBin);
    expect(await helper("resolve", { app: "com.apple.Notes" })).toMatchObject({ bundle: "com.apple.Notes" });
    await expect(helper("resolve", { app: "no such app at all" })).rejects.toMatchObject({ code: "not_found" });
  });

  it.runIf(mac)("the Mail and Notes scripts get them on stdin, unchanged", async () => {
    const script = `ObjC.import("Foundation");
function run(argv) {
  return JSON.stringify({ got: JSON.parse(argv[0]), line: ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).join(" ") });
}`;
    const args = { body: 'Dear “Ann”,\n\n\tit\'s $(whoami) \\n "x" 🎉', to: ["ann@x.com"] };
    const r = await runJxa(script, args, { app: "Mail" });
    expect(r.got).toEqual(args);
    expect(r.line).not.toMatch(/whoami|ann@x\.com/);
  });

  it("the Messages script gets who and what on stdin", async () => {
    const text = "running late\nsee you at 6";
    await expect(osascriptSender({ mode: "buddy", target: "+15551234567", text, service: "sms" }, new AbortController().signal)).resolves.toMatchObject({ outcome: "ok" });
    expect(ran.osascript).toEqual({ args: ["-e", SEND_SCRIPT, "buddy", "sms"], stdin: `+15551234567\n${text}` });
  });

  it.runIf(mac)("the Messages script reads them back as they were sent", () => {
    const echo = `${READ_PAYLOAD}on run\n  set {theTarget, theMessage} to readPayload()\n  return "<" & theTarget & "><" & theMessage & ">"\nend run`;
    const text = 'first “é” 🎉\n\nthird "quoted" \\ line';
    expect(execFileSync("/usr/bin/osascript", ["-e", echo], { input: `chat;+;1\n${text}`, encoding: "utf8" }).trimEnd()).toBe(`<chat;+;1><${text}>`);
  });
});
