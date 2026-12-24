/** SpringBone physics switches: authored VRM settings on/off and optional hair tune (spec §5). */

import {
  createPersistedStore,
  isPlainObject,
  localStorageStore,
  type PersistedStorage,
} from "../persisted-store";

export interface SpringboneSettings {
  use_authored: boolean;
  hair_tune: boolean;
}

export type SpringboneStorage = PersistedStorage<SpringboneSettings>;

function parseSpringboneSettings(v: unknown): SpringboneSettings | null {
  if (!isPlainObject(v)) return null;
  const raw = v as Record<string, unknown>;
  return { use_authored: raw.use_authored === true, hair_tune: raw.hair_tune === true };
}

export function createSpringboneSettings(opts?: { storage?: SpringboneStorage }) {
  const core = createPersistedStore<SpringboneSettings>({
    storage: opts?.storage,
    defaults: { use_authored: false, hair_tune: false },
    parse: parseSpringboneSettings,
    equals: (a, b) => a.use_authored === b.use_authored && a.hair_tune === b.hair_tune,
  });
  return {
    get: core.get,
    current: core.current as () => Readonly<SpringboneSettings>,
    setUseAuthored(on: boolean): void {
      core.update((current) => ({ ...current, use_authored: on }));
    },
    setHairTune(on: boolean): void {
      core.update((current) => ({ ...current, hair_tune: on }));
    },
    /** The settings switch row toggles the stored value under its `enabled` name. */
    setEnabled(on: boolean): void {
      core.update((current) => ({ ...current, use_authored: on }));
    },
    /** Adopts several fields in one update (user.json `springbone` at boot) — one broadcast. */
    apply(patch: Partial<SpringboneSettings>): void {
      core.update((current) => parseSpringboneSettings({ ...current, ...patch }) ?? current);
    },
    reloadFromStorage: core.reloadFromStorage,
    subscribe: core.subscribe,
    dispose: core.dispose,
  };
}

export type SpringboneSettingsStore = ReturnType<typeof createSpringboneSettings>;

export function localStorageSpringboneStorage(key = "yui.springbone"): SpringboneStorage {
  return localStorageStore<SpringboneSettings>(key);
}
