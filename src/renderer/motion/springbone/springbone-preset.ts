/**
 * SpringBone preset `coat_hair` (spec §5): runtime override after VRM load for the Kagamine Len
 * model — cloak colliders/parameters and five new pelvis/leg capsules shared with hair. The VRM
 * file itself stays untouched; `use_authored` restores every group to its loaded values.
 */

import {
  type VRM,
  VRMSpringBoneCollider,
  type VRMSpringBoneColliderGroup,
  VRMSpringBoneColliderShapeCapsule,
  type VRMSpringBoneJoint,
  type VRMSpringBoneJointSettings,
} from "@pixiv/three-vrm";
import * as THREE from "three";
import type { SpringboneConfig } from "../../../config/user-config";

export const COAT_HAIR_PRESET = "coat_hair";

/** New capsule groups on normalized bones: radius in metres (spec AC-S2). */
export const LEG_CAPSULES: ReadonlyArray<{ bone: string; radius: number }> = [
  { bone: "hips", radius: 0.1 },
  { bone: "leftUpperLeg", radius: 0.07 },
  { bone: "rightUpperLeg", radius: 0.07 },
  { bone: "leftLowerLeg", radius: 0.05 },
  { bone: "rightLowerLeg", radius: 0.05 },
];

/** Capsule length as a share of the bone length. */
export const CAPSULE_LENGTH_FACTOR = 0.85;

/** Cloak parameters applied by the preset (spec §5). */
export const COAT_SETTINGS: Readonly<VRMSpringBoneJointSettings> = {
  hitRadius: 0.028,
  stiffness: 0.75,
  dragForce: 0.3,
  gravityPower: 0.1,
  gravityDir: new THREE.Vector3(0, -1, 0),
};

/** Hair tune (opt-in): only chains longer than this get extra gravity/drag. */
const HAIR_LONG_CHAIN_M = 0.25;
const HAIR_TUNE_GRAVITY_STEP = 0.05;
const HAIR_TUNE_GRAVITY_MAX = 0.33;
const HAIR_TUNE_DRAG = 0.45;

export function isCoatJoint(name: string): boolean {
  return /^J_Sec_[LR]_CoatSkirt/.test(name);
}

export function isHairJoint(name: string): boolean {
  return name.startsWith("HairJoint");
}

interface AuthoredJoint {
  settings: VRMSpringBoneJointSettings;
  colliderGroups: VRMSpringBoneColliderGroup[];
}

interface Session {
  vrm: VRM;
  cloak: VRMSpringBoneJoint[];
  hair: VRMSpringBoneJoint[];
  authored: Map<VRMSpringBoneJoint, AuthoredJoint>;
  authoredGroups: VRMSpringBoneColliderGroup[];
  newGroups: VRMSpringBoneColliderGroup[];
  hairChainLengths: Map<VRMSpringBoneJoint, number>;
}

function cloneSettings(s: VRMSpringBoneJointSettings): VRMSpringBoneJointSettings {
  return {
    hitRadius: s.hitRadius,
    stiffness: s.stiffness,
    gravityPower: s.gravityPower,
    dragForce: s.dragForce,
    gravityDir: s.gravityDir.clone(),
  };
}

function boneName(joint: VRMSpringBoneJoint): string {
  return joint.bone?.name ?? "";
}

/** Rest length of a normalized bone (distance to its first child), at least 1 cm. */
export function boneLength(node: THREE.Object3D): number {
  const children = node.children.filter((c) => !(c instanceof VRMSpringBoneCollider));
  for (const child of children) {
    const len = child.position.length();
    if (len > 1e-4) return len;
  }
  return 0.01;
}

function makeCapsuleGroup(
  vrm: VRM,
  bone: string,
  radius: number,
): VRMSpringBoneColliderGroup | null {
  const node = vrm.humanoid?.getNormalizedBoneNode(bone as never);
  if (!node) return null;
  const length = boneLength(node) * CAPSULE_LENGTH_FACTOR;
  const shape = new VRMSpringBoneColliderShapeCapsule({
    radius,
    offset: new THREE.Vector3(0, 0, 0),
    tail: new THREE.Vector3(0, -length, 0),
  });
  const collider = new VRMSpringBoneCollider(shape);
  collider.name = `openani:${bone}`;
  node.add(collider);
  return { name: `openani:${bone}`, colliders: [collider] };
}

function chainLengths(hair: VRMSpringBoneJoint[]): Map<VRMSpringBoneJoint, number> {
  const result = new Map<VRMSpringBoneJoint, number>();
  const bones = new Set(hair.map((j) => j.bone));
  const rootOf = (joint: VRMSpringBoneJoint): THREE.Object3D => {
    let root = joint.bone;
    let parent = root.parent;
    while (parent && bones.has(parent)) {
      root = parent;
      parent = root.parent;
    }
    return root;
  };
  const rootPos = new THREE.Vector3();
  const pos = new THREE.Vector3();
  for (const joint of hair) {
    const root = rootOf(joint);
    root.getWorldPosition(rootPos);
    joint.bone.getWorldPosition(pos);
    const dist = rootPos.distanceTo(pos);
    const prev = result.get(joint) ?? 0;
    if (dist > prev) result.set(joint, dist);
  }
  // A chain's length belongs to every joint in it.
  const lengthsByRoot = new Map<THREE.Object3D, number>();
  for (const joint of hair) {
    const root = rootOf(joint);
    const len = Math.max(lengthsByRoot.get(root) ?? 0, result.get(joint) ?? 0);
    lengthsByRoot.set(root, len);
  }
  for (const joint of hair) result.set(joint, lengthsByRoot.get(rootOf(joint)) ?? 0);
  return result;
}

function buildSession(vrm: VRM): Session | null {
  const manager = vrm.springBoneManager;
  if (!manager) return null;
  const all = [...manager.joints];
  const cloak = all.filter((j) => isCoatJoint(boneName(j)));
  if (cloak.length === 0) return null;
  const hair = all.filter((j) => isHairJoint(boneName(j)));

  const authored = new Map<VRMSpringBoneJoint, AuthoredJoint>();
  for (const joint of [...cloak, ...hair]) {
    authored.set(joint, {
      settings: cloneSettings(joint.settings),
      colliderGroups: [...joint.colliderGroups],
    });
  }

  // The 10 authored collider groups come from the hair joints, which already reference them in order.
  const authoredGroups = hair[0]?.colliderGroups.slice() ?? [];
  const newGroups: VRMSpringBoneColliderGroup[] = [];
  for (const { bone, radius } of LEG_CAPSULES) {
    const group = makeCapsuleGroup(vrm, bone, radius);
    if (group) newGroups.push(group);
  }

  vrm.scene.updateMatrixWorld(true);
  return {
    vrm,
    cloak,
    hair,
    authored,
    authoredGroups,
    newGroups,
    hairChainLengths: chainLengths(hair),
  };
}

function restoreAuthored(session: Session): void {
  for (const [joint, original] of session.authored) {
    joint.settings = cloneSettings(original.settings);
    joint.colliderGroups = [...original.colliderGroups];
  }
}

function applyPreset(session: Session, config: SpringboneConfig): void {
  const groups = [...session.authoredGroups, ...session.newGroups];
  for (const joint of session.cloak) {
    joint.colliderGroups = [...groups];
    joint.settings = cloneSettings(COAT_SETTINGS);
  }
  for (const joint of session.hair) {
    const original = session.authored.get(joint)!.settings;
    const settings = cloneSettings(original);
    if (config.hair_tune && (session.hairChainLengths.get(joint) ?? 0) > HAIR_LONG_CHAIN_M) {
      settings.gravityPower = Math.min(
        HAIR_TUNE_GRAVITY_MAX,
        original.gravityPower + HAIR_TUNE_GRAVITY_STEP,
      );
      settings.dragForce = HAIR_TUNE_DRAG;
    }
    joint.settings = settings;
    joint.colliderGroups = [...groups];
  }
}

export interface SpringboneOverride {
  /** Adopts a freshly loaded VRM; applies the preset unless `use_authored` is on. */
  onVrmLoaded(vrm: VRM): { applied: boolean; reason?: string };
  /** Applies the current config from the next frame on; live toggle without reloading the VRM. */
  setConfig(config: SpringboneConfig): void;
  /** Drops the session and removes the added colliders on hotswap/dispose. */
  onVrmDisposed(): void;
  config(): SpringboneConfig;
  /** True when the preset is currently applied to the model. */
  applied(): boolean;
}

export function createSpringboneOverride(
  initial: SpringboneConfig = { preset: COAT_HAIR_PRESET, use_authored: false, hair_tune: false },
): SpringboneOverride {
  let config: SpringboneConfig = normalizeSpringboneConfig(initial);
  let session: Session | null = null;

  function apply(): void {
    if (!session) return;
    restoreAuthored(session);
    if (!config.use_authored) applyPreset(session, config);
  }

  function disposeSession(): void {
    if (!session) return;
    for (const group of session.newGroups) {
      for (const collider of group.colliders) collider.removeFromParent();
    }
    for (const joint of [...session.cloak, ...session.hair]) {
      joint.colliderGroups = joint.colliderGroups.filter((g) => !session!.newGroups.includes(g));
    }
    session = null;
  }

  return {
    onVrmLoaded(vrm) {
      disposeSession();
      session = buildSession(vrm);
      if (!session) return { applied: false, reason: "no_cloak_group" };
      apply();
      return { applied: !config.use_authored };
    },
    setConfig(next) {
      const prev = config;
      config = normalizeSpringboneConfig(next);
      if (
        prev.use_authored === config.use_authored &&
        prev.hair_tune === config.hair_tune &&
        prev.preset === config.preset
      ) {
        return;
      }
      apply();
    },
    onVrmDisposed: disposeSession,
    config() {
      return config;
    },
    applied() {
      return session !== null && !config.use_authored;
    },
  };
}

function normalizeSpringboneConfig(config: SpringboneConfig): SpringboneConfig {
  return {
    preset: COAT_HAIR_PRESET,
    use_authored: config.use_authored === true,
    hair_tune: config.hair_tune === true,
  };
}

/** Number of physics sub-steps for one frame (spec §5: at least 2 above 0.05 s). */
export function springboneSubsteps(dt: number): number {
  if (!Number.isFinite(dt) || dt <= 0.05) return 1;
  return Math.max(2, Math.ceil(dt / 0.05));
}

/**
 * Steps `vrm.update(dt)` with the spring-bone solver split into sub-steps when needed, without
 * letting the nested `vrm.update` double-step it. Returns the number of physics steps taken.
 */
export function updateVrmWithSpringboneSubsteps(vrm: VRM, dt: number, substeps: boolean): number {
  const manager = vrm.springBoneManager;
  if (!substeps || !manager || dt <= 0.05) {
    vrm.update(dt);
    return 1;
  }
  const steps = springboneSubsteps(dt);
  const holder = vrm as unknown as { springBoneManager?: VRM["springBoneManager"] };
  holder.springBoneManager = undefined;
  try {
    vrm.update(dt);
  } finally {
    holder.springBoneManager = manager;
  }
  for (let i = 0; i < steps; i += 1) manager.update(dt / steps);
  return steps;
}
