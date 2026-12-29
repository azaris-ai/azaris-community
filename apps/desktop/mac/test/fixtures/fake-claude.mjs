// A stand-in for `claude -p --output-format stream-json` in tests: reads the
// prompt from stdin, asks the --permission-prompt-tool server (from
// --mcp-config, a file) whether it may run `npm test`, and reports what happened the
// way Claude Code's stream-json does. FAKE_CLAUDE=fail exits with an error.
import { readFileSync, statSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const at = (flag) => args[args.indexOf(flag) + 1];
const session = "11111111-2222-4333-8444-555555555555";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");

let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;

if (process.env.FAKE_CLAUDE === "fail") {
  process.stderr.write("Error: not logged in\n");
  process.exit(1);
}

out({ type: "system", subtype: "init", session_id: session, cwd: process.cwd(), model: "fake" });
out({ type: "assistant", session_id: session, parent_tool_use_id: null, message: { content: [{ type: "text", text: `Working on: ${prompt}` }] } });
out({ type: "assistant", session_id: session, parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: `${process.cwd()}/hello.txt`, content: "hi" } }] } });
writeFileSync("hello.txt", "hi");

const config = JSON.parse(readFileSync(at("--mcp-config"), "utf8"));
const cfg = config.mcpServers.azaris;
const mode = (statSync(at("--mcp-config")).mode & 0o777).toString(8);
const onLine = process.argv.some((a) => Object.values(cfg.headers).some((h) => a.includes(h.replace(/^Bearer /, ""))));
const call = async (method, params, id) => {
  const res = await fetch(cfg.url, { method: "POST", headers: { ...cfg.headers, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  return res.json();
};
await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } }, 1);
const listed = await call("tools/list", {}, 2);
const tool = at("--permission-prompt-tool");
const answer = await call("tools/call", { name: listed.result.tools[0].name, arguments: { tool_name: "Bash", input: { command: "npm test" }, tool_use_id: "t2" } }, 3);
const decision = JSON.parse(answer.result.content[0].text);
out({ type: "assistant", session_id: session, parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } });
out({
  type: "result",
  subtype: "success",
  is_error: false,
  session_id: session,
  num_turns: 3,
  duration_ms: 1200,
  result: `Wrote hello.txt. npm test: ${decision.behavior}${decision.message ? ` (${decision.message})` : ""}. Tool: ${tool}. Resume: ${args.includes("--resume") ? at("--resume") : "none"}. Config: ${mode}, token on the command line: ${onLine}.`,
  permission_denials: decision.behavior === "deny" ? [{ tool_name: "Bash" }] : [],
});
