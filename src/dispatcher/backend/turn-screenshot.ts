/**
 * Decides one turn's screenshot outcome (GR-P0-5): the attach switch, the backend's image
 * capability, the `capture.on_unsupported` policy and the capture result, in one place.
 *
 * The outcome matrix is the AC-ARCH-53 invariant: `attached` only with a stated capability and a
 * capture; a WebSocket backend without `ready.max_turn_bytes` gets neither pixels nor a capture
 * (nor the source line, unless `legacy_source_line`); HTTP always has the capability.
 */

import type { ScreenshotUnsupported } from "../../config/validators/screen";
import type { ScreenSource } from "../../contract";
import {
  buildScreenshotBlock,
  type ScreenCapture,
  type ScreenshotBlockSettings,
} from "../../io/window/capture/screenshot-context";
import type { ScreenshotSettings } from "../../settings/capture/screenshot-settings";
import type { ScreenshotResult } from "./context-builder";

export interface TurnScreenshotInput {
  /** The "Attach screenshot" switch and the source it captures. */
  settings: ScreenshotSettings;
  /** `configs/screen.json` → `capture.on_unsupported`: what a backend without capability gets. */
  onUnsupported: ScreenshotUnsupported;
  /** True for the WebSocket transport, which admits pixels only after `ready.max_turn_bytes`. */
  isWebSocket: boolean;
  /** The stated `max_turn_bytes` read live; undefined when none was stated (always on HTTP). */
  maxTurnBytes: number | undefined;
  /** Performs the capture; called only when the pixels have somewhere to go. */
  capture: (source: ScreenSource) => Promise<ScreenCapture | "blocked" | null>;
  /**
   * The display holding the avatar, for `source.kind === "auto"`. Absent or failing, the primary
   * display is used, so an auto source never blocks a turn.
   */
  resolveAuto?: () => Promise<ScreenSource>;
}

/** The last-resort auto display when nothing can tell where the avatar is: monitor 0. */
const AUTO_FALLBACK: ScreenSource = { kind: "monitor", index: 0 };

export async function resolveTurnScreenshot(input: TurnScreenshotInput): Promise<ScreenshotResult> {
  const { onUnsupported, isWebSocket, maxTurnBytes, capture, resolveAuto } = input;
  const base = input.settings;

  // Switch off: no capture and no source line (AC-ARCH-53 `omitted:disabled`).
  if (!base.enabled) return { outcome: "omitted:disabled" };

  // "Auto (the screen with the avatar)": resolve the display once, before anything that carries
  // a source — the capture and the source line both name the display it chose.
  let source: ScreenSource;
  if (base.source.kind === "auto") {
    try {
      source = (await resolveAuto?.()) ?? AUTO_FALLBACK;
    } catch {
      source = AUTO_FALLBACK;
    }
  } else {
    source = base.source;
  }
  const settings: ScreenshotBlockSettings = {
    enabled: base.enabled,
    allowRequests: base.allowRequests,
    source,
  };

  // A WS backend that stated no limit cannot take an image: default `omit` skips the capture so
  // xcap is not spent on pixels nobody accepts; `legacy_source_line` keeps the old line only.
  if (isWebSocket && maxTurnBytes === undefined) {
    const block = buildScreenshotBlock(settings);
    return onUnsupported === "legacy_source_line" && block
      ? { outcome: "omitted:no_capability", screenshot: block }
      : { outcome: "omitted:no_capability" };
  }

  const shot = await capture(settings.source);
  // OS permission refused: keep the source line with `blocked` so the context explains the gap.
  if (shot === "blocked") {
    const block = buildScreenshotBlock(settings, "blocked");
    return block
      ? { outcome: "omitted:no_capability", screenshot: block }
      : { outcome: "omitted:no_capability" };
  }
  // A real capture failure: the turn goes on without an image, the code travels in `reason` (R4).
  if (!shot) return { outcome: "omitted:capture_error", reason: "capture_failed" };

  const block = buildScreenshotBlock(settings, shot);
  // Unreachable while `enabled` is true; the guard keeps the type honest without an assertion.
  return block ? { outcome: "attached", screenshot: block } : { outcome: "omitted:disabled" };
}
