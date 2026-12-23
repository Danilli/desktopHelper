/** Live OpenANI-1 host status, owned by the pet window and mirrored into the settings window. */

import type { OpenaniState, OpenaniStatus } from "../../contract/openani";

export interface OpenaniUiStatus {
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

const STATES: readonly OpenaniState[] = ["off", "starting", "ready", "degraded", "error"];

export function emptyOpenaniStatus(): OpenaniUiStatus {
  return { state: "off" };
}

/** Keeps only the defined, well-typed fields the panel renders; unknown states fall back to off. */
export function toOpenaniUiStatus(
  raw: OpenaniStatus | OpenaniUiStatus | null | undefined,
): OpenaniUiStatus {
  if (!raw || typeof raw !== "object") return emptyOpenaniStatus();
  const state = STATES.includes(raw.state) ? raw.state : "off";
  const out: OpenaniUiStatus = { state };
  if (typeof raw.session_id === "string") out.session_id = raw.session_id;
  if (typeof raw.reason === "string") out.reason = raw.reason;
  if (Array.isArray(raw.stderr_tail)) {
    out.stderr_tail = raw.stderr_tail.filter((line): line is string => typeof line === "string");
  }
  if (typeof raw.ready_ms === "number" && Number.isFinite(raw.ready_ms))
    out.ready_ms = raw.ready_ms;
  if (typeof raw.bones_accepted === "number") out.bones_accepted = raw.bones_accepted;
  if (Array.isArray(raw.gestures)) {
    out.gestures = raw.gestures.filter((g): g is string => typeof g === "string");
  }
  if (typeof raw.face === "boolean") out.face = raw.face;
  if (typeof raw.last_pose_age_ms === "number" && Number.isFinite(raw.last_pose_age_ms)) {
    out.last_pose_age_ms = raw.last_pose_age_ms;
  }
  return out;
}

export interface OpenaniStatusStore {
  get(): OpenaniUiStatus;
  subscribe(cb: (value: OpenaniUiStatus) => void): () => void;
  set(next: OpenaniStatus | OpenaniUiStatus): void;
}

export function createOpenaniStatusStore(): OpenaniStatusStore {
  let value: OpenaniUiStatus = emptyOpenaniStatus();
  const subscribers = new Set<(value: OpenaniUiStatus) => void>();
  return {
    get: () => value,
    subscribe(cb) {
      subscribers.add(cb);
      return () => {
        subscribers.delete(cb);
      };
    },
    set(next) {
      const normalized = toOpenaniUiStatus(next);
      if (JSON.stringify(normalized) === JSON.stringify(value)) return;
      value = normalized;
      for (const cb of [...subscribers]) cb(value);
    },
  };
}
