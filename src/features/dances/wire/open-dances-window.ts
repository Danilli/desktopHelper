/**
 * Opens the Dances window (creates it on first call, focuses it on subsequent calls).
 * Mirrors the pattern used by createHelperOverlayWindow / createAppWindow.
 */

import type { ScreenRect } from "../../../contract";
import { createAppWindow } from "../../../io/window/openers/create-app-window";
import { petMonitorWorkArea } from "../../../io/window/openers/helper-overlay-window";
import { createLogger } from "../../../logger";
import { isTauri } from "../../../tauri-env";

const log = createLogger("open-dances-window");

export const DANCES_WINDOW_LABEL = "dances";

/** Centers a logical-size window in the monitor work area (screen points, AC-55, ±80 px tolerance). */
export function centerInWorkArea(
  area: ScreenRect,
  width: number,
  height: number,
): { x: number; y: number } {
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
  };
}

export async function openDancesWindow(pet?: string): Promise<void> {
  if (!isTauri()) return;
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const existing = await WebviewWindow.getByLabel(DANCES_WINDOW_LABEL);
    if (existing) {
      await existing.show();
      await existing.setFocus();
      return;
    }
    let position: { x: number; y: number } | undefined;
    try {
      const workArea = await petMonitorWorkArea();
      if (workArea) position = centerInWorkArea(workArea, 440, 620);
    } catch {
      // Position is cosmetic: without a monitor fall back to Tauri's default placement.
    }
    await createAppWindow(DANCES_WINDOW_LABEL, {
      url: `dances.html${pet ? `?pet=${encodeURIComponent(pet)}` : ""}`,
      title: "Танцы — YUI",
      width: 440,
      height: 620,
      ...(position ?? {}),
      resizable: true,
      decorations: true,
      transparent: false,
      shadow: true,
      alwaysOnTop: false,
      skipTaskbar: false,
      visible: true,
      focus: true,
      minWidth: 380,
      minHeight: 520,
      backgroundColor: "#1a1a2e",
      theme: "dark",
    });
  } catch (err) {
    log.error("dances_window_create_error", { error: String(err) });
  }
}
