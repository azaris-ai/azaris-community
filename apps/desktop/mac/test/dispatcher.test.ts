import { describe, expect, it, vi } from "vitest";
import type { ActivityEntry } from "../src/access/activity";
import type { ApproveResult } from "../src/access/approvals";
import { CHROME_UNAVAILABLE_MESSAGE, handleCall, LiveCalls, PAUSED_MESSAGE, SCREEN_OFF_MESSAGE, summarizeArgs, type DispatcherDeps } from "../src/access/dispatcher";
import { parseCallFrame, ToolError, type CallFrame } from "../src/access/protocol";

function call(over: Partial<CallFrame> = {}): CallFrame {
  return { type: "call", id: "c1", agent_id: "a1", agent_name: "Azaris", tool: "local_files_list", args: { path: "~" }, deadline_ms: 600_000, ...over };
}

function deps(over: Partial<DispatcherDeps> = {}): DispatcherDeps & { logs: ActivityEntry[] } {
  const logs: ActivityEntry[] = [];
  return {
    logs,
    isPaused: () => false,
    capabilities: () => ["local_files_list", "local_files_read"],
    executors: {
      local_files_list: async () => [{ type: "text", text: "dir\t-\t2026-01-01T00:00:00.000Z\t~/Desktop" }],
      local_files_read: async () => {
        throw new ToolError("forbidden_path", "nope");
      },
    },
    approve: async () => ({ outcome: "allow", decision: "asked" }),
    log: (e) => logs.push(e),
    ...over,
  };
}

describe("handleCall", () => {
  it("call → ok result with content blocks", async () => {
    const d = deps();
    const r = await handleCall(call(), d);
    expect(r).toEqual({ type: "result", id: "c1", ok: true, content: [{ type: "text", text: "dir\t-\t2026-01-01T00:00:00.000Z\t~/Desktop" }] });
    expect(JSON.stringify(r)).toBe('{"type":"result","id":"c1","ok":true,"content":[{"type":"text","text":"dir\\t-\\t2026-01-01T00:00:00.000Z\\t~/Desktop"}]}');
    expect(d.logs).toHaveLength(1);
    expect(d.logs[0]).toMatchObject({ agent_name: "Azaris", tool: "local_files_list", args: 'path="~"', outcome: "ok" });
  });

  it("ends with whoever asked, and never runs what they gave up on", async () => {
    const stop = new AbortController();
    let ran = false;
    const d = deps({
      executors: {
        local_files_list: async (_args, ctx) => {
          if ((await ctx.approve({} as never)) === "allow") ran = true;
          return [];
        },
      },
      // The owner's yes comes after the agent was stopped.
      approve: async () => (stop.abort(), { outcome: "allow", decision: "asked" }),
    });
    expect(await handleCall(call(), d, stop.signal)).toMatchObject({ ok: false, error: { message: "This was stopped." } });
    expect(ran).toBe(false);
    expect(await handleCall(call(), d, stop.signal)).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(d.logs).toHaveLength(2);
  });

  it("ToolError → ok:false with its code", async () => {
    const d = deps();
    const r = await handleCall(call({ tool: "local_files_read" }), d);
    expect(r).toEqual({ type: "result", id: "c1", ok: false, error: { code: "forbidden_path", message: "nope" } });
    expect(d.logs[0]?.outcome).toBe("forbidden_path");
  });

  it("unknown tool → unsupported", async () => {
    const r = await handleCall(call({ tool: "local_shell" }), deps());
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported" } });
  });

  it("tool not in capabilities → unsupported", async () => {
    const r = await handleCall(call(), deps({ capabilities: () => ["local_files_read"] }));
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported" } });
  });

  it("a text message's words never reach the activity log", () => {
    expect(summarizeArgs({ chat: 4, text: "meet at 6" })).toBe("chat=4 text=<9 chars>");
    expect(summarizeArgs({ path: "~/a", content: "my diary" })).toBe('path="~/a" content=<8 chars>');
    expect(summarizeArgs({ command: "git status && ls -la" })).toBe('command="git status && ls -la"');
    const made = "example-not-real";
    for (const [before, after] of [
      ["curl -H 'Authorization: Bearer ", "' x.com"],
      ["API_KEY=", " make"],
      ["mysql --password ", ""],
      ["git clone https://me:", "@x.com/r"],
      ["echo sk-proj-", ""],
      ["curl 'x.com?token=", "&n=1'"],
    ])
      expect(summarizeArgs({ command: `${before}${made}${after}` })).not.toContain(made);
  });

  it("a call macOS refused for a permission tells main which one; the owner's no doesn't", async () => {
    const seen: string[] = [];
    const d = deps({
      capabilities: () => ["local_messages_list", "local_files_write"],
      executors: {
        local_messages_list: async () => {
          throw new ToolError("denied", "Full Disk Access is off for Azaris, so it can't read Messages.");
        },
        local_files_write: async () => {
          throw new ToolError("denied", "The owner declined on their Mac.");
        },
      },
      onPermissionMissing: (kind, agent) => void seen.push(`${kind}:${agent}`),
    });
    await handleCall(call({ tool: "local_messages_list" }), d);
    await handleCall(call({ tool: "local_files_write" }), d);
    expect(seen).toEqual(["fullDiskAccess:Azaris"]);
  });

  it("a switched-off group names its switch", async () => {
    const d = deps({ executors: { local_messages_list: async () => [] } });
    const r = await handleCall(call({ tool: "local_messages_list" }), d);
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported", message: expect.stringMatching(/^Messages is off on this Mac/) } });
  });

  it("screen tool with Screen control off → says where to turn it on", async () => {
    const r = await handleCall(call({ tool: "local_screen_click" }), deps());
    expect(r).toMatchObject({ ok: false, error: { code: "unsupported", message: SCREEN_OFF_MESSAGE } });
  });

  it("paused → denied with the owner message, executor not run", async () => {
    const exec = vi.fn(async () => [{ type: "text" as const, text: "x" }]);
    const d = deps({ isPaused: () => true, executors: { local_files_list: exec } });
    const r = await handleCall(call(), d);
    expect(r).toEqual({ type: "result", id: "c1", ok: false, error: { code: "denied", message: PAUSED_MESSAGE } });
    expect(PAUSED_MESSAGE).toBe("The owner has paused Azaris access on this Mac.");
    expect(exec).not.toHaveBeenCalled();
    expect(d.logs[0]?.outcome).toBe("denied");
  });

  it("deadline → timeout", async () => {
    const slow = () => new Promise<never>(() => undefined);
    const r = await handleCall(call({ deadline_ms: 30 }), deps({ executors: { local_files_list: slow } }));
    expect(r).toMatchObject({ id: "c1", ok: false, error: { code: "timeout" } });
  });

  it("unexpected throw → internal", async () => {
    const r = await handleCall(call(), deps({ executors: { local_files_list: async () => { throw new Error("boom"); } } }));
    expect(r).toMatchObject({ ok: false, error: { code: "internal" } });
  });

  describe("pausing or switching a tool off while a call runs", () => {
    const running = (over: Partial<DispatcherDeps> = {}) => {
      const s = { paused: false, on: ["local_files_list", "local_files_read"], aborted: false };
      const live = new LiveCalls();
      const enforce = () => live.stopUnless((tool) => !s.paused && s.on.includes(tool));
      const exec = (_a: Record<string, unknown>, ctx: { signal: AbortSignal }) =>
        new Promise<never>(() => ctx.signal.addEventListener("abort", () => (s.aborted = true)));
      const d = deps({ live, isPaused: () => s.paused, capabilities: () => s.on, executors: { local_files_list: exec }, ...over });
      return { s, d, enforce };
    };

    it("ends it, saying which it was", async () => {
      const a = running();
      const paused = handleCall(call(), a.d);
      a.s.paused = true;
      a.enforce();
      expect(await paused).toMatchObject({ ok: false, error: { code: "denied", message: PAUSED_MESSAGE } });
      expect(a.s.aborted).toBe(true);
      const b = running();
      const off = handleCall(call(), b.d);
      b.s.on = ["local_files_read"];
      b.enforce();
      expect(await off).toMatchObject({ ok: false, error: { code: "unsupported", message: expect.stringMatching(/^Read files is off on this Mac/) } });
    });

    it("leaves the calls the change doesn't touch, and forgets finished ones", async () => {
      const { s, d, enforce } = running({ executors: { local_files_list: async () => (await new Promise((r) => setTimeout(r, 20)), [{ type: "text", text: "done" }]) } });
      const p = handleCall(call(), d);
      s.on = ["local_files_list"];
      enforce();
      expect(await p).toMatchObject({ ok: true });
      s.on = [];
      expect(enforce).not.toThrow();
    });

    it("an Allow (or a stored rule) that lands afterwards does nothing", async () => {
      for (const change of [(s: { paused: boolean }) => (s.paused = true), (s: { on: string[] }) => (s.on = [])]) {
        let wrote = false;
        const t = running({
          executors: {
            local_files_list: async (_a, ctx) => {
              if ((await ctx.approve({ action: "Save", summary: "x" })) === "allow") wrote = true;
              return [{ type: "text", text: "saved" }];
            },
          },
        });
        // Not enforced: the answer itself has to notice.
        const r = await handleCall(call(), { ...t.d, approve: async () => (change(t.s as never), { outcome: "allow", decision: "allowed-by-rule" }) });
        expect(r.ok).toBe(false);
        expect(wrote).toBe(false);
      }
    });
  });

  it("ctx.signal aborts at the deadline", async () => {
    let aborted = false;
    const exec = (_a: Record<string, unknown>, ctx: { signal: AbortSignal }) =>
      new Promise<never>(() => ctx.signal.addEventListener("abort", () => (aborted = true)));
    const r = await handleCall(call({ deadline_ms: 20 }), deps({ executors: { local_files_list: exec } }));
    expect(r).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(aborted).toBe(true);
  });

  it("an approval deny → denied, logged with decision declined", async () => {
    const d = deps({
      approve: async (): Promise<ApproveResult> => ({ outcome: "deny", decision: "declined" }),
      executors: {
        local_files_list: async (_args, ctx) => {
          const o = await ctx.approve({ action: "Save a file", summary: "~/Desktop/a.txt" });
          if (o !== "allow") throw new ToolError("denied", 'The owner declined "Save a file" on ~/Desktop/a.txt.');
          return [];
        },
      },
    });
    const r = await handleCall(call(), d);
    expect(r).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(d.logs[0]).toMatchObject({ outcome: "denied", decision: "declined" });
  });

  it("an approval timeout → timeout, logged with decision timeout", async () => {
    const d = deps({
      approve: async (): Promise<ApproveResult> => ({ outcome: "timeout", decision: "timeout" }),
      executors: {
        local_files_list: async (_args, ctx) => {
          await ctx.approve({ action: "Save a file", summary: "x" });
          throw new ToolError("timeout", "The owner didn't answer the approval on their Mac within 2 minutes.");
        },
      },
    });
    const r = await handleCall(call(), d);
    expect(r).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(d.logs[0]).toMatchObject({ outcome: "timeout", decision: "timeout" });
  });

  it("passes agent identity and the call signal to approve", async () => {
    const approve = vi.fn(async (): Promise<ApproveResult> => ({ outcome: "allow", decision: "allowed-by-rule" }));
    const d = deps({
      approve,
      executors: { local_files_list: async (_a, ctx) => (await ctx.approve({ action: "x", summary: "y" }), [{ type: "text", text: ctx.agentName }]) },
    });
    const r = await handleCall(call(), d);
    expect(r).toMatchObject({ ok: true, content: [{ text: "Azaris" }] });
    expect(approve).toHaveBeenCalledWith({ agentId: "a1", agentName: "Azaris", tool: "local_files_list" }, { action: "x", summary: "y" }, expect.any(AbortSignal));
    expect(d.logs[0]).toMatchObject({ outcome: "ok", decision: "allowed-by-rule" });
  });

  it("free tools log no decision", async () => {
    const d = deps();
    await handleCall(call(), d);
    expect(d.logs[0]!.decision).toBeUndefined();
  });

  it("a browser tool without Chrome → unsupported with the install hint", async () => {
    const r = await handleCall(call({ tool: "local_browser_click" }), deps());
    expect(r).toEqual({ type: "result", id: "c1", ok: false, error: { code: "unsupported", message: CHROME_UNAVAILABLE_MESSAGE } });
  });

  it("summarizeArgs never logs presigned URLs", () => {
    const s = summarizeArgs({ path: "~/a", upload: { url: "https://t3.storage.dev/x?X-Amz-Signature=secret", max_bytes: 5 } });
    expect(s).not.toContain("secret");
    expect(s).toContain('path="~/a"');
  });

  it("summarizeArgs truncates", () => {
    expect(summarizeArgs({ path: "~/a", max_bytes: 10 })).toBe('path="~/a" max_bytes=10');
    expect(summarizeArgs({ path: "x".repeat(1000) }).length).toBe(300);
  });
});

describe("parseCallFrame", () => {
  it("parses a call frame", () => {
    const f = parseCallFrame('{"type":"call","id":"u1","agent_id":"a","agent_name":"Ann","tool":"local_files_list","args":{"path":""},"deadline_ms":600000}');
    expect(f).toEqual({ type: "call", id: "u1", agent_id: "a", agent_name: "Ann", tool: "local_files_list", args: { path: "" }, deadline_ms: 600000 });
  });
  it("ignores non-call frames and junk", () => {
    expect(parseCallFrame("nope")).toBeNull();
    expect(parseCallFrame('{"type":"ping"}')).toBeNull();
    expect(parseCallFrame('{"type":"call"}')).toBeNull();
  });
  it("flags a call with bad args so it can be answered invalid", () => {
    expect(parseCallFrame('{"type":"call","id":"x","tool":"t","args":[1]}')).toEqual({ type: "bad_call", id: "x" });
  });
  it("defaults a missing deadline to 10 min", () => {
    expect(parseCallFrame('{"type":"call","id":"x","tool":"t"}')).toMatchObject({ deadline_ms: 600000, args: {} });
  });
});
