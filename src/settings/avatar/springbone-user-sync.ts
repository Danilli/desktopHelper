/**
 * Keeps the localStorage `springboneSettings` store and user.json `springbone` in step (spec §5),
 * same contract as `neuro_motion` (see neuro-motion-user-sync.ts).
 *
 * user.json is the source of truth for `use_authored` and `hair_tune` (and keeps `preset`, whose
 * only valid value is `coat_hair` — normalizeSpringboneConfig enforces it): the store mirrors the
 * file across windows and every toggle is written back, so the setting survives a restart.
 *
 * This module is a thin section patch over the single user.json owner (user-config-writer.ts).
 */

import type { SpringboneConfig } from "../../config/user-config";
import type { SpringboneSettings } from "./springbone-settings";
import type { UserConfigOwner } from "./user-config-writer";

/** The store's fields that user.json owns. */
export function springboneStoreFieldsFromConfig(
  cfg: SpringboneConfig,
): Partial<SpringboneSettings> {
  return { use_authored: cfg.use_authored, hair_tune: cfg.hair_tune };
}

/** A partial edit of `springbone`; untouched fields (preset, the other switch) keep the file's value. */
export type SpringboneConfigPatch = Partial<SpringboneConfig>;

export interface SpringboneUserWriter {
  /** Queues a `springbone` patch over the freshly-read file; resolves when that write settled. */
  write(patch: SpringboneConfigPatch): Promise<void>;
  /** True while any queued write is still running (readers must not adopt the file then). */
  busy(): boolean;
}

/**
 * A `springbone` section patch on the shared owner. Untouched fields keep the file's value; a patch
 * that leaves the file unchanged is skipped; an error (including a blocked unsupported_version) is
 * reported to onError and the queue keeps running.
 */
export function createSpringboneUserWriter(deps: {
  owner: UserConfigOwner;
  onError?: (err: unknown) => void;
}): SpringboneUserWriter {
  const { owner } = deps;
  return {
    write: (patch) =>
      owner
        .update((current) => ({ ...current, springbone: { ...current.springbone, ...patch } }))
        .catch((err) => {
          deps.onError?.(err);
        }),
    busy: () => owner.busy(),
  };
}
