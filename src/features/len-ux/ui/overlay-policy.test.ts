import { describe, expect, it } from "vitest";
import { createPlankHitGate, overlayNeedsOrderFront } from "./overlay-policy";

describe("overlayNeedsOrderFront", () => {
  it("orders on appear, mode change and rect change, but not on an unchanged heartbeat", () => {
    expect(overlayNeedsOrderFront("none", "card", "", "0,0,1,1")).toBe(true);
    expect(overlayNeedsOrderFront("none", "plank", "", "0,0,1,1")).toBe(true);
    expect(overlayNeedsOrderFront("card", "card", "0,0,1,1", "0,0,1,1")).toBe(false);
    expect(overlayNeedsOrderFront("card", "plank", "0,0,1,1", "0,0,1,1")).toBe(true);
    expect(overlayNeedsOrderFront("plank", "plank", "0,0,1,1", "0,0,1,1")).toBe(false);
    expect(overlayNeedsOrderFront("plank", "plank", "0,0,1,1", "10,0,1,1")).toBe(true);
    expect(overlayNeedsOrderFront("card", "none", "0,0,1,1", "0,0,1,1")).toBe(false);
    expect(overlayNeedsOrderFront("none", "none", "", "")).toBe(false);
  });
});

describe("createPlankHitGate", () => {
  it("skips a tick with the same cursor, then reports the over change once", () => {
    const gate = createPlankHitGate();
    expect(gate.cursorMoved({ x: 10, y: 20 })).toBe(true);
    expect(gate.overChanged(false)).toBe(true);
    expect(gate.overChanged(false)).toBe(false);

    // Stationary cursor: tick skipped entirely.
    expect(gate.cursorMoved({ x: 10, y: 20 })).toBe(false);

    // Moved onto the plank: cursor moved and over flipped.
    expect(gate.cursorMoved({ x: 11, y: 20 })).toBe(true);
    expect(gate.overChanged(true)).toBe(true);
    expect(gate.cursorMoved({ x: 11, y: 20 })).toBe(false);

    // Re-entering the plank after reset always reports over.
    gate.reset();
    expect(gate.cursorMoved({ x: 11, y: 20 })).toBe(true);
    expect(gate.overChanged(true)).toBe(true);
  });

  it("recomputes the verdict when the cursor returns to a previously seen spot", () => {
    const gate = createPlankHitGate();
    gate.cursorMoved({ x: 1, y: 1 });
    gate.overChanged(false);
    gate.cursorMoved({ x: 2, y: 2 });
    gate.overChanged(true);
    expect(gate.cursorMoved({ x: 1, y: 1 })).toBe(true);
    expect(gate.overChanged(false)).toBe(true);
  });

  it("keeps the same over verdict but lets a moved cursor re-check it", () => {
    const gate = createPlankHitGate();
    gate.cursorMoved({ x: 1, y: 1 });
    gate.overChanged(true);
    expect(gate.cursorMoved({ x: 2, y: 2 })).toBe(true);
    expect(gate.overChanged(true)).toBe(false);
    expect(gate.cursorMoved({ x: 2, y: 2 })).toBe(false);
  });
});
