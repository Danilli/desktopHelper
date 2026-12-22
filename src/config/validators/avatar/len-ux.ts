/** Len UX timing knobs: the status bubble peek and the manual Step aside hint (`configs/avatar.json → len_ux`). */
import { isObject } from "../shared";
import { int, rejectUnknownKeys, type SectionContext } from "./helpers";
import type { LenUxConfig } from "./types";

const KEYS = ["status_peek_ms", "step_aside_hint_ms"] as const;

const within =
  (min: number, max: number) =>
  (v: number): boolean =>
    v >= min && v <= max;

// len_ux — how long a tap on the avatar shows the idle status bubble, and how long the
// manual Step aside hint stays in the speech bubble before the windows hide.
export function validateLenUx(
  raw: Record<string, unknown>,
  ctx: SectionContext,
): Partial<LenUxConfig> {
  const { issues } = ctx;
  const out: Partial<LenUxConfig> = {};
  const rawLenUx = raw.len_ux;
  if (!isObject(rawLenUx)) {
    issues.push(`len_ux must be an object (got: ${JSON.stringify(rawLenUx)})`);
    return out;
  }
  rejectUnknownKeys(issues, rawLenUx, KEYS, "len_ux");
  out.status_peek_ms = int(
    issues,
    rawLenUx,
    "len_ux",
    "status_peek_ms",
    within(1000, 10000),
    "an integer in [1000, 10000]",
  );
  out.step_aside_hint_ms = int(
    issues,
    rawLenUx,
    "len_ux",
    "step_aside_hint_ms",
    within(0, 5000),
    "an integer in [0, 5000]",
  );
  return out;
}
