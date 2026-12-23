import { describe, expect, it, vi } from "vitest";
import type { WindowRect } from "../../../contract";
import { fitSitWindow, SIT_HEAD_MARGIN_PX, sitWindowTopY, uncoveredSpan } from "./perch";

/** A window whose top edge a perched walk runs along. */
const SPAN_HOST: WindowRect = {
  x: 1000,
  y: 900,
  width: 500,
  height: 600,
  name: "Other",
  ownerName: "Visual Studio Code",
  pid: 999,
  windowNumber: 42,
  threadsWindow: false,
};

/** A window reaching across the host's top edge (y 900) at the given x span. */
function spanCover(x: number, width: number, windowNumber: number): WindowRect {
  return { ...SPAN_HOST, x, y: 800, width, height: 400, name: "Cover", windowNumber };
}

describe("uncoveredSpan", () => {
  it("keeps the whole host edge when nothing in front reaches it", () => {
    const below = { ...spanCover(1300, 300, 7), y: 1000 };
    expect(uncoveredSpan([below, SPAN_HOST], 1, 1200)).toEqual({ left: 1000, right: 1500 });
    expect(uncoveredSpan([spanCover(2000, 300, 8), SPAN_HOST], 1, 1200)).toEqual({
      left: 1000,
      right: 1500,
    });
  });

  it("clips to the nearest covering window on each side of the given x", () => {
    expect(
      uncoveredSpan([spanCover(900, 200, 7), spanCover(1310, 200, 8), SPAN_HOST], 2, 1200),
    ).toEqual({
      left: 1100,
      right: 1310,
    });
  });

  it("ignores windows behind the host", () => {
    expect(uncoveredSpan([SPAN_HOST, spanCover(1300, 300, 7)], 0, 1200)).toEqual({
      left: 1000,
      right: 1500,
    });
  });

  it("leaves no span at all when the x itself is covered", () => {
    const span = uncoveredSpan([spanCover(1150, 200, 7), SPAN_HOST], 1, 1200);
    expect(span.left).toBeGreaterThan(span.right);
  });
});

describe("sitWindowTopY", () => {
  it("lifts a window that sits only 20 px above the host edge by the shortfall (BUG-FB-04)", () => {
    // The bug: the dropped window's top is 20 px above the edge; the seated figure needs
    // headroom + seat lift + margin above the edge, so the canvas cuts her at the waist.
    // 140 is illustrative, not a measured value (the live probe reads ≈155 CSS at 75 % scale
    // and ≈241 at 100 %); the formula under test takes whatever headroom it is given.
    const headroomPx = 140;
    const liftPx = 10;
    const hostEdgeY = 600;
    const windowTopY = hostEdgeY - 20;
    const top = sitWindowTopY({ hostEdgeY, windowTopY, headroomPx, liftPx });

    const need = headroomPx + liftPx + SIT_HEAD_MARGIN_PX; // 154
    expect(top).toBe(hostEdgeY - need);
    // Deficit = need − 20 px already above the edge; the window moves up exactly that much.
    expect(windowTopY - top).toBeCloseTo(need - 20, 9);
    // Invariant: the window top is at or above the seated head's top (global y).
    const headTopGlobalY = hostEdgeY - liftPx - headroomPx;
    expect(top).toBeLessThanOrEqual(headTopGlobalY);
    expect(SIT_HEAD_MARGIN_PX).toBeGreaterThan(0);
  });

  it("never moves a window down when it already clears the seated head", () => {
    expect(sitWindowTopY({ hostEdgeY: 600, windowTopY: 400, headroomPx: 140, liftPx: 10 })).toBe(
      400,
    );
    expect(sitWindowTopY({ hostEdgeY: 600, windowTopY: 446, headroomPx: 140, liftPx: 10 })).toBe(
      446,
    );
  });

  it("treats negative headroom and lift as zero and still keeps the margin", () => {
    expect(sitWindowTopY({ hostEdgeY: 600, windowTopY: 599, headroomPx: -50, liftPx: -5 })).toBe(
      600 - SIT_HEAD_MARGIN_PX,
    );
    expect(
      sitWindowTopY({
        hostEdgeY: 600,
        windowTopY: 599,
        headroomPx: 0,
        liftPx: 0,
        marginPx: 0,
      }),
    ).toBe(599); // never down, even with nothing to clear
  });
});

describe("fitSitWindow", () => {
  it("moves the window up by the shortfall and returns the settled frame", async () => {
    let frame = { x: 260, y: 580, width: 400, height: 600 };
    const moveTo = vi.fn(async (x: number, y: number) => {
      frame = { ...frame, x, y };
    });
    const win = { frame: async () => frame, moveTo };

    const settled = await fitSitWindow(win, { hostEdgeY: 600, headroomPx: 140, liftPx: 10 });

    expect(moveTo).toHaveBeenCalledWith(260, 600 - (140 + 10 + SIT_HEAD_MARGIN_PX));
    expect(settled).toEqual({ x: 260, y: 600 - (140 + 10 + SIT_HEAD_MARGIN_PX) });
    // The edge measured against the settled frame clears headroom + lift + margin.
    expect(600 - settled.y - 10).toBeGreaterThanOrEqual(140 + SIT_HEAD_MARGIN_PX);
  });

  it("leaves an already high window alone and tolerates a window that cannot move", async () => {
    const moveTo = vi.fn(async () => {});
    const high = { frame: async () => ({ x: 260, y: 300, width: 400, height: 600 }), moveTo };
    await expect(
      fitSitWindow(high, { hostEdgeY: 600, headroomPx: 140, liftPx: 10 }),
    ).resolves.toEqual({ x: 260, y: 300 });
    expect(moveTo).not.toHaveBeenCalled();

    const fixed = { frame: async () => ({ x: 260, y: 580, width: 400, height: 600 }) };
    await expect(
      fitSitWindow(fixed, { hostEdgeY: 600, headroomPx: 140, liftPx: 10 }),
    ).resolves.toEqual({ x: 260, y: 580 });
  });
});
