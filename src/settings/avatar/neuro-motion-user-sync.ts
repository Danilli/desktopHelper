/**
 * Keeps the localStorage `neuroMotionSettings` store and user.json `neuro_motion` in step (spec §3.5).
 *
 * user.json is the source of truth for the neuro switch, preset and fidelity: the store mirrors it
 * across windows (instant reaction in the pet window) and every local edit is written back, so a
 * hand-edited `enabled: true` and the settings toggle can never disagree.
 */

import type { NeuroMotionConfig } from "../../config/user-config";
import type { NeuroMotionSettings } from "./neuro-motion-settings";

/** The store's fields that user.json owns (enabled, preset, fidelity). */
export function neuroStoreFieldsFromConfig(cfg: NeuroMotionConfig): Partial<NeuroMotionSettings> {
  return {
    enabled: cfg.enabled,
    motion_preset: cfg.motion_preset,
    face: cfg.fidelity.face,
    gestures: cfg.fidelity.gestures,
    speech: cfg.fidelity.speech,
  };
}

/** A partial edit of `neuro_motion`; `fidelity` merges field by field. */
export type NeuroConfigPatch = Partial<Omit<NeuroMotionConfig, "fidelity">> & {
  fidelity?: Partial<NeuroMotionConfig["fidelity"]>;
};

export interface NeuroUserWriter {
  /** Queues a read-merge-write of user.json's `neuro_motion`; resolves when that write settled. */
  write(patch: NeuroConfigPatch): Promise<void>;
  /** True while any queued write is still running (readers must not adopt the file then). */
  busy(): boolean;
}

/**
 * One read-merge-write at a time: the toggle and the panel's Save both edit the same user.json, and
 * two interleaved load→save pairs would lose one of the edits. A patch that leaves the file
 * unchanged is skipped, so mirroring a value the file already holds costs no extra write.
 */
export function createNeuroUserWriter(deps: {
  load: () => Promise<NeuroMotionConfig>;
  save: (next: NeuroMotionConfig) => Promise<void>;
  onError?: (err: unknown) => void;
}): NeuroUserWriter {
  let chain: Promise<void> = Promise.resolve();
  let running = 0;

  const writeOnce = async (patch: NeuroConfigPatch): Promise<void> => {
    const current = await deps.load();
    const next: NeuroMotionConfig = {
      ...current,
      ...patch,
      fidelity: { ...current.fidelity, ...(patch.fidelity ?? {}) },
    };
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    await deps.save(next);
  };

  return {
    write(patch) {
      running += 1;
      const settled = chain
        .then(() => writeOnce(patch))
        .catch((err) => {
          deps.onError?.(err);
        })
        .finally(() => {
          running -= 1;
        });
      chain = settled;
      return settled;
    },
    busy: () => running > 0,
  };
}
