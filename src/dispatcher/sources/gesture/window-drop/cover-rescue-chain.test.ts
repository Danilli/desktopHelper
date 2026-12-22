/**
 * The whole path of a covered seat: perch-watch ticks → real cover-rescue → foreground_window,
 * os_idle_ms, move_window_horiz, window_bounds. Only the Tauri calls and the renderer are fakes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowSugarConfig } from "../../../../config/validators/avatar/types";
import type { ScreenMonitor } from "../../../../io/window/geometry/screen-geometry";
import { createCoverRescue } from "./cover-rescue";
import { createPerchWatch } from "./perch-watch";
import { makeBus, makePerchSource, tick, win } from "./test-helpers";

const CFG: WindowSugarConfig = {
  enabled: true,
  push_enabled: true,
  push_min_px: 32,
  push_max_px: 96,
  push_margin_px: 16,
  push_cooldown_ms: 5000,
  input_quiet_ms: 1200,
  peek_ms: 1400,
  push_delay_ms: 500,
  auto_sit_ms: 150,
};

const MONITOR: ScreenMonitor = {
  bounds: { x: 0, y: 0, width: 1536, height: 864 },
  workArea: { x: 0, y: 0, width: 1536, height: 816 },
  scaleFactor: 1.25,
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Seat at (300, 400); the cover starts 50 px left of it and is the foreground window. */
function chain(
  over: {
    foregroundWindowNumber?: number;
    userSwitch?: boolean;
    coverX?: number;
    /** Her live seat as the poll reads it; the default is the seat she sat down with. */
    liveSeat?: () => { x: number; y: number } | null;
  } = {},
) {
  const { bus } = makeBus();
  const { renderer, footprint: sitFootprint } = makePerchSource();
  const footprint: typeof sitFootprint = async () => {
    const base = await sitFootprint();
    const live = over.liveSeat?.();
    return base && live ? { ...base, seat: live } : base;
  };
  const host = win({ name: "Host", windowNumber: 42 });
  let cover = win({
    name: "Explorer",
    windowNumber: 43,
    x: over.coverX ?? 250,
    y: 300,
    width: 520,
    height: 400,
  });
  const moves: number[] = [];
  const playMotion = vi.fn();
  const onSitLost = vi.fn();
  const rescueInvoke = vi.fn(async (cmd: string, args?: { dx?: number }) => {
    if (cmd === "foreground_window") {
      return {
        ...cover,
        windowNumber: over.foregroundWindowNumber ?? cover.windowNumber,
        maximized: false,
        topmost: false,
        fullscreen: false,
      };
    }
    if (cmd === "os_idle_ms") return 5000;
    if (cmd === "move_window_horiz") {
      moves.push(args?.dx ?? 0);
      cover = { ...cover, x: cover.x + (args?.dx ?? 0) };
      return cover;
    }
    return cover;
  });
  const rescue = createCoverRescue({
    invoke: rescueInvoke as never,
    getConfig: () => CFG,
    isEnabled: () => over.userSwitch ?? true,
    getPeekConfig: () => ({
      side_out_frac: 0.28,
      side_in_frac: 0.23,
      inset_frac: 0.12,
      mirror_side: "right",
    }),
    footprint,
    listMonitors: async () => [MONITOR],
    playMotion,
  });
  const watch = createPerchWatch({
    bus,
    renderer,
    invoke: vi.fn(async () => [cover, host]),
    footprint,
    peekActive: () => false,
    onSitLost,
    follow: { start: vi.fn(), stop: vi.fn() },
    rescue,
    setInterval,
    clearInterval,
  });
  watch.adoptSit(42, { x: host.x, y: host.y }, 200, "adopt");
  return { moves, playMotion, onSitLost, rescueInvoke };
}

describe("covered seat, whole chain", () => {
  it("peeks, pushes the foreground Explorer window by the planned dx, and does not fall", async () => {
    const s = chain();
    for (let i = 0; i < 4; i++) await tick();
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.playMotion.mock.calls[0]?.[0]).toMatchObject({ id: "peek" });
    // Seat 50 px from the cover's left edge: 50 + 16 margin = 66, pushed right.
    expect(s.moves.reduce((a, b) => a + b, 0)).toBe(66);
    expect(s.onSitLost).not.toHaveBeenCalled();
  });

  it("falls, with no push, when the foreground window is not the one in front of her", async () => {
    const s = chain({ foregroundWindowNumber: 999 });
    for (let i = 0; i < 4; i++) await tick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.moves).toEqual([]);
    expect(s.onSitLost).toHaveBeenCalledTimes(1);
  });

  it("falls when the user's switch is off, and never asks the OS anything", async () => {
    const s = chain({ userSwitch: false });
    await tick();
    await tick();
    expect(s.rescueInvoke).not.toHaveBeenCalled();
    expect(s.onSitLost).toHaveBeenCalledTimes(1);
  });
});

describe("covered seat, whole chain: a cover far from its edge", () => {
  it("waits 2.8 s, then pushes with no peek until she is clear, and does not fall", async () => {
    // Seat x 300, cover spanning -120..400: the nearer edge is the right one, 100 px away, but
    // the push needed (100 + 16 margin) is past the 96 pt maximum, so it goes as a series.
    const s = chain({ coverX: -120 });
    for (let i = 0; i < 3; i++) await tick();
    expect(s.moves).toEqual([]);
    await tick();
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.playMotion).not.toHaveBeenCalled();
    expect(s.moves.length).toBeGreaterThan(0);
    expect(s.moves.every((dx) => dx < 0)).toBe(true);
    expect(s.onSitLost).not.toHaveBeenCalled();
  });
});

describe("covered seat, whole chain: the tail of a successful near push", () => {
  it("does not fall while the peek pose still reads as covered by the moved window", async () => {
    let pose: "sit" | "peek" = "sit";
    // The peek pose puts her seat 200 px right, inside the cover even after it has moved.
    const s = chain({ liveSeat: () => (pose === "peek" ? { x: 500, y: 400 } : null) });
    s.playMotion.mockImplementation((signal: { id: string }) => {
      if (signal.id === "peek") pose = "peek";
      if (signal.id === "window_sit") setTimeout(() => (pose = "sit"), 1000);
    });
    for (let i = 0; i < 4; i++) await tick();
    // Eight more polls: the push, the peek, the sit-back and the pose's return.
    for (let i = 0; i < 8; i++) await tick();
    expect(s.moves.reduce((a, b) => a + b, 0)).toBe(66);
    expect(s.onSitLost).not.toHaveBeenCalled();
  });
});
