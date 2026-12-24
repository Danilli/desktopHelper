import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { NeuroPoseRead, PoseFrame } from "../../../contract/openani";
import { canonicalHumanoidBoneName, VRM0_THUMB_ALIASES } from "../../../contract/openani";
import { openaniBonesFor } from "../../../io/openani/openani-client";
import { createFaceKeyLease } from "../../expression/face-key-lease";
import { createNeuroFace } from "../../expression/neuro-face/neuro-face";
import {
  blendQuaternion,
  canonicalDeltaToRigLocal,
  createNeuroLayer,
  isNeuroIdleBaseline,
  isProtectedNeuroBone,
  NEURO_MAX_ERRORS,
  NEURO_MAX_STEP_DEG,
  neuroLayerReason,
  nextNeuroWeight,
  poseFreshness,
  rigBasisFor,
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

  // UT-T-05: the layer stays passive while the producer is not ready or a non-idle clip plays.
  it("stays at w = 0 when the producer is not ready or the motion is not the idle baseline", () => {
    const { vrm, nodes } = fakeVrm(["spine"]);
    let idle = false; // a transition clip is running: not the ambient idle baseline
    let ready = true;
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => idle,
    });
    layer.setReader({
      read: () => ({
        pose: pose({ spine: q90 }),
        age_ms: 0,
        ready,
        face_ready: false,
        face_enabled: false,
      }),
    });
    for (let i = 0; i < 10; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBe(0);
    expect(nodes.get("spine")!.quaternion.equals(new THREE.Quaternion())).toBe(true);

    // Back to idle: rises; a lost producer status then falls back to 0.
    idle = true;
    for (let i = 0; i < 12; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBeCloseTo(1, 2);
    ready = false;
    for (let i = 0; i < 7; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBe(0);
  });

  // UT-T-15 (AC-F5): the face layer is gated by fidelity/ready flags and by the weight threshold.
  it("keeps the face layer off when ready.face is false, fidelity.face is false or w <= 0.05", () => {
    const lease = createFaceKeyLease();
    const face = createNeuroFace({ lease });
    const { vrm } = fakeVrm(["spine"]);
    const layer = createNeuroLayer({ face, isIdleBaseline: () => true });
    let faceReady = false;
    let faceEnabled = true;
    layer.setReader({
      read: () => ({
        pose: pose({ spine: identity }, { eyeBlinkLeft: 1 }),
        age_ms: 0,
        ready: true,
        face_ready: faceReady,
        face_enabled: faceEnabled,
      }),
    });
    // w = 0 (first frame, below the 0.05 threshold): no lease taken.
    layer.step({ vrm, dt: 0.001 });
    expect(layer.weight()).toBeLessThanOrEqual(0.05);
    expect(layer.faceActive()).toBe(false);
    for (let i = 0; i < 12; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBeCloseTo(1, 2);
    // ready.face = false: still no lease, blink_l stays with the regular owners.
    expect(layer.faceActive()).toBe(false);
    expect(lease.isLeased("blinkLeft")).toBe(false);

    faceReady = true;
    faceEnabled = false; // fidelity.face = false
    layer.step({ vrm, dt: 1 / 30 });
    expect(layer.faceActive()).toBe(false);

    faceEnabled = true;
    layer.step({ vrm, dt: 1 / 30 });
    expect(layer.faceActive()).toBe(true);
    expect(lease.isLeased("blinkLeft")).toBe(true);
  });

  // UT-T-16 (AC-N1): a smoothly moving producer target never moves a bone more than 12° per 30 fps frame.
  it("keeps every bone's per-frame angular step at or below 12° for a moving target (AC-N1)", () => {
    const { vrm, nodes } = fakeVrm(["spine"]);
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => true,
    });
    // The producer turns the spine 3° per frame (a head-turn speed) up to 90°: well above 22 fps noise.
    let targetDeg = 3;
    layer.setReader({
      read: () => {
        const q = new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(0, 1, 0),
          THREE.MathUtils.degToRad(targetDeg),
        );
        return {
          pose: pose({ spine: q.toArray() as [number, number, number, number] }),
          age_ms: 0,
          ready: true,
          face_ready: false,
          face_enabled: false,
        };
      },
    });
    let prev = nodes.get("spine")!.quaternion.clone();
    let maxStep = 0;
    for (let i = 0; i < 40; i += 1) {
      nodes.get("spine")!.quaternion.identity(); // VRMA baseline written by the mixer each frame
      layer.step({ vrm, dt: 1 / 30 });
      const cur = nodes.get("spine")!.quaternion.clone();
      maxStep = Math.max(maxStep, THREE.MathUtils.radToDeg(prev.angleTo(cur)));
      prev = cur;
      targetDeg += 3;
    }
    expect(layer.weight()).toBeCloseTo(1, 2);
    expect(maxStep).toBeLessThanOrEqual(NEURO_MAX_STEP_DEG);
    // The layer must converge on the producer pose, not stall at the step cap.
    const finalTarget = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      THREE.MathUtils.degToRad(targetDeg - 3),
    );
    expect(prev.angleTo(finalTarget)).toBeLessThan(0.02);
  });

  // UT-T-18 (AC-C4): after suspend/resume a big dt clamps w and the last pose is held, not jumped.
  it("clamps w and holds the last pose after a resume frame with a large dt (AC-C4)", () => {
    const { vrm, nodes } = fakeVrm(["spine"]);
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => true,
    });
    let age = 0;
    layer.setReader({
      read: () => ({
        pose: pose({ spine: q90 }),
        age_ms: age,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    });
    for (let i = 0; i < 12; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBeCloseTo(1, 2);

    // Resume: one 0.5 s frame arrives with a 900 ms old pose (inside the 500–1500 ms hold window).
    age = 900;
    nodes.get("spine")!.quaternion.identity();
    layer.step({ vrm, dt: 0.5 });
    expect(layer.weight()).toBe(1); // clamped to [0,1], never overshoots
    expect(nodes.get("spine")!.quaternion.angleTo(new THREE.Quaternion(...q90))).toBeLessThan(0.01);

    // Past 1500 ms the layer falls back over 200 ms, still clamped.
    age = 1600;
    for (let i = 0; i < 7; i += 1) layer.step({ vrm, dt: 1 / 30 });
    expect(layer.weight()).toBe(0);
  });

  // QA hook: qa() exposes the protected-bone quaternions before/after the layer (AC-N8 diff = 0).
  it("reports protected-bone before/after quaternions with zero diff in qa()", () => {
    const { vrm, nodes } = fakeVrm(["spine", "hips", "leftUpperLeg", "leftLowerLeg"]);
    nodes.get("hips")!.quaternion.copy(new THREE.Quaternion(...q90));
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => true,
    });
    layer.setReader(
      readerFor({
        pose: pose({ spine: identity }, { eyeBlinkLeft: 1 }),
        age_ms: 0,
        ready: true,
        face_ready: true,
        face_enabled: true,
      }),
    );
    expect(layer.qa().bones).toEqual({});
    for (let i = 0; i < 12; i += 1) layer.step({ vrm, dt: 1 / 30 });
    const qa = layer.qa();
    expect(qa.w).toBe(1);
    expect(qa.errors).toBe(0);
    expect(qa.face.active).toBe(true);
    expect(qa.face.arkit).toEqual({ eyeBlinkLeft: 1 });
    expect(Object.keys(qa.bones).sort()).toEqual(["hips", "leftLowerLeg", "leftUpperLeg"]);
    for (const bone of Object.values(qa.bones)) {
      expect(bone.diff_deg).toBe(0);
      expect(bone.after).toEqual(bone.before);
    }
    const rounded = new THREE.Quaternion(...q90).toArray().map((v) => Math.round(v * 1e4) / 1e4);
    expect(qa.bones.hips!.before).toEqual(rounded);
  });
});

// ── AC-0.3: canonical-basis retargeting against three-vrm's normalized rig ──────────────────

const RIG_PARENTS: Record<string, string | null> = {
  hips: null,
  spine: "hips",
  chest: "spine",
  upperChest: "chest",
  neck: "upperChest",
  head: "neck",
  leftShoulder: "upperChest",
  leftUpperArm: "leftShoulder",
  leftLowerArm: "leftUpperArm",
  leftHand: "leftLowerArm",
  rightShoulder: "upperChest",
  rightUpperArm: "rightShoulder",
  rightLowerArm: "rightUpperArm",
  rightHand: "rightLowerArm",
  leftThumbMetacarpal: "leftHand",
  leftThumbProximal: "leftThumbMetacarpal",
  leftThumbDistal: "leftThumbProximal",
  rightThumbMetacarpal: "rightHand",
  rightThumbProximal: "rightThumbMetacarpal",
  rightThumbDistal: "rightThumbProximal",
};

/** Mirrors three-vrm's normalized rig: every node rests at identity, children parented as the humanoid tree. */
function riggedVrm(metaVersion: "0" | "1") {
  const root = new THREE.Object3D();
  const nodes = new Map<string, THREE.Object3D>();
  for (const [name, parent] of Object.entries(RIG_PARENTS)) {
    const node = new THREE.Object3D();
    if (parent === null) root.add(node);
    else nodes.get(parent)!.add(node);
    nodes.set(name, node);
  }
  const humanoid = {
    getNormalizedBoneNode: (name: string) => nodes.get(name) ?? null,
    normalizedHumanBonesRoot: root,
  };
  return {
    vrm: {
      humanoid,
      meta: { metaVersion },
      expressionManager: { getExpression: () => null, setValue: vi.fn() },
    } as unknown as VRM,
    nodes,
    root,
  };
}

function cumulative(node: THREE.Object3D, root: THREE.Object3D): THREE.Quaternion {
  const chain: THREE.Object3D[] = [];
  let cur: THREE.Object3D | null = node;
  while (cur && cur !== root) {
    chain.push(cur);
    cur = cur.parent;
  }
  const q = new THREE.Quaternion();
  for (let i = chain.length - 1; i >= 0; i -= 1) q.multiply(chain[i]!.quaternion);
  return q;
}

/** World-space delta away from rest in the canonical frame: B · W · B⁻¹ (scene rotation B for VRM 0.x). */
function worldDelta(
  node: THREE.Object3D,
  root: THREE.Object3D,
  metaVersion: "0" | "1",
): THREE.Quaternion {
  const b = rigBasisFor(metaVersion);
  const inv = b.clone().invert();
  return b.clone().multiply(cumulative(node, root)).multiply(inv);
}

function quatEuler(xDeg: number, yDeg: number, zDeg: number): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      THREE.MathUtils.degToRad(xDeg),
      THREE.MathUtils.degToRad(yDeg),
      THREE.MathUtils.degToRad(zDeg),
      "XYZ",
    ),
  );
  return [q.x, q.y, q.z, q.w];
}

function runPose(
  metaVersion: "0" | "1",
  rotations: PoseFrame["rotations"],
  hipsBaseline?: THREE.Quaternion,
) {
  const rig = riggedVrm(metaVersion);
  if (hipsBaseline) rig.nodes.get("hips")!.quaternion.copy(hipsBaseline);
  const layer = createNeuroLayer({
    face: createNeuroFace({ lease: createFaceKeyLease() }),
    isIdleBaseline: () => true,
  });
  layer.setReader(
    readerFor({
      pose: pose(rotations),
      age_ms: 0,
      ready: true,
      face_ready: false,
      face_enabled: false,
    }),
  );
  for (let i = 0; i < 12; i += 1) layer.step({ vrm: rig.vrm, dt: 1 / 30 });
  expect(layer.weight()).toBeCloseTo(1, 2);
  return rig;
}

function expectQuatClose(actual: THREE.Quaternion, expected: THREE.Quaternion, digits = 3): void {
  const a = Math.abs(actual.dot(expected));
  expect(a).toBeGreaterThan(1 - 10 ** -digits);
}

describe("AC-0.3 canonical-basis retargeting (VRM 1.0 and VRM 0.x)", () => {
  it("conjugates VRM 0.x deltas by Ry(π) and leaves VRM 1.0 identity", () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -1.358); // -77.8°
    expectQuatClose(canonicalDeltaToRigLocal(q, rigBasisFor("1")), q, 6);
    const vrm0 = canonicalDeltaToRigLocal(q, rigBasisFor("0"));
    expect(vrm0.x).toBeCloseTo(q.x, 6);
    expect(vrm0.y).toBeCloseTo(q.y, 6);
    expect(vrm0.z).toBeCloseTo(-q.z, 6);
    expect(vrm0.w).toBeCloseTo(q.w, 6);
  });

  for (const version of ["1", "0"] as const) {
    it(`pose 1 (rest): all identity stays identity on VRM ${version}.0`, () => {
      const identity = quatEuler(0, 0, 0);
      const rig = runPose(version, {
        spine: identity,
        chest: identity,
        leftUpperArm: identity,
        rightUpperArm: identity,
        head: identity,
      });
      const id = new THREE.Quaternion();
      for (const name of ["spine", "chest", "leftUpperArm", "rightUpperArm", "head"]) {
        expectQuatClose(worldDelta(rig.nodes.get(name)!, rig.root, version), id, 6);
      }
    });

    it(`pose 2 (arm raised): left arm lifts +50° about Z in canonical space, never mirrors (VRM ${version}.0)`, () => {
      const upLeft = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        THREE.MathUtils.degToRad(50),
      );
      const rig = runPose(version, {
        spine: quatEuler(0, 0, 0),
        leftShoulder: quatEuler(0, 0, 0),
        leftUpperArm: upLeft.toArray() as [number, number, number, number],
        rightUpperArm: quatEuler(0, 0, 0),
      });
      expectQuatClose(worldDelta(rig.nodes.get("leftUpperArm")!, rig.root, version), upLeft, 3);
      expectQuatClose(
        worldDelta(rig.nodes.get("rightUpperArm")!, rig.root, version),
        new THREE.Quaternion(),
        6,
      );
      // The reported smoke bug: idling arms-down deltas came out raised. Check the lowering sign.
      const downLeft = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        THREE.MathUtils.degToRad(-77.8),
      );
      const lowered = runPose(version, {
        leftUpperArm: downLeft.toArray() as [number, number, number, number],
        rightUpperArm: new THREE.Quaternion()
          .setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(82.6))
          .toArray() as [number, number, number, number],
      });
      const appliedLeft = worldDelta(lowered.nodes.get("leftUpperArm")!, lowered.root, version);
      // Rotating +X by a negative Z angle points it down; a positive angle would be the V pose.
      const axis = new THREE.Vector3(0, 0, 1);
      expect(appliedLeft.angleTo(downLeft)).toBeCloseTo(0, 3);
      const loweredDir = new THREE.Vector3(1, 0, 0).applyQuaternion(appliedLeft);
      expect(loweredDir.y).toBeLessThan(-0.9);
      expect(axis.length()).toBe(1);
    });

    it(`pose 3 (lean): spine/chest world deltas match canonical 15° tilt + 8° twist (VRM ${version}.0)`, () => {
      const spine = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(1, 0, 0),
        THREE.MathUtils.degToRad(15),
      );
      const chestTwist = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        THREE.MathUtils.degToRad(8),
      );
      // Producer sends chest relative to its nearest driven ancestor (spine).
      const rig = runPose(version, {
        spine: spine.toArray() as [number, number, number, number],
        chest: chestTwist.toArray() as [number, number, number, number],
        head: quatEuler(0, 0, 0),
      });
      expectQuatClose(worldDelta(rig.nodes.get("spine")!, rig.root, version), spine, 3);
      const chestTotal = spine.clone().multiply(chestTwist);
      expectQuatClose(worldDelta(rig.nodes.get("chest")!, rig.root, version), chestTotal, 3);
    });
  }

  it("cancels the VRMA hips baseline under spine on VRM 0.x (producer spine delta is absolute)", () => {
    const hipsCanonical = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(10),
        THREE.MathUtils.degToRad(20),
        THREE.MathUtils.degToRad(-6),
        "XYZ",
      ),
    );
    // three-vrm-animation pre-conjugates VRM 0.x clip tracks the same way our layer converts deltas.
    const hipsRig = canonicalDeltaToRigLocal(hipsCanonical, rigBasisFor("0"));
    const spine = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(1, 0, 0),
      THREE.MathUtils.degToRad(12),
    );
    const rig = runPose(
      "0",
      { spine: spine.toArray() as [number, number, number, number] },
      hipsRig,
    );
    expectQuatClose(worldDelta(rig.nodes.get("spine")!, rig.root, "0"), spine, 3);
  });

  it("maps VRM 0.x thumb names from the producer to the normalized rig and builds the init list", () => {
    expect(VRM0_THUMB_ALIASES.leftThumbProximal).toBe("leftThumbMetacarpal");
    expect(VRM0_THUMB_ALIASES.leftThumbIntermediate).toBe("leftThumbProximal");
    expect(VRM0_THUMB_ALIASES.rightThumbDistal).toBe("rightThumbDistal");
    expect(canonicalHumanoidBoneName("leftThumbProximal", "0")).toBe("leftThumbMetacarpal");
    expect(canonicalHumanoidBoneName("leftThumbProximal", "1")).toBe("leftThumbProximal");

    const thumbs = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 0, 1),
      THREE.MathUtils.degToRad(20),
    );
    const rig = runPose("0", {
      leftThumbProximal: thumbs.toArray() as [number, number, number, number],
    });
    expectQuatClose(worldDelta(rig.nodes.get("leftThumbMetacarpal")!, rig.root, "0"), thumbs, 3);
    expect(
      rig.nodes.get("leftThumbProximal")!.quaternion.angleTo(new THREE.Quaternion()),
    ).toBeCloseTo(0, 6);

    const vrm0Bones = openaniBonesFor("0");
    expect(vrm0Bones).toContain("leftThumbProximal");
    expect(vrm0Bones).toContain("leftThumbIntermediate");
    expect(vrm0Bones).not.toContain("leftThumbMetacarpal");
    expect(openaniBonesFor("1")).toContain("leftThumbMetacarpal");
  });
});

describe("neuro layer transitions log and debug state (AC-N2/N3/N4)", () => {
  it("classifies idle, dance (transient idle override), tap, gesture and retry", () => {
    const idle = { id: "idle", kind: "ambient" };
    expect(isNeuroIdleBaseline(idle)).toBe(true);
    // A dance clip override plays under id `idle` with kind ambient but must not count as idle.
    expect(isNeuroIdleBaseline({ id: "idle", kind: "ambient", transient: true })).toBe(false);
    expect(neuroLayerReason(idle, true, "fresh")).toBe("idle");
    expect(neuroLayerReason({ id: "idle", kind: "ambient", transient: true }, true, "fresh")).toBe(
      "dance",
    );
    expect(neuroLayerReason({ id: "dance_03", kind: "oneshot" }, true, "fresh")).toBe("dance");
    expect(neuroLayerReason({ id: "body_tap_closer", kind: "oneshot" }, true, "fresh")).toBe("tap");
    expect(neuroLayerReason({ id: "head_pat", kind: "oneshot" }, true, "fresh")).toBe("tap");
    // Len UX reactions play ordinary clips for a tap/pat: the trigger names the fall line `tap`.
    expect(neuroLayerReason({ id: "laugh", kind: "oneshot", trigger: "tap" }, true, "fresh")).toBe(
      "tap",
    );
    expect(
      neuroLayerReason({ id: "sheepish", kind: "oneshot", trigger: "pat" }, true, "fresh"),
    ).toBe("tap");
    // A backend action or a plain clip stays a gesture.
    expect(
      neuroLayerReason({ id: "laugh", kind: "oneshot", trigger: "action" }, true, "fresh"),
    ).toBe("gesture");
    expect(neuroLayerReason({ id: "laugh", kind: "oneshot" }, true, "fresh")).toBe("gesture");
    expect(neuroLayerReason({ id: "hi_01", kind: "oneshot" }, true, "fresh")).toBe("gesture");
    expect(neuroLayerReason(idle, false, "fresh")).toBe("retry");
    expect(neuroLayerReason(idle, true, "stale")).toBe("retry");
  });

  it("logs one info line per weight transition with reason and t_ms, not per frame", () => {
    const { vrm } = fakeVrm(["spine"]);
    const info = vi.fn();
    const warn = vi.fn();
    let motion: { id: string; kind: string; transient?: boolean } | null = {
      id: "idle",
      kind: "ambient",
    };
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => isNeuroIdleBaseline(motion),
      currentMotion: () => motion,
      log: { info, warn },
    });
    layer.setReader(
      readerFor({
        pose: pose({ spine: identity }),
        age_ms: 0,
        ready: true,
        face_ready: false,
        face_enabled: false,
      }),
    );

    const phases = () =>
      info.mock.calls.map(([, fields]) => fields as { phase: string; w: number; reason: string });

    // 300 ms rise at 100 ms frames: rise_start on the first frame, rise_end at w = 1.
    layer.step({ vrm, dt: 0.1 });
    layer.step({ vrm, dt: 0.1 });
    layer.step({ vrm, dt: 0.1 });
    expect(phases().map((p) => p.phase)).toEqual(["rise_start", "rise_end"]);
    expect(phases()[0]!.reason).toBe("idle");
    expect(phases()[1]!.w).toBe(1);
    expect(layer.debug()).toEqual({ w: 1, reason: "idle" });

    // Steady idle frames log nothing.
    for (let i = 0; i < 10; i += 1) layer.step({ vrm, dt: 0.1 });
    expect(info).toHaveBeenCalledTimes(2);

    // Dance (transient idle override): falls in 200 ms with reason "dance".
    motion = { id: "idle", kind: "ambient", transient: true };
    layer.step({ vrm, dt: 0.1 });
    layer.step({ vrm, dt: 0.1 });
    expect(phases().slice(2)).toEqual([
      expect.objectContaining({ phase: "fall_start", reason: "dance" }),
      expect.objectContaining({ phase: "fall_end", w: 0, reason: "dance" }),
    ]);
    expect(layer.weight()).toBe(0);
    expect(layer.debug().reason).toBe("dance");

    // More dance frames stay silent at w = 0.
    layer.step({ vrm, dt: 0.1 });
    expect(info).toHaveBeenCalledTimes(4);

    // Returning to idle rises again; a tap then wins over the baseline with reason "tap".
    motion = { id: "idle", kind: "ambient" };
    layer.step({ vrm, dt: 0.1 });
    expect(phases().at(-1)).toMatchObject({ phase: "rise_start", reason: "idle" });
    motion = { id: "body_tap", kind: "oneshot" };
    layer.step({ vrm, dt: 0.1 });
    layer.step({ vrm, dt: 0.1 });
    expect(phases().at(-1)).toMatchObject({ phase: "fall_end", w: 0, reason: "tap" });

    // Every line carries t_ms (a number) for timing the blend.
    for (const [, fields] of info.mock.calls) {
      expect(typeof (fields as { t_ms: unknown }).t_ms).toBe("number");
    }
  });

  it("logs retry when the producer drops out, and degrades to w = 0 after repeated errors", () => {
    const { vrm } = fakeVrm(["spine"]);
    const info = vi.fn();
    let ready = true;
    const layer = createNeuroLayer({
      face: createNeuroFace({ lease: createFaceKeyLease() }),
      isIdleBaseline: () => true,
      currentMotion: () => ({ id: "idle", kind: "ambient" }),
      log: { info, warn: vi.fn() },
    });
    layer.setReader({
      read: () => ({
        pose: pose({ spine: identity }),
        age_ms: 0,
        ready,
        face_ready: false,
        face_enabled: false,
      }),
    });
    layer.step({ vrm, dt: 0.1 });
    expect(layer.weight()).toBeGreaterThan(0);
    ready = false;
    layer.step({ vrm, dt: 0.1 });
    layer.step({ vrm, dt: 0.1 });
    expect(layer.weight()).toBe(0);
    expect(layer.debug().reason).toBe("retry");
    const last = info.mock.calls.at(-1)![1] as { phase: string; w: number; reason: string };
    expect(last).toMatchObject({ phase: "fall_end", w: 0, reason: "retry" });
  });
});
