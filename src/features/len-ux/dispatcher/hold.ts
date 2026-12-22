/**
 * Press-and-hold gate (spec 2.2 / 2.6): STOP in the rail and «Вернуть руки» fire only after
 * HOLD_MS of an unbroken press. Releasing early resets with no action; the action fires once per
 * press. Pure: the clock is passed in, the view drives `tick` from its own timer.
 */
export const HOLD_MS = 1500;

export interface HoldGate {
  /** Press began (pointerdown). */
  start(now: number): void;
  /** Press ended or was cancelled (pointerup, leave, blur). */
  cancel(): void;
  /** Time passed; returns the progress 0..1 and whether the action fired on this call. */
  tick(now: number): { progress: number; fired: boolean };
  active(): boolean;
}

export function createHoldGate(holdMs: number = HOLD_MS): HoldGate {
  let startedAt: number | null = null;
  let fired = false;
  return {
    start(now) {
      startedAt = now;
      fired = false;
    },
    cancel() {
      startedAt = null;
      fired = false;
    },
    tick(now) {
      if (startedAt === null) return { progress: 0, fired: false };
      const progress = Math.min(1, Math.max(0, (now - startedAt) / holdMs));
      if (progress >= 1 && !fired) {
        fired = true;
        return { progress: 1, fired: true };
      }
      return { progress, fired: false };
    },
    active: () => startedAt !== null,
  };
}

/** MM:SS until `expiresAt`, clamped at 00:00. */
export function formatCountdown(expiresAt: number, now: number): string {
  const total = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
