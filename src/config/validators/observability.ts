/**
 * The observability.json type and the validation of the trace knobs (GR-P0-1 R2).
 *
 * configs/observability.json — operational tracing, off by default at the first release.
 * `enabled=false` means no trace file is ever created; the rest of the knobs keep their
 * shipped defaults so flipping the switch needs no other change.
 */
import { assertValid, ConfigError, isObject } from "./shared";

/** The `trace` block of configs/observability.json (GR-P0-1 R2, 29_arch_gr_v1 §2.3). */
export interface TraceConfig {
  /** Master switch. Off means the trace log is a no-op and never creates a file. */
  enabled: boolean;
  /** Share of `ok` spans kept (0..1). error/timeout/cancelled spans are always kept. */
  sample_rate: number;
  /** Days of `trace_YYYY-MM-DD.jsonl` files kept by the Rust log's retention sweep. */
  keep_days: number;
  /** Hard cap of one serialized record, bytes; attrs are dropped (truncated:true) above it. */
  max_record_bytes: number;
  /** Flush the TS buffer after this long even below flush_records. */
  flush_ms: number;
  /** Flush the TS buffer as soon as it holds this many records. */
  flush_records: number;
}

export interface ObservabilityConfig {
  trace: TraceConfig;
}

const TRACE_KEYS = [
  "enabled",
  "sample_rate",
  "keep_days",
  "max_record_bytes",
  "flush_ms",
  "flush_records",
] as const;

/** Shipped defaults — the same values as configs/observability.json (GR-P0-1 R2). */
export const TRACE_DEFAULTS: TraceConfig = {
  enabled: false,
  sample_rate: 1.0,
  keep_days: 7,
  max_record_bytes: 2048,
  flush_ms: 500,
  flush_records: 50,
};

export function validateObservability(file: string, raw: unknown): ObservabilityConfig {
  if (!isObject(raw)) throw new ConfigError(file, ["not an object"]);
  const issues: string[] = [];

  const traceRaw = raw.trace;
  if (!isObject(traceRaw)) {
    throw new ConfigError(file, ["trace must be an object"]);
  }

  const trace = { ...TRACE_DEFAULTS };
  if (typeof traceRaw.enabled !== "boolean") {
    issues.push(`trace.enabled must be a boolean (got: ${JSON.stringify(traceRaw.enabled)})`);
  } else {
    trace.enabled = traceRaw.enabled;
  }

  // integral numbers with per-key minimums: a zero max_record_bytes would never fit a span line,
  // and zero flush_records / keep_days disable buffering or retention (review M-minor).
  const TRACE_MIN = {
    keep_days: 1,
    max_record_bytes: 128,
    flush_ms: 0,
    flush_records: 1,
  } as const;
  for (const key of ["keep_days", "max_record_bytes", "flush_ms", "flush_records"] as const) {
    const v = traceRaw[key];
    const min = TRACE_MIN[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || !Number.isInteger(v)) {
      issues.push(`trace.${key} must be an integer >= ${min} (got: ${JSON.stringify(v)})`);
      continue;
    }
    trace[key] = v;
  }

  const sr = traceRaw.sample_rate;
  if (typeof sr !== "number" || !Number.isFinite(sr) || sr < 0 || sr > 1) {
    issues.push(`trace.sample_rate must be a number in [0, 1] (got: ${JSON.stringify(sr)})`);
  } else {
    trace.sample_rate = sr;
  }

  // Unknown keys are rejected so a typo cannot silently disable a knob.
  for (const key of Object.keys(traceRaw)) {
    if (!(TRACE_KEYS as readonly string[]).includes(key)) {
      issues.push(`trace.${key} is not a known trace knob`);
    }
  }

  assertValid(file, issues);
  return { trace };
}
