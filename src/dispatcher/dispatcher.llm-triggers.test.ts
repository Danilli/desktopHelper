/**
 * dispatcher.llm-triggers.test.ts — the llm_triggers gate in the dispatcher (AC-LT-01…06, 12…19).
 *
 * The gate drops a tier-2 envelope whose `llm_triggers` key is off before it reaches the backend,
 * returns its attached signals through onTurnDropped, withdraws waiting candidates whose key was
 * switched off, and never touches a user turn, a tier-1 reaction, or an in-flight turn.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeekConfig } from "../config/validators/avatar/types";
import {
  defaultLlmTriggers,
  type LlmTriggerKey,
  type LlmTriggerSettings,
} from "../config/validators/llm-triggers";
import type { SignalGroup } from "../contract";
import type { BackendCaller } from "./backend/backend-caller";
import { type BusEnvelope, createEventBus, type EventBus } from "./core/event-bus";
import { createGuardrails } from "./core/guardrails";
import { createDispatcher, type Dispatcher, type DispatcherDeps } from "./dispatcher";
import {
  ALL_LLM_TRIGGERS,
  createDefaultAddressedChain,
  type DeferredCall,
  dragHeldEnv,
  droppedEnv,
  headPatEnv,
  makeDeferredBackendCaller,
  makeLogger,
  NOW,
  peekEnv,
  permissiveGuardrailsConfig,
  SIGNAL_ENVELOPE,
  touchEnv,
  uiQuitCancelledEnv,
  userEnv,
  windowSitEnv,
} from "./test-helpers";
import { createTurnLog, type TurnLog } from "./turn/turn";

const PEEK_CONFIG: PeekConfig = {
  side_out_frac: 0.28,
  side_in_frac: 0.23,
  inset_frac: 0.12,
  mirror_side: "right",
};

const group = (): SignalGroup => ({ envelope: SIGNAL_ENVELOPE, items: [{ text: "done" }] });

const tapBored = (payload: Record<string, unknown> = {}): BusEnvelope => ({
  source: "os_event_watcher",
  event_name: "proactive.tap_bored",
  ts: NOW,
  payload: { cue_id: "tap_bored", ...payload },
});
const idlePause = (id: string): BusEnvelope => ({
  source: "timer_scheduler",
  event_name: `proactive.${id}`,
  ts: NOW,
  payload: { cue_id: id },
});
const scheduleCue = (): BusEnvelope => ({
  source: "timer_scheduler",
  event_name: "schedule.lunch",
  ts: NOW,
  payload: { cue_id: "lunch" },
});
const firstActivity = (): BusEnvelope => ({
  source: "os_event_watcher",
  event_name: "time_milestone.first_activity",
  ts: NOW,
  payload: { name: "first_activity" },
});
const focusEnded = (): BusEnvelope => ({
  source: "focus_source",
  event_name: "focus.ended",
  ts: NOW,
  dnd_override: true,
  payload: { planned_min: 25, elapsed_min: 25, ended_early: false },
});
const screenAppSwitched = (): BusEnvelope => ({
  source: "screen_watcher",
  event_name: "proactive.screen_app_switched",
  ts: NOW,
  payload: {},
});
const screenLongSession = (): BusEnvelope => ({
  source: "screen_watcher",
  event_name: "proactive.screen_long_session",
  ts: NOW,
  payload: {},
});
const signalsBatch = (source: BusEnvelope["source"] = "timer_scheduler"): BusEnvelope => ({
  source,
  event_name: "signals.batch",
  ts: NOW,
  payload: { signals: [group()] },
});
const signalsUrgent = (): BusEnvelope => ({
  source: "urgent_signal_source",
  event_name: "signals.urgent",
  ts: NOW,
  payload: { signals: [group()] },
});
const addressedLine = (): BusEnvelope => ({
  source: "addressed_source",
  event_name: "addressed.character",
  ts: NOW,
  payload: { from: "perlica", name: "Perlica", line: "hi" },
});
const relationShift = (): BusEnvelope => ({
  source: "relation_source",
  event_name: "relation.shift",
  ts: NOW,
  payload: { from: "neutral", to: "warm" },
});
const uiResisted = (): BusEnvelope => ({
  source: "os_event_watcher",
  event_name: "proactive.ui_resisted",
  ts: NOW,
  payload: { action: "rest" },
});
const uiControlChanged = (): BusEnvelope => ({
  source: "os_event_watcher",
  event_name: "proactive.ui_control_changed",
  ts: NOW,
  payload: { control: "voice_muted" },
});

/** One envelope per key — the full catalog the default (all off) must silence. */
const ALL_19: BusEnvelope[] = [
  touchEnv(),
  headPatEnv(),
  dragHeldEnv(),
  windowSitEnv(),
  peekEnv(),
  droppedEnv(),
  idlePause("short_break"),
  scheduleCue(),
  firstActivity(),
  focusEnded(),
  screenAppSwitched(),
  screenLongSession(),
  signalsBatch(),
  signalsUrgent(),
  addressedLine(),
  relationShift(),
  uiResisted(),
  uiQuitCancelledEnv(),
  uiControlChanged(),
];

let bus: EventBus;
let turnLog: TurnLog;
let callDeferred: DeferredCall[];
let backendCaller: BackendCaller;
let dispatcher: Dispatcher;
let applyDirective: ReturnType<typeof vi.fn>;
let llmTriggers: LlmTriggerSettings;
let dndOn: boolean;
let buffered: SignalGroup[];
let urgentBuffered: SignalGroup[];
let onTurnDropped: ReturnType<typeof vi.fn<(env: BusEnvelope, reason: string) => void>>;

const advance = async (ms = 20): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};
const triggerOf = (call: number): BusEnvelope =>
  vi.mocked(backendCaller.call).mock.calls[call]![0].trigger;
const dropEvents = (d: Dispatcher): Array<[string, string]> =>
  d.recentDrops(50).map((r) => [r.event_name, r.reason]);

function withOnly(key: LlmTriggerKey): LlmTriggerSettings {
  return { ...defaultLlmTriggers(), [key]: true };
}

function restoreSignals(env: BusEnvelope): void {
  for (const g of (env.payload?.signals as SignalGroup[] | undefined) ?? []) {
    (g.envelope.delivery === "urgent" ? urgentBuffered : buffered).push(g);
  }
}

function make(over: Partial<DispatcherDeps> = {}): Dispatcher {
  dispatcher = createDispatcher({
    bus,
    renderer: {
      applyDirective,
      setPerchTarget: vi.fn(),
      setPeekTarget: vi.fn(),
      playMotion: vi.fn(() => null),
      getCurrentMotion: vi.fn(() => null),
    } as never,
    backendCaller,
    guardrails: createGuardrails(permissiveGuardrailsConfig(), { now: () => Date.now() }),
    turnLog,
    hasOutstandingSpeech: () => false,
    addressedChain: createDefaultAddressedChain(),
    logger: makeLogger(),
    peekConfig: () => PEEK_CONFIG,
    llmTriggers: () => llmTriggers,
    isDndOn: () => dndOn,
    drainSignals: () => buffered.splice(0),
    drainUrgentSignals: () => urgentBuffered.splice(0),
    hasBufferedSignals: () => buffered.length > 0 || urgentBuffered.length > 0,
    restoreSignals,
    onTurnDropped: (env, reason) => {
      onTurnDropped(env, reason);
      // wire-dispatcher restores the envelope's signals from onTurnDropped.
      restoreSignals(env);
    },
    ...over,
  } as DispatcherDeps);
  dispatcher.start();
  return dispatcher;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  bus = createEventBus();
  turnLog = createTurnLog();
  callDeferred = [];
  backendCaller = makeDeferredBackendCaller(callDeferred);
  applyDirective = vi.fn();
  llmTriggers = ALL_LLM_TRIGGERS;
  dndOn = false;
  buffered = [];
  urgentBuffered = [];
  onTurnDropped = vi.fn();
});
afterEach(() => {
  dispatcher.stop();
  vi.useRealTimers();
});

describe("llm_triggers gate — default and the always-on paths (AC-LT-01…03)", () => {
  it("drops every one of the 19 triggers as trigger_disabled when all keys are off", async () => {
    llmTriggers = defaultLlmTriggers();
    const d = make();
    for (const e of ALL_19) {
      bus.push({ ...e });
      await advance();
      expect(backendCaller.call).not.toHaveBeenCalled();
    }
    expect(dropEvents(d)).toEqual(ALL_19.map((e) => [e.event_name, "trigger_disabled"]));
  });

  it.each([
    "user.text_submitted",
    "user.voice_segment_ready",
  ])("always lets %s reach the backend, even with every key off", async (eventName) => {
    llmTriggers = defaultLlmTriggers();
    const d = make();
    bus.push({ ...userEnv("hi"), event_name: eventName });
    await advance();
    expect(backendCaller.call).toHaveBeenCalledOnce();
    expect(d.recentDrops()).toEqual([]);
  });

  it("renders tier-1 reactions locally and never gates them, even with every key off", async () => {
    llmTriggers = defaultLlmTriggers();
    const d = make();
    bus.push({
      source: "os_event_watcher",
      event_name: "user.tap_region",
      ts: NOW,
      payload: { motion_id: "shy" },
    });
    await advance();
    expect(applyDirective).toHaveBeenCalled();
    expect(backendCaller.call).not.toHaveBeenCalled();
    expect(d.recentDrops()).toEqual([]);
  });
});

describe("llm_triggers gate — waiting and in-flight edges (AC-LT-04…06)", () => {
  it("withdraws a waiting candidate whose key turned off before the release", async () => {
    llmTriggers = ALL_LLM_TRIGGERS;
    dndOn = true;
    const d = make();
    bus.push(scheduleCue());
    await advance();
    expect(d.waiting().map((w) => w.env.event_name)).toEqual(["schedule.lunch"]);
    expect(backendCaller.call).not.toHaveBeenCalled();

    llmTriggers = defaultLlmTriggers();
    dndOn = false;
    await advance();

    expect(backendCaller.call).not.toHaveBeenCalled();
    expect(d.waiting()).toEqual([]);
    expect(dropEvents(d)).toEqual([["schedule.lunch", "trigger_disabled"]]);
  });

  it("returns the attached signals to the buffer when a trigger is dropped as trigger_disabled", async () => {
    llmTriggers = defaultLlmTriggers();
    const d = make();
    const g = group();
    bus.push(tapBored({ signals: [g] }));
    await advance();
    expect(backendCaller.call).not.toHaveBeenCalled();
    expect(onTurnDropped).toHaveBeenCalledWith(
      expect.objectContaining({ event_name: "proactive.tap_bored" }),
      "trigger_disabled",
    );
    expect(buffered).toEqual([g]);
    expect(d.recentDrops()).toEqual([
      expect.objectContaining({ event_name: "proactive.tap_bored", reason: "trigger_disabled" }),
    ]);
  });

  it("does not abort an in-flight turn when its key is switched off, and gates the next one", async () => {
    llmTriggers = ALL_LLM_TRIGGERS;
    const d = make();
    bus.push(tapBored());
    await advance();
    expect(backendCaller.call).toHaveBeenCalledTimes(1);
    const signal = callDeferred[0]!.signal;
    expect(signal?.aborted).toBe(false);

    llmTriggers = defaultLlmTriggers();
    await advance();
    expect(signal?.aborted).toBe(false); // the in-flight turn survives

    bus.push(tapBored());
    await advance();
    expect(backendCaller.call).toHaveBeenCalledTimes(1); // no second call
    expect(dropEvents(d)).toEqual([["proactive.tap_bored", "trigger_disabled"]]);
  });
});

describe("llm_triggers gate — independent keys per family (AC-LT-12…19)", () => {
  it("touch_tap_bored on admits a tap cue but still drops a head pat", async () => {
    llmTriggers = withOnly("touch_tap_bored");
    const d = make();
    bus.push(touchEnv());
    bus.push(headPatEnv());
    await advance();
    expect(triggerOf(0).event_name).toBe("proactive.touch_chest");
    expect(dropEvents(d)).toEqual([["proactive.head_pat", "trigger_disabled"]]);
  });

  it("touch_head_pat on admits a head pat but still drops a tap cue", async () => {
    llmTriggers = withOnly("touch_head_pat");
    const d = make();
    bus.push(headPatEnv());
    bus.push(touchEnv());
    await advance();
    expect(triggerOf(0).event_name).toBe("proactive.head_pat");
    expect(dropEvents(d)).toEqual([["proactive.touch_chest", "trigger_disabled"]]);
  });

  it.each([
    ["drag_held", () => dragHeldEnv(), () => windowSitEnv(), () => peekEnv()],
    ["window_sit", () => windowSitEnv(), () => dragHeldEnv(), () => peekEnv()],
    ["peek", () => peekEnv(), () => dragHeldEnv(), () => windowSitEnv()],
  ] as const)("%s on admits only its own moved trigger", async (key, admitted, droppedA, droppedB) => {
    llmTriggers = withOnly(key);
    const d = make();
    bus.push(admitted());
    bus.push(droppedA());
    bus.push(droppedB());
    await advance();
    expect(backendCaller.call).toHaveBeenCalledTimes(1);
    expect(triggerOf(0).event_name).toBe(admitted().event_name);
    expect(dropEvents(d).sort()).toEqual(
      [
        [droppedA().event_name, "trigger_disabled"],
        [droppedB().event_name, "trigger_disabled"],
      ].sort(),
    );
  });

  it("dropped on admits both a user drop and a self fall", async () => {
    llmTriggers = withOnly("dropped");
    const d = make();
    bus.push(droppedEnv());
    await advance();
    expect(backendCaller.call).toHaveBeenCalledTimes(1);
    callDeferred[0]!.resolve("ok");
    await advance();

    bus.push({ ...droppedEnv(), payload: { ...droppedEnv().payload, by_user: false } });
    await advance();
    expect(backendCaller.call).toHaveBeenCalledTimes(2);
    expect(d.recentDrops()).toEqual([]);
  });

  it("dropped off drops both fall variants", async () => {
    llmTriggers = defaultLlmTriggers();
    const d = make();
    bus.push(droppedEnv());
    bus.push({ ...droppedEnv(), payload: { ...droppedEnv().payload, by_user: false } });
    await advance();
    expect(backendCaller.call).not.toHaveBeenCalled();
    expect(dropEvents(d)).toEqual([
      ["proactive.dropped", "trigger_disabled"],
      ["proactive.dropped", "trigger_disabled"],
    ]);
  });

  it("idle_cue on admits all three pauses and drops a schedule cue", async () => {
    llmTriggers = withOnly("idle_cue");
    const d = make();
    for (const id of ["short_break", "mid_check", "long_focus"]) bus.push(idlePause(id));
    bus.push(scheduleCue());
    await advance();
    // The three pauses go out as one turn (the first as headline, the rest as riders).
    expect(backendCaller.call).toHaveBeenCalledTimes(1);
    const names = [
      triggerOf(0).event_name,
      ...((triggerOf(0).payload?.waited as BusEnvelope[] | undefined) ?? []).map(
        (e) => e.event_name,
      ),
    ];
    expect(names.sort()).toEqual([
      "proactive.long_focus",
      "proactive.mid_check",
      "proactive.short_break",
    ]);
    expect(dropEvents(d)).toEqual([["schedule.lunch", "trigger_disabled"]]);
  });

  it("schedule_cue on admits a schedule cue and drops an idle pause", async () => {
    llmTriggers = withOnly("schedule_cue");
    const d = make();
    bus.push(scheduleCue());
    bus.push(idlePause("short_break"));
    await advance();
    expect(triggerOf(0).event_name).toBe("schedule.lunch");
    expect(dropEvents(d)).toEqual([["proactive.short_break", "trigger_disabled"]]);
  });

  it("first_activity on admits the morning milestone and drops a schedule cue", async () => {
    llmTriggers = withOnly("first_activity");
    const d = make();
    bus.push(firstActivity());
    bus.push(scheduleCue());
    await advance();
    expect(triggerOf(0).event_name).toBe("time_milestone.first_activity");
    expect(dropEvents(d)).toEqual([["schedule.lunch", "trigger_disabled"]]);
  });

  it("focus_ended on admits focus.ended and drops a schedule cue", async () => {
    llmTriggers = withOnly("focus_ended");
    const d = make();
    bus.push(focusEnded());
    bus.push(scheduleCue());
    await advance();
    expect(triggerOf(0).event_name).toBe("focus.ended");
    expect(dropEvents(d)).toEqual([["schedule.lunch", "trigger_disabled"]]);
  });

  it("screen_app_switched on admits its trigger and drops the long session", async () => {
    llmTriggers = withOnly("screen_app_switched");
    const d = make();
    bus.push(screenAppSwitched());
    bus.push(screenLongSession());
    await advance();
    expect(triggerOf(0).event_name).toBe("proactive.screen_app_switched");
    expect(dropEvents(d)).toEqual([["proactive.screen_long_session", "trigger_disabled"]]);
  });

  it("screen_long_session on admits its trigger and drops the app switch", async () => {
    llmTriggers = withOnly("screen_long_session");
    const d = make();
    bus.push(screenLongSession());
    bus.push(screenAppSwitched());
    await advance();
    expect(triggerOf(0).event_name).toBe("proactive.screen_long_session");
    expect(dropEvents(d)).toEqual([["proactive.screen_app_switched", "trigger_disabled"]]);
  });

  it("signals_batch on admits both delivery sources and drops urgent signals", async () => {
    llmTriggers = withOnly("signals_batch");
    const d = make();
    bus.push(signalsBatch()); // timer batch
    await advance();
    expect(backendCaller.call).toHaveBeenCalledTimes(1);
    callDeferred[0]!.resolve("ok");
    await advance();

    bus.push(signalsBatch("os_event_watcher")); // thread reaction
    bus.push(signalsUrgent());
    await advance();
    expect(backendCaller.call).toHaveBeenCalledTimes(2);
    expect(dropEvents(d)).toEqual([["signals.urgent", "trigger_disabled"]]);
  });

  it("signals_urgent on admits urgent signals and drops a batched group", async () => {
    llmTriggers = withOnly("signals_urgent");
    const d = make();
    bus.push(signalsUrgent());
    bus.push(signalsBatch());
    await advance();
    expect(triggerOf(0).event_name).toBe("signals.urgent");
    expect(dropEvents(d)).toEqual([["signals.batch", "trigger_disabled"]]);
  });

  it("addressed on admits an addressed line and drops a relation shift", async () => {
    llmTriggers = withOnly("addressed");
    const d = make();
    bus.push(addressedLine());
    bus.push(relationShift());
    await advance();
    expect(triggerOf(0).event_name).toBe("addressed.character");
    expect(dropEvents(d)).toEqual([["relation.shift", "trigger_disabled"]]);
  });

  it("relation_shift on admits a shift and drops an addressed line", async () => {
    llmTriggers = withOnly("relation_shift");
    const d = make();
    bus.push(relationShift());
    bus.push(addressedLine());
    await advance();
    expect(triggerOf(0).event_name).toBe("relation.shift");
    expect(dropEvents(d)).toEqual([["addressed.character", "trigger_disabled"]]);
  });

  it("ui_resisted on admits its trigger and drops the other two ui keys", async () => {
    llmTriggers = withOnly("ui_resisted");
    const d = make();
    bus.push(uiResisted());
    bus.push(uiQuitCancelledEnv());
    bus.push(uiControlChanged());
    await advance();
    expect(triggerOf(0).event_name).toBe("proactive.ui_resisted");
    expect(dropEvents(d).sort()).toEqual(
      [
        ["proactive.ui_quit_cancelled", "trigger_disabled"],
        ["proactive.ui_control_changed", "trigger_disabled"],
      ].sort(),
    );
  });

  it("ui_quit_cancelled on admits its trigger and drops the other two ui keys", async () => {
    llmTriggers = withOnly("ui_quit_cancelled");
    const d = make();
    bus.push(uiQuitCancelledEnv());
    bus.push(uiResisted());
    bus.push(uiControlChanged());
    await advance();
    expect(triggerOf(0).event_name).toBe("proactive.ui_quit_cancelled");
    expect(dropEvents(d).sort()).toEqual(
      [
        ["proactive.ui_resisted", "trigger_disabled"],
        ["proactive.ui_control_changed", "trigger_disabled"],
      ].sort(),
    );
  });

  it("ui_control_changed on admits its trigger and drops the other two ui keys", async () => {
    llmTriggers = withOnly("ui_control_changed");
    const d = make();
    bus.push(uiControlChanged());
    bus.push(uiResisted());
    bus.push(uiQuitCancelledEnv());
    await advance();
    expect(triggerOf(0).event_name).toBe("proactive.ui_control_changed");
    expect(dropEvents(d).sort()).toEqual(
      [
        ["proactive.ui_resisted", "trigger_disabled"],
        ["proactive.ui_quit_cancelled", "trigger_disabled"],
      ].sort(),
    );
  });
});
