// The program that runs an agent's browser on the agents' computer. The server
// (services/local/browser.go) starts it as the agent's own user and talks to
// it over stdin and stdout, one JSON object a line:
//
//   in   {call, tool, args}   {cancel: call}
//        {view, open: true}   {view, in: {…}}   {view, got: bytes}   {view, close: true}
//   out  {ready: true}        {failed: message}
//        {call, content}      {call, error}
//        {view, out: {…}}     what liveSession.ts sends
//
// It ends, and Chromium with it, when stdin closes.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { BrowserError } from "../shared/browser";
import { AgentBrowser } from "./browser";
import { browserFlags, findChromium } from "./chromium";
import { PipeConnection } from "./pipe";

const SAVE_EVERY = 15_000;

const home = process.env.HOME!;
const say = (msg: unknown) => void process.stdout.write(JSON.stringify(msg) + "\n");
const log = (msg: string) => console.error(msg.slice(0, 500));

/** Ends the one before, when the server was cut off from it: two would fight over one profile. */
async function takeOver(file: string): Promise<void> {
  try {
    const old = Number(readFileSync(file, "utf8"));
    if (!(old > 1) || old === process.pid || !readFileSync(`/proc/${old}/cmdline`, "utf8").includes(process.argv[1]!)) return;
    process.kill(old, "SIGTERM");
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 100));
      process.kill(old, 0);
    }
    process.kill(old, "SIGKILL");
  } catch {
    /* it has ended */
  } finally {
    writeFileSync(file, String(process.pid), { mode: 0o600 });
  }
}

async function main(): Promise<void> {
  const chromium = findChromium(process.env.AZARIS_CHROMIUM);
  const profile = path.join(home, ".azaris-browser");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  await takeOver(path.join(profile, "azaris.pid"));
  // Left by one that was cut off. Another container's name in it would stop Chromium.
  for (const name of readdirSync(profile)) if (name.startsWith("Singleton")) rmSync(path.join(profile, name), { force: true });
  const child = spawn(chromium.path, [...browserFlags(chromium.version, profile), "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], cwd: home });
  const quit = (why: string) => {
    say({ failed: why });
    child.kill("SIGKILL");
    process.stdout.write("", () => process.exit(1));
  };
  child.once("error", (err) => quit(err.message));
  const conn = new PipeConnection(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const browser = new AgentBrowser(conn, { profile, home, log });
  await browser.start();
  let stopping = false;
  conn.onClosed(() => {
    if (!stopping) quit("The browser closed.");
  });
  const saving = setInterval(() => void browser.save().catch(() => {}), SAVE_EVERY);

  const calls = new Map<string, AbortController>();
  const unsent = new Map<string, number>();
  const lines = createInterface({ input: process.stdin });
  process.on("SIGTERM", () => lines.close());
  lines
    .on("line", (line) => {
      const m = JSON.parse(line) as Record<string, unknown>;
      if (typeof m.cancel === "string") return calls.get(m.cancel)?.abort();
      if (typeof m.call === "string") {
        const id = m.call;
        const stop = new AbortController();
        calls.set(id, stop);
        browser
          .use(String(m.tool), (m.args ?? {}) as Record<string, unknown>, stop.signal)
          .then(
            (content) => say({ call: id, content }),
            (err: Error) => {
              if (!(err instanceof BrowserError)) log(`${String(m.tool)}: ${err.message}`);
              say({ call: id, error: err instanceof BrowserError ? err.message : "The page didn't answer as expected. Take a new snapshot and try again." });
            },
          )
          .finally(() => calls.delete(id));
        return;
      }
      if (typeof m.view !== "string") return;
      const id = m.view;
      if (m.open === true) {
        unsent.set(id, 0);
        browser.openView(
          id,
          (msg) => {
            if (!unsent.has(id)) return;
            unsent.set(id, unsent.get(id)! + msg.length);
            process.stdout.write(`{"view":${JSON.stringify(id)},"size":${msg.length},"out":${msg}}\n`);
          },
          () => unsent.get(id) ?? 0,
        );
      } else if (typeof m.got === "number") {
        if (unsent.has(id)) unsent.set(id, Math.max(0, unsent.get(id)! - m.got));
      } else if (m.close === true) {
        unsent.delete(id);
        browser.closeView(id);
      } else if (typeof m.in === "object" && m.in !== null) {
        browser.hear(id, m.in as Record<string, unknown>);
      }
    })
    .on("close", () => {
      if (stopping) return;
      stopping = true;
      clearInterval(saving);
      void browser.stop().finally(() => {
        if (child.exitCode !== null || child.signalCode !== null) process.exit();
        setTimeout(() => (child.kill("SIGKILL"), process.exit()), 3_000);
        child.once("exit", () => process.exit());
      });
    });
  say({ ready: true });
}

main().catch((err: Error) => {
  say({ failed: err.message });
  process.exit(1);
});
