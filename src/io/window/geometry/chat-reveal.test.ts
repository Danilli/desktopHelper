import { describe, expect, it, vi } from "vitest";
import type { ScreenMonitor } from "./screen-geometry";
import { chatRevealMove, keepChatOnScreen } from "./chat-reveal";

function monitor(x: number, y: number, width: number, height: number, bottomInset = 40): ScreenMonitor {
  return {
    bounds: { x, y, width, height },
    workArea: { x, y, width, height: height - bottomInset },
    scaleFactor: 1,
  };
}

const ONE = [monitor(0, 0, 1920, 1080)];

describe("chatRevealMove", () => {
  it("lifts a window standing low so its bottom is back in the work area", () => {
    // Окно 595×890 с T=300: низ 1190 > workArea bottom 1040 → поднять до y=150.
    const frame = { x: 700, y: 300, width: 595, height: 890 };
    expect(chatRevealMove(frame, ONE)).toEqual({ x: 700, y: 150 });
  });

  it("leaves a window already inside the work area where it is", () => {
    expect(chatRevealMove({ x: 700, y: 125, width: 595, height: 890 }, ONE)).toBeNull();
  });

  it("clamps horizontally too when the window hangs off the right edge", () => {
    const frame = { x: 1700, y: 100, width: 595, height: 890 };
    expect(chatRevealMove(frame, ONE)).toEqual({ x: 1325, y: 100 });
  });

  it("uses the work area of the monitor holding the window on a multi-monitor desk", () => {
    const monitors = [monitor(0, 0, 1920, 1080), monitor(1920, 0, 1280, 1024, 40)];
    const frame = { x: 2000, y: 200, width: 595, height: 890 };
    // На втором мониторе workArea.bottom = 984 → y = 984 - 890 = 94, x не меняется.
    expect(chatRevealMove(frame, monitors)).toEqual({ x: 2000, y: 94 });
  });

  it("returns null without monitors", () => {
    expect(chatRevealMove({ x: 700, y: 300, width: 595, height: 890 }, [])).toBeNull();
  });
});

describe("keepChatOnScreen", () => {
  it("moves the window only when it sticks out", async () => {
    const moveTo = vi.fn(async () => {});
    const frame = vi.fn(async () => ({ x: 700, y: 300, width: 595, height: 890 }));
    await keepChatOnScreen({ frame, moveTo }, ONE);
    expect(moveTo).toHaveBeenCalledWith(700, 150);
  });

  it("does not move a window that already fits", async () => {
    const moveTo = vi.fn(async () => {});
    const frame = vi.fn(async () => ({ x: 700, y: 125, width: 595, height: 890 }));
    await keepChatOnScreen({ frame, moveTo }, ONE);
    expect(moveTo).not.toHaveBeenCalled();
  });
});
