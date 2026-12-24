/**
 * Neuro-face layer: writes ARKit-mapped VRM presets with a 200 ms fade and holds the preset lease
 * while active, so face-blink, lipsync and emotion leave the leased set alone.
 */

import type { VRM } from "@pixiv/three-vrm";
import type { FaceKeyLease } from "../face-key-lease";
import { mapArkitToVrmPresets, NEURO_FACE_LEASE_KEYS, NEURO_FACE_WRITE_KEYS } from "./arkit-map";

/** Activation rise and fall time in ms (spec §4: 150–250 ms in, 200 ms out). */
export const NEURO_FACE_FADE_IN_MS = 200;
export const NEURO_FACE_FADE_OUT_MS = 200;
/** Largest per-frame change of a preset weight (spec AC-F6). */
export const NEURO_FACE_MAX_STEP = 0.15;

export interface NeuroFace {
  /**
   * Advances one frame. `enabled` is true when the face layer should own the set; `face` is the
   * producer's ARKit channels (null when unavailable).
   */
  step(dt: number, vrm: VRM, face: Readonly<Record<string, number>> | null, enabled: boolean): void;
  /** True while the layer holds the lease (including its fade-out). */
  active(): boolean;
  /** Drops the lease and remembered weights on model swap/dispose. */
  reset(): void;
  /** QA snapshot: preset weights currently written and the last ARKit channels that drove them. */
  debug(): NeuroFaceDebug;
}

export interface NeuroFaceDebug {
  active: boolean;
  /** Current weight per written preset (empty while inactive). */
  weights: Record<string, number>;
  /** Last producer ARKit channel vector the layer mapped (null when inactive). */
  arkit: Record<string, number> | null;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function createNeuroFace(deps: { lease: FaceKeyLease }): NeuroFace {
  const { lease } = deps;
  let leaseHeld = false;
  let activity = 0;
  let current: Record<string, number> = {};
  let lastArkit: Record<string, number> | null = null;

  function takeLease(): void {
    if (leaseHeld) return;
    lease.acquire(NEURO_FACE_LEASE_KEYS);
    leaseHeld = true;
  }

  function releaseLease(): void {
    if (!leaseHeld) return;
    lease.release();
    leaseHeld = false;
  }

  function readModelWeights(vrm: VRM): void {
    const em = vrm.expressionManager;
    current = {};
    for (const key of NEURO_FACE_WRITE_KEYS) {
      const expression = em?.getExpression(key);
      current[key] = expression ? clamp01(expression.weight ?? 0) : 0;
    }
  }

  return {
    step(dt, vrm, face, enabled) {
      const em = vrm.expressionManager;
      if (!em) return;
      if (enabled) {
        if (!leaseHeld) {
          takeLease();
          readModelWeights(vrm);
        }
        activity = clamp01(activity + (dt * 1000) / NEURO_FACE_FADE_IN_MS);
      } else {
        if (!leaseHeld) return;
        activity = clamp01(activity - (dt * 1000) / NEURO_FACE_FADE_OUT_MS);
      }

      const target = enabled && face ? mapArkitToVrmPresets(face) : null;
      if (target && face) lastArkit = { ...face };
      const fadingOut = !enabled && activity <= 0;
      for (const key of NEURO_FACE_WRITE_KEYS) {
        if (!em.getExpression(key)) continue;
        const desired = target ? target[key] : 0;
        const from = current[key] ?? 0;
        const blended = from + (desired - from) * activity;
        const step = Math.max(-NEURO_FACE_MAX_STEP, Math.min(NEURO_FACE_MAX_STEP, blended - from));
        // The last fade-out frame lands exactly on the target (0): at 30 fps the 200 ms fall is
        // 6 frames while 1.0 needs 7 steps of 0.15, so a capped step alone would leave a residue
        // stuck on the model once the lease is released (AC-F2).
        const next = fadingOut ? clamp01(desired) : clamp01(from + step);
        current[key] = next;
        em.setValue(key, next);
      }

      if (!enabled && activity <= 0) {
        // The next frame belongs to emotion/lipsync/face-blink again.
        releaseLease();
        current = {};
        lastArkit = null;
      }
    },
    active() {
      return leaseHeld;
    },
    reset() {
      releaseLease();
      activity = 0;
      current = {};
      lastArkit = null;
    },
    debug() {
      return {
        active: leaseHeld,
        weights: { ...current },
        arkit: lastArkit ? { ...lastArkit } : null,
      };
    },
  };
}
