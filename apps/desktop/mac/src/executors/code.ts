// local_code_*: the agent hands coding work to the
// owner's own Claude Code on this Mac. Starting a run asks the owner (with
// "always" per folder); the run then goes on its own, and every permission
// prompt it raises asks the owner too. Status long-polls so the agent can
// follow a run that takes minutes.
import { statSync } from "node:fs";
import type { ContentBlock } from "../access/protocol";
import { ToolError } from "../access/protocol";
import type { ToolContext, ToolExecutor } from "../access/toolContext";
import type { CodeTool } from "../access/tools";
import { requireApproval } from "./files";
import { describeRun, MAX_RUNNING, type CodeRuns } from "../code/runs";

export const MAX_PROMPT = 20_000;
const MAX_WAIT_S = 45;

export const NOT_INSTALLED =
  "Claude Code isn't installed on this Mac. Ask the owner to install it (claude.com/code), then open Terminal, run `claude` once and sign in with their Claude account.";
export const NOT_SIGNED_IN = "Claude Code on this Mac isn't signed in. Ask the owner to open Terminal, run `claude`, and sign in with their Claude account.";

export interface CodeExecutorDeps {
  runs: CodeRuns;
  /** A folder inside the shared folders → its real path and how to show it; throws ToolError. */
  resolveFolder(p: unknown): Promise<{ real: string; shown: string }>;
  /** Null when Claude Code is installed and signed in, else what's wrong. */
  readiness(): Promise<string | null>;
  /** The git repository's top folder for a folder inside one, else null. */
  repoRoot?(real: string): Promise<string | null>;
  now?(): number;
}

function text(t: string): ContentBlock[] {
  return [{ type: "text", text: t }];
}

function str(v: unknown, name: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new ToolError("invalid", `${name} is required.`);
  if (v.length > max) throw new ToolError("invalid", `${name} is ${v.length} characters; the most is ${max}.`);
  return v;
}

function runId(v: unknown): string {
  if (typeof v !== "string" || !/^cc_[0-9a-f]{10}$/.test(v)) throw new ToolError("invalid", "run_id must be a run id from local_code_start or local_code_runs (cc_…).");
  return v;
}

function intArg(v: unknown, name: string, min: number, max: number, dflt: number): number {
  if (v === undefined || v === null) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new ToolError("invalid", `${name} must be a whole number from ${min} to ${max}.`);
  return v;
}

export function codeExecutors(d: CodeExecutorDeps): Record<CodeTool, ToolExecutor> {
  const now = () => d.now?.() ?? Date.now();
  /** The run, if this agent started it: another agent's reads as none. */
  const mine = (id: string, ctx: ToolContext) => {
    const run = d.runs.get(id);
    return run?.agentId === ctx.agentId ? run : undefined;
  };
  return {
    async local_code_start(args: Record<string, unknown>, ctx: ToolContext) {
      const prompt = str(args.prompt, "prompt", MAX_PROMPT);
      const resume = args.resume_session_id;
      if (resume !== undefined && resume !== null && (typeof resume !== "string" || !/^[A-Za-z0-9-]{8,80}$/.test(resume))) {
        throw new ToolError("invalid", "resume_session_id must be a session_id from an earlier local_code_status.");
      }
      if (typeof resume === "string" && !d.runs.startedBy(resume, ctx.agentId)) {
        throw new ToolError("not_found", "That isn't a session you started. Start a new one without resume_session_id.");
      }
      const given = await d.resolveFolder(args.folder);
      try {
        if (!statSync(given.real).isDirectory()) throw new Error("not a folder");
      } catch {
        throw new ToolError("invalid", `${given.shown} isn't a folder. Pass the project's folder.`);
      }
      // Claude Code starts at the repository's top, where CLAUDE.md and
      // AGENTS.md live, when that's shared too.
      let { real, shown } = given;
      const top = await d.repoRoot?.(given.real).catch(() => null);
      if (top && top !== given.real) {
        const shared = await d.resolveFolder(top).catch(() => null);
        if (shared) ({ real, shown } = shared);
      }
      const problem = await d.readiness();
      if (problem) throw new ToolError("unsupported", problem);
      const busy = d.runs.busyIn(real);
      if (busy && busy.agentId !== ctx.agentId) throw new ToolError("invalid", `Claude Code is already working in ${shown} for another agent. Wait for it to finish.`);
      if (busy) throw new ToolError("invalid", `Claude Code is already working in ${shown} (run ${busy.id}). Follow it with local_code_status, or stop it first.`);
      if (d.runs.running().length >= MAX_RUNNING) {
        throw new ToolError("invalid", `${MAX_RUNNING} Claude Code runs are already going on this Mac. Wait for one to finish (local_code_runs).`);
      }
      await requireApproval(
        ctx,
        {
          action: "Start Claude Code",
          summary: `${shown}${typeof resume === "string" ? " (continuing a session)" : ""}`,
          detail: prompt,
          always: { class: "code", scope: real, label: `starting Claude Code in ${shown}` },
        },
        shown,
      );
      const run = await d.runs.start({
        agentId: ctx.agentId,
        agentName: ctx.agentName,
        folder: real,
        shown,
        prompt,
        ...(typeof resume === "string" ? { resume } : {}),
        signal: ctx.signal,
      });
      return text(
        `Started Claude Code in ${shown}${real !== given.real ? ` (the repository's top folder, so its CLAUDE.md and AGENTS.md apply; mention ${given.shown} in the brief if the work is there)` : ""}: run ${run.id}. It works on its own; follow it with local_code_status {"run_id":"${run.id}"} and tell the owner it's under way.`,
      );
    },

    async local_code_status(args: Record<string, unknown>, ctx: ToolContext) {
      const id = runId(args.run_id);
      const wait = intArg(args.wait_seconds, "wait_seconds", 0, MAX_WAIT_S, 30);
      const from = intArg(args.since, "since", 0, Number.MAX_SAFE_INTEGER, 0);
      if (!mine(id, ctx)) throw new ToolError("not_found", `No Claude Code run ${id} on this Mac (runs end when Azaris quits). See local_code_runs.`);
      await d.runs.wait(id, from, wait * 1000, ctx.signal);
      const run = mine(id, ctx);
      if (!run) throw new ToolError("not_found", `Run ${id} is gone.`);
      return text(describeRun(run, from, now()));
    },

    async local_code_stop(args: Record<string, unknown>, ctx: ToolContext) {
      const id = runId(args.run_id);
      const run = mine(id, ctx);
      if (!run) throw new ToolError("not_found", `No Claude Code run ${id} on this Mac.`);
      if (!d.runs.stop(id)) return text(`Run ${id} had already ended (${run.state}).`);
      return text(`Stopping run ${id}. What it already changed in ${run.shown} stays; check local_code_status for its last state and tell the owner.`);
    },

    async local_code_runs(_args: Record<string, unknown>, ctx: ToolContext) {
      const list = d.runs.list().filter((r) => r.agentId === ctx.agentId);
      if (!list.length) return text("No Claude Code runs on this Mac since Azaris started.");
      const t = now();
      return text(
        list
          .map((r) => {
            const mins = Math.round(((r.endedAt ?? t) - r.startedAt) / 60_000);
            return `${r.id}\t${r.state}\t${r.shown}\t${new Date(r.startedAt).toISOString()}\t${mins} min${r.sessionId ? `\tsession ${r.sessionId}` : ""}`;
          })
          .join("\n"),
      );
    },
  };
}
