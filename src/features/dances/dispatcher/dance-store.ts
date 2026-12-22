/** Pure dance-player state and derived library helpers. */
import type { PlaySource, QueueItem, RepeatMode } from "./queue";
export interface DanceEntry {
  id: string;
  source?: "builtin" | "user";
  stem?: string;
  name: string;
  vrmaPath: string;
  audioPath: string | null;
  clipDurationS?: number | null;
  durationS: number | null;
}
export type PlayMode = "once" | "repeat_one" | "shuffle";
export interface DanceState {
  entries: DanceEntry[];
  selected: string | null;
  playing: boolean;
  status: "stopped" | "playing" | "paused";
  currentTime: number;
  volume: number;
  speed: number;
  repeat: RepeatMode;
  shuffle: boolean;
  shuffleSeed: number;
  playMode: PlayMode;
  favorites: readonly string[];
  favoritesOnly: boolean;
  searchQuery: string;
  scanning: boolean;
  folder: string | null;
  scanError: string | null;
  queue: QueueItem[];
  playSource: PlaySource;
  /** 1-based play index of the current queue item (queue plays, §3.1); library always 1. */
  itemPlay: number;
}
export interface DanceStore {
  get(): DanceState;
  subscribe(fn: (s: DanceState) => void): () => void;
  setEntries(entries: DanceEntry[], folder: string | null): void;
  setScanError(error: string): void;
  setScanning(v: boolean): void;
  select(id: string | null): void;
  setPlaying(v: boolean): void;
  setStatus(v: DanceState["status"]): void;
  setCurrentTime(t: number): void;
  setVolume(v: number): void;
  setSpeed(s: number): void;
  setPlayMode(m: PlayMode): void;
  setRepeat(m: RepeatMode): void;
  setShuffle(v: boolean): void;
  bumpShuffleSeed(): void;
  toggleFavorite(id: string): void;
  setFavoritesOnly(v: boolean): void;
  setSearch(q: string): void;
  setQueue(q: QueueItem[]): void;
  setPlaySource(v: PlaySource): void;
  setItemPlay(n: number): void;
}
const DEFAULT: DanceState = {
  entries: [],
  selected: null,
  playing: false,
  status: "stopped",
  currentTime: 0,
  volume: 1,
  speed: 1,
  repeat: "off",
  shuffle: false,
  shuffleSeed: 1,
  playMode: "once",
  favorites: [],
  favoritesOnly: false,
  searchQuery: "",
  scanning: false,
  folder: null,
  scanError: null,
  queue: [],
  playSource: "library",
  itemPlay: 1,
};
export function createDanceStore(initial: Partial<DanceState> = {}): DanceStore {
  let state = { ...DEFAULT, ...initial };
  const subs = new Set<(s: DanceState) => void>();
  const set = (p: Partial<DanceState>) => {
    state = { ...state, ...p };
    for (const fn of subs) fn(state);
  };
  return {
    get: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    setEntries(entries, folder) {
      set({ entries, folder, scanError: null, scanning: false });
    },
    setScanError(error) {
      set({ scanError: error, scanning: false });
    },
    setScanning: (v) => set({ scanning: v }),
    select(id) {
      set({ selected: id, playing: false, status: "stopped", currentTime: 0, itemPlay: 1 });
    },
    setPlaying(v) {
      set({ playing: v, status: v ? "playing" : "stopped" });
    },
    setStatus(v) {
      set({ status: v, playing: v === "playing" });
    },
    setCurrentTime: (t) => set({ currentTime: t }),
    setVolume(v) {
      set({ volume: Math.max(0, Math.min(1, v)) });
    },
    setSpeed(s) {
      set({ speed: Math.min(1.5, Math.max(0.5, Math.round(s * 20) / 20)) });
    },
    setPlayMode(m) {
      set({
        playMode: m,
        repeat: m === "once" ? "off" : m === "repeat_one" ? "one" : "off",
        shuffle: m === "shuffle",
        shuffleSeed: state.shuffleSeed + 1,
      });
    },
    setRepeat: (m) =>
      set({
        repeat: m,
        playMode: m === "one" ? "repeat_one" : "once",
        shuffleSeed: state.shuffleSeed + 1,
      }),
    setShuffle: (v) => set({ shuffle: v, shuffleSeed: state.shuffleSeed + 1 }),
    bumpShuffleSeed: () => set({ shuffleSeed: state.shuffleSeed + 1 }),
    toggleFavorite(id) {
      set({
        favorites: state.favorites.includes(id)
          ? state.favorites.filter((f) => f !== id)
          : [...state.favorites, id],
      });
    },
    setFavoritesOnly: (v) => set({ favoritesOnly: v }),
    setSearch: (q) => set({ searchQuery: q }),
    // §3.1: an emptied queue flips playback back to the library (no queue_empty_fallback log yet in this build).
    setQueue: (q) =>
      set({
        queue: q,
        playSource: state.playSource === "queue" && q.length === 0 ? "library" : state.playSource,
      }),
    setPlaySource: (v) => set({ playSource: v }),
    setItemPlay: (n) => set({ itemPlay: Math.max(1, Math.floor(n)) }),
  };
}
export function filteredEntries(state: DanceState): DanceEntry[] {
  const q = state.searchQuery.trim().toLocaleLowerCase();
  return state.entries.filter(
    (e) =>
      (!state.favoritesOnly || state.favorites.includes(e.id)) &&
      (!q || `${e.name} ${e.stem ?? e.id}`.toLocaleLowerCase().includes(q)),
  );
}
/**
 * Active playback order (§3.1, AC-133): the queue when it is the source and non-empty,
 * otherwise the visible library list (search + favourites filter).
 */
export function activeOrderIds(state: DanceState): string[] {
  if (state.playSource === "queue" && state.queue.length > 0) {
    const known = new Set(state.entries.map((e) => e.id));
    return state.queue.map((q) => q.id).filter((id) => known.has(id));
  }
  return filteredEntries(state).map((e) => e.id);
}

/** Shuffle is a queue-only setting (§9.1 S23): the library order never depends on the flag. */
export function shuffleApplies(state: DanceState): boolean {
  return state.shuffle && state.playSource === "queue" && state.queue.length > 0;
}

export function nextEntry(entries: DanceEntry[], currentId: string | null): DanceEntry | null {
  if (!entries.length) return null;
  const i = entries.findIndex((e) => e.id === currentId);
  return entries[(i < 0 ? 0 : i + 1) % entries.length] ?? null;
}
export function prevEntry(entries: DanceEntry[], currentId: string | null): DanceEntry | null {
  if (!entries.length) return null;
  const i = entries.findIndex((e) => e.id === currentId);
  return entries[(i < 0 ? entries.length - 1 : i - 1 + entries.length) % entries.length] ?? null;
}
export function randomEntry(entries: DanceEntry[], currentId: string | null): DanceEntry | null {
  const pool = entries.filter((e) => e.id !== currentId);
  return (
    (pool.length ? pool : entries)[Math.floor(Math.random() * (pool.length || entries.length))] ??
    null
  );
}
