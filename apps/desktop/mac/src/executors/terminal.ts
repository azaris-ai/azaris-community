// local_terminal_run: the agent runs one command in the owner's login shell
// on this Mac (the "Terminal" switch, default off). Every command asks the
// owner first, showing it whole, with "Always allow" for that folder (which
// doesn't bound what a shell can do). The command then runs with no input, is
// stopped (with everything it started) at its time limit or when the call is
// cancelled (Pause, Terminal switched off), and answers with its exit code
// and the last 64 KB of each of its outputs. It's the owner's shell: whatever
// they can run, an approved command can.
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ContentBlock } from "../access/protocol";
import { ToolError } from "../access/protocol";
import type { ToolContext, ToolExecutor } from "../access/toolContext";
import type { TerminalTool } from "../access/tools";
import { requireApproval } from "./files";

export const MAX_COMMAND = 8_000;
export const MAX_OUTPUT = 64 * 1024;
export const DEFAULT_TIMEOUT_S = 120;
export const MAX_TIMEOUT_S = 420;

export interface TerminalDeps {
  /** The owner's home folder (tests pass a scratch one). */
  home?: string;
  /** The owner's shell (default $SHELL, else zsh). */
  shell?: string;
  /** How it shows a path to the owner: ~/… inside home. */
  display?(real: string): string;
  now?(): number;
}

/** The last `max` bytes of a stream, and whether the start was dropped. */
class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  cut = false;
  constructor(private readonly max: number) {}
  push(b: Buffer): void {
    this.chunks.push(b);
    this.size += b.length;
    while (this.size > this.max && this.chunks.length > 1) {
      this.size -= this.chunks.shift()!.length;
      this.cut = true;
    }
  }
  text(): string {
    let all = Buffer.concat(this.chunks);
    if (all.length > this.max) {
      all = all.subarray(all.length - this.max);
      this.cut = true;
    }
    return all.toString("utf8");
  }
}

export interface RunResult {
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  stdoutCut: boolean;
  stderrCut: boolean;
  ms: number;
}

/** Runs `command` in `shell -l -c`, in its own process group, with no input. `signal` stops it like the time limit does. */
export function runCommand(shell: string, command: string, cwd: string, timeoutS: number, now: () => number = Date.now, signal?: AbortSignal): Promise<RunResult> {
  const began = now();
  return new Promise((resolve, reject) => {
    const child = spawn(shell, ["-l", "-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TERM: "dumb", PAGER: "cat", GIT_PAGER: "cat" } });
    const out = new Tail(MAX_OUTPUT);
    const err = new Tail(MAX_OUTPUT);
    let timedOut = false;
    const kill = (sig: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        /* already gone */
      }
    };
    const end = () => {
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 3_000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      end();
    }, timeoutS * 1000);
    signal?.addEventListener("abort", end, { once: true });
    if (signal?.aborted) end();
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      reject(e);
    });
    child.on("close", (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      // Anything it left running in the background goes with it.
      kill("SIGKILL");
      resolve({ code, signal: sig, timedOut, stdout: out.text(), stderr: err.text(), stdoutCut: out.cut, stderrCut: err.cut, ms: now() - began });
    });
  });
}

function text(t: string): ContentBlock[] {
  return [{ type: "text", text: t }];
}

/** The tool's answer: how it ended, then each output that has anything. */
export function describeResult(r: RunResult, timeoutS: number): string {
  const secs = (r.ms / 1000).toFixed(1);
  const head = r.timedOut
    ? `Stopped after ${timeoutS} s (its time limit); pass a longer timeout_seconds (up to ${MAX_TIMEOUT_S}) if it needs more.`
    : r.code === null
      ? `Ended by ${r.signal ?? "a signal"} after ${secs} s.`
      : `Exit code ${r.code} after ${secs} s.`;
  const parts = [head];
  if (r.stdout) parts.push(`--- output${r.stdoutCut ? " (last 64 KB)" : ""} ---\n${r.stdout}`);
  if (r.stderr) parts.push(`--- errors${r.stderrCut ? " (last 64 KB)" : ""} ---\n${r.stderr}`);
  if (!r.stdout && !r.stderr) parts.push("(no output)");
  return parts.join("\n");
}

export function terminalExecutors(d: TerminalDeps = {}): Record<TerminalTool, ToolExecutor> {
  const home = d.home ?? os.homedir();
  const shell = d.shell ?? (process.env.SHELL || "/bin/zsh");
  const display = d.display ?? ((real: string) => (real === home ? "~" : real.startsWith(home + path.sep) ? "~" + real.slice(home.length) : real));
  return {
    async local_terminal_run(args: Record<string, unknown>, ctx: ToolContext) {
      const command = args.command;
      if (typeof command !== "string" || !command.trim()) throw new ToolError("invalid", "command is required.");
      if (command.length > MAX_COMMAND) throw new ToolError("invalid", `command is ${command.length} characters; the most is ${MAX_COMMAND}.`);
      let cwd = home;
      if (args.cwd !== undefined && args.cwd !== null) {
        if (typeof args.cwd !== "string" || !args.cwd.trim()) throw new ToolError("invalid", "cwd must be a folder path.");
        const raw = args.cwd.trim();
        cwd = path.resolve(home, raw === "~" ? "." : raw.startsWith("~/") ? raw.slice(2) : raw);
      }
      try {
        if (!statSync(cwd).isDirectory()) throw new Error("not a folder");
      } catch {
        throw new ToolError("invalid", `${display(cwd)} isn't a folder on this Mac.`);
      }
      const t = args.timeout_seconds;
      if (t !== undefined && t !== null && (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > MAX_TIMEOUT_S)) {
        throw new ToolError("invalid", `timeout_seconds must be a whole number from 1 to ${MAX_TIMEOUT_S}.`);
      }
      const timeoutS = typeof t === "number" ? t : DEFAULT_TIMEOUT_S;
      const shown = display(cwd);
      await requireApproval(
        ctx,
        {
          action: "Run a command in Terminal",
          summary: `in ${shown}`,
          detail: command,
          always: { class: "terminal", scope: cwd, label: `running commands in ${shown}` },
        },
        shown,
      );
      let r: RunResult;
      try {
        r = await runCommand(shell, command, cwd, timeoutS, d.now, ctx.signal);
      } catch (e) {
        throw new ToolError("unsupported", `The command couldn't start: ${(e as Error).message}`);
      }
      return text(describeResult(r, timeoutS));
    },
  };
}
