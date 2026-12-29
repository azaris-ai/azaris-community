import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApproveResult } from "../../src/access/approvals";
import { PermissionServer } from "../../src/code/permissionServer";
import { CodeRuns, describeRun, SAFE_GIT, type CodeRunsDeps } from "../../src/code/runs";
import { codeExecutors, NOT_SIGNED_IN } from "../../src/executors/code";
import { ToolError } from "../../src/access/protocol";
import type { ToolApprovalRequest, ToolContext } from "../../src/access/toolContext";

const FAKE = path.join(__dirname, "..", "fixtures", "fake-claude.mjs");

let dir: string;
let server: PermissionServer;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "azcode-")));
  server = new PermissionServer();
});
afterEach(async () => {
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
});

function runsWith(answer: ApproveResult["outcome"], asked: ToolApprovalRequest[] = [], env: NodeJS.ProcessEnv = {}, over: Partial<CodeRunsDeps> = {}) {
  return new CodeRuns({
    claude: async () => FAKE,
    env: async () => ({ ...process.env, ...env }),
    approve: async (_who, req) => {
      asked.push(req);
      return { outcome: answer, decision: answer === "allow" ? "allowed" : "declined" } as ApproveResult;
    },
    permissions: server,
    gitStatus: async () => null,
    // The fake is a Node script: run it with this Node.
    spawn: ((bin: string, args: string[], opts: object) => spawn(process.execPath, [bin, ...args], opts)) as unknown as typeof spawn,
    ...over,
  });
}

async function finished(runs: CodeRuns, id: string) {
  for (let i = 0; i < 100 && runs.get(id)?.endedAt === undefined; i++) await runs.wait(id, runs.get(id)!.count, 200);
  return runs.get(id)!;
}

describe("Claude Code runs", () => {
  it("runs the owner's claude in the folder, asks the owner for a command, and reports back", async () => {
    const asked: ToolApprovalRequest[] = [];
    const runs = runsWith("allow", asked);
    const run = await runs.start({ agentId: "a1", agentName: "Alfred", folder: dir, shown: "~/code/app", prompt: "say hi" });
    const done = await finished(runs, run.id);
    expect(done.state).toBe("done");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.summary).toBe("~/code/app — npm test");
    expect(done.text).toMatch(/npm test: allow/);
    expect(done.text).toMatch(/Tool: mcp__azaris__approve/);
    expect(done.sessionId).toBe("11111111-2222-4333-8444-555555555555");
    expect(done.changed).toEqual(["hello.txt"]);
    expect(done.progress.map((p) => p.text)).toEqual(
      expect.arrayContaining(["Claude Code started", "Wrote hello.txt", "The owner allowed it", "$ npm test", "Claude Code finished"]),
    );
    const out = describeRun(done, 0, Date.now());
    expect(out).toMatch(/finished in/);
    expect(out).toMatch(/Files changed \(1\): hello.txt/);
    expect(out).toMatch(/session_id: 11111111/);
  });

  it("tells Claude Code no when the owner declines, and counts it", async () => {
    const runs = runsWith("deny");
    const run = await runs.start({ agentId: "a1", agentName: "Alfred", folder: dir, shown: "~/w", prompt: "x" });
    const done = await finished(runs, run.id);
    expect(done.text).toMatch(/npm test: deny \(The owner said no/);
    expect(done.denials).toBe(1);
    expect(describeRun(done, 0, Date.now())).toMatch(/declined 1 request/);
  });

  it("passes the session to resume", async () => {
    const runs = runsWith("allow");
    const run = await runs.start({ agentId: "a1", agentName: "A", folder: dir, shown: "~/w", prompt: "more", resume: "abcdef12-3456" });
    expect((await finished(runs, run.id)).text).toMatch(/Resume: abcdef12-3456/);
  });

  it("reports a run that couldn't finish with what claude said", async () => {
    const runs = runsWith("allow", [], { FAKE_CLAUDE: "fail" });
    const run = await runs.start({ agentId: "a1", agentName: "A", folder: dir, shown: "~/w", prompt: "x" });
    const done = await finished(runs, run.id);
    expect(done.state).toBe("failed");
    expect(done.error).toMatch(/not logged in/);
  });

  it("gives Claude Code our token in a private file, not on the command line, and removes it", async () => {
    let configFile = "";
    const runs = runsWith("allow", [], {}, {
      spawn: ((bin: string, args: string[], opts: object) => {
        configFile = args[args.indexOf("--mcp-config") + 1]!;
        return spawn(process.execPath, [bin, ...args], opts);
      }) as unknown as typeof spawn,
    });
    const run = await runs.start({ agentId: "a1", agentName: "A", folder: dir, shown: "~/w", prompt: "x" });
    expect((await finished(runs, run.id)).text).toMatch(/Config: 600, token on the command line: false/);
    expect(existsSync(path.dirname(configFile))).toBe(false);
  });

  it("stopped before Claude Code launched, it never launches", async () => {
    let spawned = 0;
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const runs = runsWith("allow", [], {}, {
      env: async () => (await gate, process.env),
      spawn: (() => {
        spawned++;
        throw new Error("must not start");
      }) as unknown as typeof spawn,
    });
    const starting = runs.start({ agentId: "a1", agentName: "A", folder: dir, shown: "~/w", prompt: "x" });
    for (let i = 0; i < 100 && runs.running().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    runs.stopAll();
    go();
    expect(await starting).toMatchObject({ state: "stopped", endedAt: expect.any(Number) });
    expect(spawned).toBe(0);
    expect(runs.running()).toHaveLength(0);
  });

  it("an Allow that lands as the run is stopped doesn't count", async () => {
    const decided: string[] = [];
    const permissions = {
      start: async () => undefined,
      register: (ask: (tool: string, input: Record<string, unknown>) => Promise<{ behavior: string }>) => {
        void ask("Bash", { command: "npm test" }).then((d) => decided.push(d.behavior));
        return { mcpConfig: "{}", release: () => undefined };
      },
    } as unknown as PermissionServer;
    const runs: CodeRuns = runsWith("allow", [], {}, {
      permissions,
      approve: async () => {
        await new Promise((r) => setTimeout(r, 50));
        runs.stopAll();
        return { outcome: "allow", decision: "asked" } satisfies ApproveResult;
      },
      spawn: (() => spawn("/bin/sleep", ["30"])) as unknown as typeof spawn,
    });
    const run = await runs.start({ agentId: "a1", agentName: "A", folder: dir, shown: "~/w", prompt: "x" });
    expect((await finished(runs, run.id)).state).toBe("stopped");
    expect(decided).toEqual(["deny"]);
  });

  it("remembers which agent started a session, across restarts", async () => {
    const sessionsFile = path.join(dir, "sessions.json");
    const first = runsWith("allow", [], {}, { sessionsFile });
    const run = await first.start({ agentId: "a1", agentName: "A", folder: dir, shown: "~/w", prompt: "x" });
    const session = (await finished(first, run.id)).sessionId!;
    const later = runsWith("allow", [], {}, { sessionsFile });
    expect(later.startedBy(session, "a1")).toBe(true);
    expect(later.startedBy(session, "a2")).toBe(false);
    expect(later.startedBy("99999999-0000", "a1")).toBe(false);
  });
});

describe("local_code_* executors", () => {
  function ctx(answer: "allow" | "deny" = "allow", asked: ToolApprovalRequest[] = []): ToolContext {
    return {
      agentId: "a1",
      agentName: "Alfred",
      signal: new AbortController().signal,
      approve: async (req) => {
        asked.push(req);
        return answer;
      },
    };
  }

  it("the owner pauses before there's a run to stop: Claude Code never starts", async () => {
    const ctl = new AbortController();
    const runs = runsWith("allow", [], {}, {
      claude: async () => (ctl.abort(), FAKE),
      spawn: (() => {
        throw new Error("must not start");
      }) as unknown as typeof spawn,
    });
    const tools = codeExecutors({ runs, resolveFolder: async () => ({ real: dir, shown: "~/w" }), readiness: async () => null });
    await expect(tools.local_code_start({ folder: "~/w", prompt: "x" }, { ...ctx(), signal: ctl.signal })).rejects.toThrow(/Cancelled/);
    expect(runs.list()).toHaveLength(0);
  });

  it("asks before starting, offering always for that folder, then follows the run to the end", async () => {
    const runs = runsWith("allow");
    const tools = codeExecutors({ runs, resolveFolder: async () => ({ real: dir, shown: "~/code/app" }), readiness: async () => null });
    const asked: ToolApprovalRequest[] = [];
    const started = await tools.local_code_start({ folder: "~/code/app", prompt: "say hi" }, ctx("allow", asked));
    expect(asked[0]).toMatchObject({ action: "Start Claude Code", summary: "~/code/app", detail: "say hi", always: { class: "code", scope: dir } });
    const id = /run (cc_[0-9a-f]{10})/.exec((started[0] as { text: string }).text)![1]!;
    let text = "";
    for (let since = 0, i = 0; i < 30 && !/finished in/.test(text); i++) {
      text = ((await tools.local_code_status({ run_id: id, since, wait_seconds: 5 }, ctx()))[0] as { text: string }).text;
      since = Number(/next: (\d+)/.exec(text)![1]);
    }
    expect(text).toMatch(/Claude Code's summary:/);
    expect(((await tools.local_code_runs({}, ctx()))[0] as { text: string }).text).toMatch(new RegExp(`${id}\\tdone\\t~/code/app`));
  });

  it("starts at the repository's top folder when that's shared, else where it was asked", async () => {
    const runs = runsWith("allow");
    const sub = path.join(dir, "packages", "app");
    mkdirSync(sub, { recursive: true });
    const shown = (p: string) => (p === dir ? "~/repo" : "~/repo/packages/app");
    const resolveFolder = async (p: unknown) => ({ real: p === "~/repo/packages/app" ? sub : String(p), shown: shown(p === "~/repo/packages/app" ? sub : String(p)) });
    const tools = codeExecutors({ runs, resolveFolder, readiness: async () => null, repoRoot: async () => dir });
    const started = ((await tools.local_code_start({ folder: "~/repo/packages/app", prompt: "x" }, ctx()))[0] as { text: string }).text;
    expect(started).toMatch(/^Started Claude Code in ~\/repo \(the repository's top folder/);
    expect(runs.list()[0]!.folder).toBe(dir);
    await finished(runs, runs.list()[0]!.id);

    const notShared = codeExecutors({
      runs,
      resolveFolder: async (p: unknown) => {
        if (p === dir) throw new ToolError("denied", "not shared");
        return { real: sub, shown: "~/repo/packages/app" };
      },
      readiness: async () => null,
      repoRoot: async () => dir,
    });
    expect(((await notShared.local_code_start({ folder: "~/repo/packages/app", prompt: "x" }, ctx()))[0] as { text: string }).text).toMatch(/^Started Claude Code in ~\/repo\/packages\/app: run/);
    await finished(runs, runs.list()[0]!.id);
  });

  it("another agent can't read, stop, list or continue this one's runs", async () => {
    const runs = runsWith("allow");
    const deps = { runs, resolveFolder: async () => ({ real: dir, shown: "~/w" }), readiness: async () => null };
    const tools = codeExecutors(deps);
    const run = await runs.start({ agentId: "a1", agentName: "A", folder: dir, shown: "~/w", prompt: "secret plan" });
    const other = { ...ctx(), agentId: "a2" };
    await expect(tools.local_code_status({ run_id: run.id, wait_seconds: 0 }, other)).rejects.toMatchObject({ code: "not_found" });
    await expect(tools.local_code_stop({ run_id: run.id }, other)).rejects.toMatchObject({ code: "not_found" });
    expect(((await tools.local_code_runs({}, other))[0] as { text: string }).text).toMatch(/^No Claude Code runs/);
    const session = (await finished(runs, run.id)).sessionId!;
    const asked: ToolApprovalRequest[] = [];
    await expect(tools.local_code_start({ folder: "~/w", prompt: "x", resume_session_id: session }, { ...ctx("allow", asked), agentId: "a2" })).rejects.toThrow(/isn't a session you started/);
    await expect(tools.local_code_start({ folder: "~/w", prompt: "x", resume_session_id: "99999999-0000" }, ctx("allow", asked))).rejects.toThrow(/isn't a session you started/);
    expect(asked).toHaveLength(0);
    await tools.local_code_start({ folder: "~/w", prompt: "x", resume_session_id: session }, ctx("allow", asked));
    expect(asked).toHaveLength(1);
    await finished(runs, runs.list().find((r) => r.id !== run.id)!.id);
  });

  it("our own git never runs what a repository's config names", () => {
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
    git("init", "-q");
    writeFileSync(path.join(dir, "mon.sh"), `#!/bin/sh\ntouch "${dir}/ran"\n`, { mode: 0o755 });
    git("config", "core.fsmonitor", path.join(dir, "mon.sh"));
    git("status", "--porcelain");
    expect(existsSync(path.join(dir, "ran"))).toBe(true);
    rmSync(path.join(dir, "ran"));
    git(...SAFE_GIT, "status", "--porcelain");
    expect(existsSync(path.join(dir, "ran"))).toBe(false);
  });

  it("refuses when the owner declines, when Claude Code isn't ready, or the folder is busy", async () => {
    const runs = runsWith("allow");
    const ready = { runs, resolveFolder: async () => ({ real: dir, shown: "~/w" }), readiness: async () => null };
    await expect(codeExecutors(ready).local_code_start({ folder: "~/w", prompt: "x" }, ctx("deny"))).rejects.toMatchObject({ code: "denied" });
    await expect(codeExecutors({ ...ready, readiness: async () => NOT_SIGNED_IN }).local_code_start({ folder: "~/w", prompt: "x" }, ctx())).rejects.toThrow(/isn't signed in/);
    await expect(codeExecutors(ready).local_code_start({ folder: "~/w", prompt: "" }, ctx())).rejects.toBeInstanceOf(ToolError);
    await expect(codeExecutors(ready).local_code_status({ run_id: "nope" }, ctx())).rejects.toMatchObject({ code: "invalid" });
    await expect(codeExecutors(ready).local_code_status({ run_id: "cc_0000000000" }, ctx())).rejects.toMatchObject({ code: "not_found" });
  });
});
