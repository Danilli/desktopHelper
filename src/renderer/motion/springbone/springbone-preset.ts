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

/** Min/max of one numeric parameter across a set of joints (equal min/max = uniform). */
export interface SpringboneQaRange {
  min: number;
  max: number;
}

export interface SpringboneQaSettings {
  stiffness: SpringboneQaRange;
  drag: SpringboneQaRange;
  gravity: SpringboneQaRange;
  hit_radius: SpringboneQaRange;
  /** Gravity direction of the first joint of the set; null when the set is empty. */
  gravity_dir: [number, number, number] | null;
}

export interface SpringboneQaHairGroup extends SpringboneQaSettings {
  name: string;
  joints: number;
  cg: SpringboneQaRange;
  /** Every joint of the chain still carries the VRM settings (AC-S3a). */
  settings_authored: boolean;
  /** Every joint of the chain carries its authored collider groups in order (AC-S7). */
  cg_authored: boolean;
}

/**
 * Runtime dump for the QA stand (AC-S1/S2/S3/S3a/S7/S8): what the preset actually did to the
 * loaded model — counts, collider groups and parameter ranges per cloak / hair chain. Read every
 * 3 s behind `YUI_QADEBUG=1`; zero cost on the render path (called from the QA snapshot only).
 */
export interface SpringboneQa {
  applied: boolean;
  /** Why the preset is off: `no_cloak_group`, `use_authored` or `no_vrm`; null while applied. */
  reason: string | null;
  preset: string;
  use_authored: boolean;
  hair_tune: boolean;
  authored_collider_groups: number;
  new_collider_groups: Array<{ name: string; radius: number; length_m: number }>;
  cloak: SpringboneQaSettings & {
    joints: number;
    cg: SpringboneQaRange;
    /** Joints whose settings equal the VRM-authored ones (AC-S7 when use_authored). */
    settings_authored: number;
    cg_authored: number;
  };
  hair: SpringboneQaSettings & {
    joints: number;
    groups: number;
    cg: SpringboneQaRange;
    settings_authored: number;
    cg_authored: number;
  };
  hair_groups: SpringboneQaHairGroup[];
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
  /** Runtime dump of the live session for the QA stand (see {@link SpringboneQa}). */
  qa(): SpringboneQa;
}

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

function rangeOf(values: number[]): SpringboneQaRange {
  if (values.length === 0) return { min: 0, max: 0 };
  let min = values[0]!;
  let max = min;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min: round6(min), max: round6(max) };
}

function settingsQa(joints: VRMSpringBoneJoint[]): SpringboneQaSettings {
  const dir = joints[0]?.settings.gravityDir;
  return {
    stiffness: rangeOf(joints.map((j) => j.settings.stiffness)),
    drag: rangeOf(joints.map((j) => j.settings.dragForce)),
    gravity: rangeOf(joints.map((j) => j.settings.gravityPower)),
    hit_radius: rangeOf(joints.map((j) => j.settings.hitRadius)),
    gravity_dir: dir ? [round6(dir.x), round6(dir.y), round6(dir.z)] : null,
  };
}

function sameSettings(a: VRMSpringBoneJointSettings, b: VRMSpringBoneJointSettings): boolean {
  return (
    a.hitRadius === b.hitRadius &&
    a.stiffness === b.stiffness &&
    a.dragForce === b.dragForce &&
    a.gravityPower === b.gravityPower &&
    a.gravityDir.distanceToSquared(b.gravityDir) < 1e-12
  );
}

/** Same collider groups in the same order (authored order is part of AC-S1). */
function sameGroups(
  a: readonly VRMSpringBoneColliderGroup[],
  b: readonly VRMSpringBoneColliderGroup[],
): boolean {
  return a.length === b.length && a.every((g, i) => g === b[i]);
}

/** Hair joints grouped into chains; the key is the chain root bone name (16 on Kagamine Len). */
function hairChains(hair: VRMSpringBoneJoint[]): Map<string, VRMSpringBoneJoint[]> {
  const bones = new Set(hair.map((j) => j.bone));
  const chains = new Map<string, VRMSpringBoneJoint[]>();
  for (const joint of hair) {
    let root = joint.bone;
    let parent = root.parent;
    while (parent && bones.has(parent)) {
      root = parent;
      parent = root.parent;
    }
    const key = root.name || boneName(joint);
    const list = chains.get(key);
    if (list) list.push(joint);
    else chains.set(key, [joint]);
  }
  return chains;
}

export function createSpringboneOverride(
  initial: SpringboneConfig = { preset: COAT_HAIR_PRESET, use_authored: false, hair_tune: false },
): SpringboneOverride {
  let config: SpringboneConfig = normalizeSpringboneConfig(initial);
  let session: Session | null = null;
  /** Reason of the last `onVrmLoaded` refusal, kept for `qa()` after the session is dropped. */
  let lastLoadReason: string | null = null;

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
    lastLoadReason = null;
  }

  return {
    onVrmLoaded(vrm) {
      disposeSession();
      session = buildSession(vrm);
      if (!session) {
        lastLoadReason = "no_cloak_group";
        return { applied: false, reason: "no_cloak_group" };
      }
      lastLoadReason = null;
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
    qa() {
      // A model without a cloak group (AvatarSample_A) or with no VRM loaded: no session.
      if (!session) {
        return {
          applied: false,
          reason: lastLoadReason ?? "no_vrm",
          preset: config.preset,
          use_authored: config.use_authored,
          hair_tune: config.hair_tune,
          authored_collider_groups: 0,
          new_collider_groups: [],
          cloak: {
            ...settingsQa([]),
            joints: 0,
            cg: { min: 0, max: 0 },
            settings_authored: 0,
            cg_authored: 0,
          },
          hair: {
            ...settingsQa([]),
            joints: 0,
            groups: 0,
            cg: { min: 0, max: 0 },
            settings_authored: 0,
            cg_authored: 0,
          },
          hair_groups: [],
        };
      }
      const authored = session.authored;
      const compare = (j: VRMSpringBoneJoint) => {
        const a = authored.get(j)!;
        return {
          settings: sameSettings(j.settings, a.settings),
          cg: sameGroups(j.colliderGroups, a.colliderGroups),
        };
      };
      const cloakCmp = session.cloak.map(compare);
      const hairCmp = session.hair.map(compare);
      const chains = hairChains(session.hair);
      const hairGroups: SpringboneQaHairGroup[] = [...chains.entries()].map(([name, joints]) => {
        const cmp = joints.map(compare);
        return {
          ...settingsQa(joints),
          name,
          joints: joints.length,
          cg: rangeOf(joints.map((j) => j.colliderGroups.length)),
          settings_authored: cmp.every((c) => c.settings),
          cg_authored: cmp.every((c) => c.cg),
        };
      });
      const newColliders = session.newGroups.map((g) => {
        const shape = g.colliders[0]?.shape as unknown as
          | { radius?: number; tail?: THREE.Vector3 }
          | undefined;
        return {
          name: g.name ?? "",
          radius: round6(shape?.radius ?? 0),
          length_m: round6(shape?.tail ? Math.abs(shape.tail.y) : 0),
        };
      });
      return {
        applied: !config.use_authored,
        reason: config.use_authored ? "use_authored" : null,
        preset: config.preset,
        use_authored: config.use_authored,
        hair_tune: config.hair_tune,
        authored_collider_groups: session.authoredGroups.length,
        new_collider_groups: newColliders,
        cloak: {
          ...settingsQa(session.cloak),
          joints: session.cloak.length,
          cg: rangeOf(session.cloak.map((j) => j.colliderGroups.length)),
          settings_authored: cloakCmp.filter((c) => c.settings).length,
          cg_authored: cloakCmp.filter((c) => c.cg).length,
        },
        hair: {
          ...settingsQa(session.hair),
          joints: session.hair.length,
          groups: hairGroups.length,
          cg: rangeOf(session.hair.map((j) => j.colliderGroups.length)),
          settings_authored: hairCmp.filter((c) => c.settings).length,
          cg_authored: hairCmp.filter((c) => c.cg).length,
        },
        hair_groups: hairGroups,
      };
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
