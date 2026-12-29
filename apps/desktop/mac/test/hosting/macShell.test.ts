import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createMacShell, MAC_SHELL_HEADER, MAC_SHELL_KEY_HEADER, newShellKey, resizeOf, type MacShell } from "../../src/hosting/macShell";
import { HELPER } from "../repo";

// The web Terminal tab's shell on a hosting Mac: only for the platform's
// proxy (with the key azarisd adds), only while Terminal is on, the owner's
// shell on a real terminal.

const helper = HELPER;
const shells: MacShell[] = [];
afterEach(async () => {
  for (const s of shells.splice(0)) await s.stop();
});

async function started(enabled: boolean): Promise<MacShell> {
  const s = createMacShell({ helperPath: helper, enabled: () => enabled, log: () => {}, shell: "/bin/sh", home: "/tmp", port: 0 });
  await s.start();
  shells.push(s);
  return s;
}

function open(port: number, headers: Record<string, string>): Promise<{ ws: WebSocket; out: string[] } | { status: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers });
    const out: string[] = [];
    ws.on("message", (d) => out.push(String(d)));
    ws.once("open", () => resolve({ ws, out }));
    ws.once("unexpected-response", (_req, res) => resolve({ status: res.statusCode ?? 0 }));
    ws.once("error", () => resolve({ status: -1 }));
  });
}

describe("the Terminal tab's shell on this Mac", () => {
  it("reads resize frames and nothing else as control", () => {
    expect(resizeOf('{"__azaris__":1,"type":"resize","rows":40,"cols":120}')).toEqual({ rows: 40, cols: 120 });
    expect(resizeOf('{"type":"resize","rows":40,"cols":120}')).toBeNull();
    expect(resizeOf("ls -la\r")).toBeNull();
    expect(resizeOf('{"__azaris__":1,"type":"resize","rows":-1,"cols":5}')).toBeNull();
  });

  it("makes a new key each launch", () => {
    const a = createMacShell({ helperPath: helper, enabled: () => true, log: () => {} });
    const b = createMacShell({ helperPath: helper, enabled: () => true, log: () => {} });
    expect(a.key()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.key()).not.toBe(b.key());
    expect(newShellKey()).not.toBe(newShellKey());
  });

  it("answers only the platform's proxy with this launch's key, and only while Terminal is on", async () => {
    const on = await started(true);
    const proxy = { [MAC_SHELL_HEADER]: "1", [MAC_SHELL_KEY_HEADER]: on.key() };
    expect(await open(on.port(), {})).toEqual({ status: -1 });
    expect(await open(on.port(), { ...proxy, Origin: "https://evil.example" })).toEqual({ status: -1 });
    // What an agent in the VM can send: the marker, but no key or a guessed one.
    expect(await open(on.port(), { [MAC_SHELL_HEADER]: "1" })).toEqual({ status: -1 });
    expect(await open(on.port(), { [MAC_SHELL_HEADER]: "1", [MAC_SHELL_KEY_HEADER]: newShellKey() })).toEqual({ status: -1 });
    expect(await open(on.port(), { [MAC_SHELL_HEADER]: "1", [MAC_SHELL_KEY_HEADER]: on.key().slice(1) })).toEqual({ status: -1 });
    const off = await started(false);
    expect(await open(off.port(), { [MAC_SHELL_HEADER]: "1", [MAC_SHELL_KEY_HEADER]: off.key() })).toEqual({ status: 403 });
  });

  it.skipIf(!existsSync(helper))("pausing or turning Terminal off ends the open tabs, with what runs in them", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "azshell-"));
    const s = await started(true);
    const r = await open(s.port(), { [MAC_SHELL_HEADER]: "1", [MAC_SHELL_KEY_HEADER]: s.key() });
    if (!("ws" in r)) throw new Error(`no session: ${JSON.stringify(r)}`);
    r.ws.send(`echo ready-$((6*7)); sleep 2; touch ${dir}/late\r`);
    const deadline = Date.now() + 8000;
    while (!/ready-42/.test(r.out.join("")) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 50));
    const closed = new Promise<number>((res) => r.ws.once("close", res));
    // A tab that doesn't answer the close: the shell must end all the same.
    r.ws.pause();
    s.closeSessions();
    expect(s.sessions()).toBe(0);
    await new Promise((res) => setTimeout(res, 2500));
    expect(existsSync(path.join(dir, "late"))).toBe(false);
    r.ws.resume();
    expect(await closed).toBe(1008);
    rmSync(dir, { recursive: true, force: true });
  });

  it("keys for a shell that stopped reading, or a tab being closed, go nowhere", async () => {
    // Ignores the hang-up and has closed its input: a write to it fails with EPIPE.
    const child = spawn("/bin/sh", ["-c", "trap '' HUP; exec 0<&-; echo ready; sleep 5"], { stdio: ["pipe", "pipe", "ignore", "pipe"] });
    const s = createMacShell({ helperPath: helper, enabled: () => true, log: () => {}, port: 0, spawnPty: () => child });
    await s.start();
    shells.push(s);
    try {
      const r = await open(s.port(), { [MAC_SHELL_HEADER]: "1", [MAC_SHELL_KEY_HEADER]: s.key() });
      if (!("ws" in r)) throw new Error("no session");
      // Not once("message"): it may have come before we listen.
      await expect.poll(() => r.out.join(""), { timeout: 4000 }).toContain("ready");
      // Without a listener this would be an uncaught error in the app.
      expect(child.stdin!.listenerCount("error")).toBeGreaterThan(0);
      const failed = new Promise((res) => child.stdin!.once("error", res));
      r.ws.send("ls\r");
      expect(await failed).toMatchObject({ code: "EPIPE" });

      const writes: unknown[] = [];
      const stdin = child.stdin!;
      stdin.write = ((d: unknown) => writes.push(d) > 0) as typeof stdin.write;
      const closed = new Promise((res) => r.ws.once("close", res));
      s.closeSessions();
      r.ws.send("rm -rf x\r"); // sent before the tab has read the close
      await closed;
      expect(writes).toEqual([]);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it.skipIf(!existsSync(helper))("runs the owner's shell on a terminal that follows the tab's size", async () => {
    const s = await started(true);
    const r = await open(s.port(), { [MAC_SHELL_HEADER]: "1", [MAC_SHELL_KEY_HEADER]: s.key() });
    if (!("ws" in r)) throw new Error(`no session: ${JSON.stringify(r)}`);
    r.ws.send(JSON.stringify({ __azaris__: 1, type: "resize", rows: 33, cols: 111 }));
    await new Promise((res) => setTimeout(res, 300));
    r.ws.send("echo hi-$((6*7)); stty size\r");
    const deadline = Date.now() + 8000;
    while (!/hi-42[\s\S]*33 111/.test(r.out.join("")) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 100));
    expect(r.out.join("")).toMatch(/hi-42[\s\S]*33 111/);
    const closed = new Promise((res) => r.ws.once("close", res));
    r.ws.send("exit\r");
    await closed;
  });
});
