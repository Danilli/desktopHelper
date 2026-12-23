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
  stop(sessionId: string): Promise<{ ok: boolean }>;
  status(): Promise<OpenaniStatus>;
  sample(timeMs: number, state: SampleState): Promise<OpenaniSampleResponse>;
  gesture(
    sessionId: string,
    name: string,
    startMs: number,
    durationSec: number,
  ): Promise<{ accepted: boolean }>;
  speech(sessionId: string, wavPath: string, startMs: number): Promise<{ accepted: boolean }>;
  clearSpeech(sessionId: string): Promise<{ accepted: boolean }>;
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
    speech(sessionId, wavPath, startMs) {
      return call("openani_speech", { sessionId, wavPath, startMs });
    },
    clearSpeech(sessionId) {
      return call("openani_clear_speech", { sessionId });
    },
  };
}

/** Humanoid joints which travel in the `init` message (43 on Kagamine Len, spec §3.6). */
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
