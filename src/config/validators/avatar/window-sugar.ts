/** Window sugar: peek and push-back of a foreground window that covers her seat. */
import { isObject } from "../shared";
import { int, nonNegative, rejectUnknownKeys, requireOrder, type SectionContext } from "./helpers";
import type { WindowSugarConfig } from "./types";

const KEYS = [
  "enabled",
  "push_enabled",
  "push_min_px",
  "push_max_px",
  "push_margin_px",
  "push_cooldown_ms",
  "input_quiet_ms",
  "peek_ms",
  "push_delay_ms",
  "auto_sit_ms",
] as const;

/** A bound check for an integer key: `[min, max]` inclusive. */
const within =
  (min: number, max: number) =>
  (v: number): boolean =>
    v >= min && v <= max;

// window_sugar — when a foreground window covers her seat she peeks out and nudges it aside.
export function validateWindowSugar(
  raw: Record<string, unknown>,
  ctx: SectionContext,
): Partial<WindowSugarConfig> {
  const { issues } = ctx;
  const sugar: Partial<WindowSugarConfig> = {};
  const rawSugar = raw.window_sugar;
  if (!isObject(rawSugar)) {
    issues.push(`window_sugar must be an object (got: ${JSON.stringify(rawSugar)})`);
    return sugar;
  }
  rejectUnknownKeys(issues, rawSugar, KEYS, "window_sugar");
  for (const key of ["enabled", "push_enabled"] as const) {
    const value = rawSugar[key];
    if (typeof value !== "boolean") {
      issues.push(`window_sugar.${key} must be a boolean (got: ${JSON.stringify(value)})`);
    } else {
      sugar[key] = value;
    }
  }
  const ranged = (key: keyof WindowSugarConfig, min: number, max: number): number | undefined =>
    int(issues, rawSugar, "window_sugar", key, within(min, max), `an integer in [${min}, ${max}]`);
  sugar.push_min_px = ranged("push_min_px", 8, 64);
  sugar.push_max_px = ranged("push_max_px", 32, 200);
  sugar.push_margin_px = int(
    issues,
    rawSugar,
    "window_sugar",
    "push_margin_px",
    (v) => nonNegative(v) && v <= 64,
    "an integer in [0, 64]",
  );
  sugar.push_cooldown_ms = ranged("push_cooldown_ms", 1000, 600_000);
  sugar.input_quiet_ms = ranged("input_quiet_ms", 0, 5000);
  sugar.peek_ms = ranged("peek_ms", 300, 3000);
  sugar.push_delay_ms = int(
    issues,
    rawSugar,
    "window_sugar",
    "push_delay_ms",
    (v) => v >= 0 && (sugar.peek_ms === undefined || v <= sugar.peek_ms),
    "an integer in [0, window_sugar.peek_ms]",
  );
  sugar.auto_sit_ms = ranged("auto_sit_ms", 50, 500);
  requireOrder(
    issues,
    "window_sugar",
    "push_min_px",
    sugar.push_min_px,
    "push_max_px",
    sugar.push_max_px,
  );
  return sugar;
}
