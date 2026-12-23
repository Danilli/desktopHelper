/** OpenANI-1 producer contract shapes shared by the host bridge and the renderer neuro layer (spec §3.6). */

export type OpenaniState = "off" | "starting" | "ready" | "degraded" | "error";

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
