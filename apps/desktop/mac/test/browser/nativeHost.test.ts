import { mkdtempSync, promises as fsp, readFileSync, rmSync, statSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { hostManifest, installNativeHost, launcherScript, NativeHostServer, NC, shQuote } from "../../src/browser/nativeHost";
import shell from "../../../identity.cjs";
import { ToolError } from "../../src/access/protocol";
import { encodeFrame, FrameDecoder, FrameTooLargeError, MAX_TO_CHROME } from "../../src/native-host/framing";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tmp(): string {
  // Short base: Unix socket paths are capped at 104 bytes on macOS.
  const d = mkdtempSync(path.join(tmpdir(), "azb-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

describe("framing", () => {
  it("round-trips frames split at every byte boundary", () => {
    const a = encodeFrame({ type: "hello", v: "1" });
    const b = encodeFrame({ id: "r1", type: "cdp_result", ok: true, content: [{ type: "text", text: "héllo" }] });
    const all = Buffer.concat([a, b]);
    for (let cut = 0; cut <= all.length; cut++) {
      const d = new FrameDecoder();
      const got = [...d.push(all.subarray(0, cut)), ...d.push(all.subarray(cut))].map((f) => JSON.parse(f.toString()));
      expect(got).toEqual([{ type: "hello", v: "1" }, { id: "r1", type: "cdp_result", ok: true, content: [{ type: "text", text: "héllo" }] }]);
    }
  });

  it("handles a 1 MB message fed in small chunks", () => {
    const big = { data: "x".repeat(1024 * 1024) };
    const frame = encodeFrame(big);
    const d = new FrameDecoder();
    const out: Buffer[] = [];
    for (let i = 0; i < frame.length; i += 7001) out.push(...d.push(frame.subarray(i, i + 7001)));
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]!.toString()).data.length).toBe(1024 * 1024);
  });

  it("rejects frames over the limit", () => {
    const d = new FrameDecoder(10);
    expect(() => d.push(encodeFrame({ long: "0123456789" }))).toThrow(FrameTooLargeError);
  });

  it("uses a little-endian length header", () => {
    const f = encodeFrame("{}");
    expect([...f.subarray(0, 4)]).toEqual([2, 0, 0, 0]);
  });
});

// The launcher execs macOS's own nc (no ELECTRON_RUN_AS_NODE); these drive the
// real launcher + nc against a socket, as Chrome would.
describe.skipIf(process.platform !== "darwin")("native host launcher (nc relay)", () => {
  async function relay() {
    const dir = tmp();
    const sockPath = path.join(dir, "c.sock");
    const appSide: net.Socket[] = [];
    const server = net.createServer((s) => appSide.push(s));
    await new Promise<void>((r) => server.listen(sockPath, r));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const launcher = path.join(dir, "launch");
    await fsp.writeFile(launcher, launcherScript({ socketPath: sockPath }), { mode: 0o755 });
    // Chrome passes the origin and a window id; nc must ignore them.
    const host = spawn(launcher, ["chrome-extension://abc/", "--parent-window=0"], { stdio: ["pipe", "pipe", "pipe"] });
    const exits: (number | null)[] = [];
    host.on("exit", (code) => exits.push(code));
    cleanups.push(() => void host.kill());
    while (appSide.length === 0 && exits.length === 0) await new Promise((r) => setTimeout(r, 5));
    return { stdin: host.stdin!, stdout: host.stdout!, app: appSide[0]!, exits };
  }

  function collect(stream: NodeJS.ReadableStream): { frames: Buffer[] } {
    const d = new FrameDecoder();
    const out = { frames: [] as Buffer[] };
    stream.on("data", (c: Buffer) => out.frames.push(...d.push(c)));
    return out;
  }

  async function until(pred: () => boolean) {
    for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(pred()).toBe(true);
  }

  it("relays frames both ways across partial writes, >1 MB toward the app", async () => {
    const { stdin, stdout, app } = await relay();
    const toApp = collect(app);
    const toChrome = collect(stdout);
    const f = encodeFrame({ type: "hello", extension_version: "0.1.0" });
    stdin.write(f.subarray(0, 3));
    stdin.write(f.subarray(3, 9));
    stdin.write(f.subarray(9));
    stdin.write(encodeFrame({ id: "r1", data: "y".repeat(2 * 1024 * 1024) }));
    await until(() => toApp.frames.length === 2);
    expect(JSON.parse(toApp.frames[0]!.toString())).toEqual({ type: "hello", extension_version: "0.1.0" });
    expect(toApp.frames[1]!.length).toBeGreaterThan(2 * 1024 * 1024);
    app.write(encodeFrame({ id: "r2", type: "cdp_call" }));
    await until(() => toChrome.frames.length === 1);
    expect(JSON.parse(toChrome.frames[0]!.toString())).toEqual({ id: "r2", type: "cdp_call" });
  });

  it("exits when the app closes the socket or Chrome closes stdin", async () => {
    const a = await relay();
    a.app.destroy();
    await until(() => a.exits.length > 0);
    const b = await relay();
    const closed: boolean[] = [];
    b.app.on("end", () => closed.push(true));
    b.stdin.end();
    await until(() => b.exits.length > 0 && closed.length > 0);
    expect(b.exits[0]).toBe(0);
  });

  it("exits non-zero when the app isn't running", async () => {
    const dir = tmp();
    const launcher = path.join(dir, "launch");
    await fsp.writeFile(launcher, launcherScript({ socketPath: path.join(dir, "none.sock") }), { mode: 0o755 });
    const code = await new Promise<number | null>((r) => spawn(launcher, [], { stdio: "ignore" }).on("exit", r));
    expect(code).not.toBe(0);
  });
});

describe("NativeHostServer", () => {
  async function server(timeoutMs = 2000) {
    const dir = tmp();
    const socketPath = path.join(dir, "chrome.sock");
    const logs: string[] = [];
    const s = new NativeHostServer({ socketPath, log: (m) => logs.push(m), requestTimeoutMs: timeoutMs });
    await s.start();
    cleanups.push(() => s.stop());
    return { s, socketPath, logs };
  }

  /** A fake extension (through the native host) on the socket. */
  async function ext(socketPath: string, hello = true) {
    const sock = net.connect(socketPath);
    await new Promise<void>((r) => sock.once("connect", () => r()));
    cleanups.push(() => void sock.destroy());
    const d = new FrameDecoder();
    const inbox: Record<string, unknown>[] = [];
    sock.on("data", (c: Buffer) => inbox.push(...d.push(c).map((f) => JSON.parse(f.toString()))));
    if (hello) sock.write(encodeFrame({ type: "hello", extension_version: "0.1.0", chrome_version: "141" }));
    return { sock, inbox, send: (o: object) => sock.write(encodeFrame(o)) };
  }

  async function until(pred: () => boolean) {
    for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(pred()).toBe(true);
  }

  it("creates the socket 0600 and reports connection after hello", async () => {
    const { s, socketPath } = await server();
    expect(statSync(socketPath).mode & 0o777).toBe(0o600);
    let changes = 0;
    s.onChange(() => changes++);
    expect(s.connected()).toBe(false);
    const e = await ext(socketPath);
    await until(() => s.connected());
    expect(s.info()).toEqual({ extension_version: "0.1.0", chrome_version: "141" });
    expect(changes).toBe(1);
    await until(() => e.inbox.some((m) => m.type === "ping"));
    e.sock.destroy();
    await until(() => !s.connected());
    expect(changes).toBe(2);
  });

  it("matches results to requests by id", async () => {
    const { s, socketPath } = await server();
    const e = await ext(socketPath);
    await until(() => s.connected());
    const p1 = s.request("local_browser_tabs", {});
    const p2 = s.request("local_browser_snapshot", { tab: 3 });
    await until(() => e.inbox.filter((m) => m.type === "cdp_call").length === 2);
    const [c1, c2] = e.inbox.filter((m) => m.type === "cdp_call");
    expect(c2).toMatchObject({ type: "cdp_call", tool: "local_browser_snapshot", args: { tab: 3 } });
    e.send({ id: c2!.id, type: "cdp_result", ok: false, error: { code: "denied", message: "The owner stopped Azaris from controlling this tab." } });
    e.send({ id: c1!.id, type: "cdp_result", ok: true, content: [{ type: "text", text: "tabs" }] });
    await expect(p1).resolves.toEqual([{ type: "text", text: "tabs" }]);
    await expect(p2).rejects.toMatchObject({ code: "denied", message: "The owner stopped Azaris from controlling this tab." });
  });

  it("times out unanswered requests and maps unknown error codes to internal", async () => {
    const { s, socketPath } = await server(100);
    const e = await ext(socketPath);
    await until(() => s.connected());
    await expect(s.request("local_browser_tabs", {})).rejects.toMatchObject({ code: "timeout" });
    const p = s.request("local_browser_tabs", {});
    await until(() => e.inbox.filter((m) => m.type === "cdp_call").length === 2);
    e.send({ id: e.inbox.filter((m) => m.type === "cdp_call")[1]!.id, type: "cdp_result", ok: false, error: { code: "weird", message: "x" } });
    await expect(p).rejects.toMatchObject({ code: "internal" });
  });

  it("refuses a call over Chrome's 1 MiB limit instead of writing it (Chrome would kill the host)", async () => {
    const { s, socketPath } = await server();
    const e = await ext(socketPath);
    await until(() => s.connected());
    await expect(s.request("local_browser_type", { text: "x".repeat(MAX_TO_CHROME) })).rejects.toMatchObject({ code: "invalid" });
    const ok = s.request("local_browser_tabs", {});
    await until(() => e.inbox.some((m) => m.type === "cdp_call"));
    expect(e.inbox.filter((m) => m.type === "cdp_call").map((m) => m.tool)).toEqual(["local_browser_tabs"]);
    e.send({ id: e.inbox.find((m) => m.type === "cdp_call")!.id, type: "cdp_result", ok: true, content: [] });
    await expect(ok).resolves.toEqual([]);
  });

  it("aborts via the signal", async () => {
    const { s, socketPath } = await server();
    await ext(socketPath);
    await until(() => s.connected());
    const ac = new AbortController();
    const p = s.request("local_browser_tabs", {}, { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toBeInstanceOf(ToolError);
  });

  it("refuses requests while no extension has said hello", async () => {
    const { s, socketPath } = await server();
    await expect(s.request("local_browser_tabs", {})).rejects.toMatchObject({ code: "unsupported" });
    await ext(socketPath, false);
    await expect(s.request("local_browser_tabs", {})).rejects.toMatchObject({ code: "unsupported" });
  });

  it("newest connection wins: the old one gets superseded and its calls fail", async () => {
    const { s, socketPath } = await server();
    const a = await ext(socketPath);
    await until(() => s.connected());
    const pending = s.request("local_browser_tabs", {}).then(
      () => null,
      (e: unknown) => e,
    );
    await until(() => a.inbox.some((m) => m.type === "cdp_call"));
    const aClosed = new Promise<void>((r) => a.sock.once("close", () => r()));
    const b = await ext(socketPath);
    expect(await pending).toMatchObject({ code: "unsupported" });
    await aClosed;
    expect(a.inbox.some((m) => m.type === "superseded")).toBe(true);
    await until(() => s.connected());
    const p = s.request("local_browser_tabs", {});
    await until(() => b.inbox.some((m) => m.type === "cdp_call"));
    b.send({ id: b.inbox.find((m) => m.type === "cdp_call")!.id, type: "cdp_result", ok: true, content: [] });
    await expect(p).resolves.toEqual([]);
  });

  it("replaces a stale socket file on start", async () => {
    const dir = tmp();
    const socketPath = path.join(dir, "chrome.sock");
    await fsp.writeFile(socketPath, "stale");
    const s = new NativeHostServer({ socketPath, log: () => {} });
    await s.start();
    cleanups.push(() => s.stop());
    expect(statSync(socketPath).isSocket()).toBe(true);
  });
});

const official = shell.stampedIdentity("darwin", { azarisOfficialRelease: true });
const community = shell.stampedIdentity("darwin");
const linkOf = (i: typeof official) => ({ hostName: i.nativeHost!, extensionId: i.extension!.id });

describe("installNativeHost", () => {
  it("writes an executable launcher and manifests only for installed browsers", async () => {
    const home = tmp();
    const userData = path.join(home, "Library", "Application Support", "Azaris");
    const support = path.join(home, "Library", "Application Support");
    await fsp.mkdir(path.join(support, "Google", "Chrome"), { recursive: true });
    await fsp.mkdir(path.join(support, "BraveSoftware", "Brave-Browser"), { recursive: true });
    await fsp.mkdir(path.join(support, "Arc", "User Data"), { recursive: true });
    const r = await installNativeHost({
      home,
      userDataDir: userData,
      socketPath: path.join(userData, "chrome.sock"),
      ...linkOf(official),
    });
    expect(r.manifests.map((m) => path.relative(support, m)).sort()).toEqual([
      "Arc/User Data/NativeMessagingHosts/ai.azaris.desktop.json",
      "BraveSoftware/Brave-Browser/NativeMessagingHosts/ai.azaris.desktop.json",
      "Google/Chrome/NativeMessagingHosts/ai.azaris.desktop.json",
    ]);
    const launcher = await fsp.readFile(r.launcher, "utf8");
    expect(launcher.startsWith("#!/bin/sh\n")).toBe(true);
    expect(launcher).toContain(`exec ${NC} -U '${path.join(userData, "chrome.sock")}'\n`);
    expect(launcher).not.toContain("ELECTRON_RUN_AS_NODE");
    expect(launcher).not.toContain('"$@"');
    expect(statSync(r.launcher).mode & 0o777).toBe(0o755);
    const manifest = JSON.parse(await fsp.readFile(r.manifests[0]!, "utf8"));
    expect(manifest).toEqual({
      name: "ai.azaris.desktop",
      description: expect.any(String),
      path: r.launcher,
      type: "stdio",
      // Not the source build's id: its key is public, so anyone can build an extension with it.
      allowed_origins: [`chrome-extension://${official.extension!.id}/`],
    });
    // Idempotent.
    const again = await installNativeHost({ home, userDataDir: userData, socketPath: path.join(userData, "chrome.sock"), ...linkOf(official) });
    expect(again.manifests.length).toBe(3);
  });

  it("quotes a socket path with spaces and quotes", () => {
    expect(launcherScript({ socketPath: "/Users/me/My Apps/Library/Application Support/Azaris/it's.sock" })).toBe(
      `#!/bin/sh\n# Azaris native messaging host launcher, written by Azaris; rewritten on every launch.\nexec /usr/bin/nc -U '/Users/me/My Apps/Library/Application Support/Azaris/it'\\''s.sock'\n`,
    );
  });

  it("a source build answers to its own name and extension, beside an official one", async () => {
    const home = tmp();
    const support = path.join(home, "Library", "Application Support");
    await fsp.mkdir(path.join(support, "Google", "Chrome"), { recursive: true });
    const files: string[] = [];
    for (const i of [official, community]) {
      const userDataDir = path.join(support, i.appId);
      files.push(...(await installNativeHost({ home, userDataDir, socketPath: path.join(userDataDir, "chrome.sock"), ...linkOf(i) })).manifests);
    }
    expect(files.map((f) => path.basename(f))).toEqual(["ai.azaris.desktop.json", "ai.azaris.community.json"]);
    const [a, b] = files.map((f) => JSON.parse(readFileSync(f, "utf8")) as { allowed_origins: string[] });
    expect(a!.allowed_origins).toEqual([`chrome-extension://${official.extension!.id}/`]);
    expect(b!.allowed_origins).toEqual([`chrome-extension://${community.extension!.id}/`]);
    expect(community.extension!.id).not.toBe(official.extension!.id);
  });

  it("refuses a malformed extension id", () => {
    for (const extensionId of ["", "NOT-AN-ID", "*"]) expect(() => hostManifest("/l", { hostName: "x", extensionId })).toThrow(/extension id/);
    expect(shQuote("a'b")).toBe(`'a'\\''b'`);
  });
});
