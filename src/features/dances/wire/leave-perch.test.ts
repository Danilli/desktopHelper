import { describe, expect, it, vi } from "vitest";
import { createLeavePerch } from "./leave-perch";

const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() };

function setup(over: Partial<Parameters<typeof createLeavePerch>[0]> = {}) {
  const order: string[] = [];
  const deps = {
    isSitting: () => false,
    isPeeking: () => false,
    releaseSeat: vi.fn(() => void order.push("release")),
    exitPeek: vi.fn(async () => void order.push("exitPeek")),
    stepDown: vi.fn(async () => void order.push("stepDown")),
    log: log as never,
    ...over,
  };
  return { leave: createLeavePerch(deps), deps, order };
}

describe("createLeavePerch", () => {
  it("does nothing when she is on no window", async () => {
    const { leave, deps } = setup();
    await leave();
    expect(deps.releaseSeat).not.toHaveBeenCalled();
    expect(deps.stepDown).not.toHaveBeenCalled();
    expect(deps.exitPeek).not.toHaveBeenCalled();
  });

  it("releases a seat, then steps down, before the dance may start", async () => {
    const { leave, order } = setup({ isSitting: () => true });
    await leave();
    expect(order).toEqual(["release", "stepDown"]);
  });

  it("leaves a peek through its own exit", async () => {
    const { leave, deps } = setup({ isPeeking: () => true });
    await leave();
    expect(deps.exitPeek).toHaveBeenCalledTimes(1);
    expect(deps.stepDown).not.toHaveBeenCalled();
  });

  it("still resolves, with the seat released, when she cannot step down", async () => {
    const { leave, deps } = setup({
      isSitting: () => true,
      stepDown: vi.fn(async () => {
        throw new Error("no room");
      }),
    });
    await expect(leave()).resolves.toBeUndefined();
    expect(deps.releaseSeat).toHaveBeenCalledTimes(1);
  });

  it("stops waiting for a step down that never finishes", async () => {
    vi.useFakeTimers();
    try {
      const { leave } = setup({
        isSitting: () => true,
        stepDown: () => new Promise(() => {}),
        maxWaitMs: 500,
      });
      const done = vi.fn();
      void leave().then(done);
      await vi.advanceTimersByTimeAsync(499);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2);
      expect(done).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
