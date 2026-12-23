/**
 * Trace span contract tests (GR-P0-1 AC-ARCH-11/12/16/17): serializer white list, byte cap,
 * buffering (one invoke per batch), sampling of ok spans only, and fail-open behaviour.
 */
import { describe, expect, it, vi } from "vitest";
import { TRACE_DEFAULTS } from "../../../config/validators/observability";
import {
  byteLength,
  createTraceLog,
  newTraceId,
  sanitizeAttrs,
  serializeTrace,
  TRACE_ATTR_KEYS,
} from "./trace";

const base = {
  trace_id: "0123456789abcdef",
  turn_id: "42",
  op_id: "aaaaaaaaaaaaaaaa",
  parent_op_id: null,
  name: "context.build" as const,
  route: "local" as const,
  t_start: 1000,
  t_end: 1012.34,
  ts: 1012,
  status: "ok" as const,
  err_code: null,
  attrs: {},
};

describe("trace serializer", () => {
  it("emits exactly the contract fields in order", () => {
    const parsed = JSON.parse(serializeTrace(base));
    expect(Object.keys(parsed)).toEqual([
      "ts",
      "trace_id",
      "turn_id",
      "op_id",
      "parent_op_id",
      "name",
      "route",
      "t_start",
      "t_end",
      "dur_ms",
      "status",
      "err_code",
      "attrs",
    ]);
    expect(parsed.dur_ms).toBe(12.3); // 1 decimal place
    expect(parsed.truncated).toBeUndefined();
  });

  it("drops attr keys outside the white list", () => {
    const attrs = sanitizeAttrs({
      backend: "ws",
      tool: "yui.run",
      text: "CANARY-7f3a",
      user_text: "secret",
      url: "https://x",
      delay_ms: 250,
      result_bytes: 42,
    } as never);
    expect(Object.keys(attrs).sort()).toEqual(["backend", "delay_ms", "result_bytes", "tool"]);
    for (const key of Object.keys(attrs)) expect(TRACE_ATTR_KEYS).toContain(key);
  });

  it("caps attr strings and keeps only finite numbers", () => {
    const attrs = sanitizeAttrs({
      screenshot: "omitted:capture_error",
      tool: "x".repeat(200),
      wait_ms: Number.NaN,
      chars: 12,
    } as never);
    expect(attrs.screenshot).toBe("omitted:capture_error");
    expect(String(attrs.tool).length).toBe(64);
    expect(attrs.wait_ms).toBeUndefined();
    expect(attrs.chars).toBe(12);
  });

  it("truncates by dropping attrs and marking truncated:true above max_record_bytes", () => {
    const line = serializeTrace(
      { ...base, attrs: { tool: "x".repeat(64), cmd: "y".repeat(64) } },
      300,
    );
    const parsed = JSON.parse(line);
    expect(byteLength(line)).toBeLessThanOrEqual(300);
    expect(parsed.truncated).toBe(true);
    expect(parsed.attrs).toEqual({});
  });

  it("keeps ordinary records under the 2048-byte default", () => {
    const line = serializeTrace({
      ...base,
      attrs: { backend: "ws", tools_n: 3, screenshot: "attached", chars: 240 },
    });
    expect(byteLength(line)).toBeLessThanOrEqual(TRACE_DEFAULTS.max_record_bytes);
  });

  it("generates 16 hex chars per id", () => {
    const id = newTraceId();
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(newTraceId()).not.toBe(id);
  });
});

describe("trace log buffering", () => {
  const cfg = { ...TRACE_DEFAULTS, enabled: true, flush_ms: 10, flush_records: 3 };

  it("sends one invoke per batch after flush_records", () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const trace = createTraceLog({ invoke, now: () => 5000, random: () => 0.5 }, cfg);
    for (let i = 0; i < 3; i++) trace.record({ ...base, traceId: "t", turnId: "1" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("append_trace_records", {
      lines: expect.any(Array),
      keepDays: cfg.keep_days,
    });
    expect(invoke.mock.calls[0][1].lines).toHaveLength(3);
  });

  it("does nothing while disabled (no file, no invoke)", () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const trace = createTraceLog({ invoke }, { ...cfg, enabled: false });
    trace.record(base);
    trace.flush();
    expect(invoke).not.toHaveBeenCalled();
    expect(trace.enabled()).toBe(false);
  });

  it("fails open: a rejected invoke never throws and leaves the log usable", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("read-only"));
    const trace = createTraceLog({ invoke, now: () => 1, random: () => 0.5 }, cfg);
    expect(() => {
      trace.record(base);
      trace.flush();
      trace.record({ ...base, status: "error", errCode: "boom" });
      trace.flush();
    }).not.toThrow();
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("samples only ok spans: error/timeout/cancelled always land", () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const trace = createTraceLog(
      { invoke, now: () => 1, random: () => 0.99 }, // above any low sample rate
      { ...cfg, sample_rate: 0.1, flush_records: 100 },
    );
    trace.record({ ...base, status: "ok" });
    trace.record({ ...base, status: "error", errCode: "e" });
    trace.record({ ...base, status: "timeout", errCode: "t" });
    trace.record({ ...base, status: "cancelled" });
    trace.flush();
    const lines = invoke.mock.calls[0][1].lines as string[];
    expect(lines).toHaveLength(3);
    expect(lines.join("\n")).not.toContain('"status":"ok"');
  });

  it("flushes on the timer when below flush_records", async () => {
    vi.useFakeTimers();
    try {
      const invoke = vi.fn().mockResolvedValue(undefined);
      const trace = createTraceLog({ invoke, now: () => 1, random: () => 0.5 }, cfg);
      trace.record(base);
      expect(invoke).not.toHaveBeenCalled();
      vi.advanceTimersByTime(20);
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
