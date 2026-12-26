/**
 * Len user config — `<app_data>/configs/user.json` (83 §1): only overrides on top of the shipped
 * configs (diff, not a full copy). Pure parse / merge helpers + the native I/O adapter.
 *
 * A broken user file never breaks Len: parse failures fall back to defaults, a bad override is
 * skipped field-by-field, and only a well-formed override replaces a rule's `do` field wholesale.
 */
import type { EmotionId } from "../contract";
import { isTauri } from "../tauri-env";
import {
  type PickEmotion,
  type PickMotion,
  type PickReplica,
  REACTION_EMOTION_IDS,
  type ReactionEffect,
  type ReactionRule,
  type ReactionsConfig,
} from "./validators/reactions/types";
import { ConfigError, isObject } from "./validators/shared";
import {
  defaultLlmTriggers,
  type LlmTriggerSettings,
  normalizeLlmTriggers,
} from "./validators/llm-triggers";

const USER_CONFIG_VERSION = 1 as const;
export const AVATAR_SCALE_MIN = 60;
export const AVATAR_SCALE_MAX = 120;
export const AVATAR_SCALE_STEP = 5;
const DEFAULT_AVATAR_SCALE_PCT = 100;
/** user.json size cap: a hand-edited overrides file has no reason to grow past this (83 §1.1). */
const USER_CONFIG_MAX_BYTES = 64 * 1024;
const USER_CONFIG_OVERRIDE_KEYS = ["emotion", "motion", "replica"] as const;
/** Pose change speed (83 D30 / 106 M4–M5): 0.5…2.0, step 0.1, default 1.0. */
export const POSE_RATE_MIN = 0.5;
export const POSE_RATE_MAX = 2.0;
export const POSE_RATE_STEP = 0.1;
export const DEFAULT_POSE_RATE = 1.0;

export interface PoseRate {
  idle: number;
  sit: number;
}

export interface UserRuleOverride {
  emotion?: PickEmotion;
  motion?: PickMotion;
  replica?: PickReplica;
}

/** OpenANI-1 producer settings (spec §3.5). */
export interface NeuroMotionIdle {
  torso_gain: number;
  arm_gain: number;
  hand_gain: number;
  smoothing: number;
}

export interface NeuroMotionFidelity {
  face: boolean;
  gestures: boolean;
  speech: boolean;
}

export interface NeuroMotionTiming {
  startup_timeout_ms: number;
  sample_timeout_ms: number;
  stale_hold_ms: number;
  stale_fallback_ms: number;
}

export type NeuroMotionPreset = "calm" | "lively" | "weight-shift";

export interface NeuroMotionConfig {
  enabled: boolean;
  program: string;
  args: string[];
  style: number | null;
  motion_preset: NeuroMotionPreset;
  idle: NeuroMotionIdle;
  fidelity: NeuroMotionFidelity;
  timing: NeuroMotionTiming;
}

/** SpringBone override settings (spec §5). */
export interface SpringboneConfig {
  preset: string;
  use_authored: boolean;
  hair_tune: boolean;
}

export interface UserConfig {
  version: typeof USER_CONFIG_VERSION;
  avatar_scale_pct: number;
  /** Optional in the file (83 §1.2, ред. 22.12): missing/bad → 1.0 per axis. */
  pose_rate?: PoseRate;
  reaction_rules: Record<string, UserRuleOverride>;
  /** Which self-started triggers may call the model (19 flat keys; all false = only on a user turn). */
  llm_triggers: LlmTriggerSettings;
  neuro_motion: NeuroMotionConfig;
  springbone: SpringboneConfig;
}

const NEURO_MOTION_PRESETS: readonly NeuroMotionPreset[] = ["calm", "lively", "weight-shift"];
const DEFAULT_NEURO_ARGS = [
  "D:\\hermes\\openanimates\\models\\openani-1\\openani_producer.py",
  "--avatar",
  "{avatar}",
  "--device",
  "cpu",
];

export function defaultNeuroMotionConfig(): NeuroMotionConfig {
  return {
    enabled: false,
    program: "D:\\hermes\\openani-venv\\Scripts\\python.exe",
    args: [...DEFAULT_NEURO_ARGS],
    style: null,
    motion_preset: "calm",
    idle: { torso_gain: 0.26, arm_gain: 0.14, hand_gain: 0.07, smoothing: 0.5 },
    fidelity: { face: true, gestures: true, speech: true },
    timing: {
      startup_timeout_ms: 60000,
      sample_timeout_ms: 2000,
      stale_hold_ms: 500,
      stale_fallback_ms: 1500,
    },
  };
}

export function defaultSpringboneConfig(): SpringboneConfig {
  return { preset: "coat_hair", use_authored: false, hair_tune: false };
}

const unitValue = (v: unknown, fallback: number): number =>
  isNum(v) ? Math.min(1, Math.max(0, v)) : fallback;
const positiveInt = (v: unknown, fallback: number): number =>
  isNum(v) && v > 0 ? Math.round(v) : fallback;

/** Missing or bad fields fall back individually; never throws. */
export function normalizeNeuroMotionConfig(v: unknown): NeuroMotionConfig {
  const d = defaultNeuroMotionConfig();
  const src = isObject(v) ? v : {};
  const idle = isObject(src.idle) ? src.idle : {};
  const fidelity = isObject(src.fidelity) ? src.fidelity : {};
  const timing = isObject(src.timing) ? src.timing : {};
  const styleRaw = src.style;
  const style =
    styleRaw === null || styleRaw === undefined
      ? null
      : isNum(styleRaw) && styleRaw >= 0 && styleRaw <= 82
        ? Math.round(styleRaw)
        : d.style;
  const args =
    Array.isArray(src.args) && src.args.every((a) => typeof a === "string")
      ? [...(src.args as string[])]
      : d.args;
  return {
    enabled: src.enabled === true,
    program: typeof src.program === "string" ? src.program : d.program,
    args,
    style,
    motion_preset: (NEURO_MOTION_PRESETS as readonly string[]).includes(src.motion_preset as string)
      ? (src.motion_preset as NeuroMotionPreset)
      : d.motion_preset,
    idle: {
      torso_gain: unitValue(idle.torso_gain, d.idle.torso_gain),
      arm_gain: unitValue(idle.arm_gain, d.idle.arm_gain),
      hand_gain: unitValue(idle.hand_gain, d.idle.hand_gain),
      smoothing: unitValue(idle.smoothing, d.idle.smoothing),
    },
    fidelity: {
      face: fidelity.face !== false,
      gestures: fidelity.gestures !== false,
      speech: fidelity.speech !== false,
    },
    timing: {
      startup_timeout_ms: positiveInt(timing.startup_timeout_ms, d.timing.startup_timeout_ms),
      sample_timeout_ms: positiveInt(timing.sample_timeout_ms, d.timing.sample_timeout_ms),
      stale_hold_ms: positiveInt(timing.stale_hold_ms, d.timing.stale_hold_ms),
      stale_fallback_ms: positiveInt(timing.stale_fallback_ms, d.timing.stale_fallback_ms),
    },
  };
}

export function normalizeSpringboneConfig(v: unknown): SpringboneConfig {
  const src = isObject(v) ? v : {};
  return {
    preset: "coat_hair",
    use_authored: src.use_authored === true,
    hair_tune: src.hair_tune === true,
  };
}

interface SkippedOverride {
  rule_id: string;
  reason: string;
}

export type ParsedUserConfig =
  | { kind: "ok"; config: UserConfig; skipped: SkippedOverride[] }
  | { kind: "invalid"; reason: string }
  | { kind: "unsupported_version"; version: number };

const RULE_ID_RE = /^[a-z][a-z0-9_.]{0,39}$/;
const MOTION_ID_RE = /^[^\u0000-\u001F\u007F ](?:[^\u0000-\u001F\u007F]*[^\u0000-\u001F\u007F ])?$/;
const MOTION_ID_MAX = 40;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isNegatableText = (v: unknown): v is string =>
  typeof v === "string" && v.length >= 1 && v.length <= 80;

/** Clamp the avatar scale to 60..120 and snap it to the nearest step of 5; a non-number is 100. */
export function normalizeAvatarScalePct(v: unknown): number {
  if (!isNum(v)) return DEFAULT_AVATAR_SCALE_PCT;
  const clamped = Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, v));
  const snapped = Math.round(clamped / AVATAR_SCALE_STEP) * AVATAR_SCALE_STEP;
  return Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, snapped));
}

export function defaultUserConfig(): UserConfig {
  return {
    version: USER_CONFIG_VERSION,
    avatar_scale_pct: DEFAULT_AVATAR_SCALE_PCT,
    pose_rate: { idle: DEFAULT_POSE_RATE, sit: DEFAULT_POSE_RATE },
    reaction_rules: {},
    llm_triggers: defaultLlmTriggers(),
    neuro_motion: defaultNeuroMotionConfig(),
    springbone: defaultSpringboneConfig(),
  };
}

/** Clamp a pose rate to 0.5..2.0 and snap it to the 0.1 grid; a non-number is 1.0. */
export function normalizePoseRateValue(v: unknown): number {
  if (!isNum(v)) return DEFAULT_POSE_RATE;
  const clamped = Math.min(POSE_RATE_MAX, Math.max(POSE_RATE_MIN, v));
  const snapped = Math.round(clamped / POSE_RATE_STEP) * POSE_RATE_STEP;
  return Math.min(POSE_RATE_MAX, Math.max(POSE_RATE_MIN, Math.round(snapped * 10) / 10));
}

/** A bad pose_rate object (or a missing one) falls back field-by-field to 1.0. */
export function normalizePoseRate(v: unknown): PoseRate {
  const src = isObject(v) ? v : {};
  return { idle: normalizePoseRateValue(src.idle), sit: normalizePoseRateValue(src.sit) };
}

export function isValidMotionId(v: unknown): v is string {
  return (
    typeof v === "string" && v.length >= 1 && v.length <= MOTION_ID_MAX && MOTION_ID_RE.test(v)
  );
}

function validEmotionPick(v: unknown): v is PickEmotion {
  if (!isObject(v)) return false;
  if ("random" in v) {
    if (Object.keys(v).some((k) => k !== "random")) return false;
    const list = v.random;
    if (!Array.isArray(list) || list.length < 1 || list.length > 10) return false;
    let total = 0;
    for (const e of list) {
      if (!isObject(e) || Object.keys(e).some((k) => k !== "id" && k !== "weight")) return false;
      if (typeof e.id !== "string" || !(REACTION_EMOTION_IDS as readonly string[]).includes(e.id))
        return false;
      if (e.weight !== undefined && (!isNum(e.weight) || e.weight <= 0)) return false;
      total += e.weight === undefined ? 1 : e.weight;
    }
    return total > 0;
  }
  return (
    Object.keys(v).length === 1 &&
    typeof v.id === "string" &&
    (REACTION_EMOTION_IDS as readonly string[]).includes(v.id)
  );
}

function validMotionPick(v: unknown): v is PickMotion {
  if (!isObject(v)) return false;
  if ("random" in v) {
    if (Object.keys(v).some((k) => k !== "random")) return false;
    const list = v.random;
    if (!Array.isArray(list) || list.length < 1 || list.length > 10) return false;
    let total = 0;
    for (const e of list) {
      if (!isObject(e) || Object.keys(e).some((k) => k !== "id" && k !== "weight")) return false;
      if (!isValidMotionId(e.id)) return false;
      if (e.weight !== undefined && (!isNum(e.weight) || e.weight <= 0)) return false;
      total += e.weight === undefined ? 1 : e.weight;
    }
    return total > 0;
  }
  return Object.keys(v).length === 1 && isValidMotionId(v.id);
}

function validReplica(v: unknown): v is PickReplica {
  if (v === null) return true;
  if (!isObject(v)) return false;
  if ("random" in v) {
    if (Object.keys(v).some((k) => k !== "random")) return false;
    const list = v.random;
    if (!Array.isArray(list) || list.length < 1 || list.length > 10) return false;
    let total = 0;
    for (const e of list) {
      if (!isObject(e) || Object.keys(e).some((k) => k !== "text" && k !== "weight")) return false;
      if (!isNegatableText(e.text)) return false;
      if (e.weight !== undefined && (!isNum(e.weight) || e.weight <= 0)) return false;
      total += e.weight === undefined ? 1 : e.weight;
    }
    return total > 0;
  }
  return Object.keys(v).length === 1 && isNegatableText(v.text);
}

/** A well-formed override: only the editable `do` fields, each of the exact pick shape. */
function validRuleOverride(v: unknown): v is UserRuleOverride {
  if (!isObject(v)) return false;
  for (const k of Object.keys(v)) {
    if (!(USER_CONFIG_OVERRIDE_KEYS as readonly string[]).includes(k)) return false;
  }
  if (v.emotion !== undefined && !validEmotionPick(v.emotion)) return false;
  if (v.motion !== undefined && !validMotionPick(v.motion)) return false;
  if (v.replica !== undefined && !validReplica(v.replica)) return false;
  return true;
}

function pickMotionId(p: PickMotion): string | null {
  if ("id" in p) return p.id;
  const first = p.random[0];
  return first ? first.id : null;
}

/** Error reason for a motion override with an id outside the active catalog, else null. */
function motionUnavailable(
  override: UserRuleOverride,
  knownMotionIds?: ReadonlySet<string>,
): string | null {
  if (!override.motion || !knownMotionIds) return null;
  const ids =
    "id" in override.motion ? [override.motion.id] : override.motion.random.map((e) => e.id);
  return ids.every((id) => knownMotionIds.has(id)) ? null : "motion_unavailable";
}

/**
 * Parse a user.json value. Never throws: `invalid` / `unsupported_version` keep the caller on
 * shipped defaults; bad overrides inside an otherwise valid file are dropped and reported.
 */
export function parseUserConfig(raw: unknown): ParsedUserConfig {
  if (!isObject(raw)) return { kind: "invalid", reason: "not an object" };
  const version = raw.version;
  if (version !== undefined && version !== USER_CONFIG_VERSION) {
    return typeof version === "number"
      ? { kind: "unsupported_version", version }
      : { kind: "invalid", reason: "version" };
  }
  for (const k of Object.keys(raw)) {
    if (
      k !== "version" &&
      k !== "avatar_scale_pct" &&
      k !== "pose_rate" &&
      k !== "reaction_rules" &&
      k !== "llm_triggers" &&
      k !== "neuro_motion" &&
      k !== "springbone"
    ) {
      return { kind: "invalid", reason: `unknown key "${k}"` };
    }
  }
  if (raw.reaction_rules !== undefined && !isObject(raw.reaction_rules)) {
    return { kind: "invalid", reason: "reaction_rules" };
  }
  const skipped: SkippedOverride[] = [];
  const rules: Record<string, UserRuleOverride> = {};
  const source = (raw.reaction_rules ?? {}) as Record<string, unknown>;
  for (const [ruleId, override] of Object.entries(source)) {
    if (!RULE_ID_RE.test(ruleId)) {
      skipped.push({ rule_id: ruleId, reason: "bad_rule_id" });
      continue;
    }
    if (!validRuleOverride(override)) {
      skipped.push({ rule_id: ruleId, reason: "bad_override" });
      continue;
    }
    rules[ruleId] = override;
  }
  return {
    kind: "ok",
    config: {
      version: USER_CONFIG_VERSION,
      avatar_scale_pct: normalizeAvatarScalePct(raw.avatar_scale_pct),
      pose_rate: normalizePoseRate(raw.pose_rate),
      reaction_rules: rules,
      llm_triggers: normalizeLlmTriggers(raw.llm_triggers),
      neuro_motion: normalizeNeuroMotionConfig(raw.neuro_motion),
      springbone: normalizeSpringboneConfig(raw.springbone),
    },
    skipped,
  };
}

/** Parse a raw JSON string, catching JSON syntax errors as `invalid`. */
export function parseUserConfigText(text: string | null): ParsedUserConfig {
  if (text === null || text.trim() === "")
    return { kind: "ok", config: defaultUserConfig(), skipped: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "invalid", reason: "not JSON" };
  }
  return parseUserConfig(raw);
}

/**
 * Layer the user's overrides over the shipped reactions (83 §1.3): every rule keeps its order,
 * `when`/`priority`/`cooldown_ms`/`charge`/`counters`/`hold_ms`/`force` come from install; only
 * the overridden `do` fields are replaced. An override whose motion left the catalog is skipped
 * whole (the shipped rule stays in force); unknown rule ids are ignored.
 */
export function mergeReactions(
  base: ReactionsConfig,
  user: UserConfig,
  opts: { knownMotionIds?: ReadonlySet<string>; onSkipped?: (s: SkippedOverride) => void } = {},
): { config: ReactionsConfig; skipped: SkippedOverride[] } {
  const skipped: SkippedOverride[] = [];
  const knownRules = new Set(base.rules.map((r) => r.id));
  for (const ruleId of Object.keys(user.reaction_rules)) {
    if (!knownRules.has(ruleId)) {
      const s = { rule_id: ruleId, reason: "orphan_rule" };
      skipped.push(s);
      opts.onSkipped?.(s);
    }
  }
  const rules: ReactionRule[] = base.rules.map((rule) => {
    const o = user.reaction_rules[rule.id];
    if (!o || !validRuleOverride(o)) return rule;
    const unavailable = motionUnavailable(o, opts.knownMotionIds);
    if (unavailable) {
      const s = { rule_id: rule.id, reason: unavailable };
      skipped.push(s);
      opts.onSkipped?.(s);
      return rule;
    }
    const doNext: ReactionEffect = { ...rule.do };
    if (o.emotion !== undefined) doNext.emotion = o.emotion;
    if (o.motion !== undefined) doNext.motion = o.motion;
    if (o.replica !== undefined) doNext.replica = o.replica;
    return { ...rule, do: doNext };
  });
  return { config: { ...base, rules }, skipped };
}

/** Validate a merged config with the same rules as reactions.json; throws ConfigError(file). */
export function mergedReactionsOrThrow(
  base: ReactionsConfig,
  user: UserConfig,
  opts: {
    knownMotionIds?: ReadonlySet<string>;
    validate: (raw: unknown, o: { motionIds?: ReadonlySet<string> }) => ReactionsConfig;
  },
): { config: ReactionsConfig; skipped: SkippedOverride[] } {
  const merged = mergeReactions(base, user, { knownMotionIds: opts.knownMotionIds });
  const validated = opts.validate(merged.config, {
    ...(opts.knownMotionIds ? { motionIds: opts.knownMotionIds } : {}),
  });
  return { config: validated, skipped: merged.skipped };
}

/** The dominant member of a pick (the heaviest; first on a tie) — the value a select shows. */
export function dominantEmotion(pick: PickEmotion | undefined): EmotionId | null {
  if (!pick) return null;
  if ("id" in pick) return pick.id;
  let best = pick.random[0];
  if (!best) return null;
  for (const e of pick.random) if ((e.weight ?? 1) > (best.weight ?? 1)) best = e;
  return best.id;
}

export function dominantMotion(pick: PickMotion | undefined): string | null {
  if (!pick) return null;
  if ("id" in pick) return pick.id;
  let best = pick.random[0];
  if (!best) return null;
  for (const e of pick.random) if ((e.weight ?? 1) > (best.weight ?? 1)) best = e;
  return best.id;
}

/** All replica texts of a pick (null = the rule stays silent). */
export function replicaTexts(pick: PickReplica | undefined): string[] {
  if (!pick) return [];
  if (pick === null) return [];
  if ("text" in pick) return [pick.text];
  return pick.random.map((e) => e.text);
}

/** Build a replica pick from the edited phrase list (83 §2.5): [] → null, 1 → {text}, n → random. */
export function replicaFromTexts(texts: readonly string[]): PickReplica {
  const clean = texts.map((t) => t.replace(/\r?\n/g, " ").trim()).filter((t) => t.length > 0);
  if (clean.length === 0) return null;
  if (clean.length === 1) return { text: clean[0]! };
  return { random: clean.map((text) => ({ text })) };
}

/** Serialize user config as a pretty UTF-8 JSON file body (2-space indent, trailing newline). */
export function serializeUserConfig(config: UserConfig): string {
  const ordered: UserConfig = {
    version: USER_CONFIG_VERSION,
    avatar_scale_pct: normalizeAvatarScalePct(config.avatar_scale_pct),
    ...(config.pose_rate ? { pose_rate: normalizePoseRate(config.pose_rate) } : {}),
    reaction_rules: config.reaction_rules,
    llm_triggers: normalizeLlmTriggers(config.llm_triggers),
    neuro_motion: normalizeNeuroMotionConfig(config.neuro_motion),
    springbone: normalizeSpringboneConfig(config.springbone),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/** I/O for user.json: native commands under Tauri, localStorage in a browser dev build. */
export interface UserConfigIo {
  read(): Promise<string | null>;
  write(json: string): Promise<void>;
}

const DEV_USER_CONFIG_KEY = "yui.dev.len_user_config";

export function createUserConfigIo(): UserConfigIo {
  return {
    async read() {
      if (isTauri()) {
        const { invoke } = await import("@tauri-apps/api/core");
        return (await invoke<string | null>("read_user_config")) ?? null;
      }
      try {
        return globalThis.localStorage?.getItem(DEV_USER_CONFIG_KEY) ?? null;
      } catch {
        return null;
      }
    },
    async write(json) {
      if (new TextEncoder().encode(json).length > USER_CONFIG_MAX_BYTES) {
        throw new Error("user.json is larger than 64 KB");
      }
      if (isTauri()) {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("write_user_config", { json });
        return;
      }
      try {
        globalThis.localStorage?.setItem(DEV_USER_CONFIG_KEY, json);
      } catch (err) {
        throw new Error(String(err));
      }
    },
  };
}

/** A ConfigError naming user.json so the reload-error logger can route it to a dedicated warn. */
export function userConfigError(reason: string): ConfigError {
  return new ConfigError("user.json", [reason]);
}

/** The largest `user.json` accepted, for tests/diagnostics. */
export { pickMotionId };
