/**
 * The one gate the dispatcher applies to every tier-2 envelope before it may reach the backend:
 * which `llm_triggers` key a trigger family maps to, and whether that key is on.
 *
 * Tier-1 (local reactions) never passes through here; a user turn (`user_turn`) has no key and is
 * always allowed. Every other trigger family resolves to exactly one of the 19 keys in
 * `LLM_TRIGGER_KEYS`, so a key switched off silences that family — and only that family.
 */
import type { LlmTriggerKey, LlmTriggerSettings } from "../../config/validators/llm-triggers";
import { LLM_TRIGGER_KEYS } from "../../config/validators/llm-triggers";
import type { BusEnvelope } from "./event-bus";
import { resolveTriggerFamily } from "./trigger-family";

/**
 * The `llm_triggers` key an envelope is gated by, or `null` when it is never gated (`user_turn`).
 *
 * `touch` splits on the event name (`head_pat` vs tap/touch), `moved` on the three moved events,
 * `fell`/`self_fall_dropped` collapse into one `dropped`, and the two ordinary signal deliveries
 * collapse into `signals_batch`; the remaining families share their key's name.
 */
export function llmTriggerKeyOf(
  env: Pick<BusEnvelope, "source" | "event_name" | "payload">,
): LlmTriggerKey | null {
  const family = resolveTriggerFamily(env);
  const n = env.event_name;
  switch (family) {
    case null:
    case "user_turn":
      return null;
    case "touch":
      // `proactive.tap_bored` and the legacy `proactive.touch_<zone>` are the same "series of
      // clicks" reason; only a head pat is its own key.
      return n === "proactive.head_pat" ? "touch_head_pat" : "touch_tap_bored";
    case "moved":
      switch (n) {
        case "proactive.drag_held":
          return "drag_held";
        case "proactive.window_sit":
          return "window_sit";
        case "proactive.peek":
          return "peek";
        default:
          // Unreachable: resolveTriggerFamily maps `moved` only for these three events.
          return null;
      }
    case "fell":
    case "self_fall_dropped":
      return "dropped";
    case "signals_timer_batch":
    case "signals_thread_reaction":
      return "signals_batch";
    default:
      return family;
  }
}

/**
 * Whether the envelope may reach the backend under `settings`. A keyless envelope (`user_turn`,
 * and any family `resolveTriggerFamily` does not claim) is always allowed; otherwise its key must
 * be strictly `true`.
 */
export function llmTriggerAllowed(
  env: Pick<BusEnvelope, "source" | "event_name" | "payload">,
  settings: LlmTriggerSettings,
): boolean {
  const key = llmTriggerKeyOf(env);
  return key === null || settings[key] === true;
}

/** Every one of the 19 keys on — the dependency test dispatchers use to keep the old behaviour. */
export const ALL_LLM_TRIGGERS: LlmTriggerSettings = (() => {
  const out = {} as LlmTriggerSettings;
  for (const key of LLM_TRIGGER_KEYS) out[key] = true;
  return out;
})();
