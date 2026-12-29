import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ActivityLog, type ActivityEntry } from "../src/access/activity";

let dir: string;
beforeEach(() => (dir = mkdtempSync(path.join(tmpdir(), "azaris-activity-"))));
afterEach(() => rmSync(dir, { force: true, recursive: true }));

it("drops the oldest calls once the log is large", () => {
  const file = path.join(dir, "activity.jsonl");
  const entry = (n: number): ActivityEntry => ({ ts: String(n), agent_id: "a", agent_name: "Alfred", tool: "local_shell_run", args: "x".repeat(1000), outcome: "ok", duration_ms: 1 });
  writeFileSync(file, Array.from({ length: 2500 }, (_, n) => JSON.stringify(entry(n)) + "\n").join(""));
  const log = new ActivityLog(file);
  log.append(entry(2500));
  expect(statSync(file).size).toBeLessThan(1.1 * 1024 * 1024);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const kept = readFileSync(file, "utf8").trim().split("\n").map((l) => (JSON.parse(l) as ActivityEntry).ts);
  expect(kept[0]).not.toBe("0");
  expect(kept.slice(-2)).toEqual(["2499", "2500"]);
  expect(log.readLast(1)[0]?.ts).toBe("2500");
});
