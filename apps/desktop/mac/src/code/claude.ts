// Claude Code on the owner's Mac: finding the
// owner's own `claude`, its headless command line, and reading its
// stream-json output. The binary is theirs and unmodified, signed in to their
// own Claude account; Azaris never sees or stores its credentials, and pays
// for none of its usage (Anthropic's terms: each end user signs in to the
// unmodified binary themselves).
import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import type { ToolApprovalRequest } from "../access/toolContext";

/** Where the installers put `claude`, most likely first. */
export function claudeCandidates(home: string): string[] {
  return [
    path.join(home, ".local", "bin", "claude"),
    path.join(home, ".claude", "local", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    path.join(home, ".npm-global", "bin", "claude"),
    path.join(home, ".bun", "bin", "claude"),
  ];
}

function isExecutable(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function run(file: string, args: string[], opts: { env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env: opts.env, timeout: opts.timeoutMs, maxBuffer: 1 << 20 }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : -1) : 0;
      resolve({ code, stdout: String(stdout ?? "") });
    });
  });
}

/**
 * The PATH of the owner's login shell: a Dock app gets launchd's bare
 * /usr/bin:/bin, and Claude Code's commands (npm, git, …) need the real one.
 * Null when the shell didn't answer.
 */
export async function loginShellPath(shell = process.env.SHELL || "/bin/zsh"): Promise<string | null> {
  const r = await run(shell, ["-lc", 'printf "%s" "$PATH"'], { timeoutMs: 8000 });
  const p = r.stdout.trim();
  return r.code === 0 && p.includes("/") ? p : null;
}

/** The owner's `claude`, or null when it isn't installed anywhere we look. */
export async function findClaude(home: string, shellPath: string | null, exists: (p: string) => boolean = isExecutable): Promise<string | null> {
  for (const c of claudeCandidates(home)) if (exists(c)) return c;
  for (const dir of (shellPath ?? "").split(":")) {
    if (!dir) continue;
    const c = path.join(dir, "claude");
    if (exists(c)) return c;
  }
  return null;
}

/** Whether that `claude` is signed in (`claude auth status` exits 0 when it is). */
export async function claudeSignedIn(bin: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  return (await run(bin, ["auth", "status"], { env, timeoutMs: 15_000 })).code === 0;
}

/** The MCP server name and tool Claude Code asks for permission through. */
export const PERMISSION_SERVER = "azaris";
export const PERMISSION_TOOL = `mcp__${PERMISSION_SERVER}__approve`;

export interface ClaudeArgsInput {
  /** The --mcp-config file (our permission server and this run's token). */
  mcpConfig: string;
  appendSystemPrompt: string;
  resume?: string;
}

/**
 * The headless command line: the prompt comes on stdin, output is
 * stream-json, file edits in the folder go ahead (acceptEdits) and anything
 * else that would prompt comes to our permission tool, i.e. to the owner.
 * Only the owner's own settings load: -p skips Claude Code's "do you trust
 * this folder?", and a project's settings can run commands (hooks) and add
 * servers without asking. Their own MCP servers (user scope) stay available,
 * which --strict-mcp-config would take away.
 */
export function claudeArgs(i: ClaudeArgsInput): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "acceptEdits",
    "--permission-prompt-tool",
    PERMISSION_TOOL,
    "--mcp-config",
    i.mcpConfig,
    "--setting-sources",
    "user",
    ...(i.resume ? ["--resume", i.resume] : []),
    "--append-system-prompt",
    i.appendSystemPrompt,
  ];
}

/** What Claude Code is told about who started it. */
export function systemNote(agentName: string): string {
  return [
    `You were started by ${agentName}, the owner's Azaris assistant, on the owner's own Mac.`,
    "The brief comes from that assistant, which knows the owner and their projects; follow it.",
    "If this folder has a CLAUDE.md or an AGENTS.md, read it first and follow it.",
    "The owner may be away from this Mac: anything you ask permission for goes to their phone, and a declined request means no, so don't retry it.",
    "Work in this folder. When you're done, end with a short summary: what you changed (files), how you checked it, and anything the owner must do next.",
  ].join(" ");
}

function rel(p: unknown, cwd: string): string {
  if (typeof p !== "string" || p === "") return "a file";
  const r = path.isAbsolute(p) ? path.relative(cwd, p) : p;
  return r === "" ? "." : r.startsWith("..") ? p : r;
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n - 1) + "…" : one;
}

/** One progress line for a tool Claude Code used. */
export function describeToolUse(name: string, input: Record<string, unknown>, cwd: string): string | null {
  switch (name) {
    case "Bash":
      return `$ ${clip(String(input.command ?? ""), 140)}`;
    case "Edit":
    case "MultiEdit":
      return `Edited ${rel(input.file_path, cwd)}`;
    case "Write":
      return `Wrote ${rel(input.file_path, cwd)}`;
    case "NotebookEdit":
      return `Edited ${rel(input.notebook_path, cwd)}`;
    case "Read":
      return `Read ${rel(input.file_path, cwd)}`;
    case "Glob":
    case "Grep":
      return `Searched for ${clip(String(input.pattern ?? ""), 80)}`;
    case "WebFetch":
      return `Fetched ${clip(String(input.url ?? ""), 120)}`;
    case "WebSearch":
      return `Searched the web for ${clip(String(input.query ?? ""), 80)}`;
    case "Task":
    case "Agent":
      return `Started a helper: ${clip(String(input.description ?? input.prompt ?? ""), 100)}`;
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
      return null;
    default:
      return `Used ${name}`;
  }
}

/** Files a tool call writes, so the run can say what it changed. */
export function touchedBy(name: string, input: Record<string, unknown>): string | null {
  if (name === "Edit" || name === "MultiEdit" || name === "Write") return typeof input.file_path === "string" ? input.file_path : null;
  if (name === "NotebookEdit") return typeof input.notebook_path === "string" ? input.notebook_path : null;
  return null;
}

export interface StreamResult {
  ok: boolean;
  text: string;
  sessionId?: string;
  turns?: number;
  durationMs?: number;
  denials: number;
}

/** What one stream-json line tells the run. */
export interface StreamUpdate {
  sessionId?: string;
  progress: string[];
  touched: string[];
  /** The latest text Claude Code wrote (its running commentary). */
  text?: string;
  result?: StreamResult;
}

/** Reads one line of `claude -p --output-format stream-json`. Null for lines that say nothing. */
export function parseStreamLine(line: string, cwd: string): StreamUpdate | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null) return null;
  const u: StreamUpdate = { progress: [], touched: [] };
  if (typeof m.session_id === "string") u.sessionId = m.session_id;
  if (m.type === "assistant" && m.parent_tool_use_id == null) {
    const content = (m.message as { content?: unknown } | undefined)?.content;
    if (Array.isArray(content)) {
      for (const b of content as Array<Record<string, unknown>>) {
        if (b.type === "text" && typeof b.text === "string" && b.text.trim()) u.text = b.text;
        if (b.type === "tool_use" && typeof b.name === "string") {
          const input = (typeof b.input === "object" && b.input !== null ? b.input : {}) as Record<string, unknown>;
          const line = describeToolUse(b.name, input, cwd);
          if (line) u.progress.push(line);
          const t = touchedBy(b.name, input);
          if (t) u.touched.push(t);
        }
      }
    }
  } else if (m.type === "system" && m.subtype === "api_retry") {
    u.progress.push(`Claude's servers asked it to wait (${String(m.error ?? "retry")}); retrying`);
  } else if (m.type === "result") {
    u.result = {
      ok: m.is_error !== true && m.subtype === "success",
      text: typeof m.result === "string" ? m.result : "",
      ...(typeof m.session_id === "string" ? { sessionId: m.session_id } : {}),
      ...(typeof m.num_turns === "number" ? { turns: m.num_turns } : {}),
      ...(typeof m.duration_ms === "number" ? { durationMs: m.duration_ms } : {}),
      denials: Array.isArray(m.permission_denials) ? m.permission_denials.length : 0,
    };
  }
  return u.sessionId || u.progress.length || u.touched.length || u.text || u.result ? u : null;
}

/** Commands never offered "always": they delete, escalate, reach the network or run whatever they are handed. */
const NEVER_ALWAYS = new Set([
  "rm", "rmdir", "sudo", "su", "doas", "dd", "mkfs", "chmod", "chown", "kill", "killall", "pkill", "launchctl", "osascript", "open",
  "curl", "wget", "ssh", "scp", "rsync", "nc", "sh", "bash", "zsh", "fish", "eval", "exec", "env", "xargs", "python", "python3", "node", "ruby", "perl", "deno", "security",
  "find", "awk", "gawk", "sed", "timeout", "nohup", "nice", "time", "command", "builtin", "source", ".", "tar", "php", "lua", "tclsh", "expect", "script", "parallel", "watch", "docker", "crontab", "at",
]);
/** A longer command doesn't fit the button that names it. */
const MAX_ALWAYS = 80;

/**
 * The command a "Claude Code: always allow" rule stands for: exactly this
 * one, arguments and all. Null when it must ask every time: compound commands
 * (pipes, &&, substitutions, redirects), one that sets variables first
 * (NODE_OPTIONS=… runs code in any npm), and the NEVER_ALWAYS ones.
 */
export function alwaysCommand(command: string): string | null {
  const cmd = command.trim();
  if (cmd.length > MAX_ALWAYS || /[;&|`<>\r\n]|\$\(/.test(cmd)) return null;
  const first = cmd.split(/\s+/)[0]!;
  if (!/^[A-Za-z0-9._+-]+$/.test(first) || NEVER_ALWAYS.has(first)) return null;
  return cmd;
}

function host(url: unknown): string | null {
  try {
    return new URL(String(url)).hostname || null;
  } catch {
    return null;
  }
}

/** Everything an edit changes, as the owner reads it. */
function editText(input: Record<string, unknown>): string {
  const one = (e: Record<string, unknown>) =>
    [typeof e.old_string === "string" ? `Replace:\n${e.old_string}` : "", typeof e.new_string === "string" ? `With:\n${e.new_string}` : ""].filter(Boolean).join("\n\n");
  if (typeof input.content === "string") return input.content;
  if (typeof input.new_source === "string") return input.new_source;
  if (Array.isArray(input.edits)) return (input.edits as Record<string, unknown>[]).map(one).join("\n\n———\n\n");
  return one(input);
}

/**
 * The approval the owner sees when Claude Code asks to use a tool, with all
 * of what it would do in the detail. "always" is per folder, for one exact
 * command, one site, web searches or one tool; never for edits.
 */
export function permissionRequest(toolName: string, input: Record<string, unknown>, cwd: string, shown: string): ToolApprovalRequest {
  const at = (s: string) => `${shown} — ${s}`;
  const always = (what: string, label: string) => ({ always: { class: "code" as const, scope: `${cwd}\n${what}`, label: `${label} in ${shown}` } });
  switch (toolName) {
    case "Bash": {
      const command = String(input.command ?? "");
      const cmd = alwaysCommand(command);
      return {
        action: "Claude Code wants to run a command",
        summary: at(clip(command, 120)),
        detail: command,
        ...(cmd ? always(`bash:${cmd}`, cmd) : {}),
      };
    }
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit": {
      const file = rel(input.file_path ?? input.notebook_path, cwd);
      const body = editText(input);
      return { action: "Claude Code wants to change a file", summary: at(file), ...(body ? { detail: body } : {}) };
    }
    case "WebFetch": {
      const h = host(input.url);
      const url = String(input.url ?? "");
      return { action: "Claude Code wants to open a web page", summary: at(clip(url, 160)), ...(url.length > 160 ? { detail: url } : {}), ...(h ? always(`web:${h}`, `pages on ${h}`) : {}) };
    }
    case "WebSearch": {
      const query = String(input.query ?? "");
      return { action: "Claude Code wants to search the web", summary: at(clip(query, 160)), ...(query.length > 160 ? { detail: query } : {}), ...always("websearch", "web searches") };
    }
    default: {
      const json = JSON.stringify(input) ?? "";
      return {
        action: `Claude Code wants to use ${toolName}`,
        summary: at(clip(json, 140)),
        ...(json.length > 140 ? { detail: json } : {}),
        ...(/^[A-Za-z0-9_-]+$/.test(toolName) ? always(`tool:${toolName}`, toolName) : {}),
      };
    }
  }
}
