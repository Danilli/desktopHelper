/**
 * window-drop-source — Rust `window_drop_release` → bus envelope producer.
 *
 * Client-firing, backend-bypassed (firing ≠ judgment): on a drag-release the
 * client decides whether the character's *seat* landed over a foreign window's
 * top- or side-edge catch zone, and emits a tier1 bus event the dispatcher renders
 * locally. No brain, no agent call.
 *
 * Flow on each release:
 *   1. footprint = readFootprint(); null → push a held exit and stop.
 *   2. seatGlobal = the seat the footprint reports (screen points).
 *   3. windows = invoke("list_windows")  (front-to-back, topmost first).
 *   4. target = first window whose catch zone contains the seat (topmost wins).
 *   5. hit → the sit crossfades in place, then user.window_sit_drop { edge_local_ypx }
 *      and proactive.window_sit are pushed and the poll arms on target.windowNumber,
 *      both read off the host as it is when the sit lands; a lost sit pushes nothing;
 *      miss → user.window_sit_exit when the character was sitting or peeking at pickup.
 *
 * A mover that seated the character itself adopts the same poll through `adoptSit`,
 * which arms on a window without pushing anything. The armed state and its detach
 * poll live in perch-watch; programmatic placement lives in placement.
 *
 * Tauri deps (invoke / getWindow / listen) are injected so the module is unit-
 * testable without the Tauri runtime. Never throws to the caller — failures
 * degrade to a warn log.
 */

import type {
  GestureCueConfig,
  GestureCuesConfig,
  PeekConfig,
} from "../../../../config/validators/avatar/types";
import type { ScreenPoint, WindowRect } from "../../../../contract";
import type { ReadFootprint } from "../../../../io/window/geometry/footprint";
import type {
  PerchTargets,
  PlacementOptions,
  PlacementRequest,
  PlacementResult,
} from "../../../../io/window/geometry/perch";
import { containsSeat, fitSitWindow } from "../../../../io/window/geometry/perch";
import type { ScreenMonitor } from "../../../../io/window/geometry/screen-geometry";
import { THREADS_WINDOW_LABEL } from "../../../../io/window/openers/threads-window";
import { createLogger } from "../../../../logger";
import {
  CATCH_D,
  CATCH_U,
  inCatchZone,
  inSideCatchZone,
  peekTargetPx,
} from "../../../../renderer/geometry/probe/perch-geometry";
import type { EventBus } from "../../../core/event-bus";
import { type CoverRescueDeps, createCoverRescue } from "./cover-rescue";
import { createPerchFollow } from "./perch-follow";
import {
  createPerchWatch,
  type DropInvoke,
  type DropWindow,
  type PerchProbeSource,
  type PerchWatch,
} from "./perch-watch";
import { createPlacement } from "./placement";

const log = createLogger("window-drop");

/** Tauri event channel every window hears at a native drag's release; the payload is the dragged window's label. */
const RELEASE_EVENT = "window_drop_release";

/** Tauri `listen` (injectable for tests). */
type DropListen = (
  event: string,
  handler: (e: { payload: unknown }) => void,
) => Promise<() => void>;

export interface WindowDropSourceDeps {
  bus: EventBus;
  renderer: PerchProbeSource;
  invoke: DropInvoke;
  /** Resolve the pet window (lazily — `getCurrentWindow()` throws off-Tauri). */
  getWindow: () => DropWindow;
  /** Where she is on screen, in screen points. */
  footprint: ReadFootprint;
  listen: DropListen;
  /** Whether side-peek intent is currently active. */
  peekActive?: () => boolean;
  /** Returns the current side-peek configuration. */
  getPeekConfig: () => PeekConfig;
  /** Returns the current instant-reply gesture speech cues (window_sit / peek used here). */
  getGestureCues: () => GestureCuesConfig;
  /** A drag release that neither sat nor peeked — the character is left mid-air; settles once she is down. */
  onDragMiss?: () => Promise<void>;
  /** The dragged window's release, before the drop settles; the settle waits for it. */
  onDropped?: () => Promise<void>;
  /** The OS drag release settled — the window-geometry store saves the position. */
  onReleased?: () => Promise<void>;
  /** This window's drop comes to rest: seated, peeking, or down after any fall. */
  onSettled?: (outcome: DropSettle) => void;
  /** True when this window's drag gesture started and its release is unconsumed. */
  wasDragging?: () => boolean;
  /** An armed sit lost its host — the seat is gone and the character hangs where it was. */
  onSitLost?: () => void;
  /** Crossfade to window_sit where she is. "lost" means a pickup took her before it landed. */
  sitDown: () => Promise<"done" | "lost">;
  /** One window's current bounds, or null when it is gone or the platform cannot read it. */
  windowBounds: (windowNumber: number) => Promise<WindowRect | null>;
  listMonitors: () => Promise<ScreenMonitor[]>;
  /** Pause the keep-on-screen guard while a seated character follows her host. */
  setGuardPaused: (paused: boolean) => void;
  /** The covered-seat rescue's collaborators; absent, a covered seat is lost as it always was. */
  rescue?: Omit<CoverRescueDeps, "footprint" | "listMonitors">;
  /** Injectable timer fns (fake timers in tests). */
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
  /** Stay-where-dropped flag (105 S15): ON means a drag release never starts a fall. Default off. */
  isDropStayEnabled?: () => boolean;
  /** The user's Falling switch; only consulted for the `drop_settle` log mode. Default on. */
  isFallEnabled?: () => boolean;
  /** Auto-sit hold time over a top catch zone while dragging (105 S16); absent disables auto-sit. */
  getAutoSitMs?: () => number;
  /** The AC-138 seat lift in stage px (`seat_lift_px` scaled by the avatar's size); 0 when absent. */
  getSeatLiftPx?: () => number;
  /** Plays a motion locally (auto-sit arm/cancel) — the renderer's playMotion. */
  playMotion?: (signal: { id: string; fade_ms?: number }) => unknown;
  /** Wall clock (fake timers in tests). */
  now?: () => number;
}

/** Where a dragged window's drop comes to rest: seated on a window, peeking from its edge, or on the floor. */
export type DropSettle = "sat" | "peeked" | "floor";

/** Which surface a drop settled on, for the `drop_settle` log line. */
type DropSurface = "window" | "taskbar" | "air";

/** What a settle pass landed on. `interrupted` is a sit whose sit-down a pickup cut short. */
type SettleOutcome =
  | { kind: "sit"; app: string | null; window_title: string | null; surface: DropSurface }
  | {
      kind: "peek";
      side: "left" | "right";
      app: string | null;
      window_title: string | null;
      surface: DropSurface;
    }
  | { kind: "none"; surface: DropSurface }
  | { kind: "interrupted" };

/** Auto-sit hold detection cadence and hysteresis (105 S16). */
const AUTO_SIT_POLL_MS = 50;
const AUTO_SIT_OFF_MS = 150;
const AUTO_SIT_HYSTERESIS_PX = 8;

/** A taskbar row comes from `list_taskbars`: the shell's "Taskbar" window owned by Windows. */
function isTaskbarWindow(w: WindowRect): boolean {
  return w.name === "Taskbar" && w.ownerName === "Windows";
}

function surfaceOf(w: WindowRect): DropSurface {
  return isTaskbarWindow(w) ? "taskbar" : "window";
}

/** How far `seat` sits outside `win`'s top catch zone, in points (0 when inside). */
function outsideCatchZonePx(seat: ScreenPoint, win: WindowRect, charHpx: number): number {
  const left = win.x;
  const right = win.x + win.width;
  const top = win.y - CATCH_U * charHpx;
  const bottom = win.y + CATCH_D * charHpx;
  const dx = seat.x < left ? left - seat.x : seat.x > right ? seat.x - right : 0;
  const dy = seat.y < top ? top - seat.y : seat.y > bottom ? seat.y - bottom : 0;
  return Math.max(dx, dy);
}

const RESTED = { sit: "sat", peek: "peeked", none: "floor" } as const satisfies Record<
  Exclude<SettleOutcome["kind"], "interrupted">,
  DropSettle
>;

export interface WindowDropSource {
  /** Register the release listener. Idempotent. */
  start(): Promise<void>;
  /** Unregister the release listener + stop the poll. */
  stop(): void;
  /**
   * Put the character on a named target, the inverse of the drag flow: the target is
   * given instead of inferred, so this moves the pet window until the seat lands on it,
   * then pushes and arms exactly what a real drop would. No drag happened, so the
   * drag-release cue does not fire. A seat point covered by a window in front of the
   * target is `blocked`, and nothing moves.
   */
  placeOn(request: PlacementRequest, opts?: PlacementOptions): Promise<PlacementResult>;
  /** The current perch candidates. */
  perchTargets(): Promise<PerchTargets>;
  /**
   * Track a sit the character reached on her own: arms the occlusion poll on the given
   * window without pushing anything, because the mover already published the sit. The
   * origin names who owns the seat afterwards — a climb keeps it, a jump hands it to the
   * perch loop the same way a drag release would.
   */
  adoptSit(
    windowNumber: number,
    rect: { x: number; y: number },
    charHpx: number,
    origin: "commit" | "adopt",
  ): void;
  /** The window an armed sit is held on, and the standing height it was armed with. null when nothing, or a peek, is armed. */
  armedSit(): { windowNumber: number; origin: "commit" | "adopt"; charHpx: number } | null;
  /** Stop the sit poll and clear the renderer pin without publishing an exit. */
  suspendSit(): {
    windowNumber: number;
    origin: "commit" | "adopt";
    rect: { x: number; y: number };
    charHpx: number;
  } | null;
  /** Restore a quietly suspended sit pin and its poll without publishing an event. */
  resumeSit(edgeLocalYpx: number): void;
  /**
   * Drop a suspended sit for good: the armed identity goes with it and a later resumeSit
   * does nothing. Silent — the caller that suspended the sit owns whatever it publishes.
   */
  abandonSit(): void;
  /** Release any armed perch/peek and push the matching exit; a release with nothing held is silent. */
  release(): void;
  /** Record at drag start whether a perch/peek is held, for the release that follows. */
  notePickup(): void;
  /** The gesture ended in JS (pointerup); stop the drag poll but keep an armed sit for the release event. */
  noteDragEnd(): void;
}

/**
 * Cue payload fields for a perch gesture. context is only composed when the config
 * authored one — built-in cues ship a label alone.
 */
function cueFields(
  cue: GestureCueConfig,
  name: string | null,
): { label: string; context?: string } {
  if (cue.context === undefined) return { label: cue.label };
  return {
    label: cue.label,
    context: name ? `${cue.context} (currently perched on: ${name})` : cue.context,
  };
}

/**
 * Drop-time geometry dump — seat point, character height, and per-window catch-zone
 * verdicts for the frontmost windows. Diagnostic only; the decision path never reads it.
 */
function logDropGeometry(
  seat: ScreenPoint,
  windows: WindowRect[],
  charHpx: number,
  origin: { x: number; y: number },
  peekConfig: PeekConfig,
): void {
  const r = Math.round;
  log.debug("drop.geometry", {
    seatX: r(seat.x),
    seatY: r(seat.y),
    charHpx: r(charHpx),
    winOriginX: r(origin.x),
    winOriginY: r(origin.y),
    windowCount: windows.length,
  });
  for (const [i, w] of windows.slice(0, 6).entries()) {
    const out = peekConfig.side_out_frac * charHpx;
    const inside = peekConfig.side_in_frac * charHpx;
    const sideOpts = { out: peekConfig.side_out_frac, in: peekConfig.side_in_frac };
    log.debug("drop.window", {
      z: i,
      windowNumber: w.windowNumber,
      x: r(w.x),
      y: r(w.y),
      w: r(w.width),
      h: r(w.height),
      // Seat offset from each vertical edge: negative = outside the window.
      dxLeft: r(seat.x - w.x),
      dxRight: r(seat.x - (w.x + w.width)),
      dyTop: r(seat.y - w.y),
      leftBand: `${r(w.x - out)}..${r(w.x + inside)}`,
      rightBand: `${r(w.x + w.width - inside)}..${r(w.x + w.width + out)}`,
      vBand: `${r(w.y)}..${r(w.y + w.height)}`,
      top: inCatchZone(seat, w, charHpx),
      side: inSideCatchZone(seat, w, charHpx, sideOpts),
    });
  }
}

/**
 * A drop that caught nothing, though its seat is horizontally over a window and within 1.5
 * character heights of its top edge. A release build writes WARN and above only, so this is
 * the line that shows why a drop on a top edge fell: where the seat was against the band.
 */
function logDropMiss(seat: ScreenPoint, charHpx: number, windows: WindowRect[]): void {
  const near = windows.find(
    (w) => seat.x >= w.x && seat.x <= w.x + w.width && Math.abs(seat.y - w.y) <= 1.5 * charHpx,
  );
  if (!near) return;
  const r = Math.round;
  log.warn("drop.miss_near_top_edge", {
    windowNumber: near.windowNumber,
    seatY: r(seat.y),
    winY: r(near.y),
    dySeatFromEdge: r(seat.y - near.y),
    charHpx: r(charHpx),
    bandAbove: r(CATCH_U * charHpx),
    bandBelow: r(CATCH_D * charHpx),
  });
}

export function createWindowDropSource(deps: WindowDropSourceDeps): WindowDropSource {
  const { bus, renderer, invoke, getWindow, listen } = deps;
  const getPeekConfig = deps.getPeekConfig;
  const getGestureCues = deps.getGestureCues;

  let unlisten: (() => void) | undefined;
  let heldAtPickup = false;

  // Kept detached and called bare: WebView2/WebKit throw "Illegal invocation" when a native
  // timer is called as a method of any other receiver than the window.
  const setIntervalImpl = deps.setInterval ?? setInterval;
  const clearIntervalImpl = deps.clearInterval ?? clearInterval;
  const timers = { setInterval: setIntervalImpl, clearInterval: clearIntervalImpl };
  const now = deps.now ?? (() => Date.now());
  const isDropStayEnabled = deps.isDropStayEnabled ?? (() => false);
  const isFallEnabled = deps.isFallEnabled ?? (() => true);
  const follow = createPerchFollow({
    windowBounds: deps.windowBounds,
    getWindow,
    footprint: deps.footprint,
    renderer,
    listMonitors: deps.listMonitors,
    setGuardPaused: deps.setGuardPaused,
    ...timers,
  });
  const perch: PerchWatch = createPerchWatch({
    bus,
    renderer,
    invoke,
    footprint: deps.footprint,
    peekActive: deps.peekActive ?? (() => false),
    onSitLost: () => deps.onSitLost?.(),
    follow,
    rescue: deps.rescue
      ? createCoverRescue({
          ...deps.rescue,
          footprint: deps.footprint,
          listMonitors: deps.listMonitors,
        })
      : undefined,
    ...timers,
  });

  /**
   * Commit a sit on `target`: cue (unless suppressed) → crossfade → local edge → tier1 drop
   * → arm. A drop leaves the pet window where the user put it, so the crossfade runs in
   * place; then the window is given the headroom the seated figure needs over the host edge
   * (see {@link fitSitWindow}) so her torso is not clipped by the stage's top. The host can
   * move or close while the crossfade runs, so the edge and the arm read the stack again
   * once it lands, and a host that has gone is a miss.
   */
  async function commitSit(
    dropped: WindowRect,
    charHpx: number,
    suppressCue: boolean,
  ): Promise<SettleOutcome> {
    if ((await deps.sitDown()) !== "done") {
      log.debug("perch.sit_interrupted", { targetWindowNumber: dropped.windowNumber });
      return { kind: "interrupted" };
    }
    const target = (await invoke("list_windows")).find(
      (w) => w.windowNumber === dropped.windowNumber,
    );
    if (!target) {
      log.debug("perch.host_gone_before_seat", { targetWindowNumber: dropped.windowNumber });
      perch.pushExit();
      return { kind: "none", surface: "air" };
    }
    // Global top edge → pet-window-local px, from the frame the fit settles on.
    const frame = await fitSitWindow(getWindow(), {
      hostEdgeY: target.y,
      headroomPx: (await deps.footprint())?.headroomPx ?? 0,
      liftPx: deps.getSeatLiftPx?.() ?? 0,
    });
    const edgeLocalYpx = target.y - frame.y;
    bus.push({
      source: "os_event_watcher",
      event_name: "user.window_sit_drop",
      ts: Date.now(),
      payload: {
        edge_local_ypx: edgeLocalYpx,
        app: target.ownerName,
        window_title: target.name,
      },
    });
    if (!suppressCue) {
      const windowSitCue = getGestureCues().window_sit;
      bus.push({
        source: "os_event_watcher",
        event_name: "proactive.window_sit",
        ts: Date.now(),
        payload: {
          cue_id: "window_sit",
          ...cueFields(windowSitCue, target.name),
        },
      });
    }
    perch.arm("sit", target.windowNumber, { x: target.x, y: target.y }, charHpx, "commit");
    return {
      kind: "sit",
      app: target.ownerName,
      window_title: target.name,
      surface: surfaceOf(target),
    };
  }

  /** Commit a peek on `target`'s `side` edge — same shape as {@link commitSit}. */
  function commitPeek(
    target: WindowRect,
    side: "left" | "right",
    pos: { x: number; y: number },
    charHpx: number,
    peekConfig: PeekConfig,
    suppressCue: boolean,
  ): SettleOutcome {
    const edgeXpx = side === "left" ? target.x : target.x + target.width;
    const edgeLocalXpx = edgeXpx - pos.x;
    const targetLocalXpx = peekTargetPx(edgeLocalXpx, side, charHpx, peekConfig.inset_frac);
    if (!suppressCue) {
      const peekCue = getGestureCues().peek;
      bus.push({
        source: "os_event_watcher",
        event_name: "proactive.peek",
        ts: Date.now(),
        payload: {
          cue_id: "peek",
          ...cueFields(peekCue, target.name),
        },
      });
    }
    bus.push({
      source: "os_event_watcher",
      event_name: "user.peek_drop",
      ts: Date.now(),
      payload: {
        side,
        target_local_xpx: targetLocalXpx,
        app: target.ownerName,
        window_title: target.name,
      },
    });
    perch.arm("peek", target.windowNumber, { x: target.x, y: target.y }, charHpx, null);
    return {
      kind: "peek",
      side,
      app: target.ownerName,
      window_title: target.name,
      surface: surfaceOf(target),
    };
  }

  /** The drag-release pass: infer the target from where the seat landed, then commit. */
  async function settle(): Promise<SettleOutcome> {
    const held = heldAtPickup;
    heldAtPickup = false;
    function miss(): SettleOutcome {
      if (held) perch.pushExit();
      return { kind: "none", surface: "air" };
    }
    const win = getWindow();
    // The live seat and the frame it is projected over are read together, so neither skews.
    const [footprint, frame] = await Promise.all([deps.footprint(), win.frame()]);
    // No VRM / projection unavailable → nothing to perch; leave to idle.
    if (!footprint) return miss();
    const windows = await invoke("list_windows");
    const origin = { x: frame.x, y: frame.y };

    const seatGlobal = footprint.seat;
    const charHpx = footprint.box.height;
    const peekConfig = getPeekConfig();
    const sideOpts = { out: peekConfig.side_out_frac, in: peekConfig.side_in_frac };
    logDropGeometry(seatGlobal, windows, charHpx, origin, peekConfig);
    // Front-to-back ⇒ first match is the topmost window. U-band catch zone here only.
    const targetIdx = windows.findIndex((w) => inCatchZone(seatGlobal, w, charHpx));
    if (targetIdx < 0) {
      const sideTargetIdx = windows.findIndex(
        (w) => inSideCatchZone(seatGlobal, w, charHpx, sideOpts) !== null,
      );
      if (sideTargetIdx < 0) {
        logDropMiss(seatGlobal, charHpx, windows);
        return miss();
      }
      const sideTarget = windows[sideTargetIdx];
      if (windows.some((w, i) => i < sideTargetIdx && containsSeat(w, seatGlobal))) {
        log.debug("peek.drop_covered", { targetWindowNumber: sideTarget.windowNumber });
        return miss();
      }
      const side = inSideCatchZone(seatGlobal, sideTarget, charHpx, sideOpts);
      if (side === null) return miss();
      return commitPeek(sideTarget, side, origin, charHpx, peekConfig, false);
    }
    const target = windows[targetIdx];
    // Same covered predicate as the occlusion poll, applied at drop time: a window
    // in front of the match containing the seat means the seat visually lands on
    // that window's surface, not on the matched top edge — miss, no perch.
    if (windows.some((w, i) => i < targetIdx && containsSeat(w, seatGlobal))) {
      log.debug("perch.drop_covered", { targetWindowNumber: target.windowNumber });
      return miss();
    }

    return commitSit(target, charHpx, false);
  }

  /**
   * Auto-sit while a drag is in progress (105 S16): with the button held, a seat that stays in a
   * window/taskbar top catch zone for `auto_sit_ms` snaps to a sit without ending the drag. Moving
   * the seat more than the hysteresis past the zone for 150 ms cancels back to the drag clip.
   */
  let autoSitTimer: ReturnType<typeof setInterval> | null = null;
  let autoSitGen = 0;
  let autoSitBusy = false;
  let autoSitCand: { windowNumber: number; since: number } | null = null;
  let autoSitArmed: {
    windowNumber: number;
    edgeLocalYpx: number;
    charHpx: number;
    offSince: number | null;
  } | null = null;

  function stopAutoSit(): void {
    autoSitGen++;
    if (autoSitTimer !== null) {
      clearIntervalImpl(autoSitTimer);
      autoSitTimer = null;
    }
    autoSitCand = null;
  }

  function cancelAutoSit(): void {
    if (!autoSitArmed) return;
    const windowNumber = autoSitArmed.windowNumber;
    autoSitArmed = null;
    autoSitCand = null;
    renderer.setPerchTarget(null);
    deps.playMotion?.({ id: "drag", fade_ms: 500 });
    log.info("perch.auto_sit_cancel", { windowNumber });
  }

  /** Takes the armed auto-sit (if any) and stops the drag poll; called on release. */
  function takeAutoSit(): { windowNumber: number; charHpx: number } | null {
    const armed = autoSitArmed;
    autoSitArmed = null;
    stopAutoSit();
    return armed ? { windowNumber: armed.windowNumber, charHpx: armed.charHpx } : null;
  }

  async function autoSitTick(gen: number): Promise<void> {
    if (gen !== autoSitGen) return;
    const win = getWindow();
    const [footprint, frame] = await Promise.all([deps.footprint(), win.frame()]);
    if (gen !== autoSitGen || !footprint) return;
    const windows = await invoke("list_windows");
    if (gen !== autoSitGen) return;
    const seat = footprint.seat;
    const charHpx = footprint.box.height;

    if (autoSitArmed) {
      const target = windows.find((w) => w.windowNumber === autoSitArmed?.windowNumber);
      if (!target) {
        cancelAutoSit();
        return;
      }
      if (outsideCatchZonePx(seat, target, charHpx) > AUTO_SIT_HYSTERESIS_PX) {
        autoSitArmed.offSince ??= now();
        if (now() - autoSitArmed.offSince >= AUTO_SIT_OFF_MS) cancelAutoSit();
        return;
      }
      autoSitArmed.offSince = null;
      const edgeLocalYpx = target.y - frame.y;
      if (Math.abs(edgeLocalYpx - autoSitArmed.edgeLocalYpx) > 0.5) {
        autoSitArmed.edgeLocalYpx = edgeLocalYpx;
        renderer.setPerchTarget({ edgeLocalYpx });
      }
      return;
    }

    const targetIdx = windows.findIndex((w) => inCatchZone(seat, w, charHpx));
    const target = targetIdx < 0 ? undefined : windows[targetIdx];
    const covered =
      target !== undefined && windows.some((w, i) => i < targetIdx && containsSeat(w, seat));
    if (!target || covered) {
      autoSitCand = null;
      return;
    }
    if (autoSitCand?.windowNumber !== target.windowNumber) {
      autoSitCand = { windowNumber: target.windowNumber, since: now() };
      return;
    }
    const holdMs = deps.getAutoSitMs?.() ?? 150;
    if (now() - autoSitCand.since < holdMs) return;
    const edgeLocalYpx = target.y - frame.y;
    autoSitArmed = {
      windowNumber: target.windowNumber,
      edgeLocalYpx,
      charHpx,
      offSince: null,
    };
    autoSitCand = null;
    renderer.setPerchTarget({ edgeLocalYpx });
    deps.playMotion?.({ id: "window_sit", fade_ms: 500 });
    log.info("perch.auto_sit_arm", { windowNumber: target.windowNumber });
  }

  function startAutoSit(): void {
    if (!deps.getAutoSitMs) return;
    stopAutoSit();
    autoSitArmed = null;
    const gen = autoSitGen;
    autoSitTimer = setIntervalImpl(() => {
      if (autoSitBusy) return;
      autoSitBusy = true;
      void autoSitTick(gen)
        .catch((err) => log.warn("perch.auto_sit_tick_failed", { error: String(err) }))
        .finally(() => {
          autoSitBusy = false;
        });
    }, AUTO_SIT_POLL_MS);
  }

  /** Commit the auto-sit at release: seat taken on the armed host, no settle replay, no fall. */
  async function commitAutoSit(armed: {
    windowNumber: number;
    charHpx: number;
  }): Promise<SettleOutcome> {
    const target = (await invoke("list_windows")).find(
      (w) => w.windowNumber === armed.windowNumber,
    );
    if (!target) return { kind: "none", surface: "air" };
    // An armed drag moves the window with the cursor while the seat stays glued to the host
    // edge, so its top can end up anywhere: give it the seated figure's headroom first.
    const frame = await fitSitWindow(getWindow(), {
      hostEdgeY: target.y,
      headroomPx: (await deps.footprint())?.headroomPx ?? 0,
      liftPx: deps.getSeatLiftPx?.() ?? 0,
    });
    const edgeLocalYpx = target.y - frame.y;
    bus.push({
      source: "os_event_watcher",
      event_name: "user.window_sit_drop",
      ts: Date.now(),
      payload: {
        edge_local_ypx: edgeLocalYpx,
        app: target.ownerName,
        window_title: target.name,
      },
    });
    const windowSitCue = getGestureCues().window_sit;
    bus.push({
      source: "os_event_watcher",
      event_name: "proactive.window_sit",
      ts: Date.now(),
      payload: {
        cue_id: "window_sit",
        ...cueFields(windowSitCue, target.name),
      },
    });
    perch.arm("sit", target.windowNumber, { x: target.x, y: target.y }, armed.charHpx, "commit");
    log.info("perch.auto_sit_commit", { windowNumber: target.windowNumber });
    return {
      kind: "sit",
      app: target.ownerName,
      window_title: target.name,
      surface: surfaceOf(target),
    };
  }

  const place = createPlacement({
    footprint: deps.footprint,
    invoke,
    getWindow,
    getPeekConfig,
    stopFollow: follow.stop,
    commitSit,
    commitPeek,
  });

  async function perchTargets(): Promise<PerchTargets> {
    const windows = await invoke("list_windows");
    return {
      windows: windows.map((w) => ({
        app: w.ownerName,
        title: w.name,
        rect: { x: w.x, y: w.y, width: w.width, height: w.height },
      })),
      edges: ["left", "right"],
    };
  }

  return {
    placeOn: place,
    perchTargets,
    adoptSit: perch.adoptSit,
    armedSit: perch.armedSit,
    suspendSit: perch.suspendSit,
    resumeSit: perch.resumeSit,
    abandonSit: perch.abandonSit,
    release: perch.release,
    notePickup() {
      heldAtPickup = perch.isHeld();
      startAutoSit();
    },
    noteDragEnd() {
      stopAutoSit();
    },
    async start() {
      if (unlisten) return;
      try {
        unlisten = await listen(RELEASE_EVENT, ({ payload }) => {
          // The Threads window's drop moved no pet window; it settles in its own window.
          if (payload === THREADS_WINDOW_LABEL) return;
          const dragged = deps.wasDragging?.() ?? true;
          const autoSit = takeAutoSit();
          const failed = (err: unknown): void =>
            log.warn("release_handling_failed", { degrade: true, error: String(err) });
          // A release that fails before its settle reports the floor, so nothing waits on it forever.
          let rest: DropSettle | null = "floor";
          void (async () => {
            if (dragged && deps.onDropped) await deps.onDropped();
            const outcome = autoSit ? await commitAutoSit(autoSit) : await settle();
            // A sit a pickup cut short has no rest yet: the new drag's drop brings one.
            rest = outcome.kind === "interrupted" ? null : RESTED[outcome.kind];
            if (outcome.kind !== "interrupted") {
              const surface = outcome.kind === "none" ? "air" : outcome.surface;
              // Stay-where-dropped owns the release: only a miss with it off falls (when Falling is on).
              const willFall = outcome.kind === "none" && !isDropStayEnabled() && isFallEnabled();
              log.info("drop_settle", { mode: willFall ? "fall" : "stay", surface });
            }
            // Only the dragged window saves; every pet window still settles the release.
            if (dragged) await deps.onReleased?.();
            if (outcome.kind === "none" && !isDropStayEnabled()) await deps.onDragMiss?.();
          })()
            .catch(failed)
            .then(() => {
              if (dragged && rest) deps.onSettled?.(rest);
            })
            .catch(failed);
        });
      } catch (err) {
        log.warn("listen_subscribe_failed", { degrade: true, error: String(err) });
      }
    },
    stop() {
      stopAutoSit();
      autoSitArmed = null;
      perch.disarm();
      unlisten?.();
      unlisten = undefined;
    },
  };
}
