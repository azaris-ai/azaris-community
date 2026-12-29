// Tunnel frame shapes. JSON text, one object per frame.

export type ErrorCode = "denied" | "invalid" | "not_found" | "forbidden_path" | "timeout" | "internal" | "unsupported";

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface HelloFrame {
  type: "hello";
  capabilities: string[];
  device_name: string;
  app_version: string;
  os: string;
  /** Shared folders in display form ("~/Desktop"). */
  roots?: string[];
}

export interface CallFrame {
  type: "call";
  id: string;
  agent_id: string;
  agent_name: string;
  tool: string;
  args: Record<string, unknown>;
  deadline_ms: number;
}

export type ResultFrame =
  | { type: "result"; id: string; ok: true; content: ContentBlock[] }
  | { type: "result"; id: string; ok: false; error: { code: ErrorCode; message: string } };

/** Thrown by executors; becomes an ok:false result with this code. */
export class ToolError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function helloFrame(capabilities: string[], deviceName: string, appVersion: string, os: string, roots?: string[]): HelloFrame {
  return { type: "hello", capabilities, device_name: deviceName, app_version: appVersion, os, ...(roots ? { roots } : {}) };
}

export function okResult(id: string, content: ContentBlock[]): ResultFrame {
  return { type: "result", id, ok: true, content };
}

export function errorResult(id: string, code: ErrorCode, message: string): ResultFrame {
  return { type: "result", id, ok: false, error: { code, message } };
}

/** Parses a server→client frame; returns null for anything that isn't a well-formed call. */
export function parseCallFrame(raw: string): CallFrame | { type: "bad_call"; id: string } | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (o.type !== "call") return null;
  if (typeof o.id !== "string" || o.id === "") return null;
  if (typeof o.tool !== "string") return { type: "bad_call", id: o.id };
  const args = o.args === undefined || o.args === null ? {} : o.args;
  if (typeof args !== "object" || Array.isArray(args)) return { type: "bad_call", id: o.id };
  const deadline = typeof o.deadline_ms === "number" && Number.isFinite(o.deadline_ms) && o.deadline_ms > 0 ? o.deadline_ms : 600_000;
  return {
    type: "call",
    id: o.id,
    agent_id: typeof o.agent_id === "string" ? o.agent_id : "",
    agent_name: typeof o.agent_name === "string" ? o.agent_name : "",
    tool: o.tool,
    args: args as Record<string, unknown>,
    deadline_ms: deadline,
  };
}
