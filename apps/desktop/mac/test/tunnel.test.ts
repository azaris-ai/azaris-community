import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { generateDeviceKeys, signaturePayload, verifyPayload } from "../src/access/deviceIdentity";
import { errorResult, helloFrame, okResult, type CallFrame } from "../src/access/protocol";
import { parseServerTime, TunnelClient, tunnelUrl, type TunnelState } from "../src/access/tunnel";

type Upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

const keys = generateDeviceKeys();
let server: Server | null = null;
let wss: WebSocketServer | null = null;
let client: TunnelClient | null = null;

afterEach(async () => {
  client?.stop();
  client = null;
  for (const c of wss?.clients ?? []) c.terminate();
  wss?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

async function listen(onUpgrade: Upgrade): Promise<string> {
  server = createServer();
  wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", onUpgrade);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function reject(socket: Duplex, status: number, body: object): void {
  const text = JSON.stringify(body);
  // The client may hang up first, and Node leaves an upgraded socket without a listener for that.
  socket.on("error", () => undefined);
  socket.end(`HTTP/1.1 ${status} X\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`);
}

function accept(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<WebSocket> {
  return new Promise((r) => wss!.handleUpgrade(req, socket, head, (ws) => r(ws)));
}

function makeClient(url: string, over: Partial<ConstructorParameters<typeof TunnelClient>[0]> = {}) {
  const states: TunnelState[] = [];
  const c = new TunnelClient({
    devgwUrl: url,
    deviceId: "dev-1",
    appVersion: "0.1.0",
    privateKey: keys.privateKey,
    hello: () => helloFrame(["local_files_list", "local_files_read"], "Test Mac", "0.1.0", "macOS 26.0"),
    onCall: async (call: CallFrame) => okResult(call.id, [{ type: "text", text: `ran ${call.tool}` }]),
    onState: (s) => states.push(s),
    random: () => 0,
    supersededMinMs: 150,
    ...over,
  });
  client = c;
  return { c, states };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe("tunnelUrl", () => {
  it("maps https→wss and appends /v1/tunnel", () => {
    expect(tunnelUrl("https://devices.beta.azaris.ai")).toBe("wss://devices.beta.azaris.ai/v1/tunnel");
    expect(tunnelUrl("https://devices.beta.azaris.ai/")).toBe("wss://devices.beta.azaris.ai/v1/tunnel");
    expect(tunnelUrl("http://localhost:8080")).toBe("ws://localhost:8080/v1/tunnel");
    expect(tunnelUrl("wss://x.example/base")).toBe("wss://x.example/base/v1/tunnel");
  });
});

describe("parseServerTime", () => {
  it("accepts unix seconds, ms, numeric strings and ISO", () => {
    expect(parseServerTime(1759250000)).toBe(1759250000000);
    expect(parseServerTime(1759250000123)).toBe(1759250000123);
    expect(parseServerTime("1759250000")).toBe(1759250000000);
    expect(parseServerTime("2025-09-30T16:33:20Z")).toBe(Date.parse("2025-09-30T16:33:20Z"));
    expect(parseServerTime(undefined)).toBeNull();
  });
});

describe("TunnelClient", () => {
  it("handshake headers verify, hello is the first frame, call → result", async () => {
    let headers: IncomingMessage["headers"] = {};
    let serverWs: WebSocket | null = null;
    const frames: unknown[] = [];
    const url = await listen(async (req, socket, head) => {
      headers = req.headers;
      expect(req.url).toBe("/v1/tunnel");
      serverWs = await accept(req, socket, head);
      serverWs.on("message", (d) => frames.push(JSON.parse(String(d))));
    });
    const { c, states } = makeClient(url);
    c.start();
    await until(() => frames.length >= 1);
    expect(headers["x-azaris-device"]).toBe("dev-1");
    expect(headers["x-azaris-app-version"]).toBe("0.1.0");
    expect(headers["x-azaris-nonce"]).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const ts = Number(headers["x-azaris-ts"]);
    expect(Math.abs(ts - Date.now() / 1000)).toBeLessThan(5);
    const payload = signaturePayload("dev-1", String(headers["x-azaris-ts"]), String(headers["x-azaris-nonce"]));
    expect(verifyPayload(keys.publicKey, payload, String(headers["x-azaris-sig"]))).toBe(true);
    expect(frames[0]).toEqual({ type: "hello", capabilities: ["local_files_list", "local_files_read"], device_name: "Test Mac", app_version: "0.1.0", os: "macOS 26.0" });
    expect(states.some((s) => s.status === "connected")).toBe(true);

    serverWs!.send(JSON.stringify({ type: "call", id: "u-1", agent_id: "a", agent_name: "Ann", tool: "local_files_list", args: { path: "" }, deadline_ms: 600000 }));
    await until(() => frames.length >= 2);
    expect(frames[1]).toEqual({ type: "result", id: "u-1", ok: true, content: [{ type: "text", text: "ran local_files_list" }] });

    serverWs!.send(JSON.stringify({ type: "call", id: "u-2", tool: "x", args: [] }));
    await until(() => frames.length >= 3);
    expect(frames[2]).toEqual(errorResult("u-2", "invalid", "Malformed call frame."));

    c.sendHello();
    await until(() => frames.length >= 4);
    expect(frames[3]).toMatchObject({ type: "hello" });
  });

  it("redials after a normal close with a fresh nonce", async () => {
    const nonces: string[] = [];
    const url = await listen(async (req, socket, head) => {
      nonces.push(String(req.headers["x-azaris-nonce"]));
      const ws = await accept(req, socket, head);
      if (nonces.length === 1) ws.close(1011, "restart");
    });
    const { c } = makeClient(url);
    c.start();
    await until(() => nonces.length >= 2);
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  it("never redials after 4401", async () => {
    let dials = 0;
    const url = await listen(async (req, socket, head) => {
      dials++;
      const ws = await accept(req, socket, head);
      ws.close(4401, "revoked");
    });
    const { c, states } = makeClient(url);
    c.start();
    await until(() => states.some((s) => s.status === "revoked"));
    await new Promise((r) => setTimeout(r, 200));
    expect(dials).toBe(1);
    expect(c.isRevoked()).toBe(true);
    c.start(); // no-op once revoked
    await new Promise((r) => setTimeout(r, 100));
    expect(dials).toBe(1);
  });

  it("treats a pre-upgrade 401 as revoked", async () => {
    let dials = 0;
    const url = await listen((_req, socket) => {
      dials++;
      reject(socket, 401, { error: "revoked" });
    });
    const { c, states } = makeClient(url);
    c.start();
    await until(() => states.some((s) => s.status === "revoked"));
    await new Promise((r) => setTimeout(r, 150));
    expect(dials).toBe(1);
  });

  it("waits at least the superseded minimum after 4409", async () => {
    const dialTimes: number[] = [];
    const url = await listen(async (req, socket, head) => {
      dialTimes.push(Date.now());
      const ws = await accept(req, socket, head);
      if (dialTimes.length === 1) ws.close(4409, "superseded");
    });
    const { c, states } = makeClient(url);
    c.start();
    await until(() => dialTimes.length >= 2);
    expect(dialTimes[1]! - dialTimes[0]!).toBeGreaterThanOrEqual(140);
    const off = states.find((s) => s.status === "offline");
    expect(off).toMatchObject({ reason: "superseded" });
  });

  it("400 with server_time reports clock skew and keeps retrying", async () => {
    let dials = 0;
    const serverNow = Math.floor(Date.now() / 1000) - 3600;
    const url = await listen((_req, socket) => {
      dials++;
      reject(socket, 400, { error: "clock_skew", server_time: serverNow });
    });
    const { c, states } = makeClient(url);
    c.start();
    await until(() => dials >= 2);
    const off = states.find((s) => s.status === "offline");
    expect(off).toMatchObject({ reason: "clock_skew" });
    expect(off && off.status === "offline" ? Math.abs(off.clockSkewSec! - 3600) : 999).toBeLessThan(5);
  });

  it("409 nonce replay retries", async () => {
    let dials = 0;
    const url = await listen(async (req, socket, head) => {
      dials++;
      if (dials === 1) reject(socket, 409, { error: "replay" });
      else await accept(req, socket, head);
    });
    const { c, states } = makeClient(url);
    c.start();
    await until(() => states.some((s) => s.status === "connected"));
    expect(dials).toBe(2);
  });

  it("unreachable gateway → offline, then retries", async () => {
    const url = await listen((_r, socket) => socket.destroy());
    const { c, states } = makeClient(url);
    c.start();
    await until(() => states.filter((s) => s.status === "connecting").length >= 3);
    expect(states.some((s) => s.status === "offline")).toBe(true);
  });
});
