/**
 * Helper UX state store: merges helper.* frames (and their legacy len.* alias) into one snapshot
 * the UI layers read. Pure (clock injected): stale helper.status frames (seq <= last within one
 * gateway epoch) are dropped, pending keeps the gateway order, and the local "expired" notice is
 * derived here, not guessed by the views.
 */
import type {
  HelperPendingItem,
  HelperResultFrame,
  HelperServerFrame,
  HelperState,
  HelperStatusFrame,
} from "../../../contract/helper-events";

export interface ExpiredNotice {
  action_id: string;
  until: number;
}

export interface HelperSnapshot {
  /** false until the first helper.status arrives: the UI shows nothing instead of a wrong state. */
  known: boolean;
  status: HelperStatusFrame | null;
  pending: HelperPendingItem[];
  expired: ExpiredNotice | null;
  lastResult: HelperResultFrame | null;
}

export const EXPIRED_NOTICE_MS = 4000;

export interface HelperStore {
  get(): HelperSnapshot;
  /** Feeds a frame from the socket. Returns true when the snapshot changed. */
  apply(frame: HelperServerFrame): boolean;
  /** Marks an action as decided locally (a card button was accepted): no "expired" notice for it. */
  decided(actionId: string): void;
  /** Time-driven part: drops a finished expired notice. Returns true when changed. */
  tick(): boolean;
  /** The socket went down: the agent is unreachable from here. */
  disconnected(): void;
  /**
   * The socket (re)connected: the gateway may have restarted since the last frame and its `seq`
   * counter starts over, so the next helper.status must be accepted whatever its seq is.
   */
  reconnected(): void;
  subscribe(fn: (s: HelperSnapshot) => void): () => void;
}

export function createHelperStore(now: () => number = Date.now): HelperStore {
  let snap: HelperSnapshot = {
    known: false,
    status: null,
    pending: [],
    expired: null,
    lastResult: null,
  };
  const decidedIds = new Set<string>();
  const subs = new Set<(s: HelperSnapshot) => void>();
  // A new socket connection is a new gateway epoch: the first snapshot after it sets the seq base.
  let newEpoch = false;

  const set = (next: HelperSnapshot): boolean => {
    snap = next;
    for (const fn of subs) fn(snap);
    return true;
  };

  return {
    get: () => snap,
    apply(frame) {
      switch (frame.type) {
        case "helper.status": {
          // Stale seq (<= last) is dropped inside one gateway epoch only: after a reconnect the
          // gateway may have restarted and count seq from 1 again.
          if (snap.status && !newEpoch && frame.seq <= snap.status.seq) return false; // stale
          newEpoch = false;
          return set({ ...snap, known: true, status: frame });
        }
        case "helper.pending": {
          const gone = snap.pending.filter(
            (p) => !frame.items.some((n) => n.action_id === p.action_id),
          );
          // An item that vanished with no local decision and a passed deadline timed out (AC-23).
          const timedOut = gone.find((p) => !decidedIds.has(p.action_id) && now() >= p.expires_at);
          for (const p of gone) decidedIds.delete(p.action_id);
          return set({
            ...snap,
            pending: frame.items,
            expired: timedOut
              ? { action_id: timedOut.action_id, until: now() + EXPIRED_NOTICE_MS }
              : snap.expired,
          });
        }
        case "helper.result":
          return set({ ...snap, lastResult: frame });
        default:
          return false; // helper.thought goes to the thought queue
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
      const status: HelperStatusFrame = {
        type: "helper.status",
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
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

/** What the layers show. `panic` and `pending` beat everything; the rail is hidden under both. */
export interface HelperView {
  state: HelperState;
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

export function viewOf(s: HelperSnapshot): HelperView | null {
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
