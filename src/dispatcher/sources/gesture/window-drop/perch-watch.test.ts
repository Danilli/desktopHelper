/**
 * perch-watch.test.ts — the armed perch state and its occlusion-aware detach poll,
 * driven directly through its interface. Drop-driven poll cases live in
 * window-drop-source.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BusEnvelope, EventBus } from "../../../core/event-bus";
import type { CoverRescue } from "./cover-rescue";
import { createPerchWatch } from "./perch-watch";
import { makeBus, makePerchSource, tick, win } from "./test-helpers";

let bus: EventBus;
let pushed: BusEnvelope[];

beforeEach(() => {
  ({ bus, pushed } = makeBus());
});

describe("perch-watch — adopted sit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function adopted(origin: "commit" | "adopt" = "adopt") {
    const { renderer, footprint } = makePerchSource();
    const armed = win({ name: "Armed", windowNumber: 42 });
    const invoke = vi.fn(async () => [armed]);
    const follow = { start: vi.fn(), stop: vi.fn() };
    const source = createPerchWatch({
      bus,
      renderer,
      invoke,
      footprint,
      peekActive: () => false,
      follow,
      setInterval,
      clearInterval,
    });
    source.adoptSit(42, { x: armed.x, y: armed.y }, 200, origin);
    return { source, invoke, armed, renderer, follow };
  }

  it.each(["adopt", "commit"] as const)("arms the seat under its %s origin", (origin) => {
    expect(adopted(origin).source.armedSit()).toEqual({ windowNumber: 42, origin, charHpx: 200 });
  });

  it("arms the poll and pushes nothing", async () => {
    const { invoke } = adopted();
    expect(pushed).toEqual([]);

    await tick();
    expect(pushed).toEqual([]);

    // The adopted window vanishing detaches through the sit exit a drop would push.
    invoke.mockImplementation(async () => []);
    await tick();
    expect(pushed.map((e) => e.event_name)).toEqual(["user.window_sit_exit"]);
  });

  it("releases an adopted sit through the sit exit", () => {
    const { source } = adopted();
    source.release();
    expect(pushed.map((e) => e.event_name)).toEqual(["user.window_sit_exit"]);
  });

  it("names the armed sit window, and nothing once it is released", () => {
    const { source } = adopted();
    expect(source.armedSit()).toEqual({ windowNumber: 42, origin: "adopt", charHpx: 200 });
    source.release();
    expect(source.armedSit()).toBeNull();
  });

  it("stops polling while suspended and re-arms host-loss polling on resume", async () => {
    const { source, renderer, invoke } = adopted();

    expect(source.suspendSit()).toEqual({
      windowNumber: 42,
      origin: "adopt",
      rect: { x: 300, y: 400 },
      charHpx: 200,
    });
    expect(renderer.setPerchTarget).toHaveBeenCalledWith(null);
    expect(source.armedSit()).toEqual({ windowNumber: 42, origin: "adopt", charHpx: 200 });
    expect(pushed).toEqual([]);

    invoke.mockClear();
    await tick();
    await tick();
    expect(invoke).not.toHaveBeenCalled();

    source.resumeSit(420);

    expect(renderer.setPerchTarget).toHaveBeenLastCalledWith({ edgeLocalYpx: 420 });
    expect(source.armedSit()).toEqual({ windowNumber: 42, origin: "adopt", charHpx: 200 });
    expect(pushed).toEqual([]);

    invoke.mockImplementation(async () => []);
    await tick();
    await tick();
    expect(pushed.map((event) => event.event_name)).toEqual(["user.window_sit_exit"]);
  });

  it("leaves a live sit and its poll alone when nothing is suspended", async () => {
    const { source, renderer, invoke } = adopted();
    renderer.setPerchTarget.mockClear();
    invoke.mockClear();

    source.abandonSit();

    expect(source.armedSit()).toEqual({ windowNumber: 42, origin: "adopt", charHpx: 200 });
    expect(renderer.setPerchTarget).not.toHaveBeenCalled();
    await tick();
    expect(invoke).toHaveBeenCalled();
    expect(pushed).toEqual([]);
  });

  it("holds while armed or suspended, and not once idle or abandoned", () => {
    const { source } = adopted();
    expect(source.isHeld()).toBe(true);
    source.suspendSit();
    expect(source.isHeld()).toBe(true);
    source.abandonSit();
    expect(source.isHeld()).toBe(false);
  });

  it("pushes nothing on a release with nothing held", () => {
    const { source } = adopted();
    source.release();
    pushed.length = 0;

    source.release();

    expect(pushed).toEqual([]);
  });

  it("quietly abandons a suspended sit and prevents a later resume", async () => {
    const { source, renderer, invoke } = adopted();
    source.suspendSit();
    renderer.setPerchTarget.mockClear();

    source.abandonSit();
    source.resumeSit(420);
    await tick();

    expect(source.armedSit()).toBeNull();
    expect(renderer.setPerchTarget).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(pushed).toEqual([]);
  });

  it("starts the follow on a sit's window number and not on a peek", () => {
    const { source, follow } = adopted();
    expect(follow.start).toHaveBeenCalledTimes(1);
    expect(follow.start).toHaveBeenCalledWith(42, expect.any(Function));

    follow.start.mockClear();
    source.arm("peek", 43, { x: 300, y: 400 }, 200, null);
    expect(follow.start).not.toHaveBeenCalled();
  });

  it.each([
    ["disarm", (s: ReturnType<typeof adopted>["source"]) => s.disarm()],
    ["suspendSit", (s: ReturnType<typeof adopted>["source"]) => s.suspendSit()],
    [
      "a re-arm",
      (s: ReturnType<typeof adopted>["source"]) => s.arm("peek", 43, { x: 300, y: 400 }, 200, null),
    ],
  ])("stops the follow on %s", (_name, act) => {
    const { source, follow } = adopted();
    follow.stop.mockClear();

    act(source);

    expect(follow.stop).toHaveBeenCalledTimes(1);
  });
});

describe("perch-watch — covered seat and the rescue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A sit on window 42 whose seat (300,400)+(40,30) is under a window in front of it. */
  function covered(verdict: "hold" | "fall" | null, enabled = true) {
    const { renderer, footprint } = makePerchSource();
    const host = win({ name: "Host", windowNumber: 42 });
    const cover = win({ name: "Cover", windowNumber: 43, x: 0, y: 0, width: 2000, height: 2000 });
    const invoke = vi.fn(async () => [cover, host]);
    const rescue = verdict
      ? {
          enabled: () => enabled,
          busy: () => false,
          // A switched-off rescue answers fall, as the real one does.
          handle: vi.fn<CoverRescue["handle"]>(async () => (enabled ? verdict : "fall")),
          cancel: vi.fn(),
        }
      : undefined;
    const onSitLost = vi.fn();
    const watch = createPerchWatch({
      bus,
      renderer,
      invoke,
      footprint,
      peekActive: () => false,
      onSitLost,
      follow: { start: vi.fn(), stop: vi.fn() },
      rescue,
      setInterval,
      clearInterval,
    });
    watch.adoptSit(42, { x: host.x, y: host.y }, 200, "adopt");
    return { rescue, onSitLost };
  }

  it("without a rescue, a cover loses the seat after two ticks as before", async () => {
    const { onSitLost } = covered(null);
    await tick();
    expect(onSitLost).not.toHaveBeenCalled();
    await tick();
    expect(onSitLost).toHaveBeenCalledTimes(1);
  });

  it("asks the rescue after four covered ticks (2.1 s) and keeps the seat on hold", async () => {
    const { rescue, onSitLost } = covered("hold");
    for (let i = 0; i < 3; i++) await tick();
    expect(rescue?.handle).not.toHaveBeenCalled();
    await tick();
    expect(rescue?.handle).toHaveBeenCalledTimes(1);
    expect(rescue?.handle.mock.calls[0]?.[0]).toMatchObject({
      hostWindowNumber: 42,
      covering: [expect.objectContaining({ windowNumber: 43 })],
    });
    expect(onSitLost).not.toHaveBeenCalled();
  });

  it("loses the seat when the rescue declines", async () => {
    const { onSitLost } = covered("fall");
    for (let i = 0; i < 4; i++) await tick();
    expect(onSitLost).toHaveBeenCalledTimes(1);
  });

  it("keeps the two-tick debounce while the rescue is switched off", async () => {
    const { rescue, onSitLost } = covered("hold", false);
    await tick();
    await tick();
    expect(onSitLost).toHaveBeenCalledTimes(1);
    // It is still asked, at the old two ticks; a switched-off rescue answers fall and logs why.
    expect(rescue?.handle).toHaveBeenCalledTimes(1);
  });
});
