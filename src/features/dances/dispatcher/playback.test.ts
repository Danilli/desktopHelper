import { describe, expect, it } from "vitest";
import {
  decideTrackEnd,
  reshuffleRound,
  shuffledOrder,
  stepClipClock,
  visibleAddableIds,
} from "./playback";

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

describe("decideTrackEnd (AC-133, §3.1)", () => {
  const order = ["a", "b", "c"];
  const base = {
    order,
    currentId: "a",
    repeat: "off" as const,
    shuffle: false,
    seed: 1,
    itemPlay: 1,
    plays: 1,
  };

  it("repeat=off walks the list and stops after the last item (library)", () => {
    expect(decideTrackEnd(base)).toMatchObject({ nextId: "b", reason: "next", nextItemPlay: 1 });
    expect(decideTrackEnd({ ...base, currentId: "b" })).toMatchObject({
      nextId: "c",
      reason: "next",
    });
    expect(decideTrackEnd({ ...base, currentId: "c" })).toMatchObject({
      nextId: null,
      reason: "stop",
    });
    // One visible entry: a single pass then stop — no jump into the library.
    expect(decideTrackEnd({ ...base, order: ["only"], currentId: "only" })).toMatchObject({
      nextId: null,
      reason: "stop",
    });
  });

  it("repeat=all wraps to the first item; repeat=one repeats the current one", () => {
    expect(decideTrackEnd({ ...base, currentId: "c", repeat: "all" })).toMatchObject({
      nextId: "a",
      reason: "wrap",
    });
    expect(decideTrackEnd({ ...base, currentId: "b", repeat: "one" })).toMatchObject({
      nextId: "b",
      reason: "repeat_one",
      nextItemPlay: 1,
    });
    // repeat=one does not spend queue plays; the play index stays as it was.
    expect(decideTrackEnd({ ...base, repeat: "one", itemPlay: 2, plays: 3 })).toMatchObject({
      nextId: "a",
      reason: "repeat_one",
      nextItemPlay: 2,
    });
  });

  it("queue plays: the item repeats until its plays run out, then moves on", () => {
    const plays3 = { ...base, plays: 3, itemPlay: 1 };
    expect(decideTrackEnd(plays3)).toMatchObject({
      nextId: "a",
      reason: "item_repeat",
      nextItemPlay: 2,
    });
    expect(decideTrackEnd({ ...plays3, itemPlay: 2 })).toMatchObject({
      nextId: "a",
      reason: "item_repeat",
      nextItemPlay: 3,
    });
    expect(decideTrackEnd({ ...plays3, itemPlay: 3 })).toMatchObject({
      nextId: "b",
      reason: "next",
      nextItemPlay: 1,
    });
  });

  it("queue shuffle: follows the seeded order and stops after its last item at repeat=off", () => {
    const seed = 5;
    const shuffled = shuffledOrder(order, seed);
    const current = shuffled[1]!;
    const res = decideTrackEnd({ ...base, currentId: current, shuffle: true, seed, repeat: "off" });
    expect(res.reason).toBe("next");
    expect(res.nextId).toBe(shuffled[2] ?? null);
    const last = shuffled[shuffled.length - 1]!;
    expect(
      decideTrackEnd({ ...base, currentId: last, shuffle: true, seed, repeat: "off" }),
    ).toMatchObject({ nextId: null, reason: "stop" });
  });

  it("queue shuffle + repeat=all starts a reshuffled round whose first item differs from the last", () => {
    const seed = 5;
    const shuffled = shuffledOrder(order, seed);
    const last = shuffled[shuffled.length - 1]!;
    const end = decideTrackEnd({ ...base, currentId: last, shuffle: true, seed, repeat: "all" });
    expect(end.reason).toBe("wrap_reshuffle");
    expect(end.seed).toBe(seed + 1);
    expect(end.nextId).not.toBe(last);
    expect(reshuffleRound(order, seed + 1, last)[0]).toBe(end.nextId);
  });

  it("stops when the active order is empty", () => {
    expect(decideTrackEnd({ ...base, order: [], currentId: null })).toMatchObject({
      nextId: null,
      reason: "stop",
    });
  });
});
