/** cover-rescue — the push plan and the peek → wait → push → sit-back sequence, with injected clock and probes. */

import { describe, expect, it, vi } from "vitest";
import type { WindowSugarConfig } from "../../../../config/validators/avatar/types";
import type { ScreenMonitor } from "../../../../io/window/geometry/screen-geometry";
import {
  createCoverRescue,
  type ForegroundWindow,
  type PushPlan,
  planCoverPush,
} from "./cover-rescue";
import { win } from "./test-helpers";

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

const COVER = { x: 300, y: 400, width: 520, height: 320 };
const plan = (seatX: number, covering = COVER): PushPlan =>
  planCoverPush({
    seat: { x: seatX, y: 410 },
    covering,
    monitors: [MONITOR],
    cfg: CFG,
  });

describe("planCoverPush", () => {
  it.each([
    ["4 px from the left edge: the minimum", 304, { dx: 32, needed: 20 }],
    ["60 px from the left edge", 360, { dx: 76, needed: 76 }],
    ["right half pushes left by the same rule", 800, { dx: -36, needed: 36 }],
  ])("%s", (_name, seatX, expected) => {
    const p = plan(seatX);
    expect(p).toMatchObject(expected);
  });

  it("refuses a window that needs more than the maximum", () => {
    expect(plan(420)).toEqual({ skip: "too_far" });
  });

  it("from the exact middle goes toward the side with more room", () => {
    // A 40 px wide window at x=300, seat on its centre: 1196 free on the right, 300 on the left.
    const narrow = { x: 300, y: 400, width: 40, height: 320 };
    expect(plan(320, narrow)).toMatchObject({ direction: 1, dx: 36 });
    // The mirror image near the right edge of the monitor pushes left.
    const nearRight = { x: 1300, y: 400, width: 40, height: 320 };
    expect(plan(1320, nearRight)).toMatchObject({ direction: -1, dx: -36 });
  });

  it("refuses a push that would carry more than half the window off the monitor", () => {
    // Pushed right by 32 the window would keep 104 of its 520 px on the 1536 px monitor.
    const edge = { x: 1400, y: 400, width: 520, height: 320 };
    expect(plan(1410, edge)).toEqual({ skip: "off_screen" });
  });
});

/** A rescue over a scripted world; `idle` and `fg` can change between reads. */
function setup(
  over: Partial<WindowSugarConfig> = {},
  enabled = true,
  footprint: () => Promise<null | { seat: { x: number; y: number } }> = async () => null,
) {
  let t = 0;
  const world = {
    idle: 5000,
    fg: {
      ...win({ windowNumber: 9, ...COVER }),
      maximized: false,
      topmost: false,
      fullscreen: false,
    } as ForegroundWindow,
  };
  const moves: number[] = [];
  const invoke = vi.fn(async (cmd: string, args?: { dx?: number }) => {
    if (cmd === "os_idle_ms") return world.idle;
    if (cmd === "foreground_window") return world.fg;
    if (cmd === "move_window_horiz") {
      moves.push(args?.dx ?? 0);
      world.fg = { ...world.fg, x: world.fg.x + (args?.dx ?? 0) };
      return world.fg;
    }
    return world.fg;
  });
  const playMotion = vi.fn();
  const sleep = vi.fn(async (ms: number) => {
    t += ms;
  });
  const rescue = createCoverRescue({
    invoke: invoke as never,
    getConfig: () => ({ ...CFG, ...over }),
    isEnabled: () => enabled,
    getPeekConfig: () => ({
      side_out_frac: 0.28,
      side_in_frac: 0.23,
      inset_frac: 0.12,
      mirror_side: "right",
    }),
    footprint: footprint as never,
    listMonitors: async () => [MONITOR],
    playMotion,
    now: () => t,
    sleep,
  });
  const giveUp = vi.fn();
  const covering = () => [win({ windowNumber: 9, ...COVER })];
  const ctx = (seatX = 310) => ({
    hostWindowNumber: 7,
    seat: { x: seatX, y: 410 },
    covering: covering(),
    giveUp,
  });
  /** Lets the detached run finish: every sleep resolves at once, so a few turns settle it. */
  const settle = async () => {
    // The wait for a pause in typing polls every 100 ms for up to 8 s: about 80 rounds of awaits.
    for (let i = 0; i < 5000; i++) await Promise.resolve();
  };
  return { rescue, world, moves, invoke, playMotion, giveUp, ctx, settle, sleep };
}

describe("createCoverRescue", () => {
  it("peeks, then pushes the active window and sits back", async () => {
    const s = setup();
    expect(await s.rescue.handle(s.ctx())).toBe("hold");
    await s.settle();
    const ids = s.playMotion.mock.calls.map((c) => c[0].id);
    expect(ids).toEqual(["peek", "window_sit"]);
    // seat 10 px from the left edge → need 26 → clamped to the 32 minimum, pushed right.
    expect(moves(s)).toBe(32);
    expect(s.giveUp).not.toHaveBeenCalled();
  });

  it("mirrors the peek toward the side the window moves", async () => {
    const s = setup();
    await s.rescue.handle(s.ctx());
    await s.settle();
    // pushed right → peeks from the left; mirror_side is right, so mirrored = false.
    expect(s.playMotion.mock.calls[0]?.[0]).toMatchObject({ id: "peek", mirror: false });
  });

  it("only peeks while the user is typing, and gives up after the wait", async () => {
    const s = setup();
    s.world.idle = 100;
    await s.rescue.handle(s.ctx());
    await s.settle();
    expect(s.moves).toEqual([]);
    expect(s.playMotion.mock.calls.map((c) => c[0].id)).toEqual(["peek"]);
    expect(s.giveUp).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "not the foreground window",
      (s: ReturnType<typeof setup>) => (s.world.fg = { ...s.world.fg, windowNumber: 5 }),
    ],
    [
      "maximized",
      (s: ReturnType<typeof setup>) => (s.world.fg = { ...s.world.fg, maximized: true }),
    ],
    [
      "fullscreen",
      (s: ReturnType<typeof setup>) => (s.world.fg = { ...s.world.fg, fullscreen: true }),
    ],
    ["topmost", (s: ReturnType<typeof setup>) => (s.world.fg = { ...s.world.fg, topmost: true })],
  ])("falls as before when the covering window is %s", async (_name, arrange) => {
    const s = setup();
    arrange(s);
    expect(await s.rescue.handle(s.ctx())).toBe("fall");
    expect(s.invoke).not.toHaveBeenCalledWith("move_window_horiz", expect.anything());
    expect(s.playMotion).not.toHaveBeenCalled();
  });

  it("falls when the switch or the config is off, without any probe call", async () => {
    const off = setup({}, false);
    expect(await off.rescue.handle(off.ctx())).toBe("fall");
    const cfgOff = setup({ enabled: false });
    expect(await cfgOff.rescue.handle(cfgOff.ctx())).toBe("fall");
    expect(off.invoke).not.toHaveBeenCalled();
    expect(cfgOff.invoke).not.toHaveBeenCalled();
  });

  it("peeks only when pushing is off", async () => {
    const s = setup({ push_enabled: false });
    expect(await s.rescue.handle(s.ctx())).toBe("fall");
    expect(s.playMotion).not.toHaveBeenCalled();
  });

  describe("a cover further than one push reaches (series)", () => {
    it("pushes with no peek, step after step, until her seat is clear", async () => {
      const s = setup();
      expect(await s.rescue.handle(s.ctx(420))).toBe("hold");
      await s.settle();
      // Seat 120 px from the left edge: 96 pt, then the 40 pt that frees it.
      expect(s.moves.reduce((a, b) => a + b, 0)).toBe(136);
      expect(s.world.fg.x).toBeGreaterThan(420);
      expect(s.playMotion).not.toHaveBeenCalled();
      expect(s.giveUp).not.toHaveBeenCalled();
    });

    it("pushes toward the side whose edge is nearer her seat", async () => {
      const s = setup();
      await s.rescue.handle(s.ctx(700));
      await s.settle();
      // 120 px from the right edge: the window goes left.
      expect(s.moves.every((dx) => dx < 0)).toBe(true);
      expect(s.world.fg.x + s.world.fg.width).toBeLessThan(700);
    });

    it("stops and falls when the window does not move", async () => {
      const s = setup();
      s.invoke.mockImplementation(async (cmd: string) => {
        if (cmd === "os_idle_ms") return s.world.idle;
        return s.world.fg;
      });
      expect(await s.rescue.handle(s.ctx(420))).toBe("hold");
      await s.settle();
      expect(s.giveUp).toHaveBeenCalledTimes(1);
    });

    it("stops and falls when the push would carry the window off the monitor", async () => {
      const s = setup();
      s.world.fg = { ...s.world.fg, x: 1300 };
      const ctx = { ...s.ctx(1420), covering: [win({ windowNumber: 9, ...COVER, x: 1300 })] };
      await s.rescue.handle(ctx);
      await s.settle();
      expect(s.moves).toEqual([]);
      expect(s.giveUp).toHaveBeenCalledTimes(1);
    });

    it("waits for a pause in typing before the first push", async () => {
      const s = setup();
      s.world.idle = 100;
      await s.rescue.handle(s.ctx(420));
      await s.settle();
      expect(s.moves).toEqual([]);
      expect(s.giveUp).toHaveBeenCalledTimes(1);
    });

    it("counts the whole series as one push for the 5 s cooldown", async () => {
      const s = setup();
      await s.rescue.handle(s.ctx(420));
      await s.settle();
      s.world.fg = { ...s.world.fg, ...COVER };
      const pushed = s.moves.length;
      // A cover back inside the cooldown is held, not dropped, and nothing is pushed again.
      expect(await s.rescue.handle(s.ctx(420))).toBe("hold");
      await s.settle();
      expect(s.moves.length).toBe(pushed);
      expect(s.giveUp).not.toHaveBeenCalled();
    });
  });

  it("will not push the same window again within the 5 s cooldown", async () => {
    const s = setup();
    await s.rescue.handle(s.ctx());
    await s.settle();
    s.world.fg = { ...s.world.fg, ...COVER };
    const pushed = s.moves.length;
    expect(await s.rescue.handle(s.ctx())).toBe("hold");
    await s.settle();
    expect(s.moves.length).toBe(pushed);
    expect(s.giveUp).not.toHaveBeenCalled();
    // Past the 5 s the same window is pushed again.
    await s.sleep(5000);
    s.world.fg = { ...s.world.fg, ...COVER };
    expect(await s.rescue.handle(s.ctx())).toBe("hold");
    await s.settle();
    expect(s.moves.length).toBeGreaterThan(pushed);
  });

  it("pushes at most 3 times in 60 s, whichever window", async () => {
    const s = setup({ push_cooldown_ms: 1000 });
    for (const windowNumber of [11, 12, 13]) {
      s.world.fg = { ...s.world.fg, ...COVER, windowNumber };
      const ctx = { ...s.ctx(), covering: [win({ windowNumber, ...COVER })] };
      expect(await s.rescue.handle(ctx)).toBe("hold");
      await s.settle();
    }
    s.world.fg = { ...s.world.fg, ...COVER, windowNumber: 14 };
    const ctx = { ...s.ctx(), covering: [win({ windowNumber: 14, ...COVER })] };
    expect(await s.rescue.handle(ctx)).toBe("fall");
  });

  it("stops touching anything once cancelled", async () => {
    const s = setup();
    await s.rescue.handle(s.ctx());
    s.rescue.cancel();
    await s.settle();
    expect(s.moves).toEqual([]);
    expect(s.giveUp).not.toHaveBeenCalled();
  });

  it("hands a second cover during a rescue back as hold without starting another", async () => {
    const s = setup();
    await s.rescue.handle(s.ctx());
    expect(await s.rescue.handle(s.ctx())).toBe("hold");
    await s.settle();
    expect(s.moves.length).toBeGreaterThan(0);
    expect(s.playMotion.mock.calls.filter((c) => c[0].id === "peek")).toHaveLength(1);
  });
});

/** The total the window was moved by. */
function moves(s: ReturnType<typeof setup>): number {
  return s.moves.reduce((a, b) => a + b, 0);
}

describe("createCoverRescue — a near cover while the peek pose has moved her", () => {
  it("plans from the seat at the cover, not from the footprint read during the peek", async () => {
    // The peek clip puts her body 300 px away; a plan from that seat would be too far.
    const s = setup({}, true, async () => ({ seat: { x: 610, y: 410 } }));
    expect(await s.rescue.handle(s.ctx())).toBe("hold");
    await s.settle();
    expect(s.playMotion.mock.calls.map((c) => c[0].id)).toEqual(["peek", "window_sit"]);
    // Seat 10 px from the left edge: 26 needed, held to the 32 minimum, in one push.
    expect(s.moves.reduce((a, b) => a + b, 0)).toBe(32);
    expect(s.giveUp).not.toHaveBeenCalled();
  });

  it("holds the peek for peek_ms before she sits back down", async () => {
    const s = setup({}, true, async () => ({ seat: { x: 610, y: 410 } }));
    await s.rescue.handle(s.ctx());
    await s.settle();
    const sleeps = s.sleep.mock.calls.map((c) => c[0] as number);
    // 250 ms before the peek, then the push delay, the slide, and the rest of peek_ms.
    expect(sleeps[0]).toBe(250);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1400);
  });
});

describe("createCoverRescue — busy while her pose comes back", () => {
  it("is busy during a rescue and for a moment after it, then free", async () => {
    const s = setup();
    expect(s.rescue.busy()).toBe(false);
    await s.rescue.handle(s.ctx());
    expect(s.rescue.busy()).toBe(true);
    await s.settle();
    // The run is over, but the sit clip is still fading in.
    expect(s.rescue.busy()).toBe(true);
    await s.sleep(1600);
    expect(s.rescue.busy()).toBe(false);
  });

  it("is free again after a cancel", async () => {
    const s = setup();
    await s.rescue.handle(s.ctx());
    s.rescue.cancel();
    expect(s.rescue.busy()).toBe(false);
  });
});
