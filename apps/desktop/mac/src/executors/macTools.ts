// Thin wrappers over the macOS command-line tools the files executor uses.
// Fixed binaries, argv only (never a shell).

import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { ToolError } from "../access/protocol";

/** Extensions `textutil -convert txt` reads. `.pages` isn't one of them. */
export const TEXTUTIL_EXTS = new Set([".docx", ".doc", ".rtf", ".odt", ".html", ".htm", ".webarchive", ".wordml"]);

export type Textutil = (file: string, signal?: AbortSignal) => Promise<string>;
export type Mdfind = (dir: string, query: string, signal?: AbortSignal) => AsyncIterable<string>;

export const textutil: Textutil = (file, signal) =>
  new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/textutil",
      // -noload: a document can name remote images and styles; reading it must not fetch them.
      ["-convert", "txt", "-stdout", "-noload", "--", file],
      { maxBuffer: 64 * 1024 * 1024, timeout: 60_000, encoding: "utf8", ...(signal ? { signal } : {}) },
      (err, stdout) => {
        if (err) {
          if (signal?.aborted) return reject(new ToolError("timeout", "Converting the document was cancelled."));
          if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new ToolError("unsupported", "textutil isn't available on this Mac."));
          return reject(new ToolError("invalid", "macOS couldn't convert this document to text."));
        }
        resolve(stdout);
      },
    );
  });

/**
 * Marks `file` as downloaded, as a browser does, so macOS checks a program,
 * script or archive that came from the agent before it first opens.
 */
export const quarantine = (file: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Azaris;`;
    execFile("/usr/bin/xattr", ["-w", "com.apple.quarantine", mark, file], { timeout: 10_000 }, (err) => (err ? reject(err) : resolve()));
  });

/** Spotlight search confined to `dir`; yields absolute paths as mdfind prints them. */
export const mdfind: Mdfind = async function* (dir, query, signal) {
  const child = spawn("/usr/bin/mdfind", ["-onlyin", dir, query], { stdio: ["ignore", "pipe", "ignore"] });
  const onAbort = () => child.kill();
  signal?.addEventListener("abort", onAbort, { once: true });
  const spawnError = new Promise<never>((_, reject) => child.once("error", reject));
  spawnError.catch(() => undefined);
  try {
    const rl = createInterface({ input: child.stdout });
    const it = rl[Symbol.asyncIterator]();
    for (;;) {
      const next = await Promise.race([it.next(), spawnError]).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") throw new ToolError("unsupported", "Spotlight (mdfind) isn't available on this Mac.");
        throw err;
      });
      if (next.done) break;
      if (next.value) yield next.value;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (child.exitCode === null) child.kill();
  }
};
