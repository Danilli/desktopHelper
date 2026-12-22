/**
 * cover-rescue — what she does when the foreground window covers her seat: peek out from
 * behind it, wait for the user to stop typing, nudge the window sideways, sit back down.
 *
 * perch-watch owns the "seat is covered" fact and asks `handle` once the debounce has passed.
 * `hold` means the rescue owns the seat now (the poll keeps quiet); `fall` means it declined
 * and the seat is lost the way it always was. A rescue that fails half way calls `giveUp`,
 * which is that same loss. Peeking only plays the clip: the seat pin stays, so the character
 * does not move and no peek target is set.
 *
 * Tauri calls, the renderer and the clock are injected, so the module is unit-testable.
 */

import type { PeekConfig, WindowSugarConfig } from "../../../../config/validators/avatar/types";
import type { ScreenPoint, ScreenRect, WindowRect } from "../../../../contract";
import type { ReadFootprint } from "../../../../io/window/geometry/footprint";
import { containsSeat, MOVE_TH, PERCH_MOTION_ID } from "../../../../io/window/geometry/perch";
import {
  monitorAtLogical,
  type ScreenMonitor,
} from "../../../../io/window/geometry/screen-geometry";
import { createLogger } from "../../../../logger";

const log = createLogger("cover-rescue");

/** Beat between the cover being confirmed and the peek starting. */
const PRE_PEEK_MS = 250;
/** How often the input pause is re-read while the user types. */
const IDLE_POLL_MS = 100;
/** The user typing for this long after the peek starts ends the rescue; she falls as before. */
const MAX_INPUT_WAIT_MS = 8000;
/** The window slides in this many steps over {@link PUSH_MS}. */
const PUSH_STEPS = 5;
const PUSH_MS = 180;
/** At most this many pushes in {@link STORM_WINDOW_MS}, whichever window. */
const MAX_PUSHES = 3;
const STORM_WINDOW_MS = 60_000;
/** The pushed window must keep at least this share of its width on the monitor. */
const KEEP_ON_MONITOR_FRAC = 0.5;
const SIT_FADE_MS = 700;
/** Spacing of the `wait_input` log while the user types. */
const WAIT_LOG_MS = 2000;
/** A far cover is pushed away in a series of at most this many full steps. */
const MAX_SERIES_STEPS = 12;
/**
 * After a rescue ends, her pose is still coming back from the peek (the sit clip fades in over
 * {@link SIT_FADE_MS}) and the poll reads her live seat. A "covered" reading in this time is her
 * own pose, not a new cover. Longer than the fade plus one poll.
 */
const SETTLE_MS = 1500;

/** Why a rescue declined or stopped. The first twelve are the documented `window_sugar.skipped` reasons. */
export type SkipReason =
  | "disabled"
  | "not_foreground"
  | "fullscreen"
  | "maximized"
  | "own_window"
  | "cooldown"
  | "typing"
  | "too_far"
  | "off_screen"
  | "denied"
  | "unsupported"
  | "no_room"
  | "topmost"
  | "rate_limit"
  | "moved"
  | "gone"
  | "failed"
  | "series_limit";

type PlanConfig = Pick<WindowSugarConfig, "push_min_px" | "push_max_px" | "push_margin_px">;

export type PushPlan =
  | { direction: 1 | -1; dx: number; needed: number }
  | { skip: "too_far" | "off_screen" };

/**
 * Which way and how far to push the covering window so her seat is free again.
 *
 * She is in one half of the window and pushes it out of the way toward the other side: from
 * the left half it goes right, from the right half left, and from the exact middle toward the
 * side with more room on the monitor. The distance is her seat's distance to the edge it moves
 * past, plus a margin, held within [push_min_px, push_max_px]. A window that needs more than
 * the maximum is left alone, and so is one the push would carry more than half off the monitor.
 */
export function planCoverPush(input: {
  seat: ScreenPoint;
  covering: ScreenRect;
  monitors: ScreenMonitor[];
  cfg: PlanConfig;
}): PushPlan {
  const { seat, covering: c, monitors, cfg } = input;
  const monitor = monitorAtLogical(monitors, seat.x, seat.y);
  const center = c.x + c.width / 2;
  let direction: 1 | -1;
  if (seat.x !== center) {
    direction = seat.x < center ? 1 : -1;
  } else {
    const wa = monitor?.workArea;
    const roomRight = wa ? wa.x + wa.width - (c.x + c.width) : 0;
    const roomLeft = wa ? c.x - wa.x : 0;
    direction = roomRight >= roomLeft ? 1 : -1;
  }
  const distance = direction === 1 ? seat.x - c.x : c.x + c.width - seat.x;
  const needed = Math.round(Math.abs(distance) + cfg.push_margin_px);
  if (needed > cfg.push_max_px) return { skip: "too_far" };
  const dx = Math.min(cfg.push_max_px, Math.max(cfg.push_min_px, needed));
  if (!monitor) return { skip: "off_screen" };
  if (!staysOnMonitor(c, direction * dx, monitor)) return { skip: "off_screen" };
  return { direction, dx: direction * dx, needed };
}

/** Whether `c`, moved `dx` sideways, keeps at least half of its width on `monitor`. */
function staysOnMonitor(c: ScreenRect, dx: number, monitor: ScreenMonitor): boolean {
  const left = c.x + dx;
  const wa = monitor.workArea;
  const visible = Math.max(0, Math.min(left + c.width, wa.x + wa.width) - Math.max(left, wa.x));
  return visible >= KEEP_ON_MONITOR_FRAC * c.width;
}

/** The foreground window with the facts a push is gated on (the Rust `foreground_window` payload). */
export interface ForegroundWindow extends WindowRect {
  maximized: boolean;
  topmost: boolean;
  fullscreen: boolean;
}

/** Tauri `invoke`, for the four commands the rescue uses. */
export type RescueInvoke = (
  cmd: "foreground_window" | "os_idle_ms" | "window_bounds" | "move_window_horiz",
  args?: { windowNumber: number; dx?: number },
) => Promise<unknown>;

export interface CoverContext {
  /** The window she sits on. */
  hostWindowNumber: number;
  seat: ScreenPoint;
  /** Every window in front of the host that contains the seat, front-most first. */
  covering: WindowRect[];
  /** The rescue failed half way: lose the seat the way a cover always did. */
  giveUp: () => void;
}

export type CoverVerdict = "hold" | "fall";

export interface CoverRescue {
  /** The config and the user's switch both allow a rescue; perch-watch waits longer for a cover when so. */
  enabled(): boolean;
  /** A rescue runs, or ended so lately that her pose has not come back from the peek. */
  busy(): boolean;
  /** A covered seat survived the debounce. Resolves quickly: `hold` when the rescue runs on its own. */
  handle(ctx: CoverContext): Promise<CoverVerdict>;
  /** The seat is gone or suspended: stop at the next beat, touching nothing more. */
  cancel(): void;
}

export interface CoverRescueDeps {
  invoke: RescueInvoke;
  getConfig: () => WindowSugarConfig;
  /** The user's switch (`yui.window-sugar`). */
  isEnabled: () => boolean;
  getPeekConfig: () => PeekConfig;
  footprint: ReadFootprint;
  listMonitors: () => Promise<ScreenMonitor[]>;
  playMotion: (signal: { id: string; mirror?: boolean; fade_ms?: number }) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;

const sleepFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The skip reason a failed `move_window_horiz` reports. */
function moveFailure(err: unknown): SkipReason {
  const code = String(err);
  if (code.includes("denied")) return "denied";
  if (code.includes("unsupported")) return "unsupported";
  if (code.includes("maximized")) return "maximized";
  if (code.includes("topmost")) return "topmost";
  if (code.includes("own")) return "own_window";
  if (code.includes("gone") || code.includes("minimized")) return "gone";
  return "failed";
}

/** A cover the rescue declines, with what it saw. */
interface Declined {
  skip: SkipReason;
  detail?: Record<string, unknown>;
}

interface Gate {
  target: ForegroundWindow;
  /** Near: one push of `plan.dx` after a peek. */
  plan?: Extract<PushPlan, { dx: number }>;
  /** Far: her seat is further from the edge than one push reaches, so the window is pushed in a series. */
  far?: { direction: 1 | -1 };
}

/** The side of the window whose edge is nearer her seat: the window goes the other way, past her. */
export function farDirection(seat: ScreenPoint, c: ScreenRect): 1 | -1 {
  return seat.x - c.x <= c.x + c.width - seat.x ? 1 : -1;
}

export function createCoverRescue(deps: CoverRescueDeps): CoverRescue {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? sleepFor;
  /** Bumped by every start and cancel; a step that finds it changed stops touching anything. */
  let gen = 0;
  let active: number | null = null;
  let settleUntil = 0;
  const pushedAt = new Map<number, number>();
  let pushTimes: number[] = [];
  /** Keep at most ~64 window ids; drop entries older than a minute when the map grows. */
  const PUSHED_AT_MAX = 64;
  function markPushed(windowNumber: number, at: number): void {
    pushedAt.set(windowNumber, at);
    if (pushedAt.size <= PUSHED_AT_MAX) return;
    for (const [id, when] of pushedAt) {
      if (id !== windowNumber && at - when > 60_000) pushedAt.delete(id);
    }
  }

  async function idleMs(): Promise<number> {
    const idle = await deps.invoke("os_idle_ms");
    return typeof idle === "number" ? idle : Number.POSITIVE_INFINITY;
  }

  async function foreground(): Promise<ForegroundWindow | null> {
    return ((await deps.invoke("foreground_window")) as ForegroundWindow | null) ?? null;
  }

  /** The reason this cover must not be rescued, or the target and plan. */
  async function gate(ctx: CoverContext, cfg: WindowSugarConfig): Promise<Gate | Declined> {
    if (!cfg.push_enabled) return { skip: "disabled", detail: { pushEnabled: false } };
    const top = ctx.covering[0];
    if (!top) return { skip: "not_foreground", detail: { covering: 0 } };
    if (top.threadsWindow) return { skip: "own_window", detail: { top: top.windowNumber } };
    const fg = await foreground();
    if (!fg || fg.windowNumber !== top.windowNumber) {
      return {
        skip: "not_foreground",
        detail: {
          foreground: fg ? fg.windowNumber : null,
          foregroundOwner: fg?.ownerName ?? null,
          top: top.windowNumber,
          topOwner: top.ownerName,
          covering: ctx.covering.length,
        },
      };
    }
    if (fg.fullscreen) return { skip: "fullscreen" };
    if (fg.maximized) return { skip: "maximized" };
    if (fg.topmost) return { skip: "topmost" };
    const t = now();
    const last = pushedAt.get(fg.windowNumber);
    if (last !== undefined && t - last < cfg.push_cooldown_ms) return { skip: "cooldown" };
    pushTimes = pushTimes.filter((at) => t - at < STORM_WINDOW_MS);
    if (pushTimes.length >= MAX_PUSHES) return { skip: "rate_limit" };
    const plan = planCoverPush({
      seat: ctx.seat,
      covering: fg,
      monitors: await deps.listMonitors(),
      cfg,
    });
    if ("skip" in plan) {
      // Further than one push reaches: no peek, a series of full pushes (Dani, 21.12).
      if (plan.skip === "too_far")
        return { target: fg, far: { direction: farDirection(ctx.seat, fg) } };
      return {
        skip: plan.skip,
        detail: {
          seatX: Math.round(ctx.seat.x),
          winX: Math.round(fg.x),
          winWidth: Math.round(fg.width),
        },
      };
    }
    return { target: fg, plan };
  }

  /** Sleeps; false when the rescue was cancelled meanwhile. */
  async function pause(token: number, ms: number): Promise<boolean> {
    await sleep(ms);
    return token === gen;
  }

  function release(token: number): void {
    if (active === token) active = null;
  }

  function skipped(
    reason: SkipReason,
    windowNumber: number,
    detail?: Record<string, unknown>,
  ): void {
    log.warn("window_sugar.skipped", { reason, windowNumber, ...detail });
  }

  /** Slides the window `dx` points in {@link PUSH_STEPS} eased steps; returns where it ended. */
  async function slide(
    token: number,
    windowNumber: number,
    from: number,
    dx: number,
  ): Promise<
    { ok: true; cancelled?: boolean } | { ok: false; reason: SkipReason; moved: boolean }
  > {
    let applied = 0;
    for (let i = 1; i <= PUSH_STEPS; i++) {
      const cumulative = Math.round(dx * easeOutCubic(i / PUSH_STEPS));
      const step = cumulative - applied;
      if (step !== 0) {
        let bounds: WindowRect;
        try {
          bounds = (await deps.invoke("move_window_horiz", {
            windowNumber,
            dx: step,
          })) as WindowRect;
        } catch (err) {
          return { ok: false, reason: moveFailure(err), moved: applied !== 0 };
        }
        if (token !== gen) return { ok: true };
        applied = cumulative;
        // The user grabbed the window mid-slide: leave it where it is.
        if (Math.abs(bounds.x - (from + applied)) > MOVE_TH) {
          log.warn("window_sugar.push_cancelled", { windowNumber, at_px: Math.round(bounds.x) });
          return { ok: true, cancelled: true };
        }
      }
      if (i < PUSH_STEPS && !(await pause(token, PUSH_PER_STEP_MS))) return { ok: true };
    }
    return { ok: true };
  }

  /** Waits for a pause in the user's input; no wait at all when it is already quiet. */
  async function waitQuiet(
    token: number,
    windowNumber: number,
    cfg: WindowSugarConfig,
  ): Promise<"quiet" | "cancelled" | "typing"> {
    const startedAt = now();
    let lastLog = Number.NEGATIVE_INFINITY;
    for (;;) {
      const idle = await idleMs();
      if (token !== gen) return "cancelled";
      if (idle >= cfg.input_quiet_ms) return "quiet";
      const elapsed = now() - startedAt;
      if (elapsed - lastLog >= WAIT_LOG_MS) {
        lastLog = elapsed;
        log.warn("window_sugar.wait_input", { windowNumber, idleMs: Math.round(idle) });
      }
      if (elapsed >= MAX_INPUT_WAIT_MS) return "typing";
      if (!(await pause(token, IDLE_POLL_MS))) return "cancelled";
    }
  }

  /**
   * A cover whose edge is further than one push reaches: no peek, since nothing of her shows,
   * and the window is pushed at full step, again and again with no pause, until her seat is
   * clear of it. The series stops when the window stops moving, would leave the monitor, is no
   * longer the foreground window, or after {@link MAX_SERIES_STEPS} steps. It counts as one push
   * for the cooldown and the 3-per-minute limit, whatever its length.
   */
  async function runFar(
    token: number,
    ctx: CoverContext,
    cfg: WindowSugarConfig,
    target: ForegroundWindow,
    direction: 1 | -1,
  ): Promise<void> {
    const windowNumber = target.windowNumber;
    // The user is still typing into that window: it waits for the pause, as a near cover does.
    const quiet = await waitQuiet(token, windowNumber, cfg);
    if (quiet === "cancelled") return;
    if (quiet === "typing") {
      skipped("typing", windowNumber);
      ctx.giveUp();
      return;
    }
    pushTimes.push(now());
    let pushCount = 0;
    let freed = false;
    let stop: SkipReason | null = null;
    for (let i = 1; i <= MAX_SERIES_STEPS; i++) {
      const fg = await foreground();
      if (token !== gen) return;
      const footprint = await deps.footprint();
      if (token !== gen) return;
      const seat = footprint?.seat ?? ctx.seat;
      if (!fg || fg.windowNumber !== windowNumber) {
        stop = "not_foreground";
        break;
      }
      if (!containsSeat(fg, seat)) {
        freed = true;
        break;
      }
      if (fg.maximized || fg.fullscreen) {
        stop = fg.maximized ? "maximized" : "fullscreen";
        break;
      }
      const monitor = monitorAtLogical(await deps.listMonitors(), seat.x, seat.y);
      if (token !== gen) return;
      const distance = direction === 1 ? seat.x - fg.x : fg.x + fg.width - seat.x;
      const needed = Math.round(Math.abs(distance) + cfg.push_margin_px);
      const dx = direction * Math.min(cfg.push_max_px, Math.max(cfg.push_min_px, needed));
      if (!monitor || !staysOnMonitor(fg, dx, monitor)) {
        stop = "off_screen";
        break;
      }
      pushCount++;
      log.warn("window_sugar.push", {
        windowNumber,
        dx,
        needed,
        direction,
        step: i,
        n: MAX_SERIES_STEPS,
        reason: "far",
      });
      const slid = await slide(token, windowNumber, fg.x, dx);
      if (token !== gen) return;
      if (!slid.ok) {
        stop = slid.reason;
        break;
      }
      if (slid.cancelled) {
        stop = "moved";
        break;
      }
      const after = (await deps.invoke("window_bounds", { windowNumber })) as WindowRect | null;
      if (token !== gen) return;
      if (!after) {
        stop = "gone";
        break;
      }
      // The OS left it where it was: a screen edge or a window that does not move.
      if (Math.abs(after.x - fg.x) < Math.abs(dx) / 2) {
        stop = "off_screen";
        break;
      }
      if (!containsSeat(after, seat)) {
        freed = true;
        break;
      }
      if (i === MAX_SERIES_STEPS) stop = "series_limit";
    }
    markPushed(windowNumber, now());
    log.warn("window_sugar.released", { windowNumber, pushCount, freed, stop });
    // No peek was played, so the sit clip is still the one on her: nothing to restore.
    if (freed) return;
    skipped(stop ?? "failed", windowNumber, { pushCount });
    ctx.giveUp();
  }

  async function run(
    token: number,
    ctx: CoverContext,
    cfg: WindowSugarConfig,
    first: Gate,
  ): Promise<void> {
    const windowNumber = first.target.windowNumber;
    log.warn("window_sugar.cover_detected", {
      windowNumber: ctx.hostWindowNumber,
      seat: { x: Math.round(ctx.seat.x), y: Math.round(ctx.seat.y) },
      covering: {
        windowNumber,
        x: Math.round(first.target.x),
        y: Math.round(first.target.y),
        width: Math.round(first.target.width),
        height: Math.round(first.target.height),
      },
      foreground: true,
    });
    if (first.far) {
      await runFar(token, ctx, cfg, first.target, first.far.direction);
      return;
    }
    const nearPlan = first.plan;
    if (!nearPlan) return;
    if (!(await pause(token, PRE_PEEK_MS))) return;

    const side = nearPlan.direction === 1 ? "left" : "right";
    const mirror = side === deps.getPeekConfig().mirror_side;
    deps.playMotion({ id: "peek", mirror });
    log.warn("window_sugar.peek_start", { windowNumber, side, mirror });
    const peekedAt = now();

    // The window moves only in a pause of the user's input, and not before the peek has read.
    let lastWaitLog = Number.NEGATIVE_INFINITY;
    for (;;) {
      const idle = await idleMs();
      if (token !== gen) return;
      const elapsed = now() - peekedAt;
      const quiet = idle >= cfg.input_quiet_ms;
      if (quiet && elapsed >= cfg.push_delay_ms) break;
      if (!quiet) {
        if (elapsed - lastWaitLog >= WAIT_LOG_MS) {
          lastWaitLog = elapsed;
          log.warn("window_sugar.wait_input", { windowNumber, idleMs: Math.round(idle) });
        }
        if (elapsed >= MAX_INPUT_WAIT_MS) {
          skipped("typing", windowNumber);
          ctx.giveUp();
          return;
        }
      }
      if (!(await pause(token, IDLE_POLL_MS))) return;
    }

    // The window may have changed during the peek: read it again before touching it. Her own
    // seat is not read again. The peek clip moves her body, so a footprint taken now is the peek
    // pose, far from the edge the plan is measured against; the seat at the cover is the one
    // that matters, because the window goes back to the sitting pose after the push.
    const fg = await foreground();
    if (token !== gen) return;
    const seat = ctx.seat;
    if (!fg || fg.windowNumber !== windowNumber) {
      skipped("not_foreground", windowNumber);
      ctx.giveUp();
      return;
    }
    if (!containsSeat(fg, seat)) {
      // It left on its own: nothing to push.
      deps.playMotion({ id: PERCH_MOTION_ID, fade_ms: SIT_FADE_MS });
      return;
    }
    if (fg.maximized || fg.fullscreen || Math.abs(fg.x - first.target.x) > MOVE_TH) {
      skipped(fg.maximized ? "maximized" : fg.fullscreen ? "fullscreen" : "moved", windowNumber);
      ctx.giveUp();
      return;
    }
    const plan = planCoverPush({
      seat,
      covering: fg,
      monitors: await deps.listMonitors(),
      cfg,
    });
    if (token !== gen) return;
    if ("skip" in plan) {
      skipped(plan.skip, windowNumber);
      ctx.giveUp();
      return;
    }

    const pushedTime = now();
    markPushed(windowNumber, pushedTime);
    pushTimes.push(pushedTime);
    log.warn("window_sugar.push", {
      windowNumber,
      dx: plan.dx,
      needed: plan.needed,
      direction: plan.direction,
    });
    const slid = await slide(token, windowNumber, fg.x, plan.dx);
    if (token !== gen) return;
    if (!slid.ok && !slid.moved) {
      skipped(slid.reason, windowNumber);
      ctx.giveUp();
      return;
    }

    const after = (await deps.invoke("window_bounds", { windowNumber })) as WindowRect | null;
    if (token !== gen) return;
    const coveredAfter = after ? containsSeat(after, seat) : false;
    log.warn("window_sugar.push_verified", {
      windowNumber,
      x_before: Math.round(fg.x),
      x_after: after ? Math.round(after.x) : null,
      covered_after: coveredAfter,
    });
    if (coveredAfter) {
      ctx.giveUp();
      return;
    }
    const left = cfg.peek_ms - (now() - peekedAt);
    if (left > 0 && !(await pause(token, left))) return;
    deps.playMotion({ id: PERCH_MOTION_ID, fade_ms: SIT_FADE_MS });
  }

  return {
    enabled() {
      return deps.getConfig().enabled && deps.isEnabled();
    },
    busy() {
      return active !== null || now() < settleUntil;
    },
    async handle(ctx) {
      const cfg = deps.getConfig();
      if (!cfg.enabled || !deps.isEnabled()) {
        skipped("disabled", ctx.covering[0]?.windowNumber ?? ctx.hostWindowNumber, {
          config: cfg.enabled,
          userSwitch: deps.isEnabled(),
        });
        return "fall";
      }
      if (active !== null) return "hold";
      const token = ++gen;
      active = token;
      let verdict: Gate | Declined;
      try {
        verdict = await gate(ctx, cfg);
      } catch (err) {
        log.warn("window_sugar.probe_failed", { degrade: true, error: String(err) });
        release(token);
        return "fall";
      }
      // The seat went away while the probes ran: whoever cancelled owns what happens next.
      if (token !== gen) return "hold";
      if ("skip" in verdict) {
        skipped(
          verdict.skip,
          ctx.covering[0]?.windowNumber ?? ctx.hostWindowNumber,
          verdict.detail,
        );
        release(token);
        // A cover back within the cooldown of our own push is that push's tail, or a second drag
        // of the same window. Falling would undo a push that worked, so she stays seated and the
        // poll asks again; once the 5 s are over the same cover is pushed again.
        return verdict.skip === "cooldown" ? "hold" : "fall";
      }
      void run(token, ctx, cfg, verdict)
        .catch((err) => {
          log.warn("window_sugar.run_failed", { degrade: true, error: String(err) });
          if (token === gen) ctx.giveUp();
        })
        .finally(() => {
          if (token === gen) settleUntil = now() + SETTLE_MS;
          release(token);
        });
      return "hold";
    },
    cancel() {
      gen++;
      active = null;
      settleUntil = 0;
    },
  };
}

const PUSH_PER_STEP_MS = Math.round(PUSH_MS / PUSH_STEPS);
