/**
 * Trace spans — one JSON line per span, the turn/operation timeline (GR-P0-1 R3/R6).
 *
 * The contract is fixed (29_arch_gr_v1 §2.5): `ts, trace_id, turn_id, op_id, parent_op_id,
 * name, route, t_start, t_end, dur_ms, status, err_code, attrs` — plus `truncated:true` only
 * when attrs had to be dropped to fit `max_record_bytes`. Nothing else goes into a record:
 * no message text, no image bytes, no tool arguments, no paths, no secrets.
 *
 * Emission is fail-open like the turn record: a disabled trace is a no-op, a failed invoke
 * only logs at debug and never breaks the turn that produced the span. Records are buffered
 * (flush_records / flush_ms) and sent as ONE invoke per batch, so the hot path pays one IPC
 * round trip per batch at most.
 */

import { TRACE_DEFAULTS, type TraceConfig } from "../../../config/validators/observability";
import { createLogger } from "../../../logger";
import { isTauri } from "../../../tauri-env";

const log = createLogger("trace");

/** Span names (R3 enum). Adding one is a contract change — trace_report.py groups by them. */
export const TRACE_NAMES = [
  "turn.arrive",
  "context.build",
  "capture.screen",
  "transport.send_turn",
  "transport.first_frame",
  "llm.first_token",
  "llm.done",
  "tool_call",
  "mcp.start",
  "mcp.call",
  "ttl.wait",
  "render.start",
  "render.end",
  "tts.first_audio",
  "rdp.step",
  "ws.reconnect",
] as const;

export type TraceName = (typeof TRACE_NAMES)[number];

export const TRACE_ROUTES = ["llm", "transport", "ttl", "mcp", "rdp", "render", "local"] as const;
export type TraceRoute = (typeof TRACE_ROUTES)[number];

export const TRACE_STATUSES = ["ok", "error", "cancelled", "timeout", "skipped"] as const;
export type TraceStatus = (typeof TRACE_STATUSES)[number];

/**
 * The only attr keys a record may carry (R3 white list + `delay_ms` from R4's ws.reconnect).
 * Anything else is dropped by the serializer, so a caller cannot leak text by habit.
 */
export const TRACE_ATTR_KEYS = [
  "backend",
  "tools_n",
  "screenshot",
  "wait_ms",
  "chars",
  "plugin",
  "tool",
  "cmd",
  "rc",
  "step",
  "delay_ms",
] as const;

export type TraceAttrKey = (typeof TRACE_ATTR_KEYS)[number];

/** Attr values are numbers, short ids or booleans — never free text. */
export type TraceAttrValue = string | number | boolean;
export type TraceAttrs = Partial<Record<TraceAttrKey, TraceAttrValue>>;

export interface TraceRecord {
  ts: number;
  trace_id: string;
  turn_id: string;
  op_id: string;
  parent_op_id: string | null;
  name: TraceName;
  route: TraceRoute;
  t_start: number;
  t_end: number;
  dur_ms: number;
  status: TraceStatus;
  err_code: string | null;
  attrs: TraceAttrs;
  /** Present only when attrs were dropped to respect `max_record_bytes`. */
  truncated?: true;
}

/** A span before its ids and timestamps are filled in by the log. */
export interface TraceSpanInput {
  name: TraceName;
  route: TraceRoute;
  /** Absent: the ambient turn's id (set at turn.arrive), else "-". See setCurrentTurnTrace. */
  traceId?: string;
  /** Absent: the ambient turn's id, else "-". */
  turnId?: string;
  opId?: string;
  parentOpId?: string | null;
  tStart?: number;
  tEnd?: number;
  status: TraceStatus;
  errCode?: string | null;
  attrs?: TraceAttrs;
}

// ─────────────────────────────────────────────────────────────────────────────
// ids and serializer (pure — unit-tested by AC-ARCH-11)
// ─────────────────────────────────────────────────────────────────────────────

/** 16 hex chars, unpredictable: op/trace ids must not be guessable across turns. */
export function newTraceId(random: () => number = defaultRandom): string {
  let out = "";
  for (let i = 0; i < 16; i++) out += Math.floor(random() * 16).toString(16);
  return out;
}

function defaultRandom(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    // 32 bits at a time is plenty for one hex nibble and avoids a syscall per byte.
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 0x1_0000_0000;
  }
  return Math.random();
}

const MAX_ID_CHARS = 64;
const MAX_ATTR_STRING_CHARS = 64;

/** Clamps an id/word to a bounded, single-line token. */
function clampToken(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.length === 0) return fallback;
  const oneLine = value.replace(/[\r\n]/g, " ");
  return oneLine.length > MAX_ID_CHARS ? oneLine.slice(0, MAX_ID_CHARS) : oneLine;
}

/** Keeps white-listed keys with scalar, bounded values; drops everything else. */
export function sanitizeAttrs(raw: TraceAttrs | undefined): TraceAttrs {
  const out: TraceAttrs = {};
  if (!raw || typeof raw !== "object") return out;
  for (const key of TRACE_ATTR_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === "number") {
      if (Number.isFinite(v)) out[key] = v;
    } else if (typeof v === "boolean") {
      out[key] = v;
    } else if (typeof v === "string") {
      out[key] = v.length > MAX_ATTR_STRING_CHARS ? v.slice(0, MAX_ATTR_STRING_CHARS) : v;
    }
  }
  return out;
}

/** 1-decimal ms, as the contract's `dur_ms` asks. */
function durMs(tStart: number, tEnd: number): number {
  return Math.round(Math.max(0, tEnd - tStart) * 10) / 10;
}

/**
 * Serializes one span to the single JSON line the trace file stores.
 * Fixed field order; ids clamped; attrs filtered to the white list; when the line would exceed
 * `maxRecordBytes` the attrs are dropped and `truncated:true` is set (R3).
 */
export function serializeTrace(
  record: Omit<TraceRecord, "ts" | "dur_ms"> & { ts?: number },
  maxRecordBytes: number = TRACE_DEFAULTS.max_record_bytes,
): string {
  const base: TraceRecord = {
    ts: record.ts ?? record.t_end,
    trace_id: clampToken(record.trace_id, "-"),
    turn_id: clampToken(record.turn_id, "-"),
    op_id: clampToken(record.op_id, "-"),
    parent_op_id: record.parent_op_id ? clampToken(record.parent_op_id, "-") : null,
    name: record.name,
    route: record.route,
    t_start: record.t_start,
    t_end: record.t_end,
    dur_ms: durMs(record.t_start, record.t_end),
    status: record.status,
    err_code: record.err_code ? clampToken(record.err_code, "-") : null,
    attrs: sanitizeAttrs(record.attrs),
  };
  const line = JSON.stringify(base);
  if (byteLength(line) <= maxRecordBytes) return line;
  const truncated: TraceRecord = { ...base, attrs: {}, truncated: true };
  return JSON.stringify(truncated);
}

/** UTF-8 byte length without Buffer/TextEncoder assumptions in older test runtimes. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

// ─────────────────────────────────────────────────────────────────────────────
// buffered log
// ─────────────────────────────────────────────────────────────────────────────

export interface TraceLogDeps {
  /** `@tauri-apps/api/core` invoke. */
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  /** Wall clock (ms). Injected in tests. */
  now?: () => number;
  /** Random source for sampling and op ids. Injected in tests. */
  random?: () => number;
}

export interface TraceLog {
  /** True when spans are kept — callers may skip building heavy attrs otherwise. */
  enabled(): boolean;
  /** Replaces the knobs (config load / hot reload). */
  configure(cfg: TraceConfig): void;
  /** Records one finished span. Never throws. */
  record(span: TraceSpanInput): void;
  /** Sends the buffered lines now. Never throws. */
  flush(): void;
}

/**
 * Buffer + sampling + fail-open append. Sampling applies to `ok` spans only: an error, timeout
 * or cancelled span is always kept (R6) — the reason the trace exists.
 */
export function createTraceLog(deps: TraceLogDeps, cfg: TraceConfig = TRACE_DEFAULTS): TraceLog {
  const now = deps.now ?? (() => Date.now());
  const random = deps.random ?? defaultRandom;
  let config: TraceConfig = { ...cfg };
  let buffer: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  function invokeFailed(err: unknown): void {
    // Fail-open: one debug line, the turn goes on. Never rethrown, never retried.
    log.debug("trace_append_failed", { error: String(err) });
  }

  function send(): void {
    if (buffer.length === 0) return;
    const lines = buffer;
    buffer = [];
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      deps
        .invoke("append_trace_records", { lines, keepDays: config.keep_days })
        .catch(invokeFailed);
    } catch (err) {
      invokeFailed(err);
    }
  }

  return {
    enabled() {
      return config.enabled;
    },
    configure(next) {
      config = { ...next };
    },
    record(span) {
      if (!config.enabled) return;
      // ok spans are sampled; anything else always lands.
      if (span.status === "ok" && config.sample_rate < 1 && random() >= config.sample_rate) return;
      const tEnd = span.tEnd ?? now();
      const line = serializeTrace(
        {
          trace_id: span.traceId ?? "-",
          turn_id: span.turnId ?? "-",
          op_id: span.opId ?? newTraceId(random),
          parent_op_id: span.parentOpId ?? null,
          name: span.name,
          route: span.route,
          t_start: span.tStart ?? tEnd,
          t_end: tEnd,
          ts: now(),
          status: span.status,
          err_code: span.errCode ?? null,
          attrs: span.attrs ?? {},
        },
        config.max_record_bytes,
      );
      buffer.push(line);
      if (buffer.length >= config.flush_records) {
        send();
        return;
      }
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          send();
        }, config.flush_ms);
      }
    },
    flush() {
      send();
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// app singleton
// ─────────────────────────────────────────────────────────────────────────────

async function defaultDeps(): Promise<TraceLogDeps | undefined> {
  if (!isTauri()) return undefined;
  const { invoke } = await import("@tauri-apps/api/core");
  return { invoke };
}

let singleton: TraceLog | null = null;

/** The app-wide trace log. Created lazily; disabled until configureTrace runs. */
export function traceLog(): TraceLog {
  if (singleton) return singleton;
  // Until Tauri's invoke resolves, spans queue and are dropped on flush — a startup turn
  // before the module loads is never worth blocking; the buffer is empty anyway when disabled.
  singleton = createTraceLog({
    invoke: (cmd, args) => {
      return defaultDeps().then((d) => {
        if (!d) return undefined as never;
        return d.invoke(cmd, args);
      });
    },
  });
  return singleton;
}

/** Applies configs/observability.json's trace block (called once after config load). */
export function configureTrace(cfg: TraceConfig): void {
  traceLog().configure(cfg);
  // Rust-side spans (capture.screen, mcp.start, mcp.call) honour the same master switch, so a
  // disabled trace creates no file even before any TypeScript span flushes (R2).
  if (!isTauri()) return;
  void defaultDeps()
    .then((deps) => deps?.invoke("set_trace_enabled", { enabled: cfg.enabled }))
    .catch((err) => log.debug("trace_configure_failed", { error: String(err) }));
}

/** Records one finished span on the app-wide log. Cheap no-op while disabled. */
export function traceSpan(span: TraceSpanInput): void {
  const ambient = currentTurnTrace();
  traceLog().record({
    ...span,
    traceId: span.traceId ?? ambient?.traceId ?? "-",
    turnId: span.turnId ?? ambient?.turnId ?? "-",
  });
}

/**
 * The turn whose spans are being emitted right now. Set at turn.arrive and replaced by the next
 * turn's begin (not cleared at turn end: render and TTS spans land after the backend call
 * returns). Emitters that run inside the turn but have no Turn at hand (context builder,
 * screenshot provider, render/TTS pipeline) read this; an explicit traceId always wins.
 * One turn at a time is the normal case; a superseded call's late span may land on the newer
 * turn's id — acceptable for v1 and noted in docs/reference/trace.md.
 */
let ambientTurn: { traceId: string; turnId: string } | null = null;

export function setCurrentTurnTrace(turn: { traceId: string; turnId: string } | null): void {
  ambientTurn = turn;
}

export function currentTurnTrace(): { traceId: string; turnId: string } | null {
  return ambientTurn;
}

/** Test seam: drops the singleton so a test can configure its own. */
export function resetTraceLogForTests(): void {
  singleton = null;
}

/** Test seam: installs a recording log so a test can assert the spans an emitter produced. */
export function setTraceLogForTests(log: TraceLog | null): void {
  singleton = log;
}
