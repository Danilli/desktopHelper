/** Persisted dance settings, kept separate from playback source. */
import { createPersistedStore, localStorageStore } from "../../../settings/persisted-store";
import { normalizeQueue, type QueueItem, type RepeatMode } from "./queue";
export interface DanceSettings {
  volume: number;
  speed: number;
  repeat: RepeatMode;
  shuffle: boolean;
  favorites: string[];
  queue: QueueItem[];
}
const defaults: DanceSettings = {
  volume: 1,
  speed: 1,
  repeat: "off",
  shuffle: false,
  favorites: [],
  queue: [],
};
function parse(v: unknown): DanceSettings | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const x = v as Record<string, unknown>;
  const volume =
    typeof x.volume === "number" && Number.isFinite(x.volume)
      ? Math.min(1, Math.max(0, x.volume))
      : 1;
  const speed =
    typeof x.speed === "number" && Number.isFinite(x.speed) && x.speed >= 0.5 && x.speed <= 1.5
      ? Math.round(x.speed * 20) / 20
      : 1;
  const repeat = x.repeat === "all" || x.repeat === "one" ? x.repeat : "off";
  const favorites = Array.isArray(x.favorites)
    ? x.favorites
        .filter((id): id is string => typeof id === "string" && id.length <= 120)
        .slice(0, 500)
    : [];
  return {
    volume,
    speed,
    repeat,
    shuffle: x.shuffle === true,
    favorites: [...new Set(favorites)],
    queue: normalizeQueue(x.queue),
  };
}
export function createDanceSettings() {
  return createPersistedStore<DanceSettings>({
    storage: localStorageStore<DanceSettings>("yui.dances-settings", { resolve: false }),
    defaults,
    parse,
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    clone: (x) => ({ ...x, favorites: [...x.favorites], queue: x.queue.map((q) => ({ ...q })) }),
  });
}
export { defaults as danceSettingsDefaults };
