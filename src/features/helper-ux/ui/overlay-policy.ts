/**
 * overlay-policy — pure decisions for the Helper overlay window's polling:
 * when it must re-order itself above the pet, and when a plank hit-test tick can be skipped.
 */

/**
 * The overlay only needs an immediate `window_order_front` when it appears, changes mode
 * (card ↔ plank ↔ none) or moves/resizes. An unchanged heartbeat snapshot does not.
 */
export function overlayNeedsOrderFront(
  prevMode: "none" | "card" | "plank",
  nextMode: "none" | "card" | "plank",
  prevRectKey: string,
  nextRectKey: string,
): boolean {
  if (nextMode === "none") return false;
  return prevMode !== nextMode || prevRectKey !== nextRectKey;
}

export interface PlankHitGate {
  /** A fresh card/plank/rect needs the hit test even if the cursor happens to stand still. */
  reset(): void;
  /** False when the cursor did not move since the last tick. */
  cursorMoved(cursor: { x: number; y: number }): boolean;
  /** False when "over the plank" did not change since the last tick. */
  overChanged(over: boolean): boolean;
}

/**
 * The 100–200 ms plank poll usually runs with a stationary cursor. Asking for the cursor is
 * cheap, but recomputing the plank rect and calling set_click_through on every tick is not.
 * The gate remembers the last cursor position and the last over/not-over verdict; the caller
 * resets it whenever the plank's geometry or mode changes.
 */
export function createPlankHitGate(): PlankHitGate {
  let lastKey: string | null = null;
  let lastOver: boolean | null = null;
  return {
    reset() {
      lastKey = null;
      lastOver = null;
    },
    cursorMoved(cursor) {
      const key = `${cursor.x},${cursor.y}`;
      if (key === lastKey) return false;
      lastKey = key;
      return true;
    },
    overChanged(over) {
      if (over === lastOver) return false;
      lastOver = over;
      return true;
    },
  };
}
