/**
 * Opens the Dances window (creates it on first call, focuses it on subsequent calls).
 * Mirrors the pattern used by createLenOverlayWindow / createAppWindow.
 */

import { createAppWindow } from "../../../io/window/openers/create-app-window";
import { createLogger } from "../../../logger";
import { isTauri } from "../../../tauri-env";

const log = createLogger("open-dances-window");

export const DANCES_WINDOW_LABEL = "dances";

export interface MonitorArea {
  position: { x: number; y: number };
  size: { width: number; height: number };
  scaleFactor?: number;
}

/** Centers a logical-size window in the monitor work area (AC-55, ±80 px tolerance). */
export function centerOnMonitor(
  area: MonitorArea,
  width: number,
  height: number,
): { x: number; y: number } {
  const scale = area.scaleFactor && area.scaleFactor > 0 ? area.scaleFactor : 1;
  const left = area.position.x / scale;
  const top = area.position.y / scale;
  const w = area.size.width / scale;
  const h = area.size.height / scale;
  return { x: Math.round(left + (w - width) / 2), y: Math.round(top + (h - height) / 2) };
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
      const tauriWindow = await import("@tauri-apps/api/window");
      const monitor = (await tauriWindow.currentMonitor()) ?? (await tauriWindow.primaryMonitor());
      // workArea carries only position/size (physical px); scaleFactor lives on the monitor.
      if (monitor?.workArea) {
        position = centerOnMonitor(
          { ...monitor.workArea, scaleFactor: monitor.scaleFactor },
          440,
          620,
        );
      }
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
