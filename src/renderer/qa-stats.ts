/**
 * Rolling timing statistics for the QA debug hook (`window.__yuiOpenaniDebug`): renderer frame
 * times and `openani_sample` call durations over the last N samples. Pure functions, no three.js,
 * so the numbers the tester reads (AC-N1 step timing, PERF-01/02 fps, PERF-04 sample latency)
 * are unit-testable.
 */

export interface TimingSummary {
  n: number;
  avg_ms: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** Nearest-rank percentile (p in [0,1]) over a sorted copy; 0 for an empty list. */
export function percentile(samples: readonly number[], p: number): number {
  const finite = samples.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return 0;
  const sorted = [...finite].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return round3(sorted[rank]!);
}

export function summarizeTimings(samples: readonly number[]): TimingSummary {
  const finite = samples.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return { n: 0, avg_ms: 0, p50_ms: 0, p95_ms: 0, max_ms: 0 };
  const avg = finite.reduce((a, b) => a + b, 0) / finite.length;
  return {
    n: finite.length,
    avg_ms: round3(avg),
    p50_ms: percentile(finite, 0.5),
    p95_ms: percentile(finite, 0.95),
    max_ms: round3(Math.max(...finite)),
  };
}

export interface TimingRing {
  push(ms: number): void;
  samples(): number[];
  summary(): TimingSummary;
  clear(): void;
}

/** Fixed-capacity FIFO of timing samples in ms; oldest samples fall off. */
export function createTimingRing(capacity: number): TimingRing {
  const cap = Math.max(1, Math.floor(capacity));
  const items: number[] = [];
  return {
    push(ms) {
      if (!Number.isFinite(ms)) return;
      items.push(ms);
      if (items.length > cap) items.shift();
    },
    samples: () => [...items],
    summary: () => summarizeTimings(items),
    clear() {
      items.length = 0;
    },
  };
}
