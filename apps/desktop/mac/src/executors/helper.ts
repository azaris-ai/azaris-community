// Runs native/azaris-helper (Swift): one command per process, its JSON
// arguments on stdin (any process on the Mac can list another's command line,
// and these hold what the owner types and who they write to), one JSON object
// out. Fixed binary, never a shell.
import { execFile } from "node:child_process";
import os from "node:os";
import { ToolError, type ErrorCode } from "../access/protocol";

export type HelperRunner = (cmd: string, args?: Record<string, unknown>, opts?: { signal?: AbortSignal; timeoutMs?: number }) => Promise<Record<string, unknown>>;

const CODES: readonly ErrorCode[] = ["denied", "invalid", "not_found", "forbidden_path", "timeout", "internal", "unsupported"];

/** The helper's stdout → its object, or a ToolError for {ok:false} / garbage. */
export function parseHelperOutput(stdout: string): Record<string, unknown> {
  const line = stdout.trim().split("\n").pop() ?? "";
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    throw new ToolError("internal", "Azaris's helper gave an unreadable answer.");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ToolError("internal", "Azaris's helper gave an unreadable answer.");
  const o = v as Record<string, unknown>;
  if (o.ok === false) {
    const code = CODES.includes(o.code as ErrorCode) ? (o.code as ErrorCode) : "internal";
    throw new ToolError(code, typeof o.message === "string" ? o.message : "The helper failed.");
  }
  return o;
}

/** A helper that died without answering → a short message. Never Node's
 *  own "Command failed: …" text, which repeats the command line. */
export function helperFailure(cmd: string, err: { signal?: NodeJS.Signals | null; killed?: boolean; code?: unknown }, stderr: string): ToolError {
  if (err.killed && err.signal === "SIGTERM") return new ToolError("timeout", `Azaris's helper took too long (${cmd}).`);
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  const detail = (lines.find((l) => /uncaught exception|Fatal error/i.test(l)) ?? lines[lines.length - 1] ?? "").slice(0, 300);
  const how = err.signal ? `crashed (${err.signal})` : `failed (exit ${String(err.code ?? "?")})`;
  return new ToolError("internal", `Azaris's helper ${how} running ${cmd}${detail ? `: ${detail}` : "."}`);
}

export function createHelperRunner(bin: string): HelperRunner {
  return (cmd, args = {}, opts = {}) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        bin,
        [cmd, "-"],
        { timeout: opts.timeoutMs ?? 20_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8", ...(opts.signal ? { signal: opts.signal } : {}) },
        (err, stdout, stderr) => {
          if (err) {
            if (opts.signal?.aborted) return reject(new ToolError("timeout", "Cancelled."));
            if ((err as NodeJS.ErrnoException).code === "ENOENT") {
              return reject(new ToolError("unsupported", "Azaris's helper is missing. Ask the owner to reinstall Azaris."));
            }
            if (stdout) {
              try {
                return resolve(parseHelperOutput(stdout));
              } catch (e) {
                return reject(e);
              }
            }
            return reject(helperFailure(cmd, err, stderr ?? ""));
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
}

/** FilesOptions.renameExclusive over the helper's rename-new (Node can't ask for it); throws like fs.rename. */
export function exclusiveRename(helper: HelperRunner): (from: string, to: string) => Promise<void> {
  return async (from, to) => {
    const { errno } = await helper("rename-new", { from, to });
    if (typeof errno !== "number") return;
    const code = Object.entries(os.constants.errno).find(([, n]) => n === errno)?.[0] ?? "EIO";
    throw Object.assign(new Error(`rename: ${code}`), { code: code === "EOPNOTSUPP" || code === "EINVAL" ? "ENOTSUP" : code });
  };
}
