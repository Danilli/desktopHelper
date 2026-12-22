import { describe, expect, it, vi } from "vitest";
import type { PeekConfig } from "../../config/validators/avatar/types";
import type { ControlEnvelope } from "../../contract";
import type { FaceLease, RenderMotionSignal } from "../../renderer";
import type { BusEnvelope } from "../core/event-bus";
import { createTier1Render, type Tier1RenderDeps } from "./render";

const PEEK_CONFIG: PeekConfig = {
  side_out_frac: 0.28,
  side_in_frac: 0.23,
  inset_frac: 0.12,
  mirror_side: "right",
};

const noopLog: Tier1RenderDeps["log"] = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

function harness(opts: { dropsMotion?: boolean; seatLiftPx?: number } = {}) {
  let current: { id: string; vrma_path: string; kind: "oneshot" } | null = null;
  const applyDirective = vi.fn((env: ControlEnvelope): FaceLease | null => {
    if (!opts.dropsMotion && env.motion) {
      current = {
        id: env.motion.id,
        vrma_path: `/motions/${env.motion.id}.vrma`,
        kind: "oneshot",
      };
    }
    return env.emotion ? ({ release: vi.fn(), releaseAfterHold: vi.fn() } as FaceLease) : null;
  });
  const renderer: Tier1RenderDeps["renderer"] = {
    applyDirective,
    setPerchTarget: vi.fn(),
    setPeekTarget: vi.fn(),
    playMotion: vi.fn((_motion: RenderMotionSignal | null) => null),
    getCurrentMotion: () => current,
  };
  const render = createTier1Render({
    renderer,
    peekConfig: () => PEEK_CONFIG,
    ...(opts.seatLiftPx !== undefined ? { seatLiftPx: () => opts.seatLiftPx as number } : {}),
    log: noopLog,
  });
  return { render, applyDirective, renderer };
}

function env(over: Partial<BusEnvelope> & Pick<BusEnvelope, "event_name">): BusEnvelope {
  return { source: "os_event_watcher", ts: 1_000, ...over };
}

describe("createTier1Render — realized reactions", () => {
  it("returns the face shown and the motion started for a region tap", () => {
    const h = harness();

    const realized = h.render.render(
      env({
        event_name: "user.tap_region",
        payload: { motion_id: "shy", emotion_id: "embarrassed" },
      }),
    );

    expect(realized).toEqual({ face: "embarrassed", motion: "shy" });
  });

  it("omits the motion when a held posture drops it and still reports the face", () => {
    const h = harness({ dropsMotion: true });

    const realized = h.render.render(
      env({
        event_name: "user.tap_region",
        payload: { motion_id: "shy", emotion_id: "relaxed" },
      }),
    );

    expect(realized).toEqual({ face: "relaxed" });
  });

  it("carries the pat's realized face and motion from its start to its end", () => {
    const h = harness();

    const started = h.render.render(
      env({
        event_name: "user.pat_start",
        ts: 1_000,
        payload: { motion_id: "head_pat", emotion_id: "relaxed" },
      }),
    );
    expect(started).toEqual({ face: "relaxed", motion: "head_pat" });

    const ended = h.render.render(env({ event_name: "user.pat_end", ts: 2_000 }));
    expect(ended).toEqual({ face: "relaxed", motion: "head_pat" });

    const next = h.render.render(env({ event_name: "user.pat_end", ts: 3_000 }));
    expect(next).toEqual({});
  });

  it("returns an empty record for an event that renders nothing", () => {
    const h = harness();

    expect(h.render.render(env({ event_name: "user.tap" }))).toEqual({});
  });
});

describe("createTier1Render — seat lift", () => {
  it("sets the perch pin on the edge when no lift is supplied", () => {
    const h = harness();
    h.render.render(env({ event_name: "user.window_sit_drop", payload: { edge_local_ypx: 120 } }));
    expect(h.renderer.setPerchTarget).toHaveBeenCalledWith({ edgeLocalYpx: 120 });
  });

  it("subtracts the rounded seat lift from the edge", () => {
    const h = harness({ seatLiftPx: 8 });
    h.render.render(env({ event_name: "user.window_sit_drop", payload: { edge_local_ypx: 120 } }));
    expect(h.renderer.setPerchTarget).toHaveBeenCalledWith({ edgeLocalYpx: 112 });

    // 75% avatar scale: 8 × 0.75 = 6 px.
    const h2 = harness({ seatLiftPx: 6 });
    h2.render.render(env({ event_name: "avatar.window_sit", payload: { edge_local_ypx: 120 } }));
    expect(h2.renderer.setPerchTarget).toHaveBeenCalledWith({ edgeLocalYpx: 114 });
  });

  it("rounds a fractional lift", () => {
    const h = harness({ seatLiftPx: 7.6 });
    h.render.render(env({ event_name: "user.window_sit_drop", payload: { edge_local_ypx: 120 } }));
    expect(h.renderer.setPerchTarget).toHaveBeenCalledWith({ edgeLocalYpx: 112 });
  });
});
