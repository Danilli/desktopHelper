/** configs/reactions.json — declarative reactions of Len UX (mirror of reactions.schema.json). */
import type { EmotionId } from "../../../contract";

export const REACTION_EMOTION_IDS: readonly EmotionId[] = [
  "neutral",
  "happy",
  "angry",
  "sad",
  "relaxed",
  "surprised",
  "thinking",
  "curious",
  "sleepy",
  "embarrassed",
];

/** The original 8 motions of the agent vocabulary (docs/guide/motions.md). Kept as the documented
 *  baseline; reactions now accept any motion id from the active catalog (83 §3.5), checked by the
 *  validator against `motionIds`. */
export type ReactionMotionId = string;

export const ZONE_BONES = [
  "head",
  "chest",
  "hips",
  "leftHand",
  "rightHand",
  "leftLowerLeg",
  "rightLowerLeg",
  "leftFoot",
  "rightFoot",
] as const;
export type ZoneBone = (typeof ZONE_BONES)[number];

export const REACTION_TRIGGERS = ["tap", "pat", "pat_end", "action"] as const;
export type ReactionTrigger = (typeof REACTION_TRIGGERS)[number];

export const REACTION_ACTIONS = [
  "encourage",
  "pat",
  "praise",
  "rest",
  "call",
  "stop_turn",
  "stop",
] as const;
export type ReactionActionId = (typeof REACTION_ACTIONS)[number];

/** [x, y] in the silhouette box: x 0..1 left→right, y 0..1 top→bottom. */
type NormPoint = [number, number];

export type ZoneShape =
  | { type: "circle"; at: ZoneBone; r: number }
  | { type: "circle"; at: NormPoint; r: number }
  | { type: "rect"; x: number; y: number; w: number; h: number }
  | { type: "polygon"; points: NormPoint[] };

export interface ReactionZone {
  id: string;
  hit_priority: number;
  shapes: ZoneShape[];
}

export interface Weighted<T> {
  item: T;
  weight: number;
}

export type PickEmotion = { id: EmotionId } | { random: Array<{ id: EmotionId; weight?: number }> };
export type PickMotion =
  | { id: ReactionMotionId }
  | { random: Array<{ id: ReactionMotionId; weight?: number }> };
export type PickReplica =
  | null
  | { text: string }
  | { random: Array<{ text: string; weight?: number }> };

/** Replica text limits: one line holds 1..80 characters; one rule carries at most 10 variants. */
export const REPLICA_TEXT_MIN = 1;
export const REPLICA_TEXT_MAX = 80;
/** Cap of a `random` pick pool (emotion, motion or replica) — the same 10 as a replica list. */
export const REPLICA_MAX_COUNT = 10;

export interface ReactionEffect {
  emotion?: PickEmotion;
  motion?: PickMotion;
  replica?: PickReplica;
  hold_ms?: number;
  charge?: number;
  counters?: Record<string, number>;
  force?: boolean;
}

export interface ReactionWhen {
  trigger: ReactionTrigger | ReactionTrigger[];
  zone?: string | string[];
  action?: ReactionActionId | ReactionActionId[];
  condition?: string;
}

export interface ReactionRule {
  id: string;
  when: ReactionWhen;
  priority?: number;
  cooldown_ms?: number;
  once?: boolean;
  do: ReactionEffect;
}

export interface ReactionLimits {
  default_cooldown_ms: number;
  replica_cooldown_ms: number;
  emotion_hold_ms: number;
  max_counters: number;
}

export interface ReactionCharge {
  enabled: boolean;
  sources: Array<"pat" | "action:pat">;
  threshold: number;
  decay_ms: number;
  reset_on: Array<"panic" | "status:stopped">;
}

/** Validated config; `limits` and `charge` have their defaults filled in. */
export interface ReactionsConfig {
  version: 1;
  limits: ReactionLimits;
  charge: ReactionCharge;
  zones: ReactionZone[];
  rules: ReactionRule[];
  fallback?: ReactionEffect;
}

/** What the engine is given per user event. */
export interface ReactionEvent {
  trigger: ReactionTrigger;
  zone?: string | null;
  action?: ReactionActionId | null;
  ts: number;
}
