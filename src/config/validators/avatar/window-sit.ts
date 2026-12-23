/** Window-sit pose contact offset (`configs/avatar.json` → `window_sit`). */
import { isObject } from "../shared";
import { int, rejectUnknownKeys, type SectionContext } from "./helpers";
import type { WindowSitConfig } from "./types";

const KEYS = ["seat_lift_px"] as const;

/**
 * The AC-138 seat lift in stage px: `seat_lift_px` scaled by the avatar's size, the same
 * amount the pin target subtracts from the host edge. One owner for the formula — the pin
 * target, the sit window fit and the auto-sit preview all read it here.
 */
export function seatLiftPx(
  windowSit: Pick<WindowSitConfig, "seat_lift_px">,
  avatarScalePct: number,
): number {
  return windowSit.seat_lift_px * (avatarScalePct / 100);
}

// window_sit — how far above the window's top edge the hip pin sits, so the contact rests on it.
export function validateWindowSit(
  raw: Record<string, unknown>,
  ctx: SectionContext,
): Partial<WindowSitConfig> {
  const { issues } = ctx;
  const sit: Partial<WindowSitConfig> = {};
  const rawSit = raw.window_sit;
  if (!isObject(rawSit)) {
    issues.push(`window_sit must be an object (got: ${JSON.stringify(rawSit)})`);
    return sit;
  }
  rejectUnknownKeys(issues, rawSit, KEYS, "window_sit");
  sit.seat_lift_px = int(
    issues,
    rawSit,
    "window_sit",
    "seat_lift_px",
    (v) => v >= 0 && v <= 24,
    "an integer in [0, 24]",
  );
  return sit;
}
