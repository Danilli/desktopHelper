import type { VRM } from "@pixiv/three-vrm";
import { describe, expect, it, vi } from "vitest";
import { createFaceBlink } from "../face-blink";
import { createFaceKeyLease } from "../face-key-lease";
import { createMouthLipsync } from "../mouth-lipsync";
import { mapArkitToVrmPresets, NEURO_FACE_LEASE_KEYS } from "./arkit-map";
import {
  createNeuroFace,
  NEURO_FACE_FADE_IN_MS,
  NEURO_FACE_FADE_OUT_MS,
  NEURO_FACE_MAX_STEP,
} from "./neuro-face";

function fakeVrm(
  keys: string[] = ["blink", "blinkLeft", "blinkRight", "aa", "ou", "happy", "sad", "angry"],
) {
  const expr = new Map<
    string,
    { expressionName: string; overrideBlink: string; outputWeight: number; weight: number }
  >();
  for (const k of keys) {
    expr.set(k, { expressionName: k, overrideBlink: "none", outputWeight: 0, weight: 0 });
  }
  const em = {
    expressions: [...expr.values()],
    getExpression: (k: string) => expr.get(k) ?? null,
    setValue: vi.fn((k: string, w: number) => {
      const e = expr.get(k);
      if (e) e.weight = w;
    }),
  };
  const weights = { get: (k: string) => expr.get(k)?.weight ?? 0 };
  return { vrm: { expressionManager: em } as unknown as VRM, em, weights };
}

describe("mapArkitToVrmPresets (AC-F3/F7)", () => {
  it("matches the spec table on six ARKit vectors within ±0.02", () => {
    const cases: Array<[Record<string, number>, Record<string, number>]> = [
      [{}, { blinkLeft: 0, blinkRight: 0, aa: 0, ou: 0, happy: 0, sad: 0, angry: 0 }],
      [
        { eyeBlinkLeft: 0.7, eyeBlinkRight: 0.2 },
        { blinkLeft: 0.7, blinkRight: 0.2 },
      ],
      [{ jawOpen: 1.3 }, { aa: 1 }],
      [{ mouthFunnel: 0.3, mouthPucker: 0.65 }, { ou: 0.65 }],
      [{ mouthSmileLeft: 0.8, mouthSmileRight: 0.4 }, { happy: 0.54 }],
      [
        { mouthFrownLeft: 1, mouthFrownRight: 0.5, browDownLeft: 0.5, browDownRight: 1 },
        { sad: 0.6, angry: 0.6 },
      ],
    ];
    for (const [face, expected] of cases) {
      const got = mapArkitToVrmPresets(face);
      for (const [key, value] of Object.entries(expected)) {
        expect(got[key as keyof typeof got]).toBeCloseTo(value, 2);
      }
    }
  });

  it("ignores unknown channels and non-finite values", () => {
    const got = mapArkitToVrmPresets({
      unknownChannel: 1,
      jawOpen: Number.NaN,
    } as Record<string, number>);
    expect(got.aa).toBe(0);
    expect(Object.keys(got)).toHaveLength(7);
  });
});

describe("createNeuroFace (AC-F1/F2/F6)", () => {
  it("writes mapped presets, owns the lease, and fades in at ≤0.15 per frame", () => {
    const { vrm, em, weights } = fakeVrm();
    const lease = createFaceKeyLease();
    const face = createNeuroFace({ lease });
    face.step(0.016, vrm, { eyeBlinkLeft: 1, jawOpen: 1 }, true);
    expect(face.active()).toBe(true);
    for (const key of NEURO_FACE_LEASE_KEYS) expect(lease.isLeased(key)).toBe(true);
    // While the lease is held, face-blink writes nothing to the lid set.
    const blinkWhileLeased = createFaceBlink({
      getVrm: () => vrm,
      getElapsedMs: () => 0,
      sampleFace: () => ({ nonLid: {}, lids: {}, gate: 1, comp: 0 }),
      isLeased: lease.isLeased,
    });
    blinkWhileLeased.setAmbient(1);
    blinkWhileLeased.step();
    expect(weights.get("blink")).toBe(0);
    // Lipsync leaves `aa` alone while the face layer owns it.
    const mouth = createMouthLipsync();
    mouth.setOpen(1);
    em.setValue.mockClear();
    mouth.step(0.2, em, lease.isLeased);
    expect(em.setValue).not.toHaveBeenCalledWith("aa", expect.anything());
    expect(weights.get("blinkLeft")).toBeLessThanOrEqual(NEURO_FACE_MAX_STEP);
    expect(weights.get("aa")).toBeLessThanOrEqual(NEURO_FACE_MAX_STEP);
    for (let i = 0; i < 20; i += 1) face.step(0.016, vrm, { eyeBlinkLeft: 1, jawOpen: 1 }, true);
    expect(weights.get("blinkLeft")).toBeCloseTo(1, 3);
    expect(weights.get("aa")).toBeCloseTo(1, 3);
    expect(weights.get("sad")).toBe(0);
    expect(em.setValue).toHaveBeenCalled();
  });

  it("fades out over 200 ms and releases the lease so owners write again", () => {
    const { vrm, weights } = fakeVrm();
    const lease = createFaceKeyLease();
    const face = createNeuroFace({ lease });
    for (let i = 0; i < 20; i += 1) face.step(0.016, vrm, { eyeBlinkLeft: 1 }, true);
    for (let i = 0; i < 14; i += 1) face.step(0.016, vrm, null, false);
    expect(face.active()).toBe(false);
    expect(lease.isLeased("blink")).toBe(false);
    expect(lease.isLeased("blinkLeft")).toBe(false);
    expect(weights.get("blinkLeft")).toBeLessThan(0.05);

    // After release face-blink writes the lid again.
    const blink = createFaceBlink({
      getVrm: () => vrm,
      getElapsedMs: () => 0,
      sampleFace: () => ({ nonLid: {}, lids: {}, gate: 1, comp: 0 }),
      isLeased: lease.isLeased,
    });
    blink.setAmbient(1);
    blink.step();
    expect(weights.get("blink")).toBeGreaterThan(0);
  });

  // UT-T-14 (AC-F6): enable lands inside 150–250 ms at 30 fps, disable takes 200 ms.
  it("reaches full weight within 250 ms at 30 fps and fades out in 200 ms", () => {
    const { vrm, weights } = fakeVrm();
    const face = createNeuroFace({ lease: createFaceKeyLease() });
    // 7 frames at 30 fps = 233 ms: 0.15 per frame reaches 1.0.
    for (let i = 0; i < 7; i += 1) face.step(1 / 30, vrm, { eyeBlinkLeft: 1 }, true);
    expect(weights.get("blinkLeft")).toBeCloseTo(1, 2);
    // 200 ms out: 6 frames of 33.3 ms = 200 ms, activity hits 0 and the lease is released.
    for (let i = 0; i < 6; i += 1) face.step(1 / 30, vrm, null, false);
    expect(face.active()).toBe(false);
    expect(weights.get("blinkLeft")).toBe(0);
    expect(NEURO_FACE_FADE_IN_MS).toBeGreaterThanOrEqual(150);
    expect(NEURO_FACE_FADE_IN_MS).toBeLessThanOrEqual(250);
    expect(NEURO_FACE_FADE_OUT_MS).toBe(200);
  });

  it("skips presets the model lacks", () => {
    const { vrm, em } = fakeVrm(["blinkLeft", "aa"]);
    const face = createNeuroFace({ lease: createFaceKeyLease() });
    face.step(0.2, vrm, { mouthSmileLeft: 1, mouthSmileRight: 1 }, true);
    expect(em.setValue).not.toHaveBeenCalledWith("happy", expect.anything());
  });

  // QA hook: the face layer exposes the preset weights it wrote and the ARKit vector behind them.
  it("reports written preset weights and the last ARKit channels in debug()", () => {
    const { vrm } = fakeVrm();
    const face = createNeuroFace({ lease: createFaceKeyLease() });
    expect(face.debug()).toEqual({ active: false, weights: {}, arkit: null });
    face.step(0.2, vrm, { eyeBlinkLeft: 0.8, jawOpen: 0.5 }, true);
    const dbg = face.debug();
    expect(dbg.active).toBe(true);
    // First frame moves toward the target by at most one 0.15 step.
    expect(dbg.weights.blinkLeft).toBeCloseTo(0.15, 2);
    expect(dbg.weights.aa).toBeCloseTo(0.15, 2);
    expect(dbg.arkit).toEqual({ eyeBlinkLeft: 0.8, jawOpen: 0.5 });
    for (let i = 0; i < 10; i += 1)
      face.step(1 / 30, vrm, { eyeBlinkLeft: 0.8, jawOpen: 0.5 }, true);
    expect(face.debug().weights.blinkLeft).toBeCloseTo(0.8, 2);
    face.reset();
    expect(face.debug()).toEqual({ active: false, weights: {}, arkit: null });
  });
});
