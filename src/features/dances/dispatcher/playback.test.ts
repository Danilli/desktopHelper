import { describe, expect, it } from "vitest";
import { stepClipClock, visibleAddableIds } from "./playback";

describe("stepClipClock (AC-72, AC-74)", () => {
  it("advances with speed and ends exactly once at the clip duration", () => {
    const half = stepClipClock(0, 1000, 1, 2.17);
    expect(half.position).toBeCloseTo(1, 5);
    expect(half.ended).toBe(false);
    const end = stepClipClock(half.position, 1300, 1, 2.17);
    expect(end.position).toBe(2.17);
    expect(end.ended).toBe(true);
  });

  it("respects a paused clock (no step is advanced while paused)", () => {
    const pos = 0.5;
    expect(stepClipClock(pos, 0, 1, 2.17).position).toBeCloseTo(0.5, 5);
    expect(stepClipClock(pos, 1000, 1.5, 2.17).position).toBeCloseTo(2.0, 5);
  });

  it("never ends when the clip duration is unknown", () => {
    expect(stepClipClock(0, 60_000, 1, null).ended).toBe(false);
  });
});

describe("visibleAddableIds (AC-92)", () => {
  const visible = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("counts only rows not already in the queue", () => {
    expect(visibleAddableIds(visible, [{ id: "a" }, { id: "c" }])).toEqual(["b"]);
  });

  it("is empty when everything visible is already queued", () => {
    expect(visibleAddableIds(visible, visible)).toEqual([]);
  });

  it("keeps the visible list order", () => {
    expect(visibleAddableIds(visible, [])).toEqual(["a", "b", "c"]);
  });
});
