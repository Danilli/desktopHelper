/**
 * leave-perch — takes her off the window she sits or peeks on before a dance starts.
 *
 * A held seat is released (the exit event clears the perch pin), then she steps down: a peek
 * leaves through its own exit, a sit through the fall. The dance starts after she is down, or
 * after `maxWaitMs` when the fall is slow, or at once when she cannot step down. The dance
 * never starts on a seat.
 */
import type { Logger } from "../../../logger";

export interface LeavePerchDeps {
  /** A sit is armed on a window. */
  isSitting: () => boolean;
  /** A side peek is active. */
  isPeeking: () => boolean;
  /** Releases the armed seat and publishes its exit. */
  releaseSeat: () => void;
  /** Ends the side peek. */
  exitPeek: () => Promise<void>;
  /** Steps down from where she hangs; resolves once she is on a surface. */
  stepDown: () => Promise<unknown>;
  log: Logger;
  /** Longest wait for the step down before the dance starts anyway. */
  maxWaitMs?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

export const LEAVE_PERCH_MAX_WAIT_MS = 3000;

/** Returns the function the dances wiring awaits before it starts a clip. */
export function createLeavePerch(deps: LeavePerchDeps): () => Promise<void> {
  const setTimeoutImpl = deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutImpl = deps.clearTimeout ?? ((id) => globalThis.clearTimeout(id as number));
  const maxWaitMs = deps.maxWaitMs ?? LEAVE_PERCH_MAX_WAIT_MS;

  return async () => {
    const sitting = deps.isSitting();
    const peeking = deps.isPeeking();
    if (!sitting && !peeking) return;
    deps.log.info("dance_leave_perch", { sitting, peeking });
    let wait: Promise<unknown>;
    if (sitting) {
      deps.releaseSeat();
      wait = deps.stepDown();
    } else {
      wait = deps.exitPeek();
    }
    let timer: unknown = null;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeoutImpl(() => resolve("timeout"), maxWaitMs);
    });
    try {
      const done = await Promise.race([wait.then(() => "down" as const), timeout]);
      if (done === "timeout") deps.log.warn("dance_leave_perch_timeout", { maxWaitMs });
    } catch (err) {
      // She could not step down: the seat is released all the same, and the dance starts.
      deps.log.warn("dance_leave_perch_failed", { degrade: true, error: String(err) });
    } finally {
      if (timer !== null) clearTimeoutImpl(timer);
    }
  };
}
