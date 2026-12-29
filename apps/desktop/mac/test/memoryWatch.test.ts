import { describe, expect, it, vi } from "vitest";

import { MEMORY_THRESHOLDS, sampleMemory, startMemoryWatch, type MemoryReport } from "../src/telemetry/memoryWatch";

const GB = 2 ** 30;
const heapAt = (used: number) => () => ({ used, limit: 4.4 * GB, spaces: [{ name: "old_space", used: used - 10 * 2 ** 20 }] });

describe("memory watch", () => {
  it("reports nothing under the first threshold", () => {
    const report = vi.fn();
    const left = sampleMemory({ activity: () => ({}), report, heap: heapAt(0.5 * GB) }, MEMORY_THRESHOLDS);
    expect(left).toEqual(MEMORY_THRESHOLDS);
    expect(report).not.toHaveBeenCalled();
  });

  it("reports once per threshold, the highest crossed, with what was running", () => {
    const reports: MemoryReport[] = [];
    const d = { activity: () => ({ liveViews: 1, terminals: 0, screen: true }), report: (r: MemoryReport) => reports.push(r), uptimeSec: () => 3600 };
    let left = sampleMemory({ ...d, heap: heapAt(2.2 * GB) }, MEMORY_THRESHOLDS);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ thresholdGb: 2, heapUsedMb: Math.round((2.2 * GB) / 2 ** 20), uptimeMin: 60, activity: { liveViews: 1, screen: true } });
    expect(reports[0]!.spaces.old_space).toBeGreaterThan(2000);
    expect(left).toEqual([3 * GB]);
    left = sampleMemory({ ...d, heap: heapAt(2.5 * GB) }, left);
    expect(reports).toHaveLength(1);
    left = sampleMemory({ ...d, heap: heapAt(3.1 * GB) }, left);
    expect(reports.map((r) => r.thresholdGb)).toEqual([2, 3]);
    expect(left).toEqual([]);
  });

  it("still reports when the activity snapshot throws", () => {
    const report = vi.fn();
    sampleMemory({ activity: () => { throw new Error("not ready"); }, report, heap: heapAt(1.1 * GB) }, MEMORY_THRESHOLDS);
    expect(report.mock.calls[0]![0].activity).toEqual({ error: "not ready" });
  });

  it("samples on an unref'd interval", () => {
    let tick: () => void = () => {};
    const unref = vi.fn();
    const report = vi.fn();
    startMemoryWatch({ activity: () => ({}), report, heap: heapAt(1.5 * GB), setInterval: (fn) => ((tick = fn), { unref }) });
    expect(unref).toHaveBeenCalled();
    tick();
    tick();
    expect(report).toHaveBeenCalledOnce();
  });
});
