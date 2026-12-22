import { describe, expect, it } from "vitest";
import {
  buildPlayOrder,
  keyIntent,
  neighborInOrder,
  reshuffleRound,
  seededRng,
  shuffledOrder,
  shuffleEndOfTrack,
} from "./playback";

const IDS = ["a", "b", "c", "d", "e"];

describe("shuffle order determinism (§3.1)", () => {
  it("one seed always produces the same permutation (Fisher–Yates)", () => {
    const first = shuffledOrder(IDS, 42);
    const second = shuffledOrder(IDS, 42);
    expect(second).toEqual(first);
    expect([...first].sort()).toEqual([...IDS].sort());
    expect(seededRng(42)()).toBe(seededRng(42)());
    expect(shuffledOrder(IDS, 43)).not.toEqual(first);
  });

  it("shuffle=false keeps the list order; shuffle=true returns a permutation", () => {
    expect(buildPlayOrder(IDS, false, 7)).toEqual(IDS);
    const order = buildPlayOrder(IDS, true, 7);
    expect(order).toHaveLength(IDS.length);
    expect([...order].sort()).toEqual([...IDS].sort());
  });

  it("rebuilds on set change and keeps the current id as the position anchor", () => {
    const before = shuffledOrder(IDS, 9);
    const current = "c";
    const nextBefore = neighborInOrder(before, current, 1);
    const filtered = IDS.filter((id) => id !== "e");
    const after = buildPlayOrder(filtered, true, 9);
    expect(after).not.toEqual(filtered); // still shuffled
    expect(after).toContain(current);
    const idx = after.indexOf(current);
    expect(neighborInOrder(after, current, 1)).toBe(after[(idx + 1) % after.length]);
    expect(neighborInOrder(after, current, -1)).toBe(
      after[(idx - 1 + after.length) % after.length],
    );
    expect(nextBefore).not.toBeNull();
  });

  it("manual next/prev wrap around the shuffled order", () => {
    const order = ["a", "c", "e", "b", "d"];
    expect(neighborInOrder(order, "a", -1, true)).toBe("d");
    expect(neighborInOrder(order, "d", 1, true)).toBe("a");
    expect(neighborInOrder(order, "a", -1, false)).toBeNull();
  });

  it("end of track: off+shuffle plays each once then stops", () => {
    const seed = 11;
    const order = shuffledOrder(IDS, seed);
    expect(shuffleEndOfTrack(IDS, seed, order[0]!, "off")).toMatchObject({
      id: order[1],
      roundWrapped: false,
    });
    expect(shuffleEndOfTrack(IDS, seed, order[order.length - 1]!, "off")).toEqual({
      id: null,
      seed,
      roundWrapped: false,
    });
  });

  it("end of track: all+shuffle starts a new round with a new seed, first ≠ last played", () => {
    const seed = 11;
    const order = shuffledOrder(IDS, seed);
    const last = order[order.length - 1]!;
    const end = shuffleEndOfTrack(IDS, seed, last, "all");
    expect(end.roundWrapped).toBe(true);
    expect(end.seed).toBe(seed + 1);
    expect(end.id).not.toBeNull();
    expect(end.id).not.toBe(last);
    expect(reshuffleRound(IDS, end.seed, last)[0]).toBe(end.id);
  });

  it("reshuffleRound swaps the first element away from the just-played id", () => {
    const seed = [...Array(200).keys()].find((s) => shuffledOrder(IDS, s)[0] === "a") ?? 0;
    const order = reshuffleRound(IDS, seed, "a");
    expect(order[0]).not.toBe("a");
    expect([...order].sort()).toEqual([...IDS].sort());
  });

  it("end of track: one+shuffle repeats the same element", () => {
    expect(shuffleEndOfTrack(IDS, 11, "c", "one")).toEqual({
      id: "c",
      seed: 11,
      roundWrapped: false,
    });
  });
});

describe("keyIntent (AC-89)", () => {
  it("Escape hides even when the search input is focused", () => {
    expect(keyIntent("Escape", false, "playing")).toBe("hide");
    expect(keyIntent("Escape", true, "playing")).toBe("hide");
  });

  it("Space/Enter in an input never start or stop playback", () => {
    expect(keyIntent(" ", true, "playing")).toBeNull();
    expect(keyIntent("Enter", true, "stopped")).toBeNull();
    expect(keyIntent(" ", false, "playing")).toBe("toggle");
    expect(keyIntent("Enter", false, "stopped")).toBe("start");
  });
});
