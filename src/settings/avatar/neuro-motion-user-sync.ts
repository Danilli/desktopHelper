/**
 * Keeps the localStorage `neuroMotionSettings` store and user.json `neuro_motion` in step (spec §3.5).
 *
 * user.json is the source of truth for the neuro switch, preset and fidelity: the store mirrors it
 * across windows (instant reaction in the pet window) and every local edit is written back, so a
 * hand-edited `enabled: true` and the settings toggle can never disagree.
 *
 * This module is a thin section patch over the single user.json owner (user-config-writer.ts): the
 * read-merge-write queue itself lives there, shared with the «Поведение» save and springbone.
 */

import type { NeuroMotionConfig } from "../../config/user-config";
import type { NeuroMotionSettings } from "./neuro-motion-settings";
import type { UserConfigOwner } from "./user-config-writer";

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
  /** Queues a `neuro_motion` patch over the freshly-read file; resolves when that write settled. */
  write(patch: NeuroConfigPatch): Promise<void>;
  /** True while any queued write is still running (readers must not adopt the file then). */
  busy(): boolean;
}

/**
 * A `neuro_motion` section patch on the shared owner. `fidelity` merges field by field; untouched
 * fields (program/args/style/idle/timing) keep the file's value. A patch that leaves the file
 * unchanged is skipped; an error (including a blocked unsupported_version) is reported to onError
 * and the queue keeps running.
 */
export function createNeuroUserWriter(deps: {
  owner: UserConfigOwner;
  onError?: (err: unknown) => void;
}): NeuroUserWriter {
  const { owner } = deps;
  return {
    write: (patch) =>
      owner
        .update((current) => ({
          ...current,
          neuro_motion: {
            ...current.neuro_motion,
            ...patch,
            fidelity: { ...current.neuro_motion.fidelity, ...(patch.fidelity ?? {}) },
          },
        }))
        .catch((err) => {
          deps.onError?.(err);
        }),
    busy: () => owner.busy(),
  };
}
