/**
 * Neuro-motion layer (spec §3.2): after the VRMA mixer wrote the normalized bones, slerps the
 * producer's rotations in by weight `w`. The layer is always below any explicit motion: `w` rises
 * only while motion-controller sits on the ambient idle baseline, and falls over 200 ms otherwise.
 */

import type { VRM } from "@pixiv/three-vrm";
import * as THREE from "three";
import type { ReactionTrigger } from "../../../config/validators/reactions/types";
import {
  canonicalHumanoidBoneName,
  type NeuroPoseRead,
  type PoseFrame,
} from "../../../contract/openani";
import type { NeuroFace, NeuroFaceDebug } from "../../expression/neuro-face/neuro-face";

/** Ramp timings in ms: 300 ms in (spec 250–400), 200 ms out. */
export const NEURO_RISE_MS = 300;
export const NEURO_FALL_MS = 200;
/** One frame's angular step cap per bone at 30 fps (spec AC-N1). */
export const NEURO_MAX_STEP_DEG = 12;
/** A frame older than this stops extending the ramp; older than the fallback drops to 0. */
export const NEURO_STALE_HOLD_MS = 500;
export const NEURO_STALE_FALLBACK_MS = 1500;
/** Consecutive layer exceptions treated as degraded. */
export const NEURO_MAX_ERRORS = 3;

/**
 * Rotation between the producer's canonical basis (+X character left, +Y up, +Z toward viewer)
 * and three-vrm's normalized-rig local frame. The normalized rig is built from the model's raw
 * glTF rest transforms (`VRMHumanoidRig._setupTransforms`): VRM 1.0 files already rest in the
 * canonical axes, but VRM 0.x files rest in a frame rotated π about Y (raw left = -X, raw front =
 * -Z). three-vrm-animation applies the identical x/z sign flip to VRM 0.x rotation tracks, which
 * is the conjugation below: q_rig = B^-1 · q_canonical · B.
 */
const VRM0_RIG_BASIS = new THREE.Quaternion(0, 1, 0, 0);
const IDENTITY_QUAT = new THREE.Quaternion();

export function rigBasisFor(metaVersion: string | null | undefined): THREE.Quaternion {
  return metaVersion === "0" ? VRM0_RIG_BASIS.clone() : new THREE.Quaternion();
}

/** Conjugates a canonical-basis delta into the normalized rig's local frame (`B^-1 q B`). */
export function canonicalDeltaToRigLocal(
  delta: THREE.Quaternion,
  basis: THREE.Quaternion,
  out = new THREE.Quaternion(),
): THREE.Quaternion {
  return out.copy(basis).invert().multiply(delta).multiply(basis);
}

/** Bones the neuro layer never writes: the VRMA baseline keeps hips, legs, feet and eyes. */
const PROTECTED_EXACT = new Set(["hips", "leftEye", "rightEye"]);
const PROTECTED_SUFFIXES = ["UpperLeg", "LowerLeg", "Leg", "Foot", "Toes"];

export function isProtectedNeuroBone(name: string): boolean {
  if (PROTECTED_EXACT.has(name)) return true;
  return PROTECTED_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** Freshness classification for a pose age (spec §3.8). */
export function poseFreshness(ageMs: number): "fresh" | "hold" | "stale" {
  if (!Number.isFinite(ageMs) || ageMs >= NEURO_STALE_FALLBACK_MS) return "stale";
  if (ageMs >= NEURO_STALE_HOLD_MS) return "hold";
  return "fresh";
}

/** What the motion playback is doing right now, as far as the neuro layer cares. */
export interface NeuroMotionView {
  id: string;
  kind: string;
  /** A clip override (dance): same id as idle but must not count as the idle baseline (AC-N4). */
  transient?: boolean;
  /** The reaction trigger that started this clip (tap/pat/pat_end/action), when a reaction played it. */
  trigger?: ReactionTrigger;
}

/** Why the neuro layer's weight is where it is: AC-N2/N3/N4 logs and the QA debug hook use it. */
export type NeuroLayerReason = "idle" | "tap" | "dance" | "gesture" | "retry";

/** Clip-id prefixes of the built-in touch motions (region_motions / body_tap / head_pat). */
const TAP_MOTION = /^(body_tap|head_pat|tap_)/;
/** Reaction triggers that are a touch on the avatar: a clip they asked for blends out as `tap`. */
const TAP_TRIGGERS: ReadonlySet<ReactionTrigger> = new Set(["tap", "pat"]);

/** True only on the plain ambient idle clip — a transient dance override rides on id `idle`. */
export function isNeuroIdleBaseline(cur: NeuroMotionView | null): boolean {
  return !!cur && cur.id === "idle" && cur.kind === "ambient" && !cur.transient;
}

export function neuroLayerReason(
  cur: NeuroMotionView | null,
  healthy: boolean,
  freshness: "fresh" | "hold" | "stale",
): NeuroLayerReason {
  // No usable producer frame (off, starting, error, stale): the fallback/retry reason.
  if (!healthy || freshness === "stale") return "retry";
  if (!cur) return "idle";
  if (cur.transient || cur.id.startsWith("dance")) return "dance";
  if (isNeuroIdleBaseline(cur)) return "idle";
  if (TAP_MOTION.test(cur.id)) return "tap";
  // Len UX reactions play ordinary clips (laugh, sheepish…) for a tap or a pat, so the clip id
  // alone cannot tell a touch from a backend gesture — the reaction's trigger can.
  if (cur.trigger && TAP_TRIGGERS.has(cur.trigger)) return "tap";
  return "gesture";
}

export type NeuroLayerPhase = "rise_start" | "rise_end" | "fall_start" | "fall_end";

/** Advances `w` toward `target` at the rise/fall rate, clamped to [0, 1]. */
export function nextNeuroWeight(w: number, target: 0 | 1, dtMs: number): number {
  const safeDt = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
  const delta = safeDt / (target === 1 ? NEURO_RISE_MS : NEURO_FALL_MS);
  const next = target === 1 ? w + delta : w - delta;
  return Math.min(1, Math.max(0, next));
}

/** Normalizes a provider quaternion tuple; returns null when it is unusable. */
export function quatFromTuple(q: readonly number[]): THREE.Quaternion | null {
  if (q.length !== 4) return null;
  const [x, y, z, w] = q;
  if (![x, y, z, w].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  const len = Math.hypot(x!, y!, z!, w!);
  if (!(len > 0)) return null;
  return new THREE.Quaternion(x! / len, y! / len, z! / len, w! / len);
}

/**
 * Slerps `from` toward `to` by `w`, limiting the interpolated delta to `maxStepRad` this frame.
 * Mutates and returns `out`; `w <= 0` copies `from` untouched.
 */
export function blendQuaternion(
  from: THREE.Quaternion,
  to: THREE.Quaternion,
  w: number,
  maxStepRad: number,
  out: THREE.Quaternion,
): THREE.Quaternion {
  if (!(w > 0)) return out.copy(from);
  const angle = from.angleTo(to);
  if (angle <= 1e-9) return out.copy(from);
  if (w >= 1) return out.copy(to);
  const capped = Math.min(w * angle, Math.max(0, maxStepRad));
  const t = capped / angle;
  return out.copy(from).slerp(to, t);
}

/** Reader the app supplies; a null source keeps the layer passive (w = 0). */
export interface NeuroPoseReader {
  read(nowMs: number): NeuroPoseRead;
}

export interface NeuroLayerStepContext {
  vrm: VRM;
  dt: number;
}

export interface NeuroLayer {
  /** Applies the neuro pose after motion.step and steps the face layer. */
  step(ctx: NeuroLayerStepContext): void;
  /** Restores the VRMA quaternions after vrm.update so the next mixer step starts from the baseline. */
  restore(): void;
  weight(): number;
  /** Current weight and reason for the QA debug hook (`__yuiOpenaniDebug`). */
  debug(): { w: number; reason: NeuroLayerReason };
  /** Richer QA snapshot: face weights, protected-bone quaternions before/after the layer, error count. */
  qa(): NeuroLayerQa;
  /** True while the face layer holds its preset lease. */
  faceActive(): boolean;
  setReader(reader: NeuroPoseReader | null): void;
  /** Called on VRM hotswap/dispose to drop per-model face state. */
  onVrmDisposed(): void;
}

export interface NeuroBoneQa {
  before: number[];
  after: number[];
  /** Rotation difference the layer introduced this frame, in degrees (AC-N8: must be 0 for legs/hips). */
  diff_deg: number;
}

export interface NeuroLayerQa {
  w: number;
  reason: NeuroLayerReason;
  /** Consecutive layer exceptions (0 = healthy). */
  errors: number;
  face: NeuroFaceDebug;
  /** Protected bones sampled just before and after the layer wrote its pose. */
  bones: Record<string, NeuroBoneQa>;
}

/** Protected bones the QA hook samples before/after the layer each frame (AC-N8). */
export const NEURO_QA_BONES = [
  "hips",
  "leftUpperLeg",
  "rightUpperLeg",
  "leftLowerLeg",
  "rightLowerLeg",
  "leftFoot",
  "rightFoot",
  "leftToes",
  "rightToes",
] as const;

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

function snapshotQaBones(vrm: VRM): Map<string, THREE.Quaternion> {
  const out = new Map<string, THREE.Quaternion>();
  const humanoid = vrm.humanoid;
  if (!humanoid) return out;
  for (const name of NEURO_QA_BONES) {
    const node = humanoid.getNormalizedBoneNode(name as never);
    if (node) out.set(name, node.quaternion.clone());
  }
  return out;
}

function diffQaBones(
  before: Map<string, THREE.Quaternion>,
  after: Map<string, THREE.Quaternion>,
): Record<string, NeuroBoneQa> {
  const out: Record<string, NeuroBoneQa> = {};
  for (const [name, q0] of before) {
    const q1 = after.get(name) ?? q0;
    out[name] = {
      before: q0.toArray().map(round4),
      after: q1.toArray().map(round4),
      diff_deg: round4(THREE.MathUtils.radToDeg(q0.angleTo(q1))),
    };
  }
  return out;
}

export function createNeuroLayer(deps: {
  face: NeuroFace;
  /** True when motion-controller's current motion is the ambient idle baseline. */
  isIdleBaseline: () => boolean;
  /** Current motion, so the layer log/hook can tell tap, dance, gesture and idle apart. */
  currentMotion?: () => NeuroMotionView | null;
  log?: {
    info?(event: string, fields?: Record<string, unknown>): void;
    warn(event: string, fields?: Record<string, unknown>): void;
  };
}): NeuroLayer {
  const { face } = deps;
  let reader: NeuroPoseReader | null = null;
  let w = 0;
  let errors = 0;
  let degraded = false;
  let reason: NeuroLayerReason = "idle";
  /** Reason captured when a fall began, reused for its `fall_end` line. */
  let fallReason: NeuroLayerReason | null = null;
  const tmp = new THREE.Quaternion();
  const capped = new THREE.Quaternion();
  /** Quaternions as the VRMA mixer left them; restored after vrm.update so the mixer never sees our write. */
  const originals = new Map<string, { node: THREE.Object3D; quat: THREE.Quaternion }>();
  /**
   * Last quaternion this layer wrote per bone. The 12°/frame cap (AC-N1) is measured against it,
   * not against the VRMA baseline: from the baseline the capped blend would stall a fast producer
   * pose at 12° and then snap when w reaches 1.
   */
  const applied = new Map<string, THREE.Quaternion>();
  /** Last frame's protected-bone snapshot for the QA hook. */
  let bones: Record<string, NeuroBoneQa> = {};

  function applyPose(vrm: VRM, pose: PoseFrame, weight: number, maxStepRad: number): void {
    const humanoid = vrm.humanoid;
    if (!humanoid) return;
    const metaVersion = (vrm as { meta?: { metaVersion?: string } }).meta?.metaVersion ?? null;
    const basis = rigBasisFor(metaVersion);
    const root = humanoid.normalizedHumanBonesRoot ?? null;

    interface Target {
      name: string;
      node: THREE.Object3D;
      /** Local delta in the rig frame relative to the nearest driven joint above. */
      delta: THREE.Quaternion;
    }

    const entries: Target[] = [];
    for (const [rawName, tuple] of Object.entries(pose.rotations)) {
      const name = canonicalHumanoidBoneName(rawName, metaVersion);
      if (isProtectedNeuroBone(name)) continue;
      const q = quatFromTuple(tuple);
      if (!q) continue;
      const node = humanoid.getNormalizedBoneNode(name as never);
      if (!node) continue;
      entries.push({ name, node, delta: canonicalDeltaToRigLocal(q, basis) });
    }
    if (entries.length === 0) return;

    // Snapshot the baseline rotations before writing anything: a child target may need the
    // baseline rotation of an ancestor the producer does not drive (hips under spine).
    const baseline = new Map<THREE.Object3D, THREE.Quaternion>();
    const remember = (start: THREE.Object3D): void => {
      let cur: THREE.Object3D | null = start;
      while (cur && cur !== root) {
        if (!baseline.has(cur)) baseline.set(cur, cur.quaternion.clone());
        cur = cur.parent;
      }
    };
    for (const e of entries) {
      remember(e.node);
      if (e.node.parent) remember(e.node.parent);
    }

    function baselineCumulative(node: THREE.Object3D): THREE.Quaternion {
      const chain: THREE.Object3D[] = [];
      let cur: THREE.Object3D | null = node;
      while (cur && cur !== root) {
        chain.push(cur);
        cur = cur.parent;
      }
      const acc = new THREE.Quaternion();
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        acc.multiply(baseline.get(chain[i]!) ?? IDENTITY_QUAT);
      }
      return acc;
    }

    const byName = new Map(entries.map((e) => [e.name, e]));
    const drivenByNode = new Map<THREE.Object3D, string>();
    for (const e of entries) drivenByNode.set(e.node, e.name);

    // Cumulative rig-frame rotation each driven bone must reach: the producer states deltas
    // relative to the nearest driven joint above, so the chain product reconstructs its absolute
    // world delta (conjugated into the rig frame).
    const totals = new Map<string, THREE.Quaternion>();
    const computing = new Set<string>();
    function totalFor(name: string): THREE.Quaternion {
      const cached = totals.get(name);
      if (cached) return cached;
      const entry = byName.get(name)!;
      if (computing.has(name)) return entry.delta; // defensive: a cyclic hierarchy is not valid
      computing.add(name);
      let aboveName: string | null = null;
      let cur = entry.node.parent;
      while (cur && cur !== root) {
        const n = drivenByNode.get(cur);
        if (n) {
          aboveName = n;
          break;
        }
        cur = cur.parent;
      }
      const total = new THREE.Quaternion();
      if (aboveName) total.copy(totalFor(aboveName)).multiply(entry.delta);
      else total.copy(entry.delta);
      computing.delete(name);
      totals.set(name, total);
      return total;
    }

    const local = new THREE.Quaternion();
    for (const e of entries) {
      const targetTotal = totalFor(e.name);
      // The node's local rotation is targetTotal relative to its immediate parent's rotation.
      // When the producer skips the parent (hips) the parent keeps its VRMA baseline rotation,
      // so divide it out — the producer's `spine` delta is already absolute in canonical space.
      const parent = e.node.parent;
      const parentName = parent && parent !== root ? drivenByNode.get(parent) : undefined;
      const parentTotal = parentName
        ? totalFor(parentName)
        : parent && parent !== root
          ? baselineCumulative(parent)
          : IDENTITY_QUAT;
      local.copy(parentTotal).invert().multiply(targetTotal);
      if (!originals.has(e.name)) {
        originals.set(e.name, {
          node: e.node,
          quat: (baseline.get(e.node) ?? e.node.quaternion).clone(),
        });
      }
      blendQuaternion(e.node.quaternion, local, weight, Number.POSITIVE_INFINITY, tmp);
      const prev = applied.get(e.name);
      if (prev) {
        const step = prev.angleTo(tmp);
        if (step > maxStepRad) {
          capped.copy(tmp);
          tmp.copy(prev).slerp(capped, maxStepRad / step);
        }
      }
      e.node.quaternion.copy(tmp);
      if (prev) prev.copy(tmp);
      else applied.set(e.name, tmp.clone());
    }
  }

  return {
    step(ctx) {
      const { vrm } = ctx;
      const dtMs = Math.max(0, ctx.dt * 1000);
      const prevW = w;
      let read: NeuroPoseRead = {
        pose: null,
        age_ms: Number.POSITIVE_INFINITY,
        ready: false,
        face_ready: false,
        face_enabled: false,
      };
      try {
        if (reader) read = reader.read(performance.now());
      } catch (err) {
        errors += 1;
        deps.log?.warn("neuro_read_error", { error: String(err) });
        read = {
          pose: null,
          age_ms: Number.POSITIVE_INFINITY,
          ready: false,
          face_ready: false,
          face_enabled: false,
        };
      }

      const fresh = read.pose ? poseFreshness(read.age_ms) : "stale";
      const eligible = !degraded && read.ready && read.pose !== null && fresh !== "stale";
      const idle = eligible && deps.isIdleBaseline();
      const target: 0 | 1 = idle ? 1 : 0;
      // Reason for the layer log / debug hook: derived before the ramp so a fall line says why.
      reason = neuroLayerReason(
        deps.currentMotion?.() ?? null,
        !degraded && read.ready && read.pose !== null,
        fresh,
      );
      // A held frame (500–1500 ms) keeps the current weight and pose; a fresh/zero target ramps.
      w = fresh === "hold" && idle ? w : nextNeuroWeight(w, target, dtMs);

      try {
        const before = w > 0 && read.pose ? snapshotQaBones(vrm) : null;
        if (w > 0 && read.pose) {
          applyPose(vrm, read.pose, w, THREE.MathUtils.degToRad(NEURO_MAX_STEP_DEG) * ctx.dt * 30);
        }
        if (before) bones = diffQaBones(before, snapshotQaBones(vrm));
        if (w === 0) {
          applied.clear();
          bones = {};
        }
        const faceEnabled = w > 0.05 && read.face_enabled && read.face_ready && read.pose !== null;
        face.step(ctx.dt, vrm, read.pose?.face ?? null, faceEnabled);
        errors = 0;
      } catch (err) {
        errors += 1;
        deps.log?.warn("neuro_layer_error", { error: String(err), errors });
        if (errors >= NEURO_MAX_ERRORS) {
          degraded = true;
          w = 0;
          reason = "retry";
          face.reset();
        }
      }

      // One info line per weight transition (no per-frame spam): the QA log measures the
      // 200/300 ms blends of AC-N2/N3/N4 from `phase` + `t_ms` + `w`.
      const emit = (phase: NeuroLayerPhase, value: number, why: NeuroLayerReason): void => {
        deps.log?.info?.("openani_layer", {
          w: Number(value.toFixed(2)),
          reason: why,
          phase,
          t_ms: Math.round(performance.now()),
        });
      };
      if (w > prevW) {
        if (prevW === 0) {
          fallReason = null;
          emit("rise_start", w, reason);
        }
        if (w === 1) emit("rise_end", w, reason);
      } else if (w < prevW) {
        if (fallReason === null) {
          fallReason = reason;
          emit("fall_start", w, fallReason);
        }
        if (w === 0) {
          emit("fall_end", w, fallReason);
          fallReason = null;
        }
      }
    },
    restore() {
      for (const { node, quat } of originals.values()) node.quaternion.copy(quat);
      originals.clear();
    },
    weight() {
      return w;
    },
    debug() {
      return { w, reason };
    },
    qa() {
      return {
        w: Math.round(w * 1000) / 1000,
        reason,
        errors,
        face: face.debug(),
        bones,
      };
    },
    faceActive() {
      return face.active();
    },
    setReader(next) {
      reader = next;
      degraded = false;
      errors = 0;
    },
    onVrmDisposed() {
      w = 0;
      reason = "idle";
      fallReason = null;
      face.reset();
      originals.clear();
      applied.clear();
      bones = {};
    },
  };
}
