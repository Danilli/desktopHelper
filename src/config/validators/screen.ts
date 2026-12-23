/** The screen.json type and the validation of its frontmost-transition thresholds. */
import { assertValid, ConfigError, isObject } from "./shared";

/** What the client puts in the context when the backend cannot take an image (GR-P0-5 R2). */
export type ScreenshotUnsupported = "omit" | "legacy_source_line";

export interface ScreenCaptureConfig {
  /**
   * `omit` — no `screenshot source:` line when the backend stated no image capability;
   * `legacy_source_line` — keep the old line without pixels (rollback switch).
   */
  on_unsupported: ScreenshotUnsupported;
}

/**
 * configs/screen.json — frontmost-transition detector thresholds (screen-source) and the
 * unsupported-screenshot capability policy (GR-P0-5). The three thresholds are surfaced as UI
 * knobs; the client reads them live on every tick.
 */
export interface ScreenConfig {
  /** The departed app must have held the foreground this long for a switch to count. */
  prev_dwell_ms: number;
  /** The new app must hold the foreground this long before the switch fires. */
  settle_ms: number;
  /** One app holding the foreground this long marks a long session, re-marking each period. */
  long_session_ms: number;
  /** Screenshot handling when the backend declared no image capability. */
  capture: ScreenCaptureConfig;
}

const KEYS = ["prev_dwell_ms", "settle_ms", "long_session_ms"] as const;

const DEFAULT_CAPTURE: ScreenCaptureConfig = { on_unsupported: "omit" };

export function validateScreen(file: string, raw: unknown): ScreenConfig {
  if (!isObject(raw)) throw new ConfigError(file, ["not an object"]);
  const issues: string[] = [];

  const out = {} as Record<(typeof KEYS)[number], number>;
  for (const key of KEYS) {
    const v = raw[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      issues.push(`${key} must be a finite number >= 0 (got: ${JSON.stringify(v)})`);
      continue;
    }
    out[key] = v;
  }

  // Missing block keeps the shipped default, so an older screen.json still validates.
  let capture = DEFAULT_CAPTURE;
  const rawCapture = raw.capture;
  if (rawCapture !== undefined) {
    if (!isObject(rawCapture)) {
      issues.push("capture must be an object");
    } else {
      const onUnsupported = rawCapture.on_unsupported;
      if (
        onUnsupported !== undefined &&
        onUnsupported !== "omit" &&
        onUnsupported !== "legacy_source_line"
      ) {
        issues.push(
          `capture.on_unsupported must be "omit" or "legacy_source_line" (got: ${JSON.stringify(onUnsupported)})`,
        );
      } else if (onUnsupported !== undefined) {
        capture = { on_unsupported: onUnsupported };
      }
    }
  }

  assertValid(file, issues);
  return { ...(out as Record<(typeof KEYS)[number], number>), capture } as ScreenConfig;
}
