import { describe, expect, it } from "vitest";
import { centerInWorkArea } from "./open-dances-window";

describe("centerInWorkArea (AC-55)", () => {
  it("centers the 440x620 window in the monitor work area in screen points", () => {
    // 1920x1032 screen-point work area at origin (a 125% DPI 2400x1290 monitor).
    const pos = centerInWorkArea({ x: 0, y: 0, width: 1920, height: 1032 }, 440, 620);
    expect(pos).toEqual({ x: 740, y: 206 });
  });

  it("accounts for a secondary monitor origin", () => {
    const pos = centerInWorkArea({ x: 1920, y: 0, width: 1920, height: 1040 }, 440, 620);
    expect(pos).toEqual({ x: 2660, y: 210 });
  });
});
