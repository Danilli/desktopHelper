/**
 * llm-triggers.test.ts — AC-LT-11: the family/event_name → key table behind `llmTriggerKeyOf`.
 *
 * Pins the only source of truth for which of the 19 `llm_triggers` keys a trigger is gated by:
 * every non-user family maps to exactly one key, `user_turn` maps to null, `touch` splits on the
 * event name, legacy `proactive.touch_<zone>` collapses into `touch_tap_bored`, the two falls into
 * `dropped`, and the two ordinary signal deliveries into `signals_batch`.
 */

import { describe, expect, it } from "vitest";
import {
  defaultLlmTriggers,
  LLM_TRIGGER_KEYS,
  type LlmTriggerKey,
} from "../../config/validators/llm-triggers";
import type { BusEnvelope } from "./event-bus";
import { ALL_LLM_TRIGGERS, llmTriggerAllowed, llmTriggerKeyOf } from "./llm-triggers";
import { FAMILY_RULES, resolveTriggerFamily, type Tier2TriggerFamily } from "./trigger-family";

type Envish = Pick<BusEnvelope, "source" | "event_name" | "payload">;

const env = (
  source: BusEnvelope["source"],
  event_name: string,
  payload?: Record<string, unknown>,
): Envish => ({ source, event_name, payload });

/** One envelope per trigger family, exactly as resolveTriggerFamily reads them. */
const familyEnvs: Array<[Tier2TriggerFamily, Envish]> = [
  ["user_turn", env("user_input_source", "user.text_submitted", { text: "hi" })],
  ["touch", env("os_event_watcher", "proactive.tap_bored", {})],
  ["moved", env("os_event_watcher", "proactive.drag_held", {})],
  ["fell", env("os_event_watcher", "proactive.dropped", {})],
  ["self_fall_dropped", env("os_event_watcher", "proactive.dropped", { by_user: false })],
  ["idle_cue", env("timer_scheduler", "proactive.short_break", { cue_id: "short_break" })],
  ["schedule_cue", env("timer_scheduler", "schedule.lunch", { cue_id: "lunch" })],
  ["screen_app_switched", env("screen_watcher", "proactive.screen_app_switched", {})],
  ["screen_long_session", env("screen_watcher", "proactive.screen_long_session", {})],
  ["first_activity", env("os_event_watcher", "time_milestone.first_activity", {})],
  ["signals_timer_batch", env("timer_scheduler", "signals.batch", {})],
  ["signals_thread_reaction", env("os_event_watcher", "signals.batch", {})],
  ["signals_urgent", env("urgent_signal_source", "signals.urgent", {})],
  ["addressed", env("addressed_source", "addressed.character", {})],
  ["relation_shift", env("relation_source", "relation.shift", {})],
  ["focus_ended", env("focus_source", "focus.ended", {})],
  ["ui_resisted", env("os_event_watcher", "proactive.ui_resisted", {})],
  ["ui_quit_cancelled", env("os_event_watcher", "proactive.ui_quit_cancelled", {})],
  ["ui_control_changed", env("os_event_watcher", "proactive.ui_control_changed", {})],
];

/** Every event_name an envelope can carry, mapped to the exact key the gate applies. */
const KEY_CASES: Array<[Envish, LlmTriggerKey]> = [
  [env("os_event_watcher", "proactive.tap_bored", {}), "touch_tap_bored"],
  [env("os_event_watcher", "proactive.touch_chest", {}), "touch_tap_bored"], // legacy touch_<zone>
  [env("os_event_watcher", "proactive.head_pat", {}), "touch_head_pat"],
  [env("os_event_watcher", "proactive.drag_held", {}), "drag_held"],
  [env("os_event_watcher", "proactive.window_sit", {}), "window_sit"],
  [env("os_event_watcher", "proactive.peek", {}), "peek"],
  [env("os_event_watcher", "proactive.dropped", {}), "dropped"], // fell
  [env("os_event_watcher", "proactive.dropped", { by_user: false }), "dropped"], // self_fall_dropped
  [env("timer_scheduler", "proactive.short_break", {}), "idle_cue"],
  [env("timer_scheduler", "schedule.lunch", {}), "schedule_cue"],
  [env("screen_watcher", "proactive.screen_app_switched", {}), "screen_app_switched"],
  [env("screen_watcher", "proactive.screen_long_session", {}), "screen_long_session"],
  [env("timer_scheduler", "signals.batch", {}), "signals_batch"], // signals_timer_batch
  [env("os_event_watcher", "signals.batch", {}), "signals_batch"], // signals_thread_reaction
  [env("urgent_signal_source", "signals.urgent", {}), "signals_urgent"],
  [env("addressed_source", "addressed.character", {}), "addressed"],
  [env("relation_source", "relation.shift", {}), "relation_shift"],
  [env("focus_source", "focus.ended", {}), "focus_ended"],
  [env("os_event_watcher", "proactive.ui_resisted", {}), "ui_resisted"],
  [env("os_event_watcher", "proactive.ui_quit_cancelled", {}), "ui_quit_cancelled"],
  [env("os_event_watcher", "proactive.ui_control_changed", {}), "ui_control_changed"],
  [env("os_event_watcher", "time_milestone.first_activity", {}), "first_activity"],
];

describe("llmTriggerKeyOf — the family → key table", () => {
  it("maps every event_name to the exact key", () => {
    for (const [e, key] of KEY_CASES) {
      expect(llmTriggerKeyOf(e)).toBe(key);
    }
  });

  it("returns null for both user-turn events", () => {
    expect(llmTriggerKeyOf(env("user_input_source", "user.text_submitted", {}))).toBeNull();
    expect(llmTriggerKeyOf(env("user_input_source", "user.voice_segment_ready", {}))).toBeNull();
  });

  it("reaches every one of the 19 keys", () => {
    const reachable = new Set(KEY_CASES.map(([, key]) => key));
    expect(reachable.size).toBe(LLM_TRIGGER_KEYS.length);
    expect([...reachable].sort()).toEqual([...LLM_TRIGGER_KEYS].sort());
  });

  it("covers every trigger family — none is left keyless", () => {
    const covered = new Set(familyEnvs.map(([family]) => family));
    expect(covered).toEqual(new Set(Object.keys(FAMILY_RULES) as Tier2TriggerFamily[]));
    for (const [family, e] of familyEnvs) {
      expect(resolveTriggerFamily(e)).toBe(family);
      const key = llmTriggerKeyOf(e);
      if (family === "user_turn") expect(key).toBeNull();
      else expect(key).not.toBeNull();
    }
  });
});

describe("llmTriggerAllowed", () => {
  const tap = env("os_event_watcher", "proactive.tap_bored", {});
  const user = env("user_input_source", "user.text_submitted", {});

  it("always allows a keyless (user) turn", () => {
    expect(llmTriggerAllowed(user, defaultLlmTriggers())).toBe(true);
  });

  it("gates on a strict true for the trigger's key", () => {
    expect(llmTriggerAllowed(tap, defaultLlmTriggers())).toBe(false);
    expect(llmTriggerAllowed(tap, ALL_LLM_TRIGGERS)).toBe(true);
    expect(llmTriggerAllowed(tap, { ...defaultLlmTriggers(), touch_tap_bored: true })).toBe(true);
  });
});
