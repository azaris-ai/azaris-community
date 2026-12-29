import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHostingService } from "../src/hosting/hosting";
import type { DaemonStatus, LoginItems } from "../src/hosting/daemonService";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A fake azarisd: hello, status and the hosting verbs. */
async function daemon() {
  const dir = mkdtempSync(path.join(tmpdir(), "azh-"));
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
        switch (req.verb) {
          case "hello":
            ok({ protocol: 1, build: "0.2.0", role: "console" });
            break;
          case "status":
            ok({
              build: "0.2.0",
              mode: "connected",
              setup: { step: "done" },
              vm: "running",
              prepare: { state: "done" },
              tunnel: { state: "connected", host_id: "h1" },
              agents: [{ id: "a1", name: "Ava", slot: 1, rev: "r", health: "healthy" }],
            });
            break;
          case "host.identity":
            ok({ public_key: "PUBKEY" });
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

function fakeApp(initial: DaemonStatus = "not-registered") {
  let status = initial;
  const app: LoginItems = {
    getLoginItemSettings: () => ({ status }),
    setLoginItemSettings: (s) => {
      status = s.openAtLogin ? "requires-approval" : "not-registered";
    },
  };
  return app;
}

const deviceInfo = async () => ({ name: "Office Mac mini", model: "Mac16,10", os: "macOS 26.3" });
const supported = () => ({ ok: true });

describe("hosting service", () => {
  it("says why a Mac can't host", async () => {
    const svc = createHostingService({ app: fakeApp(), socketPath: "/nonexistent", support: () => ({ ok: false, reason: "needs Apple silicon" }), openURL: async () => {}, deviceInfo });
    await expect(svc.get()).resolves.toMatchObject({ supported: false, reason: "needs Apple silicon", reachable: false });
  });

  it("registers the service and sends the owner to Login Items to approve it", async () => {
    const opened: string[] = [];
    const svc = createHostingService({ app: fakeApp(), socketPath: path.join(tmpdir(), "azaris-none.sock"), support: supported, openURL: async (u) => void opened.push(u), deviceInfo, freeBytes: () => 100e9 });
    const v = await svc.install();
    expect(v).toMatchObject({ supported: true, daemon: "requires-approval", reachable: false });
    expect(opened).toEqual(["x-apple.systempreferences:com.apple.LoginItems-Settings.extension"]);
  });

  it("won't start hosting on a Mac short of disk, but keeps a Mac that already hosts", async () => {
    const opened: string[] = [];
    const tight = createHostingService({ app: fakeApp(), socketPath: path.join(tmpdir(), "azaris-none.sock"), support: supported, openURL: async (u) => void opened.push(u), deviceInfo, freeBytes: () => 12e9 });
    const v = await tight.install();
    expect(v).toMatchObject({ supported: false, daemon: "not-registered" });
    expect(v.reason).toBe("This Mac needs at least 40 GB free to run agents; it has 11 GB. Free up some space, then try again.");
    expect(opened).toEqual([]);
    const hosting = createHostingService({ app: fakeApp("enabled"), socketPath: path.join(tmpdir(), "azaris-none.sock"), support: supported, openURL: async () => {}, deviceInfo, freeBytes: () => 3e9 });
    await expect(hosting.get()).resolves.toMatchObject({ supported: true, daemon: "enabled" });
  });

  it("reports the daemon, and drives identity, pairing and the image pull", async () => {
    const d = await daemon();
    const svc = createHostingService({ app: fakeApp("enabled"), socketPath: d.socketPath, support: supported, openURL: async () => {}, deviceInfo });
    cleanups.push(() => svc.close());
    const v = await svc.get();
    expect(v).toMatchObject({ supported: true, daemon: "enabled", reachable: true, role: "console", vm: "running", tunnel: { state: "connected" }, agents: [{ id: "a1", name: "Ava", health: "healthy" }] });
    await expect(svc.identity()).resolves.toEqual({ publicKey: "PUBKEY", name: "Office Mac mini", model: "Mac16,10", os: "macOS 26.3" });
    const host = "0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b";
    await svc.pair(host, "wss://devices.azaris.ai/v1/host-tunnel");
    const image = "nousresearch/hermes-agent@sha256:" + "a".repeat(64);
    await svc.prepare(image);
    expect(d.calls.find((c) => c.verb === "host.pair")?.args).toEqual({ host_id: host, tunnel_url: "wss://devices.azaris.ai/v1/host-tunnel" });
    expect(d.calls.find((c) => c.verb === "host.prepare")?.args).toEqual({ image });
  });

  it("says which host id this Mac has, and replaces it only when told the owner agreed", async () => {
    const d = await daemon();
    const svc = createHostingService({ app: fakeApp("enabled"), socketPath: d.socketPath, support: supported, openURL: async () => {}, deviceInfo });
    cleanups.push(() => svc.close());
    await expect(svc.pairedTo()).resolves.toBe("h1");
    const host = "0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b";
    await svc.pair(host, "wss://devices.azaris.ai/v1/host-tunnel", true);
    expect(d.calls.find((c) => c.verb === "host.pair")?.args).toMatchObject({ host_id: host, replace: true });
  });

  it("restarts a daemon left on an older build after an update, and only then", async () => {
    const d = await daemon();
    const svc = createHostingService({ app: fakeApp("enabled"), socketPath: d.socketPath, support: supported, openURL: async () => {}, deviceInfo });
    cleanups.push(() => svc.close());
    await expect(svc.restartIfStale("0.2.0")).resolves.toBe(false); // the fake daemon is 0.2.0
    await expect(svc.restartIfStale("0.2.1")).resolves.toBe(true);
    expect(d.calls.filter((c) => c.verb === "daemon.restart")).toHaveLength(1);
    const notInstalled = createHostingService({ app: fakeApp("not-registered"), socketPath: d.socketPath, support: supported, openURL: async () => {}, deviceInfo });
    await expect(notInstalled.restartIfStale("0.2.1")).resolves.toBe(false);
  });

  it("refuses a pairing or image that didn't come from us", async () => {
    const d = await daemon();
    const svc = createHostingService({ app: fakeApp("enabled"), socketPath: d.socketPath, support: supported, openURL: async () => {}, deviceInfo });
    cleanups.push(() => svc.close());
    await expect(svc.pair("not-a-uuid", "wss://x")).rejects.toThrow();
    await expect(svc.pair("0b6f2a4e-3c1d-4e5f-8a9b-0c1d2e3f4a5b", "http://devices.azaris.ai")).rejects.toThrow();
    await expect(svc.prepare("hermes:latest")).rejects.toThrow();
    expect(d.calls.some((c) => c.verb === "host.pair" || c.verb === "host.prepare")).toBe(false);
  });
});
