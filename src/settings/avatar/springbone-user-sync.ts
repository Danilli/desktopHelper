/**
 * Keeps the localStorage `springboneSettings` store and user.json `springbone` in step (spec §5),
 * same contract as `neuro_motion` (see neuro-motion-user-sync.ts).
 *
 * user.json is the source of truth for `use_authored` and `hair_tune` (and keeps `preset`, whose
 * only valid value is `coat_hair` — normalizeSpringboneConfig enforces it): the store mirrors the
 * file across windows and every toggle is written back, so the setting survives a restart.
 */

import type { SpringboneConfig } from "../../config/user-config";
import type { SpringboneSettings } from "./springbone-settings";
import { createUserSectionWriter, type UserSectionWriter } from "./user-config-writer";

/** The store's fields that user.json owns. */
export function springboneStoreFieldsFromConfig(
  cfg: SpringboneConfig,
): Partial<SpringboneSettings> {
  return { use_authored: cfg.use_authored, hair_tune: cfg.hair_tune };
}

/** A partial edit of `springbone`; untouched fields (preset, the other switch) keep the file's value. */
export type SpringboneConfigPatch = Partial<SpringboneConfig>;

export type SpringboneUserWriter = UserSectionWriter<SpringboneConfigPatch>;

export function createSpringboneUserWriter(deps: {
  load: () => Promise<SpringboneConfig>;
  save: (next: SpringboneConfig) => Promise<void>;
  onError?: (err: unknown) => void;
}): SpringboneUserWriter {
  return createUserSectionWriter<SpringboneConfig, SpringboneConfigPatch>({
    ...deps,
    merge: (current, patch) => ({ ...current, ...patch }),
  });
}
