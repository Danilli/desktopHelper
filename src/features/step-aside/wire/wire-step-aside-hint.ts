/**
 * Main window: the hint shown in the speech bubble when a manual Step aside starts (D27, AC-119).
 * It only displays the hint; the Rust shell delays the hide by `step_aside_hint_ms` (plus the
 * 140 ms leave fade) and logs `step_aside_hint`.
 */
import type { Logger } from "../../../logger";
import { t } from "../../../ui/i18n";
import type { StepAsideClient, StepAsideState } from "../io/step-aside-client";

export interface StepAsideHintSurface {
  beginSpeech(): void;
  pushSpeech(text: string): void;
  endSpeech(): void;
}

const DEFAULT_HINT_MS = 1500;
const MAX_HINT_MS = 5000;

/** The hint line from the i18n bundle; an empty accelerator names the tray path instead. */
export function stepAsideHintText(accelerator: string): string {
  const accel = accelerator.trim();
  return accel === "" ? t("step_aside.hint_tray") : t("step_aside.hint", { accelerator: accel });
}

/** Clamps the configured hint duration: out of 0…5000 falls back to the 1500 ms default. */
export function resolveHintMs(raw: number): number {
  return Number.isFinite(raw) && raw >= 0 && raw <= MAX_HINT_MS ? raw : DEFAULT_HINT_MS;
}

/** Shows the hint when the manual hold hides the windows for the first time; returns the teardown. */
export function wireStepAsideHint(deps: {
  client: Pick<StepAsideClient, "get" | "subscribe">;
  surfaces: StepAsideHintSurface;
  hintMs: () => number;
  accelerator: () => string;
  log: Pick<Logger, "warn">;
}): () => void {
  const hiddenOf = (state: StepAsideState): boolean => state.manual || state.presentation;
  let wasHidden = hiddenOf(deps.client.get());
  return deps.client.subscribe((state) => {
    const nowHidden = hiddenOf(state);
    const manualStart = !wasHidden && nowHidden && state.manual;
    wasHidden = nowHidden;
    if (!manualStart) return;
    if (resolveHintMs(deps.hintMs()) <= 0) return;
    const text = stepAsideHintText(deps.accelerator());
    try {
      deps.surfaces.beginSpeech();
      deps.surfaces.pushSpeech(text);
      deps.surfaces.endSpeech();
    } catch (error) {
      deps.log.warn("step_aside_hint_failed", { error: String(error) });
    }
  });
}
