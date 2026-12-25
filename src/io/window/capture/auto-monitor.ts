/**
 * The "Auto (screen with the avatar)" capture source: the display this window (the avatar) is on,
 * else the primary display. Never throws — a source that cannot be told falls back to monitor 0.
 */

import type { ScreenPoint, ScreenSource } from "../../../contract";
import type { MonitorInfo } from "./screen-source-provider";

export interface AutoMonitorDeps {
  /** The centre of the avatar window in screen points and its backing scale, or null when unknown. */
  windowCenter(): Promise<{ point: ScreenPoint; scale: number } | null>;
  /** The index of the display holding a capture point (native point → monitor), or null. */
  monitorIndexAt(point: ScreenPoint, scale: number): Promise<number | null>;
  /** The enumerated displays, in the capture index order. */
  listMonitors(): Promise<MonitorInfo[]>;
}

export async function resolveAutoMonitorSource(deps: AutoMonitorDeps): Promise<ScreenSource> {
  let monitors: MonitorInfo[] = [];
  try {
    monitors = await deps.listMonitors();
  } catch {
    monitors = [];
  }

  let index: number | null = null;
  try {
    const center = await deps.windowCenter();
    if (center) index = await deps.monitorIndexAt(center.point, center.scale);
  } catch {
    index = null;
  }

  // No window or an unreadable point: the primary display, as the user's main screen is the safe pick.
  if (index === null) index = monitors.find((m) => m.primary)?.index ?? 0;
  const label = monitors.find((m) => m.index === index)?.label;
  return label ? { kind: "monitor", index, label } : { kind: "monitor", index };
}
