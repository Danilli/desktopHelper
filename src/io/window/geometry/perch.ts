/** Perch values, the perch-target and placement types, and the host-edge span that the drop source, the avatar RPC and the locomotion loops share. */
import type { ScreenPoint, ScreenRect, WindowRect } from "../../../contract";
import type { ScreenWindow } from "./screen-geometry";

/** Registry id of the clip that holds the character in place for as long as she is perched. */
export const PERCH_MOTION_ID = "window_sit";
/** Poll cadence — ~1.4 Hz keeps detach latency under ~2 ticks (≈1.4 s). */
export const PERCH_POLL_MS = 700;
/** Consecutive lost ticks required for an *ambiguous* loss (covered / moved). */
export const PERCH_AMBIGUOUS_LOST_TICKS = 2;
/** Covered ticks before the push-back rescue starts: 4 polls are 2.1 to 2.8 s from the cover. */
export const PERCH_COVER_RESCUE_TICKS = 4;
/** Px threshold below which armed-window movement is treated as jitter, not a move. */
export const MOVE_TH = 12;
/** Clearance left above the seated figure's head inside the stage, in stage px. */
export const SIT_HEAD_MARGIN_PX = 4;

/**
 * Top (screen points) the pet window's stage box needs for a figure pinned to a host edge at
 * `hostEdgeY` to fit inside the stage.
 *
 * The seat pin puts her seat `liftPx` above the edge (AC-138 seat lift) and the live pose
 * reaches `headroomPx` above the seat, so the stage has to start at least their sum plus a
 * margin above that edge. A window whose top already sits high enough (a smaller y) keeps it:
 * the window only ever moves up, and the pinned figure does not shift on screen, because the
 * pin works in the stage's own px.
 */
export function sitWindowTopY(args: {
  /** Host window top edge, screen points. */
  hostEdgeY: number;
  /** Pet window stage-box top now, screen points. */
  windowTopY: number;
  /** Live pose's seat-to-head-top height, stage px. */
  headroomPx: number;
  /** AC-138 seat lift the pin subtracts, stage px. */
  liftPx: number;
  marginPx?: number;
}): number {
  const { hostEdgeY, windowTopY, headroomPx, liftPx, marginPx = SIT_HEAD_MARGIN_PX } = args;
  const need = Math.max(0, headroomPx) + Math.max(0, liftPx) + Math.max(0, marginPx);
  return Math.min(windowTopY, hostEdgeY - need);
}

/** The window a sit clears: it reads its frame, and moves it up when it has `moveTo`. */
export type SitFitWindow = Pick<ScreenWindow, "frame"> & {
  moveTo?: ScreenWindow["moveTo"];
};

/**
 * Gives the pet window the headroom a seated figure needs over the host edge she is pinned
 * to, then returns the frame the seat edge must be measured against.
 *
 * A sit dropped (or dragged) with the window's top close to the host edge leaves no room for
 * the torso in the stage, and the canvas clips everything above its top. Moving the window up
 * by the shortfall fixes that without moving her on screen: the pin is stage-local, so the
 * seat stays on the edge. Only moves up, and only when the window can move at all.
 */
export async function fitSitWindow(
  win: SitFitWindow,
  args: { hostEdgeY: number; headroomPx: number; liftPx: number; marginPx?: number },
): Promise<{ x: number; y: number }> {
  const frame = await win.frame();
  const top = sitWindowTopY({
    hostEdgeY: args.hostEdgeY,
    windowTopY: frame.y,
    headroomPx: args.headroomPx,
    liftPx: args.liftPx,
    ...(args.marginPx === undefined ? {} : { marginPx: args.marginPx }),
  });
  if (top === frame.y || !win.moveTo) return { x: frame.x, y: frame.y };
  await win.moveTo(frame.x, top);
  return { x: frame.x, y: top };
}

/** Point-in-rect: is the seat actually over this window's surface (points). */
export function containsSeat(win: ScreenRect, seat: ScreenPoint): boolean {
  return (
    seat.x >= win.x &&
    seat.x <= win.x + win.width &&
    seat.y >= win.y &&
    seat.y <= win.y + win.height
  );
}

/**
 * The stretch of the host's top edge reachable from `currentX`, in the z-ordered
 * front-to-back window list the perch poll reads. A window in front of the host that
 * reaches that edge detaches the perch the moment the seat lands under it, so it bounds
 * the walk on whichever side of the seat it lies. A window straddling `currentX` leaves
 * left past right — the seat is boxed in and there is nothing to walk.
 */
export function uncoveredSpan(
  windows: WindowRect[],
  hostIndex: number,
  currentX: number,
): { left: number; right: number } {
  const host = windows[hostIndex];
  let left = host.x;
  let right = host.x + host.width;
  for (let i = 0; i < hostIndex; i++) {
    const w = windows[i];
    // Its own left edge on the host's edge line asks the one question left: whether this
    // window reaches that line at all.
    if (!containsSeat(w, { x: w.x, y: host.y })) continue;
    if (w.x + w.width > currentX) right = Math.min(right, w.x);
    if (w.x < currentX) left = Math.max(left, w.x + w.width);
  }
  return { left, right };
}

/** One perch candidate: a foreign window the character can sit on or peek around. */
interface PerchTargetWindow {
  app: string | null;
  title: string | null;
  rect: ScreenRect;
}

/** The perch candidate model: the tracked foreign windows plus the peek edges. */
export interface PerchTargets {
  windows: PerchTargetWindow[];
  edges: Array<"left" | "right">;
}

/** A gesture asked for by name rather than inferred from where a drag landed. */
export type PlacementRequest =
  | { kind: "sit"; app: string }
  | { kind: "peek"; side: "left" | "right" };

export type PlacementResult =
  | { ok: true; kind: "sit" | "peek" }
  | { ok: false; reason: "not_found" | "blocked" | "interrupted" | "unsupported" };

export interface PlacementOptions {
  /** Polled just before the envelope push — true abandons the placement uncommitted. */
  shouldAbort?: () => boolean;
}
