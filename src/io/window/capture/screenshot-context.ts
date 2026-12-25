/**
 * Pure encoder for InputContext["screenshot"] block.
 * Actual screen capture is outside this module's scope — native capture layer fills ScreenCapture.
 */

import type { InputContext, ScreenSource } from "../../../contract";
import type { ScreenshotSettings } from "../../../settings/capture/screenshot-settings";

export interface ScreenCapture {
  data_url: string;
}

/** What a screenshot block reads: the settings with the source already resolved to a concrete screen. */
export type ScreenshotBlockSettings = Omit<ScreenshotSettings, "source"> & { source: ScreenSource };

export function buildScreenshotBlock(
  settings: ScreenshotBlockSettings,
  capture?: ScreenCapture | "blocked",
): InputContext["screenshot"] | undefined {
  if (!settings.enabled) return undefined;

  if (capture === "blocked") {
    return { enabled: true, source: settings.source, blocked: true };
  }

  if (!capture) {
    return { enabled: true, source: settings.source };
  }

  return { enabled: true, source: settings.source, data_url: capture.data_url };
}
