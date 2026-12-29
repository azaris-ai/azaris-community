import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createConsoleService } from "../src/hosting/console";
import type { ConsoleEvent } from "../src/shared/ipc";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A fake azarisd speaking the console verbs. */
async function daemon(role: "console" | "status" = "console") {
  const dir = mkdtempSync(path.join(tmpdir(), "azc-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const socketPath = path.join(dir, "d.sock");
  const calls: { verb: string; args?: Record<string, unknown> }[] = [];
  const server = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (c) => {
      buf += c.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const req = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        calls.push({ verb: req.verb, args: req.args });
        const ok = (result: unknown) => sock.write(JSON.stringify({ id: req.id, ok: true, result }) + "\n");
        const ev = (event: unknown) => sock.write(JSON.stringify({ id: req.id, event }) + "\n");
        switch (req.verb) {
          case "hello":
            ok({ protocol: 1, build: "dev", role });
            break;
          case "status":
            ok({
              build: "dev",
              mode: "unpaired",
              setup: { step: "done" },
              vm: "running",
              prepare: { state: "done" },
              agents: [{ id: "a1", name: "Office agent", slot: 1, rev: "r", health: "healthy" }],
            });
            break;
          case "agents.list":
            ok([{ id: "a1", name: "Office agent", kind: "host" }]);
            break;
          case "chat.send":
            ev({ type: "run", run_id: "run_1" });
            ev({ type: "event", event: "message.delta", data: { delta: "rea" } });
            ev({ type: "event", event: "message.delta", data: { delta: "dy" } });
            ev({ type: "event", event: "run.completed", data: { output: "ready" } });
            ok({ run_id: "run_1", final: "run.completed" });
            break;
          default:
            ok({ ok: true });
        }
      }
    });
  });
  await new Promise<void>((r) => server.listen(socketPath, r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { socketPath, calls };
}

describe("console service", () => {
  it("reports status and lists agents", async () => {
    const d = await daemon();
    const svc = createConsoleService({ socketPath: d.socketPath });
    cleanups.push(() => svc.close());
    await expect(svc.status()).resolves.toEqual({ reachable: true, role: "console", mode: "unpaired", vm: "running", agent: "healthy" });
    await expect(svc.agents()).resolves.toEqual([{ id: "a1", name: "Office agent", kind: "host" }]);
  });

  it("streams a chat turn as run, events, end", async () => {
    const d = await daemon();
    const svc = createConsoleService({ socketPath: d.socketPath });
    cleanups.push(() => svc.close());
    const events: ConsoleEvent[] = [];
    await svc.send("c1", "a1", "say ready", "console-x", (e) => events.push(e));
    expect(events.map((e) => (e.type === "event" ? e.event : e.type))).toEqual(["run", "message.delta", "message.delta", "run.completed", "end"]);
    expect(d.calls.find((c) => c.verb === "chat.send")?.args).toEqual({ agent_id: "a1", input: "say ready", session_id: "console-x" });
  });

  it("names the agent when answering an approval or stopping a run", async () => {
    const d = await daemon();
    const svc = createConsoleService({ socketPath: d.socketPath });
    cleanups.push(() => svc.close());
    await svc.approve("a1", "run_1", "once");
    await svc.stop("a1", "run_1");
    expect(d.calls.find((c) => c.verb === "chat.approve")?.args).toEqual({ agent_id: "a1", run_id: "run_1", choice: "once" });
    expect(d.calls.find((c) => c.verb === "chat.stop")?.args).toEqual({ agent_id: "a1", run_id: "run_1" });
  });

  it("an unreachable daemon is a status, not a throw; a failed send is an error event", async () => {
    const svc = createConsoleService({ socketPath: path.join(tmpdir(), "azaris-none.sock") });
    const st = await svc.status();
    expect(st.reachable).toBe(false);
    const events: ConsoleEvent[] = [];
    await svc.send("c1", "a1", "hi", "s", (e) => events.push(e));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ chatId: "c1", type: "error" });
  });
});
