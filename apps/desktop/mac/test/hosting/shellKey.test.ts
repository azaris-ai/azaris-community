import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createShellKeyLink } from "../../src/hosting/shellKey";

// This launch's Terminal key reaches azarisd and stays there: sent on
// connect, the connection held, and sent again whenever the daemon comes back.

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A fake azarisd that records shell.key calls and can drop its callers. */
function daemon(socketPath: string, answer: (verb: string) => object = () => ({ ok: true, result: { ok: true } })) {
  const keys: string[] = [];
  const socks = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    socks.add(sock);
    sock.on("close", () => socks.delete(sock));
    let buf = "";
    sock.on("data", (c) => {
      buf += c.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const req = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (req.verb === "shell.key" || req.verb === "view.key") keys.push(req.args.key);
        sock.write(JSON.stringify({ id: req.id, ...answer(req.verb) }) + "\n");
      }
    });
  });
  const listening = new Promise<void>((r) => server.listen(socketPath, r));
  const stop = () =>
    new Promise<void>((r) => {
      for (const s of socks) s.destroy();
      server.close(() => r());
    });
  cleanups.push(stop);
  return { keys, socks, listening, stop };
}

function socketPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "azk-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "d.sock");
}

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const KEY = "k".repeat(43);

describe("the Terminal key link to azarisd", () => {
  it("sends the key on connect, holds the connection, and sends it again after the daemon restarts", async () => {
    const p = socketPath();
    const d1 = daemon(p);
    await d1.listening;
    const link = createShellKeyLink({ socketPath: p, key: KEY, log: () => {}, retry: { min: 10, max: 40 } });
    cleanups.push(() => link.stop());
    await until(() => d1.keys.length === 1);
    expect(d1.keys).toEqual([KEY]);
    await new Promise((r) => setTimeout(r, 100));
    expect(d1.socks.size).toBe(1);
    expect(d1.keys.length).toBe(1);

    // An update restarts the daemon: its callers drop, the socket goes away
    // for a moment, and the new one gets the key again.
    await d1.stop();
    rmSync(p, { force: true });
    await new Promise((r) => setTimeout(r, 100));
    const d2 = daemon(p);
    await d2.listening;
    await until(() => d2.keys.length === 1);
    expect(d2.keys).toEqual([KEY]);
  });

  it("waits for a daemon that isn't up yet", async () => {
    const p = socketPath();
    const link = createShellKeyLink({ socketPath: p, key: KEY, log: () => {}, retry: { min: 10, max: 20 } });
    cleanups.push(() => link.stop());
    await new Promise((r) => setTimeout(r, 50));
    const d = daemon(p);
    await d.listening;
    await until(() => d.keys.length === 1);
  });

  it("keeps an older daemon's connection and says why once", async () => {
    const p = socketPath();
    const d = daemon(p, () => ({ ok: false, error: { code: "unknown_verb", message: "This version of the Azaris daemon doesn't know \"shell.key\"." } }));
    await d.listening;
    const logs: string[] = [];
    const link = createShellKeyLink({ socketPath: p, key: KEY, log: (m) => logs.push(m), retry: { min: 10, max: 20 } });
    cleanups.push(() => link.stop());
    await until(() => d.keys.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(d.keys.length).toBe(1);
    expect(d.socks.size).toBe(1);
    expect(logs).toEqual([expect.stringContaining("doesn't know")]);
  });

  it("hands over the live view's key under its own verb, again once a restarted daemon knows it", async () => {
    const p = socketPath();
    const verbs: string[] = [];
    let known = false;
    const d = daemon(p, (verb) => (verbs.push(verb), known ? { ok: true, result: { ok: true } } : { ok: false, error: { code: "unknown_verb", message: "?" } }));
    await d.listening;
    const link = createShellKeyLink({ socketPath: p, key: KEY, verb: "view.key", log: () => {}, retry: { min: 10, max: 20 } });
    cleanups.push(() => link.stop());
    await until(() => verbs.length === 1);
    // The daemon restarts onto a build that knows the verb.
    known = true;
    for (const s of d.socks) s.destroy();
    await until(() => verbs.length === 2);
    expect(verbs).toEqual(["view.key", "view.key"]);
    expect(d.keys).toContain(KEY);
  });

  it("lets go when stopped", async () => {
    const p = socketPath();
    const d = daemon(p);
    await d.listening;
    const link = createShellKeyLink({ socketPath: p, key: KEY, log: () => {}, retry: { min: 10, max: 20 } });
    await until(() => d.keys.length === 1);
    link.stop();
    await until(() => d.socks.size === 0);
    await new Promise((r) => setTimeout(r, 100));
    expect(d.keys.length).toBe(1);
  });
});
