/** OpenANI-1 producer contract shapes shared by the host bridge and the renderer neuro layer (spec §3.6). */

export type OpenaniState = "off" | "starting" | "ready" | "degraded" | "error";

/**
 * VRM 0.x humanoid thumb names → the VRM 1.0 names three-vrm's normalized rig uses (spec §3.6).
 * The producer echoes the avatar's raw humanoid names, so on a VRM 0.x avatar its thumb deltas
 * arrive as Proximal/Intermediate/Distal; the middle one (`Intermediate`) is not a VRM 1.0 name,
 * and `Proximal` means VRM 1.0 `Metacarpal` (the root of the thumb chain). Six names: 2 hands × 3.
 */
export const VRM0_THUMB_ALIASES: Readonly<Record<string, string>> = {
  leftThumbProximal: "leftThumbMetacarpal",
  leftThumbIntermediate: "leftThumbProximal",
  leftThumbDistal: "leftThumbDistal",
  rightThumbProximal: "rightThumbMetacarpal",
  rightThumbIntermediate: "rightThumbProximal",
  rightThumbDistal: "rightThumbDistal",
};

/** Maps a producer bone name to the normalized-rig bone name; only VRM 0.x needs the thumb alias. */
export function canonicalHumanoidBoneName(
  name: string,
  metaVersion: string | null | undefined,
): string {
  if (metaVersion !== "0") return name;
  return VRM0_THUMB_ALIASES[name] ?? name;
}

export interface OpenaniStatus {
  state: OpenaniState;
  session_id?: string;
  reason?: string;
  stderr_tail?: string[];
  ready_ms?: number;
  bones_accepted?: number;
  gestures?: string[];
  face?: boolean;
  last_pose_age_ms?: number;
  /** p50 / p95 of the last 120 Rust `openani_sample` calls in ms (PERF-04, AC-P8). */
  sample_p50_ms?: number;
  sample_p95_ms?: number;
}

export interface SampleIdle {
  torso_gain: number;
  arm_gain: number;
  hand_gain: number;
  smoothing: number;
}

export interface SampleState {
  pose: "Front";
  activity: "Idle" | "Speaking";
  reaction: string;
  contact: null;
  motion_preset?: "calm" | "lively" | "weight-shift";
  idle?: SampleIdle;
}

export type QuatTuple = [number, number, number, number];

export interface PoseFrame {
  time_ms: number;
  rotations: Record<string, QuatTuple>;
  face: Record<string, number>;
  support: number;
  hem_contact: boolean;
  received_at_ms: number;
}

export interface OpenaniSampleResponse {
  pose: PoseFrame | null;
  age_ms: number;
}

/** What the renderer's neuro layer reads once per frame from its cached producer state. */
export interface NeuroPoseRead {
  pose: PoseFrame | null;
  age_ms: number;
  ready: boolean;
  face_ready: boolean;
  face_enabled: boolean;
}
