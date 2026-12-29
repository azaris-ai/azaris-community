// JSONL activity log in userData: the last calls only, and they stay on the Mac.

import type { DecisionLog } from "./approvals";
import { appendFileSync, closeSync, fstatSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";

export interface ActivityEntry {
  ts: string;
  agent_id: string;
  agent_name: string;
  tool: string;
  /** Short human summary of the arguments, e.g. `path="~/Desktop"`. */
  args: string;
  /** "ok" or the error code. */
  outcome: string;
  message?: string;
  /** For calls that needed approval: how it was settled. */
  decision?: DecisionLog;
  duration_ms: number;
}

const TAIL_BYTES = 1024 * 1024;

export class ActivityLog {
  private listeners = new Set<(e: ActivityEntry) => void>();

  constructor(private readonly file: string) {}

  append(entry: ActivityEntry): void {
    try {
      this.trim();
      appendFileSync(this.file, JSON.stringify(entry) + "\n", { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      console.error("activity log append failed", err);
    }
    for (const l of this.listeners) l(entry);
  }

  /** Past twice what readLast reads, only that much is kept. */
  private trim(): void {
    if ((statSync(this.file, { throwIfNoEntry: false })?.size ?? 0) <= 2 * TAIL_BYTES) return;
    const tail = readFileSync(this.file).subarray(-TAIL_BYTES);
    const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, tail.subarray(tail.indexOf(10) + 1), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  onAppend(fn: (e: ActivityEntry) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Newest first, at most `n` entries, read from the file's tail. */
  readLast(n = 200): ActivityEntry[] {
    let fd: number;
    try {
      fd = openSync(this.file, "r");
    } catch {
      return [];
    }
    try {
      const size = fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      let lines = buf.toString("utf8").split("\n");
      if (start > 0) lines = lines.slice(1); // first line may be partial
      const out: ActivityEntry[] = [];
      for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
        const line = lines[i]!.trim();
        if (!line) continue;
        try {
          out.push(JSON.parse(line) as ActivityEntry);
        } catch {
          // skip a corrupt line
        }
      }
      return out;
    } finally {
      closeSync(fd);
    }
  }
}
