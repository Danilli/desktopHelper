/**
 * `llm_triggers` — the 19 allow-keys that decide which self-started triggers may reach the model.
 *
 * Flat object of 19 booleans in user.json (no nesting, no master key: a user turn is never gated).
 * Default for every key is false = «только при общении»; a missing or broken block reads as all false
 * and never invalidates the file (forward-compatible with keys a newer build adds).
 */
import { isObject } from "./shared";

/** The 19 keys in UI/storage order (§2.1); the same order the settings page draws its 8 families in. */
export const LLM_TRIGGER_KEYS = [
  "touch_tap_bored",
  "touch_head_pat",
  "drag_held",
  "window_sit",
  "peek",
  "dropped",
  "idle_cue",
  "schedule_cue",
  "first_activity",
  "focus_ended",
  "screen_app_switched",
  "screen_long_session",
  "signals_batch",
  "signals_urgent",
  "addressed",
  "relation_shift",
  "ui_resisted",
  "ui_quit_cancelled",
  "ui_control_changed",
] as const;

export type LlmTriggerKey = (typeof LLM_TRIGGER_KEYS)[number];

export type LlmTriggerSettings = Record<LlmTriggerKey, boolean>;

/** All 19 off — «только при общении». */
export function defaultLlmTriggers(): LlmTriggerSettings {
  const out = {} as LlmTriggerSettings;
  for (const key of LLM_TRIGGER_KEYS) out[key] = false;
  return out;
}

/**
 * Normalize a `llm_triggers` value: only a strict `true` enables a key, anything else is false;
 * a non-object (null, array, string) is all false; unknown sub-keys are ignored silently.
 */
export function normalizeLlmTriggers(v: unknown): LlmTriggerSettings {
  const src = isObject(v) ? v : {};
  const out = {} as LlmTriggerSettings;
  for (const key of LLM_TRIGGER_KEYS) out[key] = src[key] === true;
  return out;
}
