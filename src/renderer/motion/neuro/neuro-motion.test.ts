import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { NeuroPoseRead, PoseFrame } from "../../../contract/openani";
import { createFaceKeyLease } from "../../expression/face-key-lease";
import { createNeuroFace } from "../../expression/neuro-face/neuro-face";
import {
  blendQuaternion,
  createNeuroLayer,
  isProtectedNeuroBone,
  NEURO_MAX_ERRORS,
  nextNeuroWeight,
  poseFreshness,
} from "./neuro-motion";

function fakeVrm(bones: string[]) {
  const nodes = new Map<string, THREE.Object3D>();
  for (const name of bones) nodes.set(name, new THREE.Object3D());
  const humanoid = { getNormalizedBoneNode: (name: string) => nodes.get(name) ?? null };
  return {
    vrm: {
      humanoid,
      expressionManager: { getExpression: () => null, setValue: vi.fn() },
    } as unknown as VRM,
    nodes,
  };
}

function pose(rotations: PoseFrame["rotations"], face: Record<string, number> = {}): PoseFrame {
  return { time_ms: 100, rotations, face, support: 0, hem_contact: false, received_at_ms: 1 };
}

function readerFor(read: NeuroPoseRead): { read: () => NeuroPoseRead } {
  return { read: () => read };
}

const identity: [number, number, number, number] = [0, 0, 0, 1];
const q90: [number, number, number, number] = [0, Math.SQRT1_2, 0, Math.SQRT1_2];

describe("neuro-motion helpers", () => {
  it("guards hips, legs, feet, toes and eyes", () => {
    void identity;
    for (const name of [
      "hips",
      "leftUpperLeg",
      "rightLowerLeg",
      "leftFoot",
      "rightToes",
      "leftEye",
      "spine",
    ]) {
      expect(isProtectedNeuroBone(name)).toBe(name !== "spine");
    }
  });

  it("ramps w over 300 ms in and 200 ms out, clamped to [0,1]", () => {
    expect(nextNeuroWeight(0, 1, 300)).toBeCloseTo(1, 5);
    expect(nextNeuroWeight(1, 0, 200)).toBeCloseTo(0, 5);
    expect(nextNeuroWeight(0, 1, 10000)).toBe(1);
    expect(nextNeuroWeight(1, 0, 10000)).toBe(0);
  });

  it("classifies freshness at 500 and 1500 ms", () => {
    expect(poseFreshness(499)).toBe("fresh");
    expect(poseFreshness(500)).toBe("hold");
    expect(poseFreshness(1500)).toBe("stale");
  });

  it("slerps by w and treats q and -q equivalently", () => {
    const from = new THREE.Quaternion();
    const to = new THREE.Quaternion(0, 1, 0, 0); // 180°
    const out = new THREE.Quaternion();
    blendQuaternion(from, to, 0.5, Math.PI, out);
    expect(out.angleTo(from)).toBeCloseTo(Math.PI / 2, 3);
    const neg = new THREE.Quaternion(0, -1, 0, 0);
    blendQuaternion(from, neg, 0.5, Math.PI, out);
    expect(out.angleTo(from)).toBeCloseTo(Math.PI / 2, 3);
  });

  it("caps the per-frame angular step at the limit", () => {
    const from = new THREE.Quaternion();
    const to = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 1.5);
    const out = new THREE.Quaternion();
    blendQuaternion(from, to, 0.9, 0.2, out);
    expect(out.angleTo(from)).toBeCloseTo(0.2, 5);
  });
});

describe("createNeuroLayer", () => {
  it("leaves bones bit-exact when w = 0", () => {
    const { vrm, nodes } = fakeVrm(["spine"]);
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => true,
    });
    layer.setReader(
      readerFor({ pose: null, age_ms: 9999, ready: false, face_ready: false, face_enabled: false }),
    );
    const before = nodes.get("spine")!.quaternion.clone();
    layer.step({ vrm, dt: 1 / 30 });
    expect(nodes.get("spine")!.quaternion.equals(before)).toBe(true);
  });

  it("ramps to the producer rotation and never touches protected bones", () => {
    const { vrm, nodes } = fakeVrm(["spine", "hips", "leftUpperLeg", "leftEye"]);
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => true,
    });
    layer.setReader(
      readerFor({
        pose: pose({ spine: q90, hips: q90, leftUpperLeg: q90, leftEye: q90, tail: q90 }),
        age_ms: 0,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    );
    const base = nodes.get("hips")!.quaternion.clone();
    for (let i = 0; i < 12; i += 1) {
      // The mixer writes the VRMA baseline every frame before the layer runs.
      nodes.get("spine")!.quaternion.identity();
      nodes.get("hips")!.quaternion.identity();
      nodes.get("leftUpperLeg")!.quaternion.identity();
      nodes.get("leftEye")!.quaternion.identity();
      layer.step({ vrm, dt: 1 / 30 });
    }
    expect(layer.weight()).toBeCloseTo(1, 2);
    expect(nodes.get("hips")!.quaternion.equals(base)).toBe(true);
    expect(nodes.get("leftUpperLeg")!.quaternion.equals(base)).toBe(true);
    expect(nodes.get("leftEye")!.quaternion.equals(base)).toBe(true);
    const angle = nodes.get("spine")!.quaternion.angleTo(new THREE.Quaternion(...q90));
    expect(angle).toBeLessThan(0.02);
    layer.restore();
    expect(nodes.get("spine")!.quaternion.equals(new THREE.Quaternion())).toBe(true);
  });

  it("falls back when motion-controller leaves the ambient idle baseline", () => {
    let idle = true;
    const { vrm } = fakeVrm(["spine"]);
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => idle,
    });
    layer.setReader(
      readerFor({
        pose: pose({ spine: q90 }),
        age_ms: 0,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    );
    for (let i = 0; i < 12; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBeCloseTo(1, 2);
    idle = false;
    for (let i = 0; i < 7; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBe(0);
  });

  it("holds a 500-1500 ms frame and drops after 1500 ms", () => {
    const { vrm } = fakeVrm(["spine"]);
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => true,
    });
    layer.setReader(
      readerFor({
        pose: pose({ spine: q90 }),
        age_ms: 0,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    );
    for (let i = 0; i < 12; i += 1) layer.step({ vrm, dt: 1 / 30 });
    const full = layer.weight();
    layer.setReader(
      readerFor({
        pose: pose({ spine: q90 }),
        age_ms: 900,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    );
    layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBe(full);
    layer.setReader(
      readerFor({
        pose: pose({ spine: q90 }),
        age_ms: 1600,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    );
    for (let i = 0; i < 7; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBe(0);
  });

  it("degrades after consecutive layer exceptions", () => {
    const { vrm } = fakeVrm(["spine"]);
    const face = createNeuroFace({ lease: createFaceKeyLease() });
    const warn = vi.fn();
    const layer = createNeuroLayer({ face, isIdleBaseline: () => true, log: { warn } });
    const broken = {
      ...vrm,
      humanoid: {
        getNormalizedBoneNode: () => {
          throw new Error("boom");
        },
      },
    } as unknown as VRM;
    layer.setReader(
      readerFor({
        pose: pose({ spine: q90 }),
        age_ms: 0,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    );
    for (let i = 0; i < NEURO_MAX_ERRORS; i += 1) layer.step({ vrm: broken, dt: 1 / 30 });
    expect(warn).toHaveBeenCalled();
    expect(layer.weight()).toBe(0);
  });
});
