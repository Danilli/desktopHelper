/** The Len UX modal overlay window (L2 card + STOP plank): created hidden once at pet boot,
 *  shown by wire-len-ux while a card or the plank is up, over the work area of the monitor the
 *  pet window's stage is on. */
import type { ScreenRect } from "../../../contract";
import { createLogger } from "../../../logger";
import { isTauri } from "../../../tauri-env";
import { monitorAtLogical } from "../geometry/screen-geometry";
import { listScreenMonitors, screenWindow } from "../geometry/tauri-frame-window";
import { createAppWindow } from "./create-app-window";
import { destroyAndWait } from "./ready-window";

const log = createLogger("len-overlay-window");

/** The overlay window's label. */
export const LEN_OVERLAY_WINDOW_LABEL = "len-overlay";

export async function createLenOverlayWindow(): Promise<void> {
  if (!isTauri()) return;
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const leftover = await WebviewWindow.getByLabel(LEN_OVERLAY_WINDOW_LABEL);
  if (leftover) await destroyAndWait(leftover, LEN_OVERLAY_WINDOW_LABEL);
  try {
    await createAppWindow(LEN_OVERLAY_WINDOW_LABEL, {
      url: "len-overlay.html",
      title: "YUI",
      resizable: false,
      decorations: false,
      transparent: true,
      shadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      visible: false,
      focus: false,
      acceptFirstMouse: true,
    });
  } catch (error) {
    log.error("len_overlay_window_create_error", { error: String(error) });
  }
}

/** Work area of the monitor the pet window's stage sits on, or null when it is off every monitor. */
export async function petMonitorWorkArea(): Promise<ScreenRect | null> {
  const [monitors, frame] = await Promise.all([listScreenMonitors(), screenWindow().frame()]);
  const monitor = monitorAtLogical(
    monitors,
    frame.x + frame.width / 2,
    frame.y + frame.height / 2,
  );
  return monitor ? monitor.workArea : null;
}
