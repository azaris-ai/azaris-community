import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient, HostError } from "../src/hosting/hostClient";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A fake azarisd: answers each request line with reply(req). */
async function fakeDaemon(reply: (req: { id: string; verb: string; args?: unknown }, sock: net.Socket) => string | null) {
  const dir = mkdtempSync(path.join(tmpdir(), "azh-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const socketPath = path.join(dir, "d.sock");
  const lines: string[] = [];
  const server = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (c) => {
      buf += c.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        lines.push(line);
        const out = reply(JSON.parse(line), sock);
        if (out !== null) sock.write(out + "\n");
      }
    });
  });
  await new Promise<void>((r) => server.listen(socketPath, r));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return { socketPath, lines, server };
}

async function client(socketPath: string): Promise<HostClient> {
  const c = await HostClient.connect(socketPath);
  cleanups.push(() => c.close());
  return c;
}

describe("HostClient", () => {
  it("matches answers to requests by id, out of order", async () => {
    const held: { id: string; sock: net.Socket }[] = [];
    const d = await fakeDaemon((req, sock) => {
      if (req.verb === "slow") {
        held.push({ id: req.id, sock });
        return null;
      }
      return JSON.stringify({ id: req.id, ok: true, result: { verb: req.verb, args: req.args } });
    });
    const c = await client(d.socketPath);
    const slow = c.call("slow");
    await expect(c.call("echo", { a: 1 })).resolves.toEqual({ verb: "echo", args: { a: 1 } });
    held[0]!.sock.write(JSON.stringify({ id: held[0]!.id, ok: true, result: "late" }) + "\n");
    await expect(slow).resolves.toBe("late");
    expect(d.lines.map((l) => JSON.parse(l))).toEqual([
      { id: "1", verb: "slow" },
      { id: "2", verb: "echo", args: { a: 1 } },
    ]);
  });

  it("surfaces typed daemon errors and maps unknown codes to internal", async () => {
    const d = await fakeDaemon((req) =>
      JSON.stringify({ id: req.id, ok: false, error: req.verb === "chat" ? { code: "forbidden", message: "Only an administrator of this Mac can do that." } : { code: "weird" } }),
    );
    const c = await client(d.socketPath);
    await expect(c.call("chat")).rejects.toMatchObject({ code: "forbidden", message: "Only an administrator of this Mac can do that." });
    await expect(c.call("x")).rejects.toMatchObject({ code: "internal" });
  });

  it("a connection-level refusal fails every call, now and later", async () => {
    const d = await fakeDaemon((_req, sock) => {
      sock.end(JSON.stringify({ id: "", ok: false, error: { code: "forbidden", message: "This program isn't allowed to talk to the Azaris daemon." } }) + "\n");
      return null;
    });
    const c = await client(d.socketPath);
    let closed: HostError | null = null;
    c.onClose((e) => (closed = e));
    await expect(c.hello()).rejects.toMatchObject({ code: "forbidden" });
    await expect(c.status()).rejects.toMatchObject({ code: "forbidden" });
    expect(closed).toMatchObject({ code: "forbidden" });
  });

  it("times out, and reports a daemon that isn't running as unavailable", async () => {
    const d = await fakeDaemon(() => null);
    const c = await client(d.socketPath);
    await expect(c.call("status", undefined, { timeoutMs: 50 })).rejects.toMatchObject({ code: "timeout" });
    await expect(HostClient.connect(path.join(path.dirname(d.socketPath), "none.sock"))).rejects.toMatchObject({ code: "unavailable" });
  });

  it("fails pending calls when the daemon goes away", async () => {
    const d = await fakeDaemon((_req, sock) => {
      setTimeout(() => sock.destroy(), 10);
      return null;
    });
    const c = await client(d.socketPath);
    await expect(c.call("status")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("refuses to send an oversized request", async () => {
    const d = await fakeDaemon(() => null);
    const c = await client(d.socketPath);
    await expect(c.call("chat", { text: "x".repeat(8 << 20) })).rejects.toMatchObject({ code: "invalid" });
    expect(d.lines).toEqual([]);
  });
});

// Against the real daemon when AZARISD_BIN points at a dev build
// (go build -tags azarisd_dev ./cmd/azarisd); skipped otherwise.
describe.skipIf(!process.env.AZARISD_BIN)("HostClient ↔ azarisd (dev build)", () => {
  it("hello and status round-trip", async () => {
    const { spawn } = await import("node:child_process");
    const dir = mkdtempSync(path.join(tmpdir(), "azd-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const socketPath = path.join(dir, "d.sock");
    const proc = spawn(process.env.AZARISD_BIN!, ["-socket", socketPath, "-dev-requirement", "always", "-dev-skip-fuses"], { stdio: "ignore" });
    cleanups.push(() => void proc.kill());
    let c: HostClient | null = null;
    for (let i = 0; i < 100 && !c; i++) {
      c = await HostClient.connect(socketPath).catch(() => null);
      if (!c) await new Promise((r) => setTimeout(r, 50));
    }
    expect(c).not.toBeNull();
    cleanups.push(() => c!.close());
    const hello = await c!.hello();
    expect(hello.protocol).toBe(1);
    expect(["status", "console"]).toContain(hello.role);
    await expect(c!.status()).resolves.toEqual({ build: "dev", mode: "unpaired", runtime: "not_installed" });
    await expect(c!.call("run_shell")).rejects.toMatchObject({ code: "unknown_verb" });
  });
});

describe("HostClient streaming", () => {
  it("delivers events in order, then the result; events reset the idle timer", async () => {
    const d = await fakeDaemon((req, sock) => {
      let i = 0;
      const tick = setInterval(() => {
        i++;
        if (i <= 3) sock.write(JSON.stringify({ id: req.id, event: { n: i } }) + "\n");
        else {
          clearInterval(tick);
          sock.write(JSON.stringify({ id: req.id, ok: true, result: { total: 3 } }) + "\n");
        }
      }, 100);
      return null;
    });
    const c = await client(d.socketPath);
    const seen: unknown[] = [];
    // 3 events 100 ms apart with a 250 ms idle timeout: only resets keep it alive.
    const out = await c.callStream<{ total: number }>("chat.send", { input: "hi" }, (e) => seen.push(e), { idleTimeoutMs: 250 });
    expect(out).toEqual({ total: 3 });
    expect(seen).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it("an idle stream times out", async () => {
    const d = await fakeDaemon(() => null);
    const c = await client(d.socketPath);
    await expect(c.callStream("chat.send", {}, () => {}, { idleTimeoutMs: 40 })).rejects.toMatchObject({ code: "timeout" });
  });
});
