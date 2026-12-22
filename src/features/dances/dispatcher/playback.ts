/** Pure helpers for the dance player clock and queue-add button. */

export interface ClockStep {
  position: number;
  ended: boolean;
}

/** Advances a clip-without-audio clock by elapsed real milliseconds at the given speed. */
export function stepClipClock(
  position: number,
  elapsedMs: number,
  speed: number,
  durationS: number | null,
): ClockStep {
  const next = position + (Math.max(0, elapsedMs) / 1000) * Math.max(0.01, speed);
  if (durationS !== null && durationS > 0 && next >= durationS) {
    return { position: durationS, ended: true };
  }
  return { position: next, ended: false };
}

/** Determinstic PRNG (mulberry32) for stable Fisher–Yates shuffles. */
export function seededRng(seed: number): () => number {
  let s = Math.floor(seed) >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates permutation, deterministic for one seed (§3.1). */
export function shuffledOrder(ids: readonly string[], seed: number): string[] {
  const out = ids.map((_, i) => i);
  const rng = seededRng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out.map((i) => ids[i]!);
}

/** Active order: plain ids when shuffle is off, seeded permutation when on. */
export function buildPlayOrder(ids: readonly string[], shuffle: boolean, seed: number): string[] {
  return shuffle ? shuffledOrder(ids, seed) : [...ids];
}

/** New repeat=all round must not start with the element that was just playing. */
export function reshuffleRound(ids: readonly string[], seed: number, lastPlayed: string): string[] {
  const order = shuffledOrder(ids, seed);
  if (order.length > 1 && order[0] === lastPlayed) {
    const j = order.findIndex((id, i) => i > 0 && id !== lastPlayed);
    if (j > 0) [order[0], order[j]] = [order[j]!, order[0]!];
  }
  return order;
}

/** Neighbour in an ordered id list; manual ⏭/⏮ wrap around (§3.1). */
export function neighborInOrder(
  order: readonly string[],
  currentId: string | null,
  delta: -1 | 1,
  wrap = true,
): string | null {
  if (!order.length) return null;
  const i = currentId === null ? -1 : order.indexOf(currentId);
  if (i < 0) return delta > 0 ? order[0]! : order[order.length - 1]!;
  const j = i + delta;
  if (j >= 0 && j < order.length) return order[j]!;
  if (!wrap) return null;
  return order[(j + order.length) % order.length]!;
}

export interface ShuffleEnd {
  /** Next id or null when the round ends with stop. */
  id: string | null;
  /** Seed for the next state (incremented on repeat=all wrap). */
  seed: number;
  roundWrapped: boolean;
}

/**
 * End-of-track rule for shuffle=true (§3.1):
 * off → shuffled order to the end, then stop; all → new shuffled round; one → same.
 */
export function shuffleEndOfTrack(
  ids: readonly string[],
  seed: number,
  currentId: string,
  repeat: "off" | "all" | "one",
): ShuffleEnd {
  if (repeat === "one") return { id: currentId, seed, roundWrapped: false };
  if (!ids.length) return { id: null, seed, roundWrapped: false };
  const order = buildPlayOrder(ids, true, seed);
  const i = order.indexOf(currentId);
  if (i < 0) return { id: order[0] ?? null, seed, roundWrapped: false };
  if (i + 1 < order.length) return { id: order[i + 1] ?? null, seed, roundWrapped: false };
  if (repeat === "all") {
    const nextSeed = seed + 1;
    const nextOrder = reshuffleRound(ids, nextSeed, currentId);
    return { id: nextOrder[0] ?? null, seed: nextSeed, roundWrapped: true };
  }
  return { id: null, seed, roundWrapped: false };
}

export type TrackEndReason =
  | "repeat_one"
  | "item_repeat"
  | "next"
  | "wrap"
  | "wrap_reshuffle"
  | "stop";

export interface TrackEndInput {
  /** Active order ids (queue ids when playSource=queue, else visible library ids). */
  order: readonly string[];
  currentId: string | null;
  repeat: "off" | "all" | "one";
  /** Already resolved for the source: shuffle never applies to the library (§9.1 S23). */
  shuffle: boolean;
  seed: number;
  /** 1-based play index of the current item (library: 1). */
  itemPlay: number;
  /** Plays the current item owes (queue item's plays; library: 1). */
  plays: number;
}

export interface TrackEndDecision {
  /** Next id, or null when the track ends with stop (AC-133). */
  nextId: string | null;
  reason: TrackEndReason;
  nextItemPlay: number;
  /** Seed to persist (bumped on a reshuffled repeat=all round). */
  seed: number;
}

/**
 * End-of-track rule over the active order (§3.1, §5.2.2, AC-133):
 * repeat=one → same; queue plays left → same item; else next in the active order;
 * at the end: repeat=all → wrap (reshuffle on shuffle), repeat=off → stop.
 */
export function decideTrackEnd(input: TrackEndInput): TrackEndDecision {
  const { order, currentId, repeat, shuffle, seed, itemPlay, plays } = input;
  if (!order.length) return { nextId: null, reason: "stop", nextItemPlay: 1, seed };
  if (repeat === "one")
    return { nextId: currentId, reason: "repeat_one", nextItemPlay: itemPlay, seed };
  if (currentId !== null && itemPlay < Math.max(1, Math.floor(plays))) {
    return { nextId: currentId, reason: "item_repeat", nextItemPlay: itemPlay + 1, seed };
  }
  const arranged = shuffle ? buildPlayOrder(order, true, seed) : [...order];
  const i = currentId === null ? -1 : arranged.indexOf(currentId);
  if (i < 0) return { nextId: arranged[0] ?? null, reason: "next", nextItemPlay: 1, seed };
  if (i + 1 < arranged.length) {
    return { nextId: arranged[i + 1] ?? null, reason: "next", nextItemPlay: 1, seed };
  }
  if (repeat === "all") {
    if (shuffle) {
      const nextSeed = seed + 1;
      const round = reshuffleRound(order, nextSeed, currentId ?? "");
      return {
        nextId: round[0] ?? null,
        reason: "wrap_reshuffle",
        nextItemPlay: 1,
        seed: nextSeed,
      };
    }
    return { nextId: arranged[0] ?? null, reason: "wrap", nextItemPlay: 1, seed };
  }
  return { nextId: null, reason: "stop", nextItemPlay: 1, seed };
}

export type KeyIntent = "hide" | "toggle" | "start" | null;

/**
 * Keyboard rules (AC-89): Esc hides even from search; Space/Enter typed in an
 * input never start/stop playback.
 */
export function keyIntent(
  key: string,
  inEditableField: boolean,
  _status: "stopped" | "playing" | "paused",
): KeyIntent {
  if (key === "Escape") return "hide";
  if (inEditableField) return null;
  if (key === " ") return "toggle";
  if (key === "Enter") return "start";
  return null;
}

/** AC-92: "add visible" count = rows that would actually be added (no duplicates). */
export function visibleAddableIds(
  visible: ReadonlyArray<{ id: string }>,
  queue: ReadonlyArray<{ id: string }>,
): string[] {
  const queued = new Set(queue.map((q) => q.id));
  return visible.map((e) => e.id).filter((id) => !queued.has(id));
}
