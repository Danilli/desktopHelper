import { describe, expect, it, vi } from "vitest";
import { createFootprintReader } from "./footprint";

type Probes = {
  anchor: { x: number; y: number } | null;
  width: number | null;
  perch: { seatPx: { x: number; y: number }; charHpx: number; headroomPx: number } | null;
};

/** A perch probe with the seat at (100, 150) and the live pose's seat-to-head-top height.
 * 140 is illustrative; the reader passes through whatever the probe measures. */
const perchProbe = (headroomPx = 140) => ({
  seatPx: { x: 100, y: 150 },
  charHpx: 200,
  headroomPx,
});

function readerOf(probes: Probes, contentOrigin = vi.fn(async () => ({ x: 1000, y: 500 }))) {
  return {
    contentOrigin,
    read: createFootprintReader({
      renderer: {
        getCharacterAnchor: () => probes.anchor,
        getCharacterWidthPx: () => probes.width,
        getPerchProbe: () => probes.perch,
      },
      contentOrigin,
    }),
  };
}

describe("createFootprintReader", () => {
  it("places her feet, body box, seat and pose headroom in screen points", async () => {
    const { read } = readerOf({
      anchor: { x: 100, y: 240 },
      width: 80,
      perch: perchProbe(),
    });

    await expect(read()).resolves.toEqual({
      feet: { x: 1100, y: 740 },
      box: { x: 1060, y: 540, width: 80, height: 200 },
      seat: { x: 1100, y: 650 },
      // Headroom stays in stage px: it is the seat pin's own vertical clearance.
      headroomPx: 140,
    });
  });

  const missing: Array<[string, Probes]> = [
    ["the feet anchor", { anchor: null, width: 80, perch: perchProbe() }],
    [
      "her width",
      {
        anchor: { x: 100, y: 240 },
        width: null,
        perch: perchProbe(),
      },
    ],
    ["the perch probe", { anchor: { x: 100, y: 240 }, width: 80, perch: null }],
  ];

  it.each(missing)("returns null without %s, before reading the origin", async (_title, probes) => {
    const { read, contentOrigin } = readerOf(probes);

    await expect(read()).resolves.toBeNull();
    expect(contentOrigin).not.toHaveBeenCalled();
  });
});
