import { describe, expect, it } from "vitest";
import { createTimingRing, percentile, summarizeTimings } from "./qa-stats";

describe("qa-stats (QA hook timing summary)", () => {
  it("computes nearest-rank percentiles over finite samples", () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(samples, 0.5)).toBe(50);
    expect(percentile(samples, 0.95)).toBe(95);
    expect(percentile([], 0.5)).toBe(0);
    expect(percentile([5, Number.NaN, 1], 0.5)).toBe(1);
  });

  it("summarizes n/avg/p50/p95/max and ignores non-finite values", () => {
    expect(summarizeTimings([])).toEqual({ n: 0, avg_ms: 0, p50_ms: 0, p95_ms: 0, max_ms: 0 });
    const s = summarizeTimings([10, 20, 30, 40, Number.POSITIVE_INFINITY]);
    expect(s.n).toBe(4);
    expect(s.avg_ms).toBe(25);
    expect(s.p50_ms).toBe(20);
    expect(s.p95_ms).toBe(40);
    expect(s.max_ms).toBe(40);
  });

  it("keeps only the last `capacity` samples in the ring", () => {
    const ring = createTimingRing(3);
    for (const v of [1, 2, 3, 4, 5]) ring.push(v);
    expect(ring.samples()).toEqual([3, 4, 5]);
    expect(ring.summary().n).toBe(3);
    expect(ring.summary().max_ms).toBe(5);
    ring.clear();
    expect(ring.samples()).toEqual([]);
  });
});
