/** NOTE-LUX-12: keeps the pet window inside its monitor's work area when the chat opens. */

import type { ScreenRect } from "../../../contract";
import { createLogger } from "../../../logger";
import {
  clampToWorkArea,
  monitorAtLogical,
  type ScreenMonitor,
  type ScreenWindow,
} from "./screen-geometry";

const log = createLogger("chat-reveal");

/** The monitor the window mostly sits on, else the one holding its centre; null without monitors. */
function monitorOf(frame: ScreenRect, monitors: ScreenMonitor[]): ScreenMonitor | null {
  let best: ScreenMonitor | null = null;
  let bestArea = 0;
  for (const monitor of monitors) {
    const b = monitor.bounds;
    const w = Math.min(frame.x + frame.width, b.x + b.width) - Math.max(frame.x, b.x);
    const h = Math.min(frame.y + frame.height, b.y + b.height) - Math.max(frame.y, b.y);
    const area = Math.max(0, w) * Math.max(0, h);
    if (area > bestArea) {
      bestArea = area;
      best = monitor;
    }
  }
  return (
    best ?? monitorAtLogical(monitors, frame.x + frame.width / 2, frame.y + frame.height / 2)
  );
}

/**
 * Where the frame must move to fit wholly in its work area, or null when it already fits.
 * The composer row sits at the bottom of the pet window, so a window near the screen bottom
 * must be pushed up when the chat opens.
 */
export function chatRevealMove(
  frame: ScreenRect,
  monitors: ScreenMonitor[],
): { x: number; y: number } | null {
  const monitor = monitorOf(frame, monitors);
  if (!monitor) return null;
  const wa = monitor.workArea;
  const fit = clampToWorkArea(
    frame.x,
    frame.y,
    frame.width,
    frame.height,
    wa.x,
    wa.y,
    wa.width,
    wa.height,
  );
  return Math.abs(fit.x - frame.x) < 1 && Math.abs(fit.y - frame.y) < 1 ? null : fit;
}

/** Moves the window when the opened chat would leave it sticking out of the work area. */
export async function keepChatOnScreen(
  win: Pick<ScreenWindow, "frame" | "moveTo">,
  monitors: ScreenMonitor[],
): Promise<void> {
  try {
    const frame = await win.frame();
    const moved = chatRevealMove(frame, monitors);
    if (!moved) return;
    log.info("chat_reveal_move", { from: [frame.x, frame.y], to: [moved.x, moved.y] });
    await win.moveTo(moved.x, moved.y);
  } catch (error) {
    log.warn("chat_reveal_failed", { error: String(error) });
  }
}
