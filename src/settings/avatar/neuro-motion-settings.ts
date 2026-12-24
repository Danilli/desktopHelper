/** Device-wide OpenANI-1 neuro-motion switches: on/off, motion preset and fidelity toggles (spec §3.5). */

import type { NeuroMotionPreset } from "../../config/user-config";
import {
  createPersistedStore,
  isPlainObject,
  localStorageStore,
  type PersistedStorage,
} from "../persisted-store";

export interface NeuroMotionSettings {
  enabled: boolean;
  motion_preset: NeuroMotionPreset;
  face: boolean;
  gestures: boolean;
  speech: boolean;
}

export type NeuroMotionStorage = PersistedStorage<NeuroMotionSettings>;

const PRESETS: readonly NeuroMotionPreset[] = ["calm", "lively", "weight-shift"];

function parseNeuroMotionSettings(v: unknown): NeuroMotionSettings | null {
  if (!isPlainObject(v)) return null;
  const raw = v as Record<string, unknown>;
  const preset = PRESETS.includes(raw.motion_preset as NeuroMotionPreset)
    ? (raw.motion_preset as NeuroMotionPreset)
    : "calm";
  return {
    enabled: raw.enabled === true,
    motion_preset: preset,
    face: raw.face !== false,
    gestures: raw.gestures !== false,
    speech: raw.speech !== false,
  };
}

export function createNeuroMotionSettings(opts?: { storage?: NeuroMotionStorage }) {
  const core = createPersistedStore<NeuroMotionSettings>({
    storage: opts?.storage,
    defaults: { enabled: false, motion_preset: "calm", face: true, gestures: true, speech: true },
    parse: parseNeuroMotionSettings,
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    clone: structuredClone,
  });

  return {
    get: core.get,
    current: core.current as () => Readonly<NeuroMotionSettings>,
    setEnabled(enabled: boolean): void {
      core.update((current) => ({ ...current, enabled }));
    },
    setPreset(preset: NeuroMotionPreset): void {
      if (!PRESETS.includes(preset)) return;
      core.update((current) => ({ ...current, motion_preset: preset }));
    },
    setFidelity(key: "face" | "gestures" | "speech", on: boolean): void {
      core.update((current) => ({ ...current, [key]: on }));
    },
    /** Adopts several fields in one update (e.g. user.json `neuro_motion` at boot) — one broadcast. */
    apply(patch: Partial<NeuroMotionSettings>): void {
      core.update((current) => parseNeuroMotionSettings({ ...current, ...patch }) ?? current);
    },
    reloadFromStorage: core.reloadFromStorage,
    subscribe: core.subscribe,
    dispose: core.dispose,
  };
}

export type NeuroMotionSettingsStore = ReturnType<typeof createNeuroMotionSettings>;

export function localStorageNeuroMotionStorage(key = "yui.neuro-motion"): NeuroMotionStorage {
  return localStorageStore<NeuroMotionSettings>(key);
}
