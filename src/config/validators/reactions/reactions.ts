/**
 * configs/reactions.json validator: reactions.schema.json (strict) + semantics of spec §5.4.
 *
 * Collects every issue and throws one ConfigError; a rejected file keeps the previous snapshot
 * (store.ts). Conditions are parsed and type-checked here, so the engine never meets a bad one.
 */
import { isValidMotionId } from "../../user-config";
import { assertValid, ConfigError, isObject } from "../shared";
import { ConditionError, parseCondition } from "./condition/parser";
import {
  REACTION_ACTIONS,
  REACTION_EMOTION_IDS,
  REACTION_TRIGGERS,
  REPLICA_MAX_COUNT,
  REPLICA_TEXT_MAX,
  REPLICA_TEXT_MIN,
  type ReactionCharge,
  type ReactionEffect,
  type ReactionLimits,
  type ReactionRule,
  type ReactionsConfig,
  type ReactionZone,
  ZONE_BONES,
  type ZoneShape,
} from "./types";

export const DEFAULT_LIMITS: ReactionLimits = {
  default_cooldown_ms: 250,
  replica_cooldown_ms: 3000,
  emotion_hold_ms: 2600,
  max_counters: 32,
};

const DEFAULT_CHARGE: ReactionCharge = {
  enabled: true,
  sources: ["pat", "action:pat"],
  threshold: 3,
  decay_ms: 60000,
  reset_on: ["panic"],
};

const ID_RE = /^[a-z][a-z0-9_.]{0,39}$/;

interface ValidateReactionsOptions {
  /** Ids of configs/motions.json; when given, every `motion.id` must exist there (runtime check). */
  motionIds?: ReadonlySet<string>;
}

type Issues = string[];

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function noExtra(o: Record<string, unknown>, allowed: readonly string[], at: string, issues: Issues): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) issues.push(`${at}: unknown key "${k}"`);
}

function intIn(
  v: unknown,
  at: string,
  issues: Issues,
  min: number,
  max: number | undefined,
  fallback: number,
): number {
  if (v === undefined) return fallback;
  if (!isInt(v) || v < min || (max !== undefined && v > max)) {
    issues.push(`${at}: must be an integer ${max === undefined ? `>= ${min}` : `in ${min}..${max}`}`);
    return fallback;
  }
  return v;
}

function normPoint(v: unknown, at: string, issues: Issues): v is [number, number] {
  const ok =
    Array.isArray(v) && v.length === 2 && v.every((n) => isNum(n) && (n as number) >= 0 && (n as number) <= 1);
  if (!ok) issues.push(`${at}: must be [x, y] with both in 0..1`);
  return ok;
}

function validateShape(raw: unknown, at: string, issues: Issues): ZoneShape | null {
  if (!isObject(raw)) {
    issues.push(`${at}: not an object`);
    return null;
  }
  const before = issues.length;
  if (raw.type === "circle") {
    noExtra(raw, ["type", "at", "r"], at, issues);
    if (!isNum(raw.r) || raw.r <= 0 || raw.r > 0.5) issues.push(`${at}.r: must be in (0, 0.5]`);
    if (typeof raw.at === "string") {
      if (!(ZONE_BONES as readonly string[]).includes(raw.at)) {
        issues.push(`${at}.at: unknown bone "${raw.at}"`);
      }
    } else normPoint(raw.at, `${at}.at`, issues);
  } else if (raw.type === "rect") {
    noExtra(raw, ["type", "x", "y", "w", "h"], at, issues);
    for (const k of ["x", "y"] as const) {
      if (!isNum(raw[k]) || raw[k] < 0 || raw[k] > 1) issues.push(`${at}.${k}: must be in 0..1`);
    }
    for (const k of ["w", "h"] as const) {
      if (!isNum(raw[k]) || raw[k] <= 0 || raw[k] > 1) issues.push(`${at}.${k}: must be in (0, 1]`);
    }
  } else if (raw.type === "polygon") {
    noExtra(raw, ["type", "points"], at, issues);
    const pts = raw.points;
    if (!Array.isArray(pts) || pts.length < 3 || pts.length > 128) {
      issues.push(`${at}.points: needs 3..128 points`);
    } else pts.forEach((p, i) => normPoint(p, `${at}.points[${i}]`, issues));
  } else {
    issues.push(`${at}.type: must be circle | rect | polygon`);
  }
  return issues.length === before ? (raw as unknown as ZoneShape) : null;
}

function validateZones(raw: unknown, issues: Issues): ReactionZone[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 16) {
    issues.push("zones: needs 1..16 zones");
    return [];
  }
  const zones: ReactionZone[] = [];
  const seen = new Set<string>();
  raw.forEach((z, i) => {
    const at = `zones[${i}]`;
    if (!isObject(z)) {
      issues.push(`${at}: not an object`);
      return;
    }
    noExtra(z, ["id", "hit_priority", "shapes"], at, issues);
    if (typeof z.id !== "string" || !ID_RE.test(z.id)) issues.push(`${at}.id: must match ${ID_RE}`);
    else if (seen.has(z.id)) issues.push(`${at}.id: duplicate zone id "${z.id}"`);
    else seen.add(z.id);
    if (z.hit_priority !== undefined && !isInt(z.hit_priority)) issues.push(`${at}.hit_priority: must be an integer`);
    const shapes: ZoneShape[] = [];
    if (!Array.isArray(z.shapes) || z.shapes.length < 1 || z.shapes.length > 12) {
      issues.push(`${at}.shapes: needs 1..12 shapes`);
    } else {
      z.shapes.forEach((s, j) => {
        const shape = validateShape(s, `${at}.shapes[${j}]`, issues);
        if (shape) shapes.push(shape);
      });
    }
    zones.push({
      id: String(z.id),
      hit_priority: isInt(z.hit_priority) ? z.hit_priority : 0,
      shapes,
    });
  });
  return zones;
}

function validatePick(
  raw: unknown,
  at: string,
  issues: Issues,
  allowed: readonly string[],
  isAllowed: (id: string) => boolean,
  what: string,
): void {
  if (!isObject(raw)) {
    issues.push(`${at}: not an object`);
    return;
  }
  if ("random" in raw) {
    noExtra(raw, ["random"], at, issues);
    const list = raw.random;
    if (!Array.isArray(list) || list.length < 1 || list.length > REPLICA_MAX_COUNT) {
      issues.push(`${at}.random: needs 1..${REPLICA_MAX_COUNT} entries`);
      return;
    }
    let total = 0;
    list.forEach((e, i) => {
      const eat = `${at}.random[${i}]`;
      if (!isObject(e)) {
        issues.push(`${eat}: not an object`);
        return;
      }
      noExtra(e, ["id", "weight"], eat, issues);
      if (typeof e.id !== "string" || !isAllowed(e.id)) {
        issues.push(`${eat}.id: unknown ${what} ${JSON.stringify(e.id)}${allowed.length ? ` (allowed: ${allowed.join(", ")})` : ""}`);
      }
      if (e.weight !== undefined && (!isNum(e.weight) || e.weight <= 0)) {
        issues.push(`${eat}.weight: must be a number > 0`);
      } else total += e.weight === undefined ? 1 : (e.weight as number);
    });
    if (!(total > 0)) issues.push(`${at}.random: sum of weights must be > 0`);
    return;
  }
  noExtra(raw, ["id"], at, issues);
  if (typeof raw.id !== "string" || !isAllowed(raw.id)) {
    issues.push(`${at}.id: unknown ${what} ${JSON.stringify(raw.id)}${allowed.length ? ` (allowed: ${allowed.join(", ")})` : ""}`);
  }
}

function validateReplica(raw: unknown, at: string, issues: Issues): void {
  if (raw === null) return;
  if (!isObject(raw)) {
    issues.push(`${at}: must be null or an object`);
    return;
  }
  const text = (v: unknown, tat: string): void => {
    if (typeof v !== "string" || v.length < REPLICA_TEXT_MIN || v.length > REPLICA_TEXT_MAX) {
      issues.push(`${tat}: text must be ${REPLICA_TEXT_MIN}..${REPLICA_TEXT_MAX} chars`);
    }
  };
  if ("random" in raw) {
    noExtra(raw, ["random"], at, issues);
    const list = raw.random;
    if (!Array.isArray(list) || list.length < 1 || list.length > REPLICA_MAX_COUNT) {
      issues.push(`${at}.random: needs 1..${REPLICA_MAX_COUNT} entries`);
      return;
    }
    let total = 0;
    list.forEach((e, i) => {
      if (!isObject(e)) {
        issues.push(`${at}.random[${i}]: not an object`);
        return;
      }
      noExtra(e, ["text", "weight"], `${at}.random[${i}]`, issues);
      text(e.text, `${at}.random[${i}].text`);
      if (e.weight !== undefined && (!isNum(e.weight) || e.weight <= 0)) {
        issues.push(`${at}.random[${i}].weight: must be a number > 0`);
      } else total += e.weight === undefined ? 1 : (e.weight as number);
    });
    if (!(total > 0)) issues.push(`${at}.random: sum of weights must be > 0`);
    return;
  }
  noExtra(raw, ["text"], at, issues);
  text(raw.text, `${at}.text`);
}

function validateEffect(raw: unknown, at: string, issues: Issues, opts: ValidateReactionsOptions): void {
  if (!isObject(raw)) {
    issues.push(`${at}: not an object`);
    return;
  }
  noExtra(raw, ["emotion", "motion", "replica", "hold_ms", "charge", "counters", "force"], at, issues);
  if (raw.emotion !== undefined) {
    validatePick(raw.emotion, `${at}.emotion`, issues, REACTION_EMOTION_IDS, (id) =>
      (REACTION_EMOTION_IDS as readonly string[]).includes(id), "emotion");
  }
  if (raw.motion !== undefined) {
    // Motion ids come from the active catalog (83 §3.5): shape-checked here and, when the caller
    // passes the catalog, membership-checked against it (built-in + user clips).
    const known = (id: string): boolean => isValidMotionId(id) && (opts.motionIds ? opts.motionIds.has(id) : true);
    validatePick(raw.motion, `${at}.motion`, issues, [], known, "motion");
  }
  if (raw.replica !== undefined) validateReplica(raw.replica, `${at}.replica`, issues);
  if (raw.hold_ms !== undefined && (!isInt(raw.hold_ms) || raw.hold_ms < 200 || raw.hold_ms > 30000)) {
    issues.push(`${at}.hold_ms: must be an integer in 200..30000`);
  }
  if (raw.charge !== undefined && (!isInt(raw.charge) || raw.charge < -20 || raw.charge > 20)) {
    issues.push(`${at}.charge: must be an integer in -20..20`);
  }
  if (raw.counters !== undefined) {
    if (!isObject(raw.counters)) issues.push(`${at}.counters: not an object`);
    else {
      for (const [k, v] of Object.entries(raw.counters)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) issues.push(`${at}.counters: bad name "${k}"`);
        if (!isInt(v) || v < -100 || v > 100) issues.push(`${at}.counters.${k}: must be an integer in -100..100`);
      }
    }
  }
  if (raw.force !== undefined && typeof raw.force !== "boolean") issues.push(`${at}.force: must be a boolean`);
}

function asList(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [v];
}

function validateRules(
  raw: unknown,
  zoneIds: ReadonlySet<string>,
  issues: Issues,
  opts: ValidateReactionsOptions,
): { rules: ReactionRule[]; counterNames: Set<string> } {
  const counterNames = new Set<string>();
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 200) {
    issues.push("rules: needs 1..200 rules");
    return { rules: [], counterNames };
  }
  const seen = new Set<string>();
  const rules: ReactionRule[] = [];
  raw.forEach((r, i) => {
    const at = `rules[${i}]`;
    if (!isObject(r)) {
      issues.push(`${at}: not an object`);
      return;
    }
    noExtra(r, ["id", "when", "priority", "cooldown_ms", "once", "do"], at, issues);
    if (typeof r.id !== "string" || !ID_RE.test(r.id)) issues.push(`${at}.id: must match ${ID_RE}`);
    else if (seen.has(r.id)) issues.push(`${at}.id: duplicate rule id "${r.id}"`);
    else seen.add(r.id);
    if (r.priority !== undefined && !isInt(r.priority)) issues.push(`${at}.priority: must be an integer`);
    if (r.cooldown_ms !== undefined && (!isInt(r.cooldown_ms) || r.cooldown_ms < 0)) {
      issues.push(`${at}.cooldown_ms: must be an integer >= 0`);
    }
    if (r.once !== undefined && typeof r.once !== "boolean") issues.push(`${at}.once: must be a boolean`);

    const w = r.when;
    if (!isObject(w)) issues.push(`${at}.when: not an object`);
    else {
      noExtra(w, ["trigger", "zone", "action", "condition"], `${at}.when`, issues);
      const triggers = w.trigger === undefined ? [] : asList(w.trigger);
      if (triggers.length === 0) issues.push(`${at}.when.trigger: required`);
      for (const t of triggers) {
        if (!(REACTION_TRIGGERS as readonly unknown[]).includes(t)) {
          issues.push(`${at}.when.trigger: unknown trigger ${JSON.stringify(t)}`);
        }
      }
      if (w.zone !== undefined) {
        for (const z of asList(w.zone)) {
          if (typeof z !== "string" || !zoneIds.has(z)) {
            issues.push(`${at}.when.zone: zone ${JSON.stringify(z)} is not declared in zones`);
          }
        }
      }
      if (w.action !== undefined) {
        for (const a of asList(w.action)) {
          if (!(REACTION_ACTIONS as readonly unknown[]).includes(a)) {
            issues.push(`${at}.when.action: unknown action ${JSON.stringify(a)}`);
          }
        }
        if (!triggers.includes("action")) issues.push(`${at}.when.action: allowed only with trigger "action"`);
      }
      if (w.condition !== undefined) {
        if (typeof w.condition !== "string") issues.push(`${at}.when.condition: must be a string`);
        else {
          try {
            parseCondition(w.condition, { zones: zoneIds });
          } catch (e) {
            if (e instanceof ConditionError) issues.push(`${at}.when.condition: ${e.message}`);
            else throw e;
          }
        }
      }
    }
    validateEffect(r.do, `${at}.do`, issues, opts);
    if (isObject(r.do) && isObject(r.do.counters)) {
      for (const k of Object.keys(r.do.counters)) counterNames.add(k);
    }
    rules.push(r as unknown as ReactionRule);
  });
  return { rules, counterNames };
}

export function validateReactions(
  file: string,
  raw: unknown,
  opts: ValidateReactionsOptions = {},
): ReactionsConfig {
  if (!isObject(raw)) throw new ConfigError(file, ["not an object"]);
  const issues: Issues = [];
  noExtra(raw, ["version", "limits", "charge", "zones", "rules", "fallback", "$schema"], "root", issues);
  if (raw.version !== 1) issues.push("version: must be 1");

  const limits: ReactionLimits = { ...DEFAULT_LIMITS };
  if (raw.limits !== undefined) {
    if (!isObject(raw.limits)) issues.push("limits: not an object");
    else {
      const l = raw.limits;
      noExtra(l, Object.keys(DEFAULT_LIMITS), "limits", issues);
      limits.default_cooldown_ms = intIn(l.default_cooldown_ms, "limits.default_cooldown_ms", issues, 0, undefined, DEFAULT_LIMITS.default_cooldown_ms);
      limits.replica_cooldown_ms = intIn(l.replica_cooldown_ms, "limits.replica_cooldown_ms", issues, 0, undefined, DEFAULT_LIMITS.replica_cooldown_ms);
      limits.emotion_hold_ms = intIn(l.emotion_hold_ms, "limits.emotion_hold_ms", issues, 200, 30000, DEFAULT_LIMITS.emotion_hold_ms);
      limits.max_counters = intIn(l.max_counters, "limits.max_counters", issues, 1, 64, DEFAULT_LIMITS.max_counters);
    }
  }

  const charge: ReactionCharge = { ...DEFAULT_CHARGE };
  if (raw.charge !== undefined) {
    if (!isObject(raw.charge)) issues.push("charge: not an object");
    else {
      const c = raw.charge;
      noExtra(c, ["enabled", "sources", "threshold", "decay_ms", "reset_on"], "charge", issues);
      if (c.enabled !== undefined) {
        if (typeof c.enabled !== "boolean") issues.push("charge.enabled: must be a boolean");
        else charge.enabled = c.enabled;
      }
      if (c.sources !== undefined) {
        const ok = Array.isArray(c.sources) && c.sources.every((s) => s === "pat" || s === "action:pat");
        if (!ok) issues.push('charge.sources: items must be "pat" | "action:pat"');
        else charge.sources = c.sources as ReactionCharge["sources"];
      }
      charge.threshold = intIn(c.threshold, "charge.threshold", issues, 1, 20, DEFAULT_CHARGE.threshold);
      charge.decay_ms = intIn(c.decay_ms, "charge.decay_ms", issues, 1000, undefined, DEFAULT_CHARGE.decay_ms);
      if (c.reset_on !== undefined) {
        const ok = Array.isArray(c.reset_on) && c.reset_on.every((s) => s === "panic" || s === "status:stopped");
        if (!ok) issues.push('charge.reset_on: items must be "panic" | "status:stopped"');
        else charge.reset_on = c.reset_on as ReactionCharge["reset_on"];
      }
      if (charge.enabled && charge.sources.length === 0) {
        issues.push("charge.sources: must not be empty while charge.enabled");
      }
    }
  }

  const zones = validateZones(raw.zones, issues);
  const zoneIds = new Set(zones.map((z) => z.id));
  const { rules, counterNames } = validateRules(raw.rules, zoneIds, issues, opts);
  if (counterNames.size > limits.max_counters) {
    issues.push(`counters: ${counterNames.size} declared, limits.max_counters is ${limits.max_counters}`);
  }
  if (raw.fallback !== undefined) validateEffect(raw.fallback, "fallback", issues, opts);

  assertValid(file, issues);
  return {
    version: 1,
    limits,
    charge,
    zones,
    rules,
    ...(raw.fallback !== undefined ? { fallback: raw.fallback as ReactionEffect } : {}),
  };
}
