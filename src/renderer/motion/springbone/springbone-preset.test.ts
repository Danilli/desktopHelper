import type { VRM, VRMSpringBoneColliderGroup, VRMSpringBoneJoint } from "@pixiv/three-vrm";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  COAT_SETTINGS,
  createSpringboneOverride,
  LEG_CAPSULES,
  springboneSubsteps,
  updateVrmWithSpringboneSubsteps,
} from "./springbone-preset";

interface FakeJoint extends VRMSpringBoneJoint {
  settings: VRMSpringBoneJoint["settings"];
  colliderGroups: VRMSpringBoneColliderGroup[];
}

function authoredGroups(): VRMSpringBoneColliderGroup[] {
  return Array.from({ length: 10 }, (_, i) => ({
    name: `authored-${i}`,
    colliders: [],
  })) as unknown as VRMSpringBoneColliderGroup[];
}

function makeJoint(
  name: string,
  settings: FakeJoint["settings"],
  groups: VRMSpringBoneColliderGroup[],
) {
  const bone = new THREE.Object3D();
  bone.name = name;
  return {
    bone,
    child: null,
    settings,
    colliderGroups: groups,
  } as unknown as FakeJoint;
}

function makeVrm(opts: { cloak?: boolean; hair?: number } = {}) {
  const scene = new THREE.Scene();
  const groups = authoredGroups();
  const joints = new Set<VRMSpringBoneJoint>();

  const add = (joint: FakeJoint) => {
    joints.add(joint);
    scene.add(joint.bone);
  };

  const cloakNames = [
    "J_Sec_L_CoatSkirtBack",
    "J_Sec_L_CoatSkirtBack_end",
    "J_Sec_R_CoatSkirtBack",
    "J_Sec_R_CoatSkirtBack_end",
    "J_Sec_L_CoatSkirtFront",
    "J_Sec_L_CoatSkirtFront_end",
    "J_Sec_R_CoatSkirtFront",
    "J_Sec_R_CoatSkirtFront_end",
    "J_Sec_L_CoatSkirtSide1",
    "J_Sec_L_CoatSkirtSide2",
    "J_Sec_L_CoatSkirtSide2_end",
    "J_Sec_R_CoatSkirtSide1",
    "J_Sec_R_CoatSkirtSide2",
    "J_Sec_R_CoatSkirtSide2_end",
  ];
  if (opts.cloak !== false) {
    for (const name of cloakNames) {
      add(
        makeJoint(
          name,
          {
            hitRadius: 0.028,
            stiffness: 0.75,
            dragForce: 0,
            gravityPower: 0,
            gravityDir: new THREE.Vector3(0, -1, 0),
          },
          [],
        ),
      );
    }
  }

  const hairCount = opts.hair ?? 79;
  const hair: FakeJoint[] = [];
  for (let i = 0; i < hairCount; i += 1) {
    const joint = makeJoint(
      `HairJoint-${i}`,
      {
        hitRadius: 0.004 + (i % 16) * 0.004,
        stiffness: 0.57 + (i % 16) * 0.02,
        dragForce: 0.4,
        gravityPower: (i % 16) * 0.018,
        gravityDir: new THREE.Vector3(0, -1, 0),
      },
      groups.slice(),
    );
    add(joint);
    hair.push(joint);
  }
  // One long chain (> 0.25 m) for hair_tune; the rest stay short.
  if (hair.length >= 2) {
    hair[0]!.bone.position.set(0, 0, 0);
    hair[1]!.bone.position.set(0, -0.3, 0);
    hair[0]!.bone.add(hair[1]!.bone);
  }
  scene.updateMatrixWorld(true);

  const normalized = new Map<string, THREE.Object3D>();
  const boneDefs: Array<[string, number]> = [
    ["hips", 0.1],
    ["leftUpperLeg", 0.4],
    ["rightUpperLeg", 0.4],
    ["leftLowerLeg", 0.4],
    ["rightLowerLeg", 0.4],
  ];
  for (const [bone, len] of boneDefs) {
    const node = new THREE.Object3D();
    const child = new THREE.Object3D();
    child.position.set(0, -len, 0);
    node.add(child);
    normalized.set(bone, node);
  }

  const manager = {
    joints,
    update: vi.fn(),
  };
  const vrm = {
    scene,
    humanoid: { getNormalizedBoneNode: (name: string) => normalized.get(name) ?? null },
    springBoneManager: manager,
    update: vi.fn((dt: number) => {
      if (vrm.springBoneManager) vrm.springBoneManager.update(dt);
    }),
  } as unknown as VRM & {
    springBoneManager: typeof manager | undefined;
    update: ReturnType<typeof vi.fn>;
  };
  return { vrm, joints, groups, manager, normalized, cloak: cloakNames.length, hair };
}

describe("SpringBone coat_hair preset", () => {
  it("applies cloak and hair groups + five leg capsules on Kagamine Len (AC-S1/S2/S3/S3a)", () => {
    const { vrm, cloak, hair } = makeVrm();
    const override = createSpringboneOverride();
    const res = override.onVrmLoaded(vrm);
    expect(res.applied).toBe(true);

    const allCloak = hair.length === 79;
    expect(allCloak).toBe(true);

    const joints = [...vrm.springBoneManager!.joints];
    const cloakJoints = joints.filter((j) => j.bone.name.startsWith("J_Sec_"));
    const hairJoints = joints.filter((j) => j.bone.name.startsWith("HairJoint"));
    expect(cloakJoints).toHaveLength(cloak);
    expect(hairJoints).toHaveLength(79);

    for (const joint of cloakJoints) {
      expect(joint.colliderGroups).toHaveLength(15);
      expect(joint.settings.stiffness).toBe(COAT_SETTINGS.stiffness);
      expect(joint.settings.dragForce).toBe(0.3);
      expect(joint.settings.gravityPower).toBe(0.1);
      expect(joint.settings.gravityDir.toArray()).toEqual([0, -1, 0]);
      expect(joint.settings.hitRadius).toBe(0.028);
    }
    for (const joint of hairJoints) {
      expect(joint.colliderGroups).toHaveLength(15);
      // The first 10 keep the authored order.
      expect(joint.colliderGroups.slice(0, 10).map((g) => g.name)).toEqual(
        Array.from({ length: 10 }, (_, i) => `authored-${i}`),
      );
      expect(joint.settings.dragForce).toBeCloseTo(0.4, 9);
      expect(joint.settings.stiffness).toBeCloseTo(
        0.57 + (Number(joint.bone.name.split("-")[1]) % 16) * 0.02,
        9,
      );
    }

    const newGroups = cloakJoints[0]!.colliderGroups.slice(10);
    expect(newGroups.map((g) => g.name)).toEqual(LEG_CAPSULES.map((c) => `openani:${c.bone}`));
    for (const [i, group] of newGroups.entries()) {
      const collider = group.colliders[0]!;
      const shape = collider.shape as unknown as {
        type: string;
        radius: number;
        tail: THREE.Vector3;
      };
      const boneLen = LEG_CAPSULES[i]!.bone === "hips" ? 0.1 : 0.4;
      expect(shape.type).toBe("capsule");
      expect(shape.radius).toBeCloseTo(LEG_CAPSULES[i]!.radius, 9);
      expect(shape.tail.y).toBeCloseTo(-0.85 * boneLen, 6);
    }
  });

  it("is idempotent on repeated apply and restores authored on use_authored=true (AC-S7/S16)", () => {
    const { vrm } = makeVrm();
    const override = createSpringboneOverride();
    override.onVrmLoaded(vrm);
    const joints = [...vrm.springBoneManager!.joints];
    const before = joints.map((j) => ({
      settings: { ...j.settings, gravityDir: j.settings.gravityDir.clone() },
      colliderGroups: [...j.colliderGroups],
    }));
    override.setConfig({ preset: "coat_hair", use_authored: false, hair_tune: false });
    for (const [i, joint] of joints.entries()) {
      expect(joint.colliderGroups).toHaveLength(before[i]!.colliderGroups.length);
      expect(joint.settings.dragForce).toBe(before[i]!.settings.dragForce);
    }

    override.setConfig({ preset: "coat_hair", use_authored: true, hair_tune: false });
    expect(override.applied()).toBe(false);
    for (const joint of joints) {
      if (joint.bone.name.startsWith("J_Sec_")) {
        expect(joint.colliderGroups).toEqual([]);
        expect(joint.settings.dragForce).toBe(0);
        expect(joint.settings.gravityPower).toBe(0);
      } else {
        expect(joint.colliderGroups).toHaveLength(10);
        expect(joint.settings.dragForce).toBeCloseTo(0.4, 9);
      }
    }
    override.setConfig({ preset: "coat_hair", use_authored: false, hair_tune: false });
    expect(override.applied()).toBe(true);
    expect(joints[0]!.colliderGroups.length).toBeGreaterThanOrEqual(15);
  });

  it("does not apply to a model without the cloak group (AvatarSample_A, AC-S8)", () => {
    const { vrm } = makeVrm({ cloak: false });
    const override = createSpringboneOverride();
    const res = override.onVrmLoaded(vrm);
    expect(res).toEqual({ applied: false, reason: "no_cloak_group" });
    for (const joint of vrm.springBoneManager!.joints) {
      expect(joint.colliderGroups).toHaveLength(10);
    }
  });

  it("hair_tune only touches chains longer than 0.25 m (off by default)", () => {
    const { vrm, hair } = makeVrm();
    const override = createSpringboneOverride();
    override.onVrmLoaded(vrm);
    // Default leaves everything authored.
    expect(hair[1]!.settings.gravityPower).toBeCloseTo(0.018 * 1, 9);
    expect(hair[2]!.settings.dragForce).toBeCloseTo(0.4, 9);

    override.setConfig({ preset: "coat_hair", use_authored: false, hair_tune: true });
    const longJoint = hair[1]!;
    const shortJoint = hair[2]!;
    expect(longJoint.settings.gravityPower).toBeCloseTo((1 % 16) * 0.018 + 0.05, 9);
    expect(longJoint.settings.dragForce).toBeCloseTo(0.45, 9);
    expect(shortJoint.settings.gravityPower).toBeCloseTo((2 % 16) * 0.018, 9);
    expect(shortJoint.settings.dragForce).toBeCloseTo(0.4, 9);
  });

  it("splits spring physics into at least two sub-steps above 0.05 s (AC-S6/S14)", () => {
    expect(springboneSubsteps(0.045)).toBe(1);
    expect(springboneSubsteps(0.05)).toBe(1);
    expect(springboneSubsteps(0.1)).toBe(2);
    expect(springboneSubsteps(0.5)).toBeGreaterThanOrEqual(2);

    const { vrm, manager } = makeVrm();
    const steps = updateVrmWithSpringboneSubsteps(vrm, 0.1, true);
    expect(steps).toBe(2);
    expect(vrm.update).toHaveBeenCalledTimes(1);
    expect(manager.update).toHaveBeenCalledTimes(2);
    expect(manager.update).toHaveBeenCalledWith(0.05);
    expect(vrm.springBoneManager).toBe(manager);

    // UT-T-12: 100 frames at 22 fps (dt = 0.045) and one resume spike stay finite and never throw.
    const dt22 = 1 / 22;
    let total = 0;
    for (let i = 0; i < 100; i += 1) {
      const n = updateVrmWithSpringboneSubsteps(vrm, dt22, true);
      total += n;
      expect(Number.isFinite(n)).toBe(true);
    }
    expect(total).toBe(100);
    expect(updateVrmWithSpringboneSubsteps(vrm, 0.5, true)).toBeGreaterThanOrEqual(2);
  });
});
