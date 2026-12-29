// Turns a `call` frame into a `result` frame: pause switch → capability check
// → executor(args, ctx), raced against deadline_ms. ctx.signal aborts at the
// deadline, and when the owner pauses or turns the tool's switch off
// (LiveCalls); ctx.approve() goes through the rule-aware approver and records
// how it was settled. Every call is written to the activity log.

import type { MacPermissionKind } from "../shared/ipc";
import type { ActivityEntry } from "./activity";
import { permissionForDenial } from "./permissions";
import type { ApproveResult, CallIdentity, DecisionLog } from "./approvals";
import { errorResult, okResult, ToolError, type CallFrame, type ResultFrame } from "./protocol";
import type { ToolApprovalRequest, ToolContext, ToolExecutor } from "./toolContext";

export const PAUSED_MESSAGE = "The owner has paused Azaris access on this Mac.";
/** The switch that serves a tool, for "turn it on" refusals. */
export function switchFor(tool: string): string | null {
  if (["local_files_list", "local_files_read", "local_files_search", "local_files_send_to_agent"].includes(tool)) return "Read files";
  if (tool.startsWith("local_files_")) return "Change files";
  if (tool.startsWith("local_screen_")) return "Screen control";
  if (tool.startsWith("local_messages_")) return "Messages";
  if (tool.startsWith("local_code_")) return "Claude Code";
  if (tool.startsWith("local_terminal_")) return "Terminal";
  if (/^local_(mail|calendar|contacts|notes|reminders)_/.test(tool)) return "Mac apps";
  return null;
}

export const SCREEN_OFF_MESSAGE = "Screen control is off on this Mac. Ask the owner to turn it on in Azaris: Settings → Your computer.";
export const CHROME_UNAVAILABLE_MESSAGE =
  "Chrome isn't connected — ask the owner to install the Azaris extension (or enable 'Use a copy of my Chrome profile').";

/** The calls running now, so pausing or switching a tool off ends them too. */
export class LiveCalls {
  private readonly calls = new Set<{ tool: string; stop(): void }>();

  add(tool: string, stop: () => void): () => void {
    const c = { tool, stop };
    this.calls.add(c);
    return () => void this.calls.delete(c);
  }

  /** Ends each running call `still` no longer allows. */
  stopUnless(still: (tool: string) => boolean): void {
    for (const c of [...this.calls]) if (!still(c.tool)) c.stop();
  }
}

export interface DispatcherDeps {
  isPaused(): boolean;
  /** Tools this app serves right now (the hello capabilities). */
  capabilities(): readonly string[];
  executors: Readonly<Record<string, ToolExecutor>> | (() => Readonly<Record<string, ToolExecutor>>);
  /** Rule check + approval window (createToolApprover). */
  approve(who: CallIdentity, req: ToolApprovalRequest, signal: AbortSignal): Promise<ApproveResult>;
  log(entry: ActivityEntry): void;
  /** A call macOS refused for want of a permission (main offers to set it up). */
  onPermissionMissing?(kind: MacPermissionKind, agentName: string): void;
  /** Where running calls are listed, for main to end them. */
  live?: LiveCalls;
  now?(): number;
}

const MAX_SUMMARY = 300;

/** What an agent writes, types or sends stays out of the log: its length only. */
const WORDS = new Set(["text", "content", "body", "value", "input", "prompt", "notes", "old_text", "new_text"]);

/** A key or password written into a command or an address. */
const SECRETS: [RegExp, string][] = [
  [/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, "$1 <hidden>"],
  [/((?:api|access|auth|private|secret)?[_-]?(?:key|token|secret|passw(?:or)?d|passphrase|credentials?|signature)["']?\s*(?:[=:]|\s)\s*)("[^"]*"|'[^']*'|[^\s"'&;|]+)/gi, "$1<hidden>"],
  [/:\/\/[^/\s:@]+:[^/\s@]+@/g, "://<hidden>@"],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abprs]|AKIA|AIza|eyJ)[\w.-]{12,}/g, "<hidden>"],
];

export const hideSecrets = (s: string): string => SECRETS.reduce((t, [re, to]) => t.replace(re, to), s);

export function summarizeArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    if (WORDS.has(k) && typeof v === "string") {
      parts.push(`${k}=<${v.length} chars>`);
      continue;
    }
    // A boot bundle (host_install_bundle) carries the agent's keys in env and
    // its staged files: log sizes, never contents.
    if (k === "env" && typeof v === "object" && v !== null && !Array.isArray(v)) {
      parts.push(`env=<${Object.keys(v).length} keys>`);
      continue;
    }
    if (k === "files" && Array.isArray(v)) {
      parts.push(`files=<${v.length}>`);
      continue;
    }
    if (k === "boot" && typeof v === "string") {
      parts.push(`boot=<${v.length} chars>`);
      continue;
    }
    // Injected transfer URLs are presigned credentials: never log them.
    if ((k === "upload" || k === "download") && typeof v === "object" && v !== null) {
      const o = v as Record<string, unknown>;
      parts.push(`${k}=${JSON.stringify({ ...(o.size !== undefined ? { size: o.size } : {}), ...(o.mime !== undefined ? { mime: o.mime } : {}) })}`);
      continue;
    }
    const s = JSON.stringify(typeof v === "string" ? hideSecrets(v) : v) ?? String(v);
    parts.push(`${k}=${s}`);
  }
  const out = parts.join(" ");
  return out.length > MAX_SUMMARY ? out.slice(0, MAX_SUMMARY - 1) + "…" : out;
}

class DeadlineError extends Error {}
/** The owner paused, or turned the tool off, while the call ran. */
class StoppedError extends Error {}
class GivenUpError extends Error {}

function withDeadline<T>(p: Promise<T>, ms: number, ctl: AbortController): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const ended = new Promise<never>((_, reject) => {
    ctl.signal.addEventListener("abort", () => reject(ctl.signal.reason as Error), { once: true });
    timer = setTimeout(() => ctl.abort(new DeadlineError()), ms);
  });
  return Promise.race([p, ended]).finally(() => clearTimeout(timer));
}

/** Why the owner's settings refuse a tool that has an executor. */
function offMessage(tool: string): string {
  if (tool.startsWith("local_browser_")) return CHROME_UNAVAILABLE_MESSAGE;
  if (tool.startsWith("local_screen_")) return SCREEN_OFF_MESSAGE;
  const sw = switchFor(tool);
  return sw ? `${sw} is off on this Mac. Ask the owner to turn it on in Azaris: Settings → Your computer.` : `This Mac doesn't offer ${tool}.`;
}

/** outside: whoever asked has given up, so the call and its approval end too. */
export async function handleCall(call: CallFrame, deps: DispatcherDeps, outside?: AbortSignal): Promise<ResultFrame> {
  const now = deps.now ?? Date.now;
  const started = now();
  let result: ResultFrame;
  let decision: DecisionLog | undefined;
  if (outside?.aborted) {
    result = errorResult(call.id, "timeout", "This was stopped.");
  } else if (deps.isPaused()) {
    result = errorResult(call.id, "denied", PAUSED_MESSAGE);
  } else {
    const executors = typeof deps.executors === "function" ? deps.executors() : deps.executors;
    const exec = executors[call.tool];
    if (!exec || !deps.capabilities().includes(call.tool)) {
      const known = exec !== undefined || /^local_(browser|screen)_/.test(call.tool);
      result = errorResult(call.id, "unsupported", known ? offMessage(call.tool) : `This Mac doesn't offer ${call.tool}.`);
    } else {
      const ctl = new AbortController();
      const who: CallIdentity = { agentId: call.agent_id, agentName: call.agent_name, tool: call.tool };
      const done = deps.live?.add(call.tool, () => ctl.abort(new StoppedError()));
      const given = () => ctl.abort(new GivenUpError());
      outside?.addEventListener("abort", given, { once: true });
      const ctx: ToolContext = {
        agentId: call.agent_id,
        agentName: call.agent_name,
        signal: ctl.signal,
        approve: async (req) => {
          const r = await deps.approve(who, req, ctl.signal);
          decision = r.decision;
          // An answer (or a stored rule) doesn't outlive the owner's switches.
          if (r.outcome === "allow" && ctl.signal.reason instanceof GivenUpError) throw ctl.signal.reason;
          if (r.outcome === "allow" && (ctl.signal.aborted || deps.isPaused() || !deps.capabilities().includes(call.tool))) throw new StoppedError();
          return r.outcome;
        },
        approvedByRule: () => decision === "allowed-by-rule" || decision === "not-asked",
      };
      try {
        const content = await withDeadline(exec(call.args, ctx), call.deadline_ms, ctl);
        result = okResult(call.id, content);
      } catch (err) {
        if (err instanceof DeadlineError) {
          result = errorResult(call.id, "timeout", `${call.tool} didn't finish within ${Math.round(call.deadline_ms / 1000)} s.`);
        } else if (err instanceof StoppedError) {
          result = deps.isPaused() ? errorResult(call.id, "denied", PAUSED_MESSAGE) : errorResult(call.id, "unsupported", offMessage(call.tool));
        } else if (err instanceof GivenUpError) {
          result = errorResult(call.id, "timeout", "This was stopped.");
        } else if (err instanceof ToolError) {
          result = errorResult(call.id, err.code, err.message);
        } else {
          result = errorResult(call.id, "internal", `${call.tool} failed on the Mac: ${(err as Error)?.message ?? String(err)}`);
        }
      } finally {
        done?.();
        outside?.removeEventListener("abort", given);
        if (!ctl.signal.aborted) ctl.abort(new Error("call finished"));
      }
    }
  }
  if (!result.ok && result.error.code === "denied") {
    const kind = permissionForDenial(result.error.message);
    if (kind) deps.onPermissionMissing?.(kind, call.agent_name);
  }
  deps.log({
    ts: new Date(started).toISOString(),
    agent_id: call.agent_id,
    agent_name: call.agent_name,
    tool: call.tool,
    args: summarizeArgs(call.args),
    outcome: result.ok ? "ok" : result.error.code,
    ...(result.ok ? {} : { message: result.error.message }),
    ...(decision !== undefined ? { decision } : {}),
    duration_ms: Math.max(0, now() - started),
  });
  return result;
}
