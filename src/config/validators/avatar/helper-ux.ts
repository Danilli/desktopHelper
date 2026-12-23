/** Helper UX timing knobs: the status bubble peek and the manual Step aside hint (`configs/avatar.json → helper_ux`). */
import { isObject } from "../shared";
import { int, rejectUnknownKeys, type SectionContext } from "./helpers";
import type { HelperUxConfig } from "./types";

const KEYS = ["status_peek_ms", "step_aside_hint_ms"] as const;

/** The current section key and the legacy alias a config written before the helper namespace uses. */
export const HELPER_UX_KEY = "helper_ux";
const LEGACY_KEY = "len_ux";

const within =
  (min: number, max: number) =>
  (v: number): boolean =>
    v >= min && v <= max;

// helper_ux — how long a tap on the avatar shows the idle status bubble, and how long the
// manual Step aside hint stays in the speech bubble before the windows hide.
// A file that still names the section `len_ux` is read as-is (compatibility, no migration yet);
// `helper_ux` wins when both are present.
export function validateHelperUx(
  raw: Record<string, unknown>,
  ctx: SectionContext,
): Partial<HelperUxConfig> {
  const { issues } = ctx;
  const out: Partial<HelperUxConfig> = {};
  const key = raw[HELPER_UX_KEY] !== undefined ? HELPER_UX_KEY : LEGACY_KEY;
  const rawHelperUx = raw[key];
  if (!isObject(rawHelperUx)) {
    issues.push(`${HELPER_UX_KEY} must be an object (got: ${JSON.stringify(rawHelperUx)})`);
    return out;
  }
  rejectUnknownKeys(issues, rawHelperUx, KEYS, key);
  out.status_peek_ms = int(
    issues,
    rawHelperUx,
    key,
    "status_peek_ms",
    within(1000, 10000),
    "an integer in [1000, 10000]",
  );
  out.step_aside_hint_ms = int(
    issues,
    rawHelperUx,
    key,
    "step_aside_hint_ms",
    within(0, 5000),
    "an integer in [0, 5000]",
  );
  return out;
}
