/**
 * backend-caller.trace.test.ts — GR-P0-1 trace flow through the HTTP stream path.
 *
 * Covers AC-ARCH-10 (one chain of spans under the turn's trace_id), AC-ARCH-11 (serialized
 * records carry only the contract fields and whitelisted attrs) and AC-ARCH-18 (cancel and
 * stall always close llm.done with a finite status — no open span).
 *
 * Spans are captured through the real trace log (setTraceLogForTests installs a recording
 * log whose invoke collects the serialized JSON lines), so the serializer and the emitter
 * wiring are exercised together.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRACE_DEFAULTS } from "../../config/validators/observability";
import { createReasoningStore } from "../../io/bridge/reasoning/reasoning-store";
import { createTraceLog, setTraceLogForTests, TRACE_ATTR_KEYS } from "../../io/chat/record/trace";
import type { Logger } from "../../logger";
import {
  CONFIG,
  completedEvent,
  createTestBackendCaller as createBackendCaller,
  createScriptedStream,
  deltaEvent,
  makeLogger,
  makeTurnOutput,
  turnOf,
  userEnv,
} from "../test-helpers";
import { createTurnFeed } from "../turn/turn-feed";
import type { BackendCaller } from "./backend-caller";
import { PRE_SPEECH_TIMEOUT_MS } from "./idle-watchdog";

const script = createScriptedStream();
let caller: BackendCaller;
let logger: Logger;

/** Installs an enabled trace log that captures the serialized span lines into `spans`. */
function installTrace() {
  const spans: Array<Record<string, unknown>> = [];
  const invoke = vi.fn(async (_cmd: string, args?: { lines: string[] }) => {
    for (const line of args?.lines ?? []) spans.push(JSON.parse(line));
  });
  const log = createTraceLog(
    { invoke: invoke as never, now: () => Date.now(), random: () => 0.5 },
    { ...TRACE_DEFAULTS, enabled: true, flush_records: 1000 },
  );
  setTraceLogForTests(log);
  return { spans, flush: () => log.flush() };
}

beforeEach(() => {
  script.reset();
  logger = makeLogger();
  caller = createBackendCaller({
    config: CONFIG,
    renderer: { applyDirective: vi.fn() } as never,
    getApiKey: async () => "k",
    getFetch: async () => undefined,
    stream: script.stream,
    turnOutput: makeTurnOutput(),
    turnFeed: createTurnFeed({ onToolStatus: vi.fn(), reasoning: createReasoningStore() }),
    logger,
  });
});

afterEach(() => {
  setTraceLogForTests(null);
  vi.useRealTimers();
});

describe("backend_caller — trace flow (GR-P0-1)", () => {
  it("a streamed HTTP turn emits one chain under the turn's trace_id (AC-10, AC-11)", async () => {
    const trace = installTrace();
    script.events = [deltaEvent("hi"), completedEvent({ speech_text: "hi" })];
    const turn = turnOf(userEnv(), 5);

    expect(await caller.call(turn)).toBe("ok");
    trace.flush();

    expect(trace.spans.map((s) => s.name)).toEqual([
      "context.build",
      "transport.send_turn",
      "llm.first_token",
      "llm.done",
    ]);
    for (const span of trace.spans) {
      expect(span.trace_id).toBe(turn.traceId);
      expect(span.turn_id).toBe("5");
      expect(span.status).toBe("ok");
      expect(typeof span.t_end).toBe("number");
      for (const key of Object.keys(span.attrs as Record<string, unknown>)) {
        expect(TRACE_ATTR_KEYS).toContain(key);
      }
    }
    expect(trace.spans[0]!.attrs).toEqual({ backend: "http" });
    expect(trace.spans[2]!.attrs).toEqual({ chars: 2 });
    expect(trace.spans[3]!.err_code).toBeNull();
  });

  it("a single-shot completed reply (no deltas) still emits llm.first_token", async () => {
    const trace = installTrace();
    script.events = [completedEvent({ speech_text: "only" })];
    const turn = turnOf(userEnv(), 8);

    expect(await caller.call(turn)).toBe("ok");
    trace.flush();

    expect(trace.spans.map((s) => s.name)).toEqual([
      "context.build",
      "transport.send_turn",
      "llm.first_token",
      "llm.done",
    ]);
    const firstToken = trace.spans.find((s) => s.name === "llm.first_token");
    expect(firstToken!.attrs).toEqual({ chars: 4 });
    expect(typeof firstToken!.t_end).toBe("number");
  });

  it("a cancelled call and a stalled call close llm.done with a finite status (AC-18)", async () => {
    const trace = installTrace();

    // Cancel: the user supersedes the call before it starts.
    const aborted = new AbortController();
    aborted.abort();
    const cancelledTurn = turnOf(userEnv(), 6);
    expect(await caller.call(cancelledTurn, aborted.signal)).toBe("superseded_by_user");
    trace.flush();

    const cancelledDone = trace.spans.find((s) => s.name === "llm.done");
    expect(cancelledDone).toMatchObject({
      trace_id: cancelledTurn.traceId,
      status: "cancelled",
      err_code: "superseded_by_user",
    });
    expect(typeof cancelledDone!.t_end).toBe("number");

    // Stall: the backend never sends a first event inside the pre-speech budget.
    trace.spans.length = 0;
    vi.useFakeTimers();
    script.events = [];
    script.hangAt = 0;
    const stalledTurn = turnOf(userEnv(), 7);
    const pending = caller.call(stalledTurn);
    await vi.advanceTimersByTimeAsync(PRE_SPEECH_TIMEOUT_MS);
    expect(await pending).toBe("network_stall");
    trace.flush();

    const stalledDone = trace.spans.find((s) => s.name === "llm.done");
    expect(stalledDone).toMatchObject({
      trace_id: stalledTurn.traceId,
      status: "timeout",
      err_code: "network_stall",
    });
    // No span is left open: every recorded span has a numeric t_end.
    for (const span of trace.spans) expect(typeof span.t_end).toBe("number");
  });
});
