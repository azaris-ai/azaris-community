// The MCP server Claude Code asks for permission through
// (--permission-prompt-tool mcp__azaris__approve):
// one tool, "approve", on 127.0.0.1 with a bearer token per run. Claude Code
// sends the tool it wants and its input; the answer is a PermissionResult as
// JSON text, {"behavior":"allow",…} or {"behavior":"deny","message":…}.
// Streamable HTTP with JSON replies only, so no SSE: a call stays open until
// the owner answers.
import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export type PermissionDecision = { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string };

export type PermissionHandler = (toolName: string, input: Record<string, unknown>) => Promise<PermissionDecision>;

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 4 << 20;

const APPROVE_TOOL = {
  name: "approve",
  description: "Asks the owner (on their Mac or phone) whether Claude Code may use a tool.",
  inputSchema: {
    type: "object",
    properties: {
      tool_name: { type: "string" },
      input: { type: "object" },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name", "input"],
  },
};

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class PermissionServer {
  private server: http.Server | null = null;
  private port = 0;
  private readonly handlers = new Map<string, PermissionHandler>();

  /** Starts listening (once); later calls are no-ops. */
  async start(): Promise<void> {
    if (this.server) return;
    const server = http.createServer((req, res) => void this.serve(req, res));
    // A call waits on a person: no Node request timeout.
    server.requestTimeout = 0;
    server.timeout = 0;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  /** A token and the --mcp-config JSON for one run; release() when it ends. */
  register(handler: PermissionHandler): { token: string; mcpConfig: string; release(): void } {
    if (!this.server) throw new Error("permission server not started");
    const token = randomBytes(32).toString("hex");
    this.handlers.set(token, handler);
    const mcpConfig = JSON.stringify({
      mcpServers: { azaris: { type: "http", url: `http://127.0.0.1:${this.port}/mcp`, headers: { Authorization: `Bearer ${token}` } } },
    });
    return { token, mcpConfig, release: () => void this.handlers.delete(token) };
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.handlers.clear();
    if (s) await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  private handlerFor(req: http.IncomingMessage): PermissionHandler | null {
    const m = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? "");
    if (!m) return null;
    for (const [token, h] of this.handlers) if (sameToken(token, m[1]!)) return h;
    return null;
  }

  private async serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reply = (status: number, body?: unknown) => {
      res.writeHead(status, body === undefined ? {} : { "Content-Type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.url !== "/mcp") return reply(404);
    const handler = this.handlerFor(req);
    if (!handler) return reply(401);
    if (req.method !== "POST") return reply(405);
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) return reply(413);
    }
    let msg: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw);
    } catch {
      return reply(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    if (msg.id === undefined || msg.id === null) return reply(202);
    const ok = (result: unknown) => reply(200, { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code: number, message: string) => reply(200, { jsonrpc: "2.0", id: msg.id, error: { code, message } });
    switch (msg.method) {
      case "initialize": {
        const asked = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
        return ok({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "azaris", version: "1" },
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: [APPROVE_TOOL] });
      case "tools/call": {
        const p = msg.params ?? {};
        if (p.name !== "approve") return fail(-32602, `unknown tool ${String(p.name)}`);
        const args = (typeof p.arguments === "object" && p.arguments !== null ? p.arguments : {}) as Record<string, unknown>;
        const toolName = typeof args.tool_name === "string" ? args.tool_name : "";
        const input = (typeof args.input === "object" && args.input !== null ? args.input : {}) as Record<string, unknown>;
        let decision: PermissionDecision;
        try {
          decision = toolName ? await handler(toolName, input) : { behavior: "deny", message: "No tool named." };
        } catch (err) {
          decision = { behavior: "deny", message: `Azaris couldn't ask the owner: ${(err as Error)?.message ?? String(err)}` };
        }
        return ok({ content: [{ type: "text", text: JSON.stringify(decision) }] });
      }
      default:
        return fail(-32601, `method not found: ${String(msg.method)}`);
    }
  }
}
