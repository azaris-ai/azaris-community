import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeResult, MAX_OUTPUT, runCommand, terminalExecutors } from "../src/executors/terminal";
import type { ToolApprovalRequest, ToolContext } from "../src/access/toolContext";

// local_terminal_run: one command in the owner's shell, asked first.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function scratch(): string {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), "azterm-")));
  dirs.push(d);
  return d;
}

function ctx(answer: "allow" | "deny"): ToolContext & { asked: ToolApprovalRequest[] } {
  const asked: ToolApprovalRequest[] = [];
  return { asked, approve: async (req: ToolApprovalRequest) => (asked.push(req), answer) } as unknown as ToolContext & { asked: ToolApprovalRequest[] };
}

const text = (blocks: { type: string; text?: string }[]) => blocks.map((b) => b.text ?? "").join("");

describe("the Terminal tool", () => {
  it("asks with the whole command and its folder, then runs it there", async () => {
    const home = scratch();
    const run = terminalExecutors({ home, shell: "/bin/sh" }).local_terminal_run;
    const c = ctx("allow");
    const out = text(await run({ command: "pwd; echo hi >&2; exit 3", cwd: "~" }, c));
    expect(c.asked[0]).toMatchObject({ action: "Run a command in Terminal", summary: "in ~", detail: "pwd; echo hi >&2; exit 3" });
    expect(c.asked[0]!.always).toMatchObject({ class: "terminal", scope: home });
    expect(out).toMatch(/^Exit code 3 after/);
    expect(out).toContain(`--- output ---\n${home}\n`);
    expect(out).toContain("--- errors ---\nhi");
  });

  it("runs nothing the owner declined", async () => {
    const home = scratch();
    const run = terminalExecutors({ home, shell: "/bin/sh" }).local_terminal_run;
    await expect(run({ command: `touch ${home}/made` }, ctx("deny"))).rejects.toThrow(/declined/);
    await expect(import("node:fs").then((fs) => fs.existsSync(`${home}/made`))).resolves.toBe(false);
  });

  it("refuses a missing folder or a bad time limit before asking", async () => {
    const home = scratch();
    const run = terminalExecutors({ home, shell: "/bin/sh" }).local_terminal_run;
    const c = ctx("allow");
    await expect(run({ command: "ls", cwd: "~/nope" }, c)).rejects.toThrow(/isn't a folder/);
    await expect(run({ command: "ls", timeout_seconds: 9999 }, c)).rejects.toThrow(/timeout_seconds/);
    await expect(run({ command: "  " }, c)).rejects.toThrow(/command is required/);
    expect(c.asked).toHaveLength(0);
  });

  it("stops a command at its time limit, with what it started", async () => {
    const home = scratch();
    const r = await runCommand("/bin/sh", "sleep 30 & sleep 30", home, 1);
    expect(r.timedOut).toBe(true);
    expect(r.ms).toBeLessThan(10_000);
    expect(describeResult(r, 1)).toMatch(/Stopped after 1 s/);
  });

  it("stops the command, and what it started, when the call is cancelled", async () => {
    const home = scratch();
    const run = terminalExecutors({ home, shell: "/bin/sh" }).local_terminal_run;
    const ctl = new AbortController();
    const c = { ...ctx("allow"), signal: ctl.signal };
    const began = Date.now();
    const done = run({ command: `(sleep 1.5; touch late) & touch started; sleep 30` }, c);
    for (let i = 0; i < 100 && !existsSync(path.join(home, "started")); i++) await new Promise((r) => setTimeout(r, 20));
    ctl.abort();
    expect(text(await done)).toMatch(/^Ended by SIG/);
    expect(Date.now() - began).toBeLessThan(10_000);
    await new Promise((r) => setTimeout(r, 2000));
    expect(existsSync(path.join(home, "late"))).toBe(false);
  }, 20_000);

  it("keeps the last 64 KB of a long output", async () => {
    const home = scratch();
    const r = await runCommand("/bin/sh", "i=0; while [ $i -lt 3000 ]; do echo line-$i-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; i=$((i+1)); done", home, 30);
    expect(r.stdoutCut).toBe(true);
    expect(Buffer.byteLength(r.stdout)).toBeLessThanOrEqual(MAX_OUTPUT);
    expect(r.stdout.trimEnd().endsWith("line-2999-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")).toBe(true);
  });
});
