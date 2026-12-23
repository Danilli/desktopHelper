/**
 * Len UX state store: merges len.* frames into one snapshot the UI layers read.
 * Pure (clock injected): stale len.status frames (seq <= last within one gateway epoch) are dropped,
 * pending keeps the gateway order, and the local "expired" notice is derived here, not guessed by
 * the views.
 */
import type {
  LenHelloResume,
  LenPendingItem,
  LenResultFrame,
  LenServerFrame,
  LenState,
  LenStatusFrame,
} from "../../../contract/len-events";

/** How many applied `len.result` ids the store remembers (GR-P0-7 R3 / AC-ARCH-73). */
export const SEEN_RESULT_LIMIT = 64;
/** How long an applied result id is remembered, in ms (the spec's 5-minute window). */
export const SEEN_RESULT_TTL_MS = 5 * 60_000;

/** One reconnect's pending reconcile: items dropped from the store and items newly added (AC-ARCH-72). */
export interface PendingReconcile {
  removed: number;
  added: number;
}

export interface ExpiredNotice {
  action_id: string;
  until: number;
}

export interface LenSnapshot {
  /** false until the first len.status arrives: the UI shows nothing instead of a wrong state. */
  known: boolean;
  status: LenStatusFrame | null;
  pending: LenPendingItem[];
  expired: ExpiredNotice | null;
  lastResult: LenResultFrame | null;
}

export const EXPIRED_NOTICE_MS = 4000;

export interface LenStore {
  get(): LenSnapshot;
  /** Feeds a frame from the socket. Returns true when the snapshot changed. */
  apply(frame: LenServerFrame): boolean;
  /** Marks an action as decided locally (a card button was accepted): no "expired" notice for it. */
  decided(actionId: string): void;
  /** Time-driven part: drops a finished expired notice. Returns true when changed. */
  tick(): boolean;
  /** The socket went down: the agent is unreachable from here. */
  disconnected(): void;
  /**
   * The socket (re)connected: the gateway may have restarted since the last frame and its `seq`
   * counter starts over, so the next len.status must be accepted whatever its seq is.
   */
  reconnected(): void;
  /** The `hello.resume` block: the last len.status seq and the recently applied result ids (R3). */
  resumeState(): LenHelloResume;
  /** How many repeated `len.result` frames were dropped by `result_id` (AC-73 / AC-77). */
  duplicateDrops(): number;
  /** The pending reconcile of the first `len.pending` after a reconnect; consumed once (AC-72). */
  takeReconcile(): PendingReconcile | null;
  subscribe(fn: (s: LenSnapshot) => void): () => void;
}

export function createLenStore(now: () => number = Date.now): LenStore {
  let snap: LenSnapshot = {
    known: false,
    status: null,
    pending: [],
    expired: null,
    lastResult: null,
  };
  const decidedIds = new Set<string>();
  const subs = new Set<(s: LenSnapshot) => void>();
  // A new socket connection is a new gateway epoch: the first snapshot after it sets the seq base.
  let newEpoch = false;
  /** Applied result ids with their arrival time, oldest first; a replay of one is dropped. */
  let seenResults: Array<{ id: string; at: number }> = [];
  let duplicateDrops = 0;
  /** Set on reconnect: the first len.pending after it reports its reconcile counts. */
  let reconcileDue = false;
  let reconcile: PendingReconcile | null = null;

  /** Drops result ids older than the 5-minute window. */
  const pruneSeen = (t: number): void => {
    seenResults = seenResults.filter((r) => t - r.at < SEEN_RESULT_TTL_MS);
  };

  const set = (next: LenSnapshot): boolean => {
    snap = next;
    for (const fn of subs) fn(snap);
    return true;
  };

  return {
    get: () => snap,
    apply(frame) {
      switch (frame.type) {
        case "len.status": {
          // Stale seq (<= last) is dropped inside one gateway epoch only: after a reconnect the
          // Gateway may have restarted and count seq from 1 again.
          if (snap.status && !newEpoch && frame.seq <= snap.status.seq) return false; // stale
          newEpoch = false;
          return set({ ...snap, known: true, status: frame });
        }
        case "len.pending": {
          const t = now();
          const snapshotIds = new Set(frame.items.map((i) => i.action_id));
          // GR-P0-7 R4: an item the snapshot no longer names, whose decision is still in flight,
          // stays until its len.result arrives or its deadline passes; everything else the
          // snapshot dropped is gone (a passed deadline with no decision shows «Время вышло»).
          const inFlight = snap.pending.filter(
            (p) => !snapshotIds.has(p.action_id) && decidedIds.has(p.action_id) && t < p.expires_at,
          );
          const inFlightIds = new Set(inFlight.map((p) => p.action_id));
          const gone = snap.pending.filter(
            (p) => !snapshotIds.has(p.action_id) && !inFlightIds.has(p.action_id),
          );
          // An item that vanished with no local decision and a passed deadline timed out (AC-23).
          const timedOut = gone.find((p) => !decidedIds.has(p.action_id) && t >= p.expires_at);
          for (const p of gone) decidedIds.delete(p.action_id);
          if (reconcileDue) {
            reconcile = {
              removed: gone.length,
              added: frame.items.filter(
                (i) => !snap.pending.some((p) => p.action_id === i.action_id),
              ).length,
            };
            reconcileDue = false;
          }
          return set({
            ...snap,
            pending: [...frame.items, ...inFlight],
            expired: timedOut
              ? { action_id: timedOut.action_id, until: now() + EXPIRED_NOTICE_MS }
              : snap.expired,
          });
        }
        case "len.result": {
          const t = now();
          pruneSeen(t);
          const resultId = frame.result_id;
          if (resultId !== undefined) {
            // AC-ARCH-77: a replayed result (same result_id) changes nothing — one terminal action.
            if (seenResults.some((r) => r.id === resultId)) {
              duplicateDrops++;
              return false;
            }
            seenResults.push({ id: resultId, at: t });
            if (seenResults.length > SEEN_RESULT_LIMIT) seenResults.shift();
          }
          // A result settles its in-flight confirmation; an old gateway has no result_id, so the
          // action_id is what tells us the decided item is finished.
          let pending = snap.pending;
          if (frame.action_id !== undefined && decidedIds.delete(frame.action_id)) {
            pending = snap.pending.filter((p) => p.action_id !== frame.action_id);
          }
          return set({ ...snap, pending, lastResult: frame });
        }
        default:
          return false; // len.thought goes to the thought queue
      }
    },
    decided(actionId) {
      decidedIds.add(actionId);
    },
    tick() {
      if (snap.expired && now() >= snap.expired.until) return set({ ...snap, expired: null });
      return false;
    },
    disconnected() {
      if (!snap.known) return;
      const since = now();
      const status: LenStatusFrame = {
        type: "len.status",
        seq: snap.status?.seq ?? 0,
        state: "offline",
        context: "нет связи со шлюзом",
        since,
        turn_active: false,
        pending: 0,
        panic: snap.status?.panic ?? false,
        hub: false,
        offline_reason: "hub",
      };
      // Keep the real seq: the next gateway snapshot (higher seq) replaces this local one.
      set({ ...snap, status });
    },
    reconnected() {
      newEpoch = true;
      reconcileDue = true;
    },
    resumeState() {
      pruneSeen(now());
      return {
        len_seq: snap.status?.seq ?? 0,
        seen_results: seenResults.map((r) => r.id),
      };
    },
    duplicateDrops: () => duplicateDrops,
    takeReconcile() {
      const next = reconcile;
      reconcile = null;
      return next;
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

/** What the layers show. `panic` and `pending` beat everything; the rail is hidden under both. */
export interface LenView {
  state: LenState;
  context: string | null;
  since: number;
  panic: boolean;
  pendingCount: number;
  offline: boolean;
  turnActive: boolean;
  railVisible: boolean;
  railEnabled: boolean;
  cloudVisible: boolean;
}

export function viewOf(s: LenSnapshot): LenView | null {
  const st = s.status;
  if (!s.known || !st) return null;
  const panic = st.panic;
  const pendingCount = Math.max(s.pending.length, st.pending);
  const offline = st.state === "offline";
  const hidden = panic || pendingCount > 0;
  return {
    state: st.state,
    context: st.context,
    since: st.since,
    panic,
    pendingCount,
    offline,
    turnActive: st.turn_active,
    railVisible: !hidden && st.state !== "stopped",
    railEnabled: !offline,
    cloudVisible: !hidden && !offline,
  };
}
