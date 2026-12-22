import { describe, expect, it } from "vitest";
import { TRACE_DEFAULTS, validateObservability } from "./observability";
import { ConfigError } from "./shared";

const FILE = "observability.json";
const raw = (trace: Record<string, unknown> = {}): unknown => ({
  trace: { ...TRACE_DEFAULTS, ...trace },
});

/** The issues a rejected trace block reports. */
function issuesOf(trace: Record<string, unknown>): string[] {
  try {
    validateObservability(FILE, raw(trace));
    expect.unreachable("validateObservability should have thrown");
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as ConfigError).issues;
  }
}

describe("validateObservability — minimums", () => {
  it("accepts the shipped defaults", () => {
    expect(validateObservability(FILE, raw())).toEqual({ trace: TRACE_DEFAULTS });
  });

  it("allows the exact lower bounds", () => {
    const out = validateObservability(
      FILE,
      raw({ keep_days: 1, max_record_bytes: 128, flush_ms: 0, flush_records: 1 }),
    );
    expect(out.trace).toMatchObject({
      keep_days: 1,
      max_record_bytes: 128,
      flush_ms: 0,
      flush_records: 1,
    });
  });

  it.each([
    ["keep_days", 0],
    ["max_record_bytes", 0],
    ["max_record_bytes", 127],
    ["flush_records", 0],
  ])("rejects %s = %i", (key, value) => {
    const issues = issuesOf({ [key]: value });
    expect(issues.some((i) => i.startsWith(`trace.${key} must be an integer >=`))).toBe(true);
  });
});
