/** Pure queue and playback-order helpers for the dance player. */
export interface QueueItem {
  id: string;
  plays: number;
}
export type RepeatMode = "off" | "all" | "one";
export type PlaySource = "library" | "queue";

export function normalizeQueue(value: unknown): QueueItem[] {
  if (!Array.isArray(value)) return [];
  const out: QueueItem[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const id = (item as { id?: unknown }).id;
    if (typeof id !== "string" || id.length === 0 || id.length > 120 || seen.has(id)) continue;
    const raw = (item as { plays?: unknown }).plays;
    const plays =
      typeof raw === "number" && Number.isInteger(raw) ? Math.min(9, Math.max(1, raw)) : 1;
    seen.add(id);
    out.push({ id, plays });
    if (out.length >= 200) break;
  }
  return out;
}
export function addToQueue(queue: QueueItem[], id: string): QueueItem[] {
  return queue.some((x) => x.id === id) ? queue : [...queue, { id, plays: 1 }].slice(0, 200);
}
export function addManyToQueue(queue: QueueItem[], ids: readonly string[]): QueueItem[] {
  return ids.reduce(addToQueue, queue);
}
export function removeFromQueue(queue: QueueItem[], id: string): QueueItem[] {
  return queue.filter((x) => x.id !== id);
}
export function moveQueueItem(queue: QueueItem[], id: string, delta: -1 | 1): QueueItem[] {
  const i = queue.findIndex((x) => x.id === id),
    j = i + delta;
  if (i < 0 || j < 0 || j >= queue.length) return queue;
  const copy = [...queue];
  [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  return copy;
}
export function setQueuePlays(queue: QueueItem[], id: string, plays: number): QueueItem[] {
  return queue.map((x) =>
    x.id === id ? { ...x, plays: Math.min(9, Math.max(1, Math.round(plays))) } : x,
  );
}
export function pruneQueue(queue: QueueItem[], ids: ReadonlySet<string>): QueueItem[] {
  return queue.filter((x) => ids.has(x.id));
}
export function buildOrder(
  ids: readonly string[],
  shuffle: boolean,
  rng: () => number = Math.random,
): number[] {
  const out = ids.map((_, i) => i);
  if (!shuffle) return out;
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
export function orderNeighbors(
  order: readonly string[],
  id: string | null,
  delta: -1 | 1,
): string | null {
  if (!order.length) return null;
  const i = Math.max(0, order.indexOf(id ?? ""));
  return order[(i + delta + order.length) % order.length] ?? null;
}
export interface TrackEndState {
  index: number;
  itemPlay: number;
  stopped: boolean;
  nextIndex: number | null;
  nextPlay: number;
}
export function onTrackEnd(
  index: number,
  itemPlay: number,
  total: number,
  plays: number,
  repeat: RepeatMode,
  _shuffle: boolean,
): TrackEndState {
  if (repeat === "one")
    return { index, itemPlay, stopped: false, nextIndex: index, nextPlay: itemPlay + 1 };
  if (itemPlay < plays)
    return {
      index,
      itemPlay: itemPlay + 1,
      stopped: false,
      nextIndex: index,
      nextPlay: itemPlay + 1,
    };
  if (index + 1 < total)
    return { index, itemPlay: 1, stopped: false, nextIndex: index + 1, nextPlay: 1 };
  if (repeat === "all") return { index: 0, itemPlay: 1, stopped: false, nextIndex: 0, nextPlay: 1 };
  return { index, itemPlay, stopped: true, nextIndex: null, nextPlay: 1 };
}
