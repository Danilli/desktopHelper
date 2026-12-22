import { describe, expect, it } from "vitest";
import { centerOnMonitor } from "./open-dances-window";

describe("centerOnMonitor (AC-55)", () => {
  it("centers the 440x620 window in the work area with DPI scaling", () => {
    // 125% DPI, 1920x1080 work area at origin.
    const pos = centerOnMonitor(
      { position: { x: 0, y: 0 }, size: { width: 2400, height: 1290 }, scaleFactor: 1.25 },
      440,
      620,
    );
    expect(pos).toEqual({ x: 740, y: 206 });
  });

  it("accounts for a secondary monitor origin", () => {
    const pos = centerOnMonitor(
      { position: { x: 1920, y: 0 }, size: { width: 1920, height: 1040 }, scaleFactor: 1 },
      440,
      620,
    );
    expect(pos).toEqual({ x: 2660, y: 210 });
  });
});
