// Claude Code runs on the owner's Mac. Each run is
// the owner's own `claude -p` in a project folder: the prompt goes in on
// stdin, stream-json comes out and becomes progress lines, and every
// permission prompt Claude Code raises comes to the owner through the same
// approvals as the agent's own requests (on the Mac, or in the chat when
// remote approvals are on). Runs live in this process: an app restart ends
// them, and Claude Code keeps each session to resume.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { ApproveResult, CallIdentity } from "../access/approvals";
import type { ToolApprovalRequest } from "../access/toolContext";
import { claudeArgs, parseStreamLine, permissionRequest, systemNote } from "./claude";
import type { PermissionDecision, PermissionServer } from "./permissionServer";

export type RunState = "running" | "waiting" | "done" | "failed" | "stopped";

export interface ProgressLine {
  n: number;
  at: number;
  text: string;
}

export interface Run {
  id: string;
  agentId: string;
  agentName: string;
  folder: string;
  shown: string;
  prompt: string;
  state: RunState;
  startedAt: number;
  endedAt?: number;
  sessionId?: string;
  /** What the owner is being asked right now, while state is "waiting". */
  pending?: string;
  progress: ProgressLine[];
  /** Total progress lines so far (the `next` cursor). */
  count: number;
  /** Claude Code's last words: its final summary once done. */
  text?: string;
  turns?: number;
  denials?: number;
  error?: string;
  /** Files it changed, relative to the folder. */
  changed?: string[];
}

export interface CodeRunsDeps {
  /** The owner's `claude`, or null. */
  claude(): Promise<string | null>;
  /** Environment for the child: the login shell's PATH. */
  env(): Promise<NodeJS.ProcessEnv>;
  approve(who: CallIdentity, req: ToolApprovalRequest, signal: AbortSignal): Promise<ApproveResult>;
  permissions: PermissionServer;
  /** `git status --porcelain` in a folder, or null when it isn't a repo. */
  gitStatus?(cwd: string): Promise<string[] | null>;
  /** Where to remember which agent started each session, across restarts. */
  sessionsFile?: string;
  spawn?: typeof spawn;
  now?(): number;
}

export const MAX_RUNNING = 2;
const MAX_KEPT = 20;
const KEEP_FINISHED_MS = 6 * 3_600_000;
const MAX_PROGRESS = 300;
const MAX_TEXT = 12_000;
/** How long Claude Code waits on an MCP tool call (our approve): a person may take minutes. */
const MCP_TOOL_TIMEOUT_MS = 15 * 60_000;
const MAX_SESSIONS = 500;

/** Before any git command of ours: a repository's own config can name programs to run. */
export const SAFE_GIT = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

function gitStatusDefault(cwd: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile("git", [...SAFE_GIT, "-C", cwd, "status", "--porcelain=v1", "-uall"], { timeout: 15_000, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout).split("\n").filter(Boolean));
    });
  });
}

export class CodeRuns {
  private readonly runs = new Map<string, Run>();
  private readonly procs = new Map<string, ChildProcess>();
  private readonly events = new EventEmitter();
  private readonly aborts = new Map<string, AbortController>();
  /** Claude Code session → the agent that started it. */
  private readonly sessions = new Map<string, string>();

  constructor(private readonly d: CodeRunsDeps) {
    this.events.setMaxListeners(100);
    try {
      if (d.sessionsFile) for (const [s, a] of JSON.parse(readFileSync(d.sessionsFile, "utf8")) as [string, string][]) this.sessions.set(s, a);
    } catch {
      /* none yet */
    }
  }

  /** Whether `agentId` started this session (and so may continue it). */
  startedBy(sessionId: string, agentId: string): boolean {
    return this.sessions.get(sessionId) === agentId;
  }

  private own(sessionId: string, agentId: string): void {
    if (this.sessions.has(sessionId)) return;
    this.sessions.set(sessionId, agentId);
    if (!this.d.sessionsFile) return;
    try {
      writeFileSync(this.d.sessionsFile, JSON.stringify([...this.sessions].slice(-MAX_SESSIONS)), { mode: 0o600 });
    } catch {
      /* the session still works until a restart */
    }
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  get(id: string): Run | undefined {
    return this.runs.get(id);
  }

  /** Newest first. */
  list(): Run[] {
    this.prune();
    return [...this.runs.values()].sort((a, b) => b.startedAt - a.startedAt);
  }

  running(): Run[] {
    return this.list().filter((r) => r.state === "running" || r.state === "waiting");
  }

  /** The folder's live run, if any (one per folder: two would edit the same files). */
  busyIn(folder: string): Run | undefined {
    return this.running().find((r) => r.folder === folder);
  }

  private prune(): void {
    const cutoff = this.now() - KEEP_FINISHED_MS;
    const finished = [...this.runs.values()].filter((r) => r.endedAt !== undefined).sort((a, b) => b.startedAt - a.startedAt);
    finished.forEach((r, i) => {
      if (i >= MAX_KEPT || (r.endedAt ?? 0) < cutoff) this.runs.delete(r.id);
    });
  }

  private changed(run: Run): void {
    this.events.emit(run.id);
  }

  private note(run: Run, text: string): void {
    run.count += 1;
    run.progress.push({ n: run.count, at: this.now(), text });
    if (run.progress.length > MAX_PROGRESS) run.progress.splice(0, run.progress.length - MAX_PROGRESS);
  }

  /**
   * Resolves when the run has news after `since`, ends, or `ms` pass (or
   * `signal` aborts).
   */
  wait(id: string, since: number, ms: number, signal?: AbortSignal): Promise<void> {
    const run = this.runs.get(id);
    if (!run || ms <= 0 || run.endedAt !== undefined || run.count > since) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.events.off(id, done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.events.on(id, done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  /** `signal`: the call that starts it. Ended before there's a run to stop (the owner paused), nothing starts. */
  async start(o: { agentId: string; agentName: string; folder: string; shown: string; prompt: string; resume?: string; signal?: AbortSignal }): Promise<Run> {
    const bin = await this.d.claude();
    if (!bin) throw new Error("Claude Code isn't installed on this Mac.");
    await this.d.permissions.start();
    if (o.signal?.aborted) throw new Error("Cancelled before Claude Code started.");
    const run: Run = {
      id: "cc_" + randomBytes(5).toString("hex"),
      agentId: o.agentId,
      agentName: o.agentName,
      folder: o.folder,
      shown: o.shown,
      prompt: o.prompt,
      state: "running",
      startedAt: this.now(),
      progress: [],
      count: 0,
      ...(o.resume ? { sessionId: o.resume } : {}),
    };
    this.runs.set(run.id, run);
    const abort = new AbortController();
    this.aborts.set(run.id, abort);
    const before = await (this.d.gitStatus ?? gitStatusDefault)(o.folder);
    const childEnv = await this.d.env();
    // Stopped (the owner paused) before it got going.
    if (abort.signal.aborted) {
      this.aborts.delete(run.id);
      run.endedAt = this.now();
      this.note(run, "Stopped");
      this.changed(run);
      return run;
    }
    const touched = new Set<string>();

    const perm = this.d.permissions.register((toolName, input) => this.ask(run, toolName, input, abort.signal));
    const env = { ...childEnv, MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS) };
    // In a file only the owner can read: the token in it answers permission
    // prompts, and any process can list a command line.
    const configDir = mkdtempSync(path.join(os.tmpdir(), "azaris-code-"));
    const mcpConfig = path.join(configDir, "mcp.json");
    writeFileSync(mcpConfig, perm.mcpConfig, { mode: 0o600 });
    const args = claudeArgs({ mcpConfig, appendSystemPrompt: systemNote(o.agentName), ...(o.resume ? { resume: o.resume } : {}) });
    const child = (this.d.spawn ?? spawn)(bin, args, { cwd: o.folder, env, stdio: ["pipe", "pipe", "pipe"] });
    this.procs.set(run.id, child);
    this.note(run, o.resume ? "Claude Code picked up the earlier session" : "Claude Code started");
    child.stdin?.end(o.prompt);

    let stderr = "";
    child.stderr?.on("data", (b: Buffer) => {
      stderr = (stderr + b.toString("utf8")).slice(-4000);
    });
    let result: ReturnType<typeof parseStreamLine> = null;
    if (child.stdout) {
      createInterface({ input: child.stdout }).on("line", (line) => {
        const u = parseStreamLine(line, o.folder);
        if (!u) return;
        if (u.sessionId) {
          run.sessionId = u.sessionId;
          this.own(u.sessionId, o.agentId);
        }
        for (const p of u.progress) this.note(run, p);
        for (const t of u.touched) touched.add(t);
        if (u.text) run.text = u.text.slice(0, MAX_TEXT);
        if (u.result) result = u;
        this.changed(run);
      });
    }
    child.on("error", (err) => {
      run.error = `Couldn't start Claude Code: ${err.message}`;
    });
    child.on("close", (code, signal) => {
      void (async () => {
        perm.release();
        rmSync(configDir, { recursive: true, force: true });
        abort.abort();
        this.procs.delete(run.id);
        this.aborts.delete(run.id);
        const r = result?.result;
        if (r) {
          if (r.text) run.text = r.text.slice(0, MAX_TEXT);
          if (r.sessionId) {
            run.sessionId = r.sessionId;
            this.own(r.sessionId, o.agentId);
          }
          if (r.turns !== undefined) run.turns = r.turns;
          run.denials = r.denials;
        }
        if (run.state !== "stopped") {
          run.state = r?.ok ? "done" : "failed";
          if (!r?.ok && !run.error) {
            const why = (r?.text || stderr.trim() || (signal ? `it was stopped (${signal})` : `it exited with code ${code}`)).slice(-1500);
            run.error = why;
          }
        }
        run.changed = await this.changes(o.folder, before, touched);
        delete run.pending;
        run.endedAt = this.now();
        this.note(run, run.state === "done" ? "Claude Code finished" : run.state === "stopped" ? "Stopped" : "Claude Code didn't finish");
        this.changed(run);
      })();
    });
    return run;
  }

  /** Files that changed: what Claude Code wrote, plus git entries that differ from the start. */
  private async changes(folder: string, before: string[] | null, touched: Set<string>): Promise<string[]> {
    const out = new Set<string>();
    for (const t of touched) {
      const r = path.isAbsolute(t) ? path.relative(folder, t) : t;
      out.add(r.startsWith("..") ? t : r);
    }
    if (before) {
      const after = await (this.d.gitStatus ?? gitStatusDefault)(folder);
      const was = new Set(before);
      for (const line of after ?? []) if (!was.has(line)) out.add(line.slice(3).replace(/^"|"$/g, ""));
    }
    return [...out].sort().slice(0, 200);
  }

  /** A permission prompt from Claude Code → the owner. */
  private async ask(run: Run, toolName: string, input: Record<string, unknown>, signal: AbortSignal): Promise<PermissionDecision> {
    const req = permissionRequest(toolName, input, run.folder, run.shown);
    run.state = "waiting";
    run.pending = `${req.action}: ${req.summary}`;
    this.note(run, `Asking the owner: ${req.action.replace(/^Claude Code wants to /, "")} (${req.summary})`);
    this.changed(run);
    let outcome: ApproveResult["outcome"];
    try {
      outcome = (await this.d.approve({ agentId: run.agentId, agentName: run.agentName, tool: "local_code_start" }, req, signal)).outcome;
    } catch {
      outcome = "deny";
    }
    // Allowed as the owner paused or turned Claude Code off: they stopped it.
    if (signal.aborted) outcome = "deny";
    if (run.state === "waiting") run.state = "running";
    delete run.pending;
    this.note(run, outcome === "allow" ? "The owner allowed it" : outcome === "timeout" ? "Nobody answered; not allowed" : "The owner said no");
    this.changed(run);
    if (outcome === "allow") return { behavior: "allow", updatedInput: input };
    return {
      behavior: "deny",
      message:
        outcome === "timeout"
          ? "The owner didn't answer in time, so this isn't allowed. Don't retry it: finish what you can without it, and say what you needed."
          : "The owner said no. Don't retry it: finish what you can without it, and say what you needed.",
    };
  }

  /** Stops a run: SIGINT ends the turn, then SIGTERM, then SIGKILL. */
  stop(id: string): boolean {
    const run = this.runs.get(id);
    const child = this.procs.get(id);
    if (!run || run.endedAt !== undefined) return false;
    run.state = "stopped";
    this.aborts.get(id)?.abort();
    if (!child) return true; // start() sees it before launching Claude Code
    child.kill("SIGINT");
    const term = setTimeout(() => child.exitCode === null && child.kill("SIGTERM"), 5000);
    const kill = setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 10_000);
    child.once("close", () => {
      clearTimeout(term);
      clearTimeout(kill);
    });
    this.changed(run);
    return true;
  }

  stopAll(): void {
    for (const r of this.running()) this.stop(r.id);
  }
}

function since(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`;
}

/** A run as the agent reads it (local_code_status). */
export function describeRun(run: Run, from: number, now: number): string {
  const lines: string[] = [];
  const took = since((run.endedAt ?? now) - run.startedAt);
  const head = `Run ${run.id}: Claude Code in ${run.shown}`;
  if (run.state === "running") lines.push(`${head}, working for ${took}.`);
  if (run.state === "waiting") lines.push(`${head}, waiting for the owner to approve: ${run.pending ?? "a request"}.`);
  if (run.state === "done") lines.push(`${head}, finished in ${took}${run.turns ? ` (${run.turns} turns)` : ""}.`);
  if (run.state === "failed") lines.push(`${head}, stopped without finishing after ${took}.`);
  if (run.state === "stopped") lines.push(`${head}, stopped after ${took}.`);
  const fresh = run.progress.filter((p) => p.n > from);
  const missed = fresh.length && fresh[0]!.n > from + 1 ? fresh[0]!.n - from - 1 : 0;
  if (fresh.length) {
    lines.push("", missed ? `What it did (${missed} earlier steps not shown):` : "What it did:");
    for (const p of fresh.slice(-40)) lines.push(`- ${p.text}`);
  }
  if (run.endedAt !== undefined) {
    if (run.changed?.length) lines.push("", `Files changed (${run.changed.length}): ${run.changed.slice(0, 60).join(", ")}${run.changed.length > 60 ? ", …" : ""}`);
    if (run.denials) lines.push(`The owner declined ${run.denials} request${run.denials === 1 ? "" : "s"}.`);
    if (run.error) lines.push("", `Why it stopped: ${run.error}`);
    if (run.text) lines.push("", "Claude Code's summary:", run.text);
    if (run.sessionId) lines.push("", `session_id: ${run.sessionId} (pass it to local_code_start as resume_session_id to continue this conversation)`);
  } else {
    lines.push("", "Still going: call local_code_status again with since and keep the owner posted.");
  }
  lines.push(`next: ${run.count}`);
  return lines.join("\n");
}
