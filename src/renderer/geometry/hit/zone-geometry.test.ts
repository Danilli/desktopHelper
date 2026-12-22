import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ReactionZone } from "../../../config/validators/reactions/types";
import { classifyZone, orderZones, type SilhouetteBox } from "./zone-hit";

// Shipped zone polygons, normalized to the visible silhouette bbox from the template.
const raw = JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8")) as {
  zones: ReactionZone[];
};
const ordered = orderZones(raw.zones);

// 208x575 visible silhouette bbox from the tester's 130 run.
const VISIBLE: SilhouetteBox = { left: 0, right: 208, top: 0, bottom: 575 };
// Same points seen through a wider engine bbox (230x604, origin -11/-14.5 px).
const ENGINE: SilhouetteBox = { left: -11, right: 219, top: -14.5, bottom: 589.5 };

const POINTS: Array<[number, number, string]> = [
  [0.5, 0.135, "head"],
  [0.5, 0.218, "shoulders"],
  [0.31, 0.253, "shoulders"],
  [0.7, 0.235, "shoulders"],
  [0.308, 0.231, "shoulders"],
  [0.596, 0.221, "shoulders"],
  [0.692, 0.226, "shoulders"],
  [0.5, 0.235, "shoulders"],
  [0.5, 0.35, "chest"],
  [0.145, 0.505, "hands"],
  [0.89, 0.513, "hands"],
  [0.068, 0.444, "hands"],
  [0.937, 0.444, "hands"],
  [0.31, 0.531, "hips"],
  [0.5, 0.566, "hips"],
  [0.5, 0.758, "legs"],
];

function at(nx: number, ny: number, box: SilhouetteBox): string | null {
  return classifyZone(
    {
      x: box.left + nx * (box.right - box.left),
      y: box.top + ny * (box.bottom - box.top),
    },
    ordered,
    null,
    box,
  );
}

describe("shipped zones v2 against the visible silhouette bbox", () => {
  it("classifies every control point from the 130 table", () => {
    for (const [nx, ny, expected] of POINTS) {
      expect(at(nx, ny, VISIBLE), `${nx},${ny}`).toBe(expected);
    }
  });

  it("covers the whole silhouette bbox: 40x40 grid has no empty point", () => {
    const misses: string[] = [];
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 40; j++) {
        const nx = (i + 0.5) / 40;
        const ny = (j + 0.5) / 40;
        if (at(nx, ny, VISIBLE) === null) misses.push(`${nx.toFixed(3)},${ny.toFixed(3)}`);
      }
    }
    expect(misses).toEqual([]);
  });

  it("stays correct when the engine bbox is wider/taller than the visible one", () => {
    for (const [nx, ny, expected] of POINTS) {
      const pixelX = nx * (VISIBLE.right - VISIBLE.left);
      const pixelY = ny * (VISIBLE.bottom - VISIBLE.top);
      const zone = classifyZone({ x: pixelX, y: pixelY }, ordered, null, ENGINE);
      expect(zone, `${nx},${ny}`).toBe(expected);
    }
  });
});
