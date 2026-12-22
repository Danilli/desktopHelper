import { describe, expect, it } from "vitest";
import type { ReactionZone } from "../../../config/validators/reactions/types";
import { classifyZone, orderZones, type SilhouetteBox, type ZoneAnchors } from "./zone-hit";

const ANCHORS: ZoneAnchors = {
  head: { x: 100, y: 40 },
  chest: { x: 100, y: 120 },
  hips: { x: 100, y: 200 },
  leftHand: { x: 40, y: 150 },
  rightHand: { x: 160, y: 150 },
  leftLowerLeg: { x: 85, y: 300 },
  rightLowerLeg: { x: 115, y: 300 },
  leftFoot: null,
  rightFoot: null,
  charHpx: 400,
};
// silhouette box 200 wide, 400 tall
const BOX: SilhouetteBox = { left: 0, right: 200, top: 0, bottom: 400 };

const z = (id: string, hit_priority: number, shapes: ReactionZone["shapes"]): ReactionZone => ({
  id,
  hit_priority,
  shapes,
});

describe("classifyZone", () => {
  it("hits a circle on a bone, radius is a fraction of charHpx", () => {
    const zones = orderZones([z("head", 0, [{ type: "circle", at: "head", r: 0.1 }])]); // r = 40 px
    expect(classifyZone({ x: 100, y: 40 }, zones, ANCHORS, BOX)).toBe("head");
    expect(classifyZone({ x: 139, y: 40 }, zones, ANCHORS, BOX)).toBe("head");
    expect(classifyZone({ x: 141, y: 40 }, zones, ANCHORS, BOX)).toBeNull();
  });

  it("skips a bone circle whose bone is missing", () => {
    const zones = orderZones([z("feet", 0, [{ type: "circle", at: "leftFoot", r: 0.1 }])]);
    expect(classifyZone({ x: 0, y: 0 }, zones, ANCHORS, BOX)).toBeNull();
  });

  it("hits a normalized rect in the silhouette box", () => {
    const zones = orderZones([z("legs", 0, [{ type: "rect", x: 0.3, y: 0.7, w: 0.4, h: 0.28 }])]);
    expect(classifyZone({ x: 100, y: 300 }, zones, ANCHORS, BOX)).toBe("legs"); // (0.5, 0.75)
    expect(classifyZone({ x: 100, y: 200 }, zones, ANCHORS, BOX)).toBeNull(); // (0.5, 0.5)
    expect(classifyZone({ x: 50, y: 300 }, zones, ANCHORS, BOX)).toBeNull(); // x = 0.25
  });

  it("hits a normalized circle, round in pixels (r is a fraction of height)", () => {
    const zones = orderZones([z("c", 0, [{ type: "circle", at: [0.5, 0.5], r: 0.1 }])]); // 40 px
    expect(classifyZone({ x: 100, y: 200 }, zones, ANCHORS, BOX)).toBe("c");
    expect(classifyZone({ x: 138, y: 200 }, zones, ANCHORS, BOX)).toBe("c"); // 38 px sideways
    expect(classifyZone({ x: 142, y: 200 }, zones, ANCHORS, BOX)).toBeNull();
    expect(classifyZone({ x: 100, y: 242 }, zones, ANCHORS, BOX)).toBeNull();
  });

  it("hits a polygon (even-odd)", () => {
    const tri = [
      [0.5, 0.1],
      [0.9, 0.9],
      [0.1, 0.9],
    ] as Array<[number, number]>;
    const zones = orderZones([z("tri", 0, [{ type: "polygon", points: tri }])]);
    expect(classifyZone({ x: 100, y: 300 }, zones, ANCHORS, BOX)).toBe("tri"); // (0.5, 0.75)
    expect(classifyZone({ x: 10, y: 50 }, zones, ANCHORS, BOX)).toBeNull();
  });

  it("first matching shape wins and any shape of the zone counts", () => {
    const zones = orderZones([
      z("hands", 0, [
        { type: "circle", at: "leftHand", r: 0.05 },
        { type: "circle", at: "rightHand", r: 0.05 },
      ]),
    ]);
    expect(classifyZone({ x: 40, y: 150 }, zones, ANCHORS, BOX)).toBe("hands");
    expect(classifyZone({ x: 160, y: 150 }, zones, ANCHORS, BOX)).toBe("hands");
    expect(classifyZone({ x: 100, y: 150 }, zones, ANCHORS, BOX)).toBeNull();
  });

  it("overlap: higher hit_priority wins; a tie keeps file order", () => {
    const shape = [{ type: "circle", at: "chest", r: 0.2 }] as ReactionZone["shapes"];
    expect(classifyZone({ x: 100, y: 120 }, orderZones([z("chest", 30, shape), z("hands", 60, shape)]), ANCHORS, BOX)).toBe("hands");
    expect(classifyZone({ x: 100, y: 120 }, orderZones([z("a", 5, shape), z("b", 5, shape)]), ANCHORS, BOX)).toBe("a");
    expect(classifyZone({ x: 100, y: 120 }, orderZones([z("b", 5, shape), z("a", 5, shape)]), ANCHORS, BOX)).toBe("b");
  });

  it("without a silhouette box only bone circles work", () => {
    const zones = orderZones([
      z("legs", 10, [{ type: "rect", x: 0, y: 0, w: 1, h: 1 }]),
      z("head", 0, [{ type: "circle", at: "head", r: 0.1 }]),
    ]);
    expect(classifyZone({ x: 100, y: 40 }, zones, ANCHORS, null)).toBe("head");
    expect(classifyZone({ x: 100, y: 300 }, zones, ANCHORS, null)).toBeNull();
  });

  it("without anchors only normalized shapes work; a degenerate box matches nothing", () => {
    const zones = orderZones([
      z("head", 10, [{ type: "circle", at: "head", r: 0.1 }]),
      z("all", 0, [{ type: "rect", x: 0, y: 0, w: 1, h: 1 }]),
    ]);
    expect(classifyZone({ x: 100, y: 40 }, zones, null, BOX)).toBe("all");
    expect(classifyZone({ x: 100, y: 40 }, zones, null, { left: 0, right: 0, top: 0, bottom: 0 })).toBeNull();
  });

  it("returns null for a non-finite point", () => {
    const zones = orderZones([z("all", 0, [{ type: "rect", x: 0, y: 0, w: 1, h: 1 }])]);
    expect(classifyZone({ x: Number.NaN, y: 1 }, zones, ANCHORS, BOX)).toBeNull();
  });

  it("the shipped five zones give five different zones along the body", () => {
    const shipped: ReactionZone[] = [
      z("head", 50, [{ type: "circle", at: "head", r: 0.13 }]),
      z("chest", 30, [{ type: "circle", at: "chest", r: 0.14 }]),
      z("hips", 40, [{ type: "circle", at: "hips", r: 0.14 }]),
      z("hands", 60, [
        { type: "circle", at: "leftHand", r: 0.09 },
        { type: "circle", at: "rightHand", r: 0.09 },
      ]),
      z("legs", 55, [
        { type: "rect", x: 0.3, y: 0.7, w: 0.4, h: 0.28 },
        { type: "circle", at: "leftLowerLeg", r: 0.07 },
        { type: "circle", at: "rightLowerLeg", r: 0.07 },
      ]),
    ];
    const ordered = orderZones(shipped);
    const at = (p: { x: number; y: number }) => classifyZone(p, ordered, ANCHORS, BOX);
    expect([at({ x: 100, y: 40 }), at({ x: 100, y: 110 }), at({ x: 100, y: 205 }), at({ x: 40, y: 150 }), at({ x: 100, y: 330 })]).toEqual([
      "head",
      "chest",
      "hips",
      "hands",
      "legs",
    ]);
  });
});
