/** Webview side of the OpenANI-1 producer commands (spec §3.6). */

import type { OpenaniSampleResponse, OpenaniStatus, SampleState } from "../../contract/openani";
import { isTauri } from "../../tauri-env";

export interface OpenaniStartParams {
  avatarPath: string;
  bones: string[];
  program: string;
  args: string[];
  env?: Record<string, string>;
}

export interface OpenaniClient {
  start(params: OpenaniStartParams): Promise<{ session_id: string; state: string }>;
  /** Restarts the last session with the params Rust stored from the last start (spec §3.8 Retry). */
  retry(): Promise<{ session_id: string; state: string }>;
  stop(sessionId: string): Promise<{ ok: boolean }>;
  status(): Promise<OpenaniStatus>;
  sample(timeMs: number, state: SampleState): Promise<OpenaniSampleResponse>;
  gesture(
    sessionId: string,
    name: string,
    startMs: number,
    durationSec: number,
  ): Promise<{ accepted: boolean }>;
  speech(
    sessionId: string,
    wavPath: string,
    startMs: number,
    wavBase64?: string,
  ): Promise<{ accepted: boolean }>;
  clearSpeech(sessionId: string): Promise<{ accepted: boolean }>;
  /** QA flag: set env `YUI_QADEBUG=1` before launching YUI to make the webview log `openani_qastat`. */
  qaEnabled?(): Promise<boolean>;
}

const OFF_STATUS: OpenaniStatus = { state: "off" };

export function createOpenaniClient(
  invokeFn?: <T>(cmd: string, args?: unknown) => Promise<T>,
): OpenaniClient {
  async function call<T>(cmd: string, args?: unknown): Promise<T> {
    if (invokeFn) return invokeFn<T>(cmd, args);
    if (!isTauri()) throw new Error("OpenANI commands need the Tauri shell");
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(cmd, args as Record<string, unknown> | undefined);
  }
  return {
    async start(params) {
      return call("openani_start", {
        avatarPath: params.avatarPath,
        bones: params.bones,
        program: params.program,
        args: params.args,
        env: params.env ?? {},
      });
    },
    stop(sessionId) {
      return call("openani_stop", { sessionId });
    },
    retry() {
      return call("openani_retry");
    },
    async status() {
      if (!invokeFn && !isTauri()) return OFF_STATUS;
      return call<OpenaniStatus>("openani_status");
    },
    async sample(timeMs, state) {
      if (!invokeFn && !isTauri()) return { pose: null, age_ms: 0 };
      return call<OpenaniSampleResponse>("openani_sample", { timeMs, state });
    },
    gesture(sessionId, name, startMs, durationSec) {
      return call("openani_gesture", { sessionId, name, startMs, durationSec });
    },
    speech(sessionId, wavPath, startMs, wavBase64) {
      const args: Record<string, unknown> = { sessionId, wavPath, startMs };
      if (wavBase64 !== undefined) args.wavBase64 = wavBase64;
      return call("openani_speech", args);
    },
    clearSpeech(sessionId) {
      return call("openani_clear_speech", { sessionId });
    },
    async qaEnabled() {
      if (!invokeFn && !isTauri()) return false;
      return call<boolean>("openani_qa_enabled");
    },
  };
}

/**
 * Humanoid joints which travel in the `init` message (43 on Kagamine Len, spec §3.6).
 * Canonical (VRM 1.0) names; use `openaniBonesFor` to adapt the thumb names for VRM 0.x avatars:
 * the producer filters its own joints by exact raw humanoid names, and a VRM 0.x file calls them
 * Proximal/Intermediate/Distal (see `VRM0_THUMB_ALIASES`).
 */
export const OPENANI_BONES: readonly string[] = [
  "spine",
  "chest",
  "upperChest",
  "neck",
  "head",
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftThumbMetacarpal",
  "leftThumbProximal",
  "leftThumbDistal",
  "leftIndexProximal",
  "leftIndexIntermediate",
  "leftIndexDistal",
  "leftMiddleProximal",
  "leftMiddleIntermediate",
  "leftMiddleDistal",
  "leftRingProximal",
  "leftRingIntermediate",
  "leftRingDistal",
  "leftLittleProximal",
  "leftLittleIntermediate",
  "leftLittleDistal",
  "rightThumbMetacarpal",
  "rightThumbProximal",
  "rightThumbDistal",
  "rightIndexProximal",
  "rightIndexIntermediate",
  "rightIndexDistal",
  "rightMiddleProximal",
  "rightMiddleIntermediate",
  "rightMiddleDistal",
  "rightRingProximal",
  "rightRingIntermediate",
  "rightRingDistal",
  "rightLittleProximal",
  "rightLittleIntermediate",
  "rightLittleDistal",
];

/**
 * The `init` bone list for the loaded avatar. VRM 0.x files name the thumb joints
 * Proximal/Intermediate/Distal, so the producer only emits the ones whose raw name we sent;
 * three-vrm then addresses them through the alias table.
 */
export function openaniBonesFor(metaVersion: string | null | undefined): string[] {
  if (metaVersion !== "0") return [...OPENANI_BONES];
  const vrm0: Record<string, string> = {
    leftThumbMetacarpal: "leftThumbProximal",
    leftThumbProximal: "leftThumbIntermediate",
    rightThumbMetacarpal: "rightThumbProximal",
    rightThumbProximal: "rightThumbIntermediate",
  };
  return OPENANI_BONES.map((name) => vrm0[name] ?? name);
}
