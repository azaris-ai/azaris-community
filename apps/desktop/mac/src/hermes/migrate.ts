// What the import page's migrate script does on other machines, done by this
// app for the Hermes on this Mac, so the owner never opens Terminal.
// The page mints the one-time code and runs the picker as it does for the
// script; this side scans, waits for the owner's choices, and uploads each
// chosen agent straight to storage with the same endpoints and the same
// one-time codes the script uses. The page follows along on the import
// code's status, as it does for the script.

import { execFile } from "node:child_process";
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HermesMigrateResult } from "../shared/ipc";
import { integrationNames, packList, scanAgents } from "./scan";

export interface MigrateOptions {
  /** The web app's origin; the import endpoints sit under /api/hermes-import. */
  base: string;
  /** The one-time code the page minted. */
  code: string;
  /** The Hermes folder. */
  root: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Writes root's files into a tar.gz at out (default: macOS tar). */
  pack?: (root: string, files: string[], out: string) => Promise<void>;
  log?: (msg: string) => void;
  /** How long the owner has to choose (the script: 10 minutes). */
  planWaitMs?: number;
  pollMs?: number;
  heartbeatMs?: number;
  retryWaitMs?: number;
}

class MigrateError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

/** The import endpoints' answers that matter here. */
interface Plan {
  status?: string;
  deferred?: boolean;
  transfers?: { source?: string; profile?: string; code?: string }[];
}

/** tar --null -T: names from a NUL-separated list, no AppleDouble files. */
export function tarPack(root: string, files: string[], out: string): Promise<void> {
  const list = `${out}.list`;
  writeFileSync(list, files.join("\0") + "\0");
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/tar",
      ["--null", "--no-mac-metadata", "-czf", out, "-C", root, "-T", list],
      { env: { ...process.env, COPYFILE_DISABLE: "1" }, timeout: 5 * 60_000 },
      (err, _stdout, stderr) => (err ? reject(new Error(`tar: ${String(stderr).trim() || err.message}`)) : resolve()),
    );
  });
}

export async function migrateHermes(o: MigrateOptions): Promise<HermesMigrateResult> {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pack = o.pack ?? tarPack;
  const log = o.log ?? (() => {});
  const base = o.base.replace(/\/+$/, "");
  const aborted = () => o.signal?.aborted === true;

  const call = async <T>(method: string, route: string, code: string, body?: string): Promise<T> => {
    const headers: Record<string, string> = { "X-Import-Code": code };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await f(`${base}/api/hermes-import/${route}`, { method, headers, body, signal: o.signal });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Not JSON: the status says enough.
    }
    if (!res.ok) {
      const msg = (json as { error?: string } | null)?.error;
      throw new MigrateError(msg || `Azaris answered ${res.status}`, res.status);
    }
    return json as T;
  };
  // Three tries for what a blip can fail (the script's curl --retry 3);
  // Azaris saying no (a 4xx) isn't retried.
  const retry = async <T>(fn: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        const status = err instanceof MigrateError ? err.status : 0;
        if (aborted() || attempt >= 3 || (status >= 400 && status < 500)) throw err;
        await sleep(o.retryWaitMs ?? 3_000);
      }
    }
  };

  // The page shows "connected" on the first contact and "disconnected" when
  // the beat goes quiet, as it does for the script.
  const beat = () => void call("GET", "plan", o.code).catch(() => {});
  beat();
  const heartbeat = setInterval(beat, o.heartbeatMs ?? 10_000);
  const tmp = mkdtempSync(path.join(tmpdir(), "azaris-hermes-"));
  try {
    try {
      await call("POST", "scan", o.code, JSON.stringify({ agents: scanAgents(o.root) }));
    } catch (err) {
      // A re-run's scan is redundant: Azaris has the manifest and the picks.
      log(`scan not sent: ${(err as Error).message}`);
    }

    let plan: Plan | null = null;
    const deadline = Date.now() + (o.planWaitMs ?? 10 * 60_000);
    while (!aborted() && Date.now() < deadline) {
      try {
        const p = await call<Plan>("GET", "plan", o.code);
        if (p.status === "ready" || p.status === "complete") {
          plan = p;
          break;
        }
      } catch (err) {
        if (err instanceof MigrateError && err.status === 403) return { ok: false, error: err.message, transfers: 0, failed: 0 };
      }
      await sleep(o.pollMs ?? 3_000);
    }
    if (aborted()) return { ok: false, error: "Stopped.", transfers: 0, failed: 0 };
    if (!plan) return { ok: false, error: "Timed out waiting for your choices. Start the import again when you're ready.", transfers: 0, failed: 0 };
    if (plan.status === "complete") return { ok: true, transfers: 0, failed: 0 };

    const names = integrationNames(o.root).join(",");
    let done = 0;
    let failed = 0;
    let lastError = "";
    for (const [i, t] of (plan.transfers ?? []).entries()) {
      if (aborted()) break;
      const source = t.source ?? "";
      if (!t.code || !(source === "__main__" || /^profiles\/[A-Za-z0-9._-]{1,64}$/.test(source))) continue;
      const list = packList(o.root, source);
      if (list.files.length === 0) {
        log(`nothing importable in ${source}`);
        continue;
      }
      for (const s of list.skipped) log(`left out ${s}: over its size limit`);
      const out = path.join(tmp, `agent-${i}.tgz`);
      try {
        await pack(o.root, list.files, out);
        const { upload_url: url } = await retry(() => call<{ upload_url?: string }>("POST", "presign", t.code!));
        if (!url) throw new MigrateError("Azaris gave no upload slot.");
        await retry(async () => {
          const res = await f(url, { method: "PUT", body: await openAsBlob(out), headers: { "Content-Type": "application/gzip" }, signal: o.signal });
          if (!res.ok) throw new MigrateError(`Storage answered ${res.status}`, res.status);
        });
        // The main agent carries the reconnect checklist's names.
        const q = source === "__main__" && names ? `?integrations=${encodeURIComponent(names)}` : "";
        if (plan.deferred) await retry(() => call("POST", `stage${q}`, t.code!));
        else await call("POST", `commit${q}`, t.code);
        done++;
      } catch (err) {
        failed++;
        lastError = (err as Error).message;
        log(`${source}: ${lastError}`);
      } finally {
        rmSync(out, { force: true });
        rmSync(`${out}.list`, { force: true });
      }
    }
    if (failed > 0) return { ok: false, error: lastError, transfers: done, failed };
    return { ok: true, transfers: done, failed: 0 };
  } finally {
    clearInterval(heartbeat);
    rmSync(tmp, { recursive: true, force: true });
  }
}
