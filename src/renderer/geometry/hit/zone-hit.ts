/**
 * Zone hit classification for reactions (spec §4.1).
 *
 * The pet window already decided the click lands on the character (alpha hit test); this only
 * names the zone of that click. Shapes are tested in declaration order, zones in descending
 * `hit_priority` (a tie keeps file order); the first zone with a matching shape wins.
 * Normalized shapes live in the silhouette box (renderer.getSilhouetteBounds()); without a box
 * only bone circles work.
 */
import type { ReactionZone, ZoneBone, ZoneShape } from "../../../config/validators/reactions/types";

export interface CssPoint {
  x: number;
  y: number;
}

export type ZoneAnchors = Record<ZoneBone, CssPoint | null> & { charHpx: number };

export interface SilhouetteBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function inPolygon(x: number, y: number, pts: ReadonlyArray<readonly [number, number]>): boolean {
  // Even-odd ray casting.
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i] as [number, number];
    const [xj, yj] = pts[j] as [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function shapeHit(
  shape: ZoneShape,
  p: CssPoint,
  anchors: ZoneAnchors | null,
  box: SilhouetteBox | null,
): boolean {
  if (shape.type === "circle" && typeof shape.at === "string") {
    const bone = anchors?.[shape.at];
    if (!bone || !anchors) return false;
    const r = shape.r * anchors.charHpx;
    if (!Number.isFinite(r) || r <= 0) return false;
    return (p.x - bone.x) ** 2 + (p.y - bone.y) ** 2 <= r * r;
  }
  if (!box) return false;
  const w = box.right - box.left;
  const h = box.bottom - box.top;
  if (!(w > 0) || !(h > 0)) return false;
  const nx = (p.x - box.left) / w;
  const ny = (p.y - box.top) / h;
  switch (shape.type) {
    case "circle": {
      const [cx, cy] = shape.at as [number, number];
      // Radius is a fraction of the silhouette height, so the circle stays round in px.
      return (nx - cx) ** 2 * w * w + (ny - cy) ** 2 * h * h <= (shape.r * h) ** 2;
    }
    case "rect":
      return nx >= shape.x && nx <= shape.x + shape.w && ny >= shape.y && ny <= shape.y + shape.h;
    case "polygon":
      return inPolygon(nx, ny, shape.points);
  }
}

/** Zones in test order: higher hit_priority first, file order on a tie. */
export function orderZones(zones: readonly ReactionZone[]): ReactionZone[] {
  return zones
    .map((z, i) => ({ z, i }))
    .sort((a, b) => b.z.hit_priority - a.z.hit_priority || a.i - b.i)
    .map((e) => e.z);
}

export function classifyZone(
  point: CssPoint,
  orderedZones: readonly ReactionZone[],
  anchors: ZoneAnchors | null,
  box: SilhouetteBox | null,
): string | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  for (const zone of orderedZones) {
    for (const shape of zone.shapes) if (shapeHit(shape, point, anchors, box)) return zone.id;
  }
  return null;
}
