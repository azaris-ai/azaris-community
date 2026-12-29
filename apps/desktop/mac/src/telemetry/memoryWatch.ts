// Tells us what the main process was doing while its JavaScript heap grew. A
// process that runs out of heap leaves only "heap full" behind, not what
// filled it. This samples the heap every few minutes and, the first time it
// passes each threshold, sends one warning carrying the heap's spaces, the
// uptime and what was running then (live views, Terminal tabs, Claude Code
// runs, the tunnel, which switches are on). Nothing else leaves the Mac:
// counts and switches, never paths, URLs or content.

import v8 from "node:v8";

export const MEMORY_SAMPLE_MS = 5 * 60_000;
/** Heap use (bytes) that earns a report, each once per run. */
export const MEMORY_THRESHOLDS = [1, 2, 3].map((gb) => gb * 2 ** 30);

export type ActivitySnapshot = Record<string, number | boolean | string>;

export interface MemoryReport {
  thresholdGb: number;
  heapUsedMb: number;
  heapLimitMb: number;
  uptimeMin: number;
  spaces: Record<string, number>;
  activity: ActivitySnapshot;
}

export interface MemoryWatchDeps {
  /** What is running now (counts and switches only). */
  activity(): ActivitySnapshot;
  report(r: MemoryReport): void;
  heap?: () => { used: number; limit: number; spaces: { name: string; used: number }[] };
  uptimeSec?: () => number;
  setInterval?: (fn: () => void, ms: number) => { unref?(): void };
}

const mb = (n: number) => Math.round(n / 2 ** 20);

function v8Heap() {
  const s = v8.getHeapStatistics();
  return {
    used: s.used_heap_size,
    limit: s.heap_size_limit,
    spaces: v8.getHeapSpaceStatistics().map((x) => ({ name: x.space_name, used: x.space_used_size })),
  };
}

/** One sample; returns the thresholds still unreported. Exported for tests. */
export function sampleMemory(d: MemoryWatchDeps, pending: number[]): number[] {
  const heap = (d.heap ?? v8Heap)();
  const crossed = pending.filter((t) => heap.used >= t);
  if (crossed.length === 0) return pending;
  const top = Math.max(...crossed);
  let activity: ActivitySnapshot;
  try {
    activity = d.activity();
  } catch (err) {
    activity = { error: String((err as Error)?.message ?? err) };
  }
  d.report({
    thresholdGb: Math.round(top / 2 ** 30),
    heapUsedMb: mb(heap.used),
    heapLimitMb: mb(heap.limit),
    uptimeMin: Math.round((d.uptimeSec ?? process.uptime)() / 60),
    spaces: Object.fromEntries(heap.spaces.map((s) => [s.name, mb(s.used)])),
    activity,
  });
  return pending.filter((t) => t > top);
}

export function startMemoryWatch(d: MemoryWatchDeps): void {
  let pending = [...MEMORY_THRESHOLDS];
  const timer = (d.setInterval ?? setInterval)(() => {
    if (pending.length === 0) return;
    try {
      pending = sampleMemory(d, pending);
    } catch {
      /* a sample never breaks the app */
    }
  }, MEMORY_SAMPLE_MS);
  timer.unref?.();
}
