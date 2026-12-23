/** window-drop-source — drop-stay (105 S15), auto-sit while dragging (105 S16), taskbar seat (105 S17). */

import { afterEach, describe, expect, it, vi } from "vitest";
import { avatarFixture } from "../../../../config/load-test-helpers";
import { seatLiftPx } from "../../../../config/validators/avatar/window-sit";
import type { WindowRect } from "../../../../contract";
import { SIT_HEAD_MARGIN_PX } from "../../../../io/window/geometry/perch";
import type { BusEnvelope } from "../../../core/event-bus";
import { makeBus, makeFootprint, makeWindow, win } from "./test-helpers";
import { createWindowDropSource, type WindowDropSourceDeps } from "./window-drop-source";

const CUES = avatarFixture().gesture_cues;

function makeListen() {
  const handlers: Array<(e: { payload: unknown }) => void> = [];
  const listen = vi.fn(async (_event: string, handler: (e: { payload: unknown }) => void) => {
    handlers.push(handler);
    return vi.fn();
  });
  function fire(payload: unknown): void {
    for (const h of handlers) h({ payload });
  }
  return { listen, fire };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Advance the auto-sit poll by one cadence and let its async tick finish. */
async function poll(steps = 1): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await vi.advanceTimersByTimeAsync(50);
    await settle();
  }
}

function harness(
  over: Partial<WindowDropSourceDeps> & {
    windows?: WindowRect[];
    seatPx?: { x: number; y: number };
    frameAt?: { x: number; y: number };
  } = {},
) {
  const { bus, pushed } = makeBus();
  const windows = over.windows ?? [win()];
  const invoke = vi.fn(async () => windows);
  const frame = over.frameAt ?? { x: 260, y: 370 };
  const seatPx = over.seatPx ?? { x: 40, y: 30 };
  const footprint =
    over.footprint ??
    (async () => {
      const f = await makeWindow(frame).frame();
      return makeFootprint({ x: f.x, y: f.y }, { seatPx });
    });
  const renderer = { isPerched: vi.fn(() => false), setPerchTarget: vi.fn() };
  const playMotion = vi.fn();
  const onDragMiss = vi.fn(async () => {});
  const { listen, fire } = makeListen();
  const source = createWindowDropSource({
    bus,
    renderer,
    footprint,
    invoke,
    getWindow: () => makeWindow(frame),
    listen,
    getPeekConfig: () => avatarFixture().peek,
    getGestureCues: () => CUES,
    sitDown: async () => "done",
    windowBounds: async () => null,
    listMonitors: async () => [],
    setGuardPaused: () => {},
    playMotion,
    onDragMiss,
    ...over,
  });
  return { source, pushed, invoke, renderer, playMotion, onDragMiss, fire, bus };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("drop-stay (105 S15)", () => {
  it("with drop-stay ON an air release does not start a fall", async () => {
    const h = harness({ isDropStayEnabled: () => true, windows: [win({ x: 5000, y: 5000 })] });
    await h.source.start();
    h.fire("main");
    await settle();

    expect(h.onDragMiss).not.toHaveBeenCalled();
    expect(h.pushed.some((e: BusEnvelope) => e.event_name === "user.window_sit_drop")).toBe(false);
  });

  it("with drop-stay OFF an air release still falls (Falling on)", async () => {
    const h = harness({
      isDropStayEnabled: () => false,
      isFallEnabled: () => true,
      windows: [win({ x: 5000, y: 5000 })],
    });
    await h.source.start();
    h.fire("main");
    await settle();

    expect(h.onDragMiss).toHaveBeenCalledTimes(1);
  });

  it("with drop-stay ON a release over a top edge still sits", async () => {
    const h = harness({ isDropStayEnabled: () => true });
    await h.source.start();
    h.fire("main");
    await settle();

    const sit = h.pushed.find((e: BusEnvelope) => e.event_name === "user.window_sit_drop");
    expect(sit).toBeDefined();
    expect(sit!.payload?.edge_local_ypx).toBeCloseTo(30, 6);
    expect(h.onDragMiss).not.toHaveBeenCalled();
  });
});

describe("auto-sit while dragging (105 S16)", () => {
  it("arms after the hold time over a top catch zone and commits on release without a fall", async () => {
    vi.useFakeTimers();
    const h = harness({ getAutoSitMs: () => 150, isDropStayEnabled: () => false });
    await h.source.start();
    h.source.notePickup();

    // Under the hold threshold: nothing armed yet.
    await poll(2);
    expect(h.playMotion).not.toHaveBeenCalled();
    expect(h.renderer.setPerchTarget).not.toHaveBeenCalled();

    await poll(2);
    expect(h.playMotion).toHaveBeenCalledWith({ id: "window_sit", fade_ms: 500 });
    expect(h.renderer.setPerchTarget).toHaveBeenCalledWith({ edgeLocalYpx: 30 });

    h.fire("main");
    await settle();
    expect(h.pushed.some((e: BusEnvelope) => e.event_name === "user.window_sit_drop")).toBe(true);
    expect(h.pushed.some((e: BusEnvelope) => e.event_name === "proactive.window_sit")).toBe(true);
    expect(h.source.armedSit()?.windowNumber).toBe(7);
    // The release commits the seat; it never falls and never re-runs settle.
    expect(h.onDragMiss).not.toHaveBeenCalled();
  });

  it("does not stick on a zone pass shorter than 50 ms", async () => {
    vi.useFakeTimers();
    let seatPx = { x: 40, y: 30 };
    const h = harness({
      getAutoSitMs: () => 150,
      footprint: async () => makeFootprint({ x: 260, y: 370 }, { seatPx }),
    });
    await h.source.start();
    h.source.notePickup();

    await poll(1); // in zone, 50 ms
    seatPx = { x: -200, y: 30 }; // leaves the zone
    await settle();
    await poll(4);

    expect(h.playMotion).not.toHaveBeenCalledWith({ id: "window_sit", fade_ms: 500 });
    expect(h.renderer.setPerchTarget).not.toHaveBeenCalled();
  });

  it("cancels back to the drag clip after moving more than 8 px out for 150 ms", async () => {
    vi.useFakeTimers();
    let seatPx = { x: 40, y: 30 };
    const h = harness({
      getAutoSitMs: () => 150,
      footprint: async () => makeFootprint({ x: 260, y: 370 }, { seatPx }),
    });
    await h.source.start();
    h.source.notePickup();
    await poll(4);
    expect(h.playMotion).toHaveBeenCalledWith({ id: "window_sit", fade_ms: 500 });

    // 3 px past the zone edge: within the 8 px hysteresis — stays armed.
    seatPx = { x: 37, y: 30 };
    await poll(4);
    expect(h.playMotion).not.toHaveBeenCalledWith({ id: "drag", fade_ms: 500 });

    // 15 px out for ≥150 ms: cancels back to the drag clip and clears the pin.
    seatPx = { x: 25, y: 30 };
    await poll(4);
    expect(h.playMotion).toHaveBeenCalledWith({ id: "drag", fade_ms: 500 });
    expect(h.renderer.setPerchTarget).toHaveBeenLastCalledWith(null);
  });

  it("keeps the armed pin following the host window while the drag continues", async () => {
    vi.useFakeTimers();
    let frameY = 370;
    const h = harness({
      getAutoSitMs: () => 150,
      getWindow: () => makeWindow({ x: 260, y: frameY }),
      footprint: async () => makeFootprint({ x: 260, y: frameY }),
    });
    await h.source.start();
    h.source.notePickup();
    await poll(4);
    expect(h.renderer.setPerchTarget).toHaveBeenLastCalledWith({ edgeLocalYpx: 30 });

    frameY = 360; // the dragged window moved up 10 px; the seat follows it
    await poll(1);
    expect(h.renderer.setPerchTarget).toHaveBeenLastCalledWith({ edgeLocalYpx: 40 });
  });

  it("calls its timers detached, as WebView2's brand check requires", () => {
    // A native timer throws "Illegal invocation" when called as a method of any receiver
    // other than the window: the drag start's notePickup must not break on the poll.
    const armed: number[] = [];
    let nextId = 1;
    const brandedSetInterval = function (this: unknown, _cb: () => void, ms?: number) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      armed.push(ms ?? 0);
      return nextId++ as unknown as ReturnType<typeof setInterval>;
    } as typeof setInterval;
    const cleared: number[] = [];
    const brandedClearInterval = function (this: unknown, _id?: unknown) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      cleared.push(1);
    } as typeof clearInterval;
    const h = harness({
      getAutoSitMs: () => 150,
      setInterval: brandedSetInterval,
      clearInterval: brandedClearInterval,
    });

    expect(() => h.source.notePickup()).not.toThrow();
    expect(armed).toEqual([50]);
    expect(() => h.source.noteDragEnd()).not.toThrow();
    expect(cleared).toHaveLength(1);
  });
});

describe("auto-sit headroom fit on release (BUG-FB-04)", () => {
  /** A pet window whose frame follows its moves, so the fit sees where it landed. */
  function movableWindow(start: { x: number; y: number }) {
    let frame = { ...start, width: 400, height: 600 };
    const moveTo = vi.fn(async (x: number, y: number) => {
      frame = { ...frame, x, y };
    });
    return { getWindow: () => ({ frame: async () => frame, moveTo }), moveTo };
  }

  // Live seat→head-top probe values from the Windows stand (tester 55c, 23.12):
  // ≈155 stage CSS px at avatar scale 75 % and ≈241 at 100 %.
  it.each([
    { scalePct: 100, headroomPx: 241 },
    { scalePct: 75, headroomPx: 155 },
  ])("an auto-sit commit lifts the window so the seated head fits (avatar scale $scalePct %)", async ({
    scalePct,
    headroomPx,
  }) => {
    vi.useFakeTimers();
    const HOST_TOP = 400;
    // The dragged window's top sits only 20 px above the host's top edge while the
    // seat is glued to that edge (the bug's live stand geometry).
    const pet = movableWindow({ x: 260, y: HOST_TOP - 20 });
    const lift = seatLiftPx({ seat_lift_px: 8 }, scalePct);
    const h = harness({
      getAutoSitMs: () => 150,
      getSeatLiftPx: () => lift,
      getWindow: pet.getWindow,
      footprint: async () =>
        makeFootprint({ x: 260, y: HOST_TOP - 20 }, { headroomPx, charHpx: 200 }),
    });
    await h.source.start();
    h.source.notePickup();
    await poll(4);
    // Armed with the live window top: the preview pin sits 20 px off the edge.
    expect(h.renderer.setPerchTarget).toHaveBeenLastCalledWith({ edgeLocalYpx: 20 });

    h.fire("main");
    await settle();

    const sit = h.pushed.find((e: BusEnvelope) => e.event_name === "user.window_sit_drop")!;
    const edgeLocalYpx = Number(sit.payload?.edge_local_ypx);
    const need = headroomPx + lift + SIT_HEAD_MARGIN_PX;
    // The pin subtracts `lift`: what remains clears the head and the margin.
    expect(edgeLocalYpx - lift).toBeGreaterThanOrEqual(headroomPx + SIT_HEAD_MARGIN_PX);
    expect(edgeLocalYpx).toBeCloseTo(need, 9);
    expect(pet.moveTo).toHaveBeenCalledTimes(1);
    expect(pet.moveTo).toHaveBeenCalledWith(260, HOST_TOP - need);
    expect(h.source.armedSit()?.windowNumber).toBe(7);
  });
});

describe("taskbar as a seat (105 S17)", () => {
  const taskbar = win({
    x: 0,
    y: 760,
    width: 1536,
    height: 40,
    name: "Taskbar",
    ownerName: "Windows",
    pid: 1234,
    windowNumber: 99,
  });

  it("a seat on the taskbar top edge sits and arms the taskbar as host", async () => {
    // seat (40, 760) over frame (0, 730) — the taskbar top edge.
    const h = harness({
      windows: [win({ x: 5000, y: 5000 }), taskbar],
      frameAt: { x: 0, y: 730 },
      seatPx: { x: 40, y: 30 },
    });
    await h.source.start();
    h.fire("main");
    await settle();

    const sit = h.pushed.find((e: BusEnvelope) => e.event_name === "user.window_sit_drop");
    expect(sit).toBeDefined();
    expect(h.source.armedSit()?.windowNumber).toBe(99);
  });

  it("a taskbar appended last in z-order never blocks a window seat in front of it", async () => {
    // A normal window's seat in front of the shell taskbar still sits on the window.
    const h = harness({ windows: [win(), taskbar] });
    await h.source.start();
    h.fire("main");
    await settle();
    expect(h.source.armedSit()?.windowNumber).toBe(7);
  });

  it("auto-sit arms on a taskbar top edge too", async () => {
    vi.useFakeTimers();
    const h = harness({
      windows: [taskbar],
      frameAt: { x: 0, y: 730 },
      seatPx: { x: 40, y: 30 },
      getAutoSitMs: () => 150,
    });
    await h.source.start();
    h.source.notePickup();
    await poll(4);
    expect(h.playMotion).toHaveBeenCalledWith({ id: "window_sit", fade_ms: 500 });
    expect(h.renderer.setPerchTarget).toHaveBeenCalledWith({ edgeLocalYpx: 30 });
  });
});
