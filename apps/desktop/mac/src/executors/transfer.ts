// File transfer between the Mac and the agent's workspace. Bytes never
// ride the tunnel: the API injects a presigned Tigris URL into the call args
// (`upload` for send_to_agent, `download` for save_from_agent) and the Mac
// streams straight to/from object storage.

import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, promises as fsp } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { ToolError } from "../access/protocol";

export const TRANSFER_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Hosts the Mac will PUT to / GET from. `*.x` matches subdomains of x only.
 * These are the storage service Azaris keeps workspace files on.
 */
export const TRANSFER_HOSTS: readonly string[] = ["fly.storage.tigris.dev", "*.fly.storage.tigris.dev", "t3.storage.dev", "*.t3.storage.dev"];

export interface TransferPolicy {
  hosts: readonly string[];
  /** For the workspace on this computer: plain http, and only to `origin`. */
  allowHttp?: boolean;
  readonly origin?: string;
}

export function hostAllowed(host: string, hosts: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return hosts.some((entry) => {
    const e = entry.toLowerCase();
    if (e.startsWith("*.")) return h.endsWith(e.slice(1)) && h.length > e.length - 1;
    return h === e;
  });
}

export function checkTransferUrl(raw: unknown, policy: TransferPolicy): URL {
  if (typeof raw !== "string" || raw === "") throw new ToolError("invalid", "Missing transfer URL from Azaris.");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ToolError("invalid", "The transfer URL from Azaris is malformed.");
  }
  const okScheme = u.protocol === "https:" || (policy.allowHttp === true && u.protocol === "http:");
  if (!okScheme) throw new ToolError("forbidden_path", `This Mac only transfers files over HTTPS (got ${u.protocol}).`);
  if (u.username || u.password) throw new ToolError("forbidden_path", "The transfer URL must not carry credentials.");
  if (!hostAllowed(u.hostname, policy.hosts) || (policy.origin !== undefined && u.origin !== policy.origin)) {
    throw new ToolError("forbidden_path", `This Mac won't transfer files with ${u.hostname} (not Azaris storage).`);
  }
  return u;
}

function client(u: URL): typeof http | typeof https {
  return u.protocol === "https:" ? https : http;
}

const IDLE_MS = 60_000;

/** Streams `file` (exactly `size` bytes) as a PUT body. Returns the hex sha256 of what was sent. */
export function uploadFile(u: URL, file: string, size: number, signal?: AbortSignal): Promise<{ sha256: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ToolError("timeout", "The upload was cancelled."));
    const hash = createHash("sha256");
    let sent = 0;
    const req = client(u).request(u, {
      method: "PUT",
      // The workspace on this computer refuses a write that doesn't say where it comes from.
      headers: { "Content-Length": String(size), ...(u.protocol === "http:" ? { Origin: u.origin } : {}) },
      ...(signal ? { signal } : {}),
    });
    req.setTimeout(IDLE_MS, () => req.destroy(new Error("upload stalled")));
    req.on("response", (res) => {
      res.resume();
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) return reject(new ToolError("internal", `Uploading to Azaris storage failed (HTTP ${status}).`));
        if (sent !== size) return reject(new ToolError("internal", "The file changed while it was being uploaded. Try again."));
        resolve({ sha256: hash.digest("hex") });
      });
    });
    req.on("error", (err) => {
      if (signal?.aborted) reject(new ToolError("timeout", "The upload was cancelled."));
      else reject(err instanceof ToolError ? err : new ToolError("internal", `Uploading to Azaris storage failed (${err.message}).`));
    });
    if (size === 0) {
      req.end();
    } else {
      const stream = createReadStream(file, { start: 0, end: size - 1 });
      stream.on("data", (chunk: Buffer | string) => {
        const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        hash.update(b);
        sent += b.length;
      });
      stream.on("error", (err) => req.destroy(err));
      stream.pipe(req);
    }
  });
}

export interface DownloadExpect {
  size: number;
  /** hex sha256 */
  sha256: string;
}

/**
 * GETs `u` into `dest` (created exclusively), verifying the byte count and
 * sha256. Refuses redirects. On any failure `dest` is removed.
 */
export async function downloadFile(u: URL, dest: string, expect: DownloadExpect, signal?: AbortSignal): Promise<void> {
  const want = expect.sha256.toLowerCase();
  try {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new ToolError("timeout", "The download was cancelled."));
      const req = client(u).request(u, { method: "GET", ...(signal ? { signal } : {}) });
      req.setTimeout(IDLE_MS, () => req.destroy(new Error("download stalled")));
      req.on("error", (err) => {
        if (signal?.aborted) reject(new ToolError("timeout", "The download was cancelled."));
        else reject(err instanceof ToolError ? err : new ToolError("internal", `Downloading from Azaris storage failed (${err.message}).`));
      });
      req.on("response", (res) => {
        const status = res.statusCode ?? 0;
        if (status !== 200) {
          res.resume();
          return reject(new ToolError("internal", `Downloading from Azaris storage failed (HTTP ${status}).`));
        }
        const len = res.headers["content-length"];
        if (len !== undefined && Number(len) !== expect.size) {
          res.destroy();
          return reject(new ToolError("invalid", `The file from the agent is ${len} bytes, not the expected ${expect.size}.`));
        }
        const hash = createHash("sha256");
        let got = 0;
        const out = createWriteStream(dest, { flags: "wx", mode: 0o644 });
        let failed = false;
        const fail = (e: ToolError) => {
          if (failed) return;
          failed = true;
          res.destroy();
          out.destroy();
          reject(e);
        };
        res.on("data", (chunk: Buffer) => {
          got += chunk.length;
          if (got > expect.size) return fail(new ToolError("invalid", `The file from the agent is larger than the expected ${expect.size} bytes.`));
          hash.update(chunk);
        });
        res.on("error", (e) => fail(new ToolError("internal", `Downloading from Azaris storage failed (${e.message}).`)));
        out.on("error", (e) => fail(new ToolError("internal", `Couldn't write the file (${(e as NodeJS.ErrnoException).code ?? e.message}).`)));
        out.on("finish", () => {
          if (failed) return;
          if (got !== expect.size) return fail(new ToolError("invalid", `Got ${got} bytes from storage, expected ${expect.size}.`));
          const sha = hash.digest("hex");
          if (sha !== want) return fail(new ToolError("invalid", "The downloaded file doesn't match its checksum; nothing was saved."));
          resolve();
        });
        res.pipe(out);
      });
      req.end();
    });
  } catch (err) {
    await fsp.rm(dest, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** A hidden temp name next to the destination (same volume, so rename/link is atomic). */
export function tempNameIn(dir: string): string {
  return path.join(dir, `.azaris-${randomBytes(6).toString("hex")}.part`);
}
