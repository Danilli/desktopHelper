/**
 * Thought cloud queue (M3a): one thought at a time, each visible at least MIN_SHOW_MS; when more
 * than MAX_QUEUE wait, or the oldest waiter is older than MAX_WAIT_MS, the old ones fold into the
 * "+N ещё" counter and only the newest stays queued. A thought lives LIFE_MS, then fades; the end
 * of a turn clears the cloud within TURN_END_FADE_MS.
 * Pure: the clock is passed in, the view polls `current(now)`.
 */
import type { HelperThoughtFrame } from "../../../contract/helper-events";

export const MIN_SHOW_MS = 1200;
export const LIFE_MS = 8000;
export const MAX_QUEUE = 5;
const MAX_WAIT_MS = 10_000;
export const TURN_END_FADE_MS = 1000;

export interface ThoughtView {
  id: string;
  text: string;
  full: string | null;
  kind: "tool" | "idle";
  /** Thoughts behind the shown one, queued or folded ("+N ещё"). */
  more: number;
}

interface Entry {
  frame: HelperThoughtFrame;
  at: number;
}

export interface ThoughtQueue {
  push(frame: HelperThoughtFrame, now: number): void;
  /** Turn ended: the cloud goes out within TURN_END_FADE_MS. */
  turnEnded(now: number): void;
  clear(): void;
  /** What to show at `now`, advancing the queue; null — nothing. */
  current(now: number): ThoughtView | null;
}

export function createThoughtQueue(): ThoughtQueue {
  let shown: (Entry & { since: number }) | null = null;
  let waiting: Entry[] = [];
  let folded = 0;
  let endAt: number | null = null;

  function reset(): void {
    shown = null;
    waiting = [];
    folded = 0;
    endAt = null;
  }

  function takeNext(now: number): void {
    const next = waiting.shift();
    if (!next) return;
    shown = { ...next, since: now };
    folded = 0; // the fold belonged to the previous thought's "+N ещё"
  }

  return {
    push(frame, now) {
      endAt = null;
      waiting.push({ frame, at: now });
      const tooMany = waiting.length > MAX_QUEUE;
      const tooOld = (waiting[0] ? now - waiting[0].at : 0) > MAX_WAIT_MS;
      if (tooMany || tooOld) {
        folded += waiting.length - 1;
        waiting = waiting.slice(-1);
      }
    },
    turnEnded(now) {
      endAt = now + TURN_END_FADE_MS;
    },
    clear: reset,
    current(now) {
      if (endAt !== null && now >= endAt) {
        reset();
        return null;
      }
      if (shown && now - shown.since >= LIFE_MS) shown = null;
      if (!shown) takeNext(now);
      else if (waiting.length > 0 && now - shown.since >= MIN_SHOW_MS) takeNext(now);
      if (!shown) return null;
      return {
        id: shown.frame.id,
        text: shown.frame.text,
        full: shown.frame.full ?? null,
        kind: shown.frame.kind,
        more: waiting.length + folded,
      };
    },
  };
}
