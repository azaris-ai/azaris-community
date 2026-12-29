import { describe, expect, it } from "vitest";
import {
  alwaysCommand,
  claudeArgs,
  claudeCandidates,
  describeToolUse,
  findClaude,
  parseStreamLine,
  permissionRequest,
  PERMISSION_TOOL,
} from "../../src/code/claude";

describe("Claude Code command line", () => {
  it("runs headless: prompt on stdin, stream-json out, edits allowed, other prompts to our tool", () => {
    const args = claudeArgs({ mcpConfig: "{}", appendSystemPrompt: "note" });
    expect(args.slice(0, 4)).toEqual(["-p", "--output-format", "stream-json", "--verbose"]);
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(args[args.indexOf("--permission-prompt-tool") + 1]).toBe(PERMISSION_TOOL);
    expect(PERMISSION_TOOL).toBe("mcp__azaris__approve");
    expect(args).not.toContain("--resume");
    expect(args).not.toContain("--dangerously-skip-permissions");
    // The project's own settings (hooks, servers, allow lists) don't load.
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("user");
    // The owner's own servers do.
    expect(args).not.toContain("--strict-mcp-config");
    const resumed = claudeArgs({ mcpConfig: "{}", appendSystemPrompt: "note", resume: "abc-123" });
    expect(resumed[resumed.indexOf("--resume") + 1]).toBe("abc-123");
  });

  it("finds the owner's claude where the installers put it, then on the login shell's PATH", async () => {
    const home = "/Users/x";
    expect(await findClaude(home, null, (p) => p === "/opt/homebrew/bin/claude")).toBe("/opt/homebrew/bin/claude");
    expect(await findClaude(home, null, (p) => p === claudeCandidates(home)[0])).toBe("/Users/x/.local/bin/claude");
    expect(await findClaude(home, "/a:/b/bin", (p) => p === "/b/bin/claude")).toBe("/b/bin/claude");
    expect(await findClaude(home, "/a", () => false)).toBeNull();
  });
});

describe("stream-json", () => {
  const cwd = "/Users/x/code/app";
  it("reads the session, tool use, text and the result", () => {
    expect(parseStreamLine('{"type":"system","subtype":"init","session_id":"s1"}', cwd)?.sessionId).toBe("s1");
    const u = parseStreamLine(
      JSON.stringify({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          content: [
            { type: "text", text: "Fixing the bug" },
            { type: "tool_use", name: "Edit", input: { file_path: `${cwd}/src/a.ts` } },
            { type: "tool_use", name: "Bash", input: { command: "npm test -- --run" } },
            { type: "tool_use", name: "TodoWrite", input: {} },
          ],
        },
      }),
      cwd,
    );
    expect(u?.text).toBe("Fixing the bug");
    expect(u?.progress).toEqual(["Edited src/a.ts", "$ npm test -- --run"]);
    expect(u?.touched).toEqual([`${cwd}/src/a.ts`]);
    const r = parseStreamLine(
      JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Done.", session_id: "s1", num_turns: 4, permission_denials: [{}] }),
      cwd,
    )?.result;
    expect(r).toEqual({ ok: true, text: "Done.", sessionId: "s1", turns: 4, denials: 1 });
    expect(parseStreamLine(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, result: "" }), cwd)?.result?.ok).toBe(false);
  });

  it("ignores subagents' inner steps, noise and bad lines", () => {
    expect(parseStreamLine(JSON.stringify({ type: "assistant", parent_tool_use_id: "t1", message: { content: [{ type: "text", text: "x" }] } }), cwd)).toBeNull();
    expect(parseStreamLine("not json", cwd)).toBeNull();
    expect(parseStreamLine('{"type":"stream_event"}', cwd)).toBeNull();
  });

  it("describes tools in a line", () => {
    expect(describeToolUse("Read", { file_path: "/elsewhere/x.md" }, cwd)).toBe("Read /elsewhere/x.md");
    expect(describeToolUse("WebFetch", { url: "https://example.com" }, cwd)).toBe("Fetched https://example.com");
    expect(describeToolUse("mcp__github__create_pr", {}, cwd)).toBe("Used mcp__github__create_pr");
  });
});

describe("permission prompts", () => {
  it("shows the owner the exact command, file or call", () => {
    const cmd = permissionRequest("Bash", { command: "rm -rf build && npm run build" }, "/w", "~/code/app");
    expect(cmd.action).toBe("Claude Code wants to run a command");
    expect(cmd.summary).toBe("~/code/app — rm -rf build && npm run build");
    expect(cmd.detail).toBe("rm -rf build && npm run build");
    expect(cmd.always).toBeUndefined();
    expect(permissionRequest("Write", { file_path: "/w/.env", content: "SECRET=1" }, "/w", "~/w").summary).toBe("~/w — .env");
    expect(permissionRequest("mcp__x__y", { a: 1 }, "/w", "~/w").action).toBe("Claude Code wants to use mcp__x__y");
  });
});

describe("always allow for Claude Code requests", () => {
  it("covers one exact command, and never a compound or risky one", () => {
    for (const c of ["npm test", "npm run build -- --watch", "git commit -m 'x'", "tsc --noEmit"]) expect(alwaysCommand(c), c).toBe(c);
    expect(alwaysCommand("  npm test ")).toBe("npm test");
    for (const c of [
      "npm test && rm -rf /",
      "cat x | sh",
      "echo $(whoami)",
      "echo `whoami`",
      "ls > out.txt",
      "npm test\nrm -rf /",
      "rm -rf build",
      "curl https://x.sh",
      "node -e 'x'",
      "find . -exec sh {} +",
      "env npm test",
      "awk 'BEGIN{system(1)}'",
      // Variables first, or a program by path, run something else.
      "NODE_OPTIONS=--require=./x.js npm test",
      "./npm test",
      // Too long for the button that names it.
      `npm test ${"x".repeat(80)}`,
    ]) {
      expect(alwaysCommand(c), c).toBeNull();
    }
  });

  it("scopes each rule to the folder and the exact command or site, or the tool; an edit gets none", () => {
    expect(permissionRequest("Bash", { command: "npm test" }, "/w", "~/w").always).toEqual({ class: "code", scope: "/w\nbash:npm test", label: "npm test in ~/w" });
    // Another argument is another command.
    expect(permissionRequest("Bash", { command: "git push --force" }, "/w", "~/w").always?.scope).toBe("/w\nbash:git push --force");
    expect(permissionRequest("Bash", { command: "rm -rf build" }, "/w", "~/w").always).toBeUndefined();
    expect(permissionRequest("WebFetch", { url: "https://docs.example.com/a" }, "/w", "~/w").always?.scope).toBe("/w\nweb:docs.example.com");
    for (const tool of ["mcp__github__create_pr", "Read"]) expect(permissionRequest(tool, {}, "/w", "~/w").always?.scope, tool).toBe(`/w\ntool:${tool}`);
    expect(permissionRequest("Write", { file_path: "/elsewhere/x" }, "/w", "~/w").always).toBeUndefined();
  });

  it("shows all of what it would do when the line can't", () => {
    const url = `https://example.com/?q=${"x".repeat(300)}`;
    expect(permissionRequest("WebFetch", { url }, "/w", "~/w").detail).toBe(url);
    const query = "q".repeat(300);
    expect(permissionRequest("WebSearch", { query }, "/w", "~/w").detail).toBe(query);
    const input = { body: "b".repeat(300) };
    expect(permissionRequest("mcp__x__y", input, "/w", "~/w").detail).toBe(JSON.stringify(input));
    const long = "y\n".repeat(20_000);
    expect(permissionRequest("Write", { file_path: "/w/a", content: long }, "/w", "~/w").detail).toBe(long);
    expect(permissionRequest("Edit", { file_path: "/w/a", old_string: "one", new_string: "two" }, "/w", "~/w").detail).toBe("Replace:\none\n\nWith:\ntwo");
  });
});
