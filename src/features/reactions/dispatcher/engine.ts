/**
 * Reaction engine: rule selection (priority → file order, cooldown, once, condition, fallback),
 * hidden charge, event history for conditions, weighted random. Pure: time, RNG and the world
 * view are injected, no DOM and no renderer (the player applies the outcome).
 *
 * Selection order is 26_contracts/condition-grammar.md §7. The charge is incremented BEFORE the
 * rules are chosen (a `charge >= 3` rule sees 3 on the third pat); event history is recorded AFTER
 * (a `recent("tap.legs", …) >= 1` rule fires from the second tap).
 */

import { type ConditionScope, test } from "../../../config/validators/reactions/condition/eval";
import type { CondNode } from "../../../config/validators/reactions/condition/parser";
import { parseCondition } from "../../../config/validators/reactions/condition/parser";
import type {
  ReactionEffect,
  ReactionEvent,
  ReactionMotionId,
  ReactionRule,
  ReactionsConfig,
  ReactionTrigger,
} from "../../../config/validators/reactions/types";
import type { EmotionId } from "../../../contract";

/** What the engine reads from the Len UX store; never written by the engine. */
export interface WorldState {
  status: string;
  turn_active: boolean;
  pending: number;
  panic: boolean;
  offline: boolean;
  state_age_ms: number;
}

export interface ReactionOutcome {
  rule_id: string | null;
  /** The user event that asked for this outcome (tap/pat/pat_end/action); a motion started here
   *  carries it, so the neuro layer names a tap-triggered clip's fall `tap` (AC-N3). */
  trigger: ReactionTrigger;
  emotion?: EmotionId;
  motion?: ReactionMotionId;
  replica?: string;
  hold_ms: number;
  force: boolean;
  /** true when the fallback effect was applied instead of a rule. */
  fallback: boolean;
}

export interface ReactionLogEntry {
  event:
    | "reaction"
    | "reaction_face_only"
    | "reaction_perch_only"
    | "reaction_unmatched"
    | "reaction_cooldown"
    | "pat_suppressed";
  data: Record<string, unknown>;
}

export interface ReactionEngineDeps {
  world: () => WorldState;
  rng?: () => number;
  now?: () => number;
  log?: (entry: ReactionLogEntry) => void;
  /** Masculine motion style (105 S18 / 106 M-4): while true, a head-pat hold never becomes `pat`. */
  masculine?: () => boolean;
}

export interface ReactionEngine {
  /** Handles one user event. null: nothing to play (panic, no rule, cooldown, empty effect). */
  /**
   * `faceOnly` (dancing): the emotion alone. `perchOnly` (seated or peeking on a window): the emotion and
   * the replica play, the motion does not, so the pose she holds stays.
   */
  dispatch(
    event: ReactionEvent,
    options?: { faceOnly?: boolean; perchOnly?: boolean },
  ): ReactionOutcome | null;
  /** Atomic swap to a new validated config; history, charge, counters and once-state survive. */
  rebuild(config: ReactionsConfig): void;
  /** Charge decay; call about once a second. */
  tick(): void;
  /** Hidden charge. Exposed for tests/logging only, never for UI. */
  getCharge(): number;
  getCounters(): Readonly<Record<string, number>>;
}

interface CompiledRule {
  rule: ReactionRule;
  order: number;
  triggers: readonly string[];
  zones: readonly string[] | null;
  actions: readonly string[] | null;
  cond: CondNode | null;
}

const NEVER = 9007199254740991;
const HISTORY_CAP = 256;

const asList = <T>(v: T | T[] | undefined): T[] | null =>
  v === undefined ? null : Array.isArray(v) ? v : [v];

function compile(config: ReactionsConfig): CompiledRule[] {
  const zones = new Set(config.zones.map((z) => z.id));
  return config.rules.map((rule, order) => ({
    rule,
    order,
    triggers: asList(rule.when.trigger) ?? [],
    zones: asList(rule.when.zone),
    actions: asList(rule.when.action),
    cond: rule.when.condition === undefined ? null : parseCondition(rule.when.condition, { zones }),
  }));
}

/** Weighted pick; `weight` defaults to 1. */
export function pickWeighted<T extends { weight?: number }>(
  items: readonly T[],
  rng: () => number,
): T {
  let total = 0;
  for (const it of items) total += it.weight ?? 1;
  let r = rng() * total;
  for (const it of items) {
    r -= it.weight ?? 1;
    if (r < 0) return it;
  }
  return items[items.length - 1] as T;
}

/** Event keys of one event, as used by count()/recent()/since_last() (condition-grammar.md §3). */
export function eventKeys(e: ReactionEvent): string[] {
  const keys = ["any", "user", e.trigger];
  if (e.trigger === "tap" && e.zone) keys.push(`tap.${e.zone}`);
  if (e.trigger === "action" && e.action) keys.push(`action.${e.action}`);
  return keys;
}

export function createReactionEngine(
  initial: ReactionsConfig,
  deps: ReactionEngineDeps,
): ReactionEngine {
  const rng = deps.rng ?? Math.random;
  const nowFn = deps.now ?? Date.now;
  let config = initial;
  let rules = compile(initial);

  const counts = new Map<string, number>();
  const stamps = new Map<string, number[]>();
  const lastFire = new Map<string, number>();
  const fired = new Set<string>();
  const counters: Record<string, number> = {};
  let charge = 0;
  let lastChargeAt = 0;
  let lastReplicaAt = -Infinity;

  const log = (event: ReactionLogEntry["event"], data: Record<string, unknown>): void =>
    deps.log?.({ event, data });

  function syncWorld(w: WorldState): void {
    const reset = config.charge.reset_on;
    if (
      (w.panic && reset.includes("panic")) ||
      (w.status === "stopped" && reset.includes("status:stopped"))
    ) {
      charge = 0;
    }
  }

  function record(e: ReactionEvent): void {
    for (const k of eventKeys(e)) {
      counts.set(k, (counts.get(k) ?? 0) + 1);
      const list = stamps.get(k) ?? [];
      list.push(e.ts);
      if (list.length > HISTORY_CAP) list.shift();
      stamps.set(k, list);
    }
  }

  function scopeOf(e: ReactionEvent, w: WorldState): ConditionScope {
    const d = new Date(e.ts);
    return {
      status: w.status,
      turn_active: w.turn_active,
      pending: w.pending,
      panic: w.panic,
      offline: w.offline,
      charge,
      state_age_ms: w.state_age_ms,
      zone: e.zone ?? null,
      action: e.action ?? null,
      trigger: e.trigger,
      now: e.ts,
      hour: d.getHours(),
      weekday: d.getDay() === 0 ? 7 : d.getDay(),
      counters,
      count: (k) => counts.get(k) ?? 0,
      recent: (k, win) => (stamps.get(k) ?? []).filter((t) => e.ts - t <= win).length,
      since_last: (k) => {
        const list = stamps.get(k);
        const last = list?.[list.length - 1];
        return last === undefined ? NEVER : e.ts - last;
      },
      chance: (p) => rng() < p,
    };
  }

  function applyEffect(
    effect: ReactionEffect,
    ruleId: string | null,
    fallback: boolean,
    ts: number,
    trigger: ReactionTrigger,
    faceOnly = false,
    perchOnly = false,
  ): ReactionOutcome | null {
    const out: ReactionOutcome = {
      rule_id: ruleId,
      trigger,
      hold_ms: effect.hold_ms ?? config.limits.emotion_hold_ms,
      force: effect.force === true,
      fallback,
    };
    let any = false;
    if (effect.emotion) {
      out.emotion =
        "random" in effect.emotion
          ? pickWeighted(effect.emotion.random, rng).id
          : effect.emotion.id;
      any = true;
    }
    if (effect.motion && !faceOnly && !perchOnly) {
      out.motion =
        "random" in effect.motion ? pickWeighted(effect.motion.random, rng).id : effect.motion.id;
      any = true;
    }
    if (effect.replica && !faceOnly) {
      const text =
        "random" in effect.replica
          ? pickWeighted(effect.replica.random, rng).text
          : effect.replica.text;
      // One replica cooldown for all rules: a fast tapper does not get a wall of text.
      if (ts - lastReplicaAt >= config.limits.replica_cooldown_ms) {
        out.replica = text;
        lastReplicaAt = ts;
      }
      any = any || out.replica !== undefined;
    }
    if (!faceOnly && effect.charge)
      charge = Math.max(0, Math.min(config.charge.threshold, charge + effect.charge));
    if (!faceOnly && effect.counters) {
      for (const [k, delta] of Object.entries(effect.counters))
        counters[k] = (counters[k] ?? 0) + delta;
    }
    return any ? out : null;
  }

  return {
    dispatch(e, options) {
      const faceOnly = options?.faceOnly === true;
      const perchOnly = !faceOnly && options?.perchOnly === true;
      // Masculine style turns the head-pat hold off: no pat rule, no charge, no cue; a short tap
      // (trigger "tap") still takes its normal path (105 AC-142 / 106 M-4/AC-145).
      const isPat = e.trigger === "pat" || (e.trigger === "action" && e.action === "pat");
      if (isPat && deps.masculine?.() === true) {
        log("pat_suppressed", {
          reason: "masculine",
          trigger: e.trigger,
          zone: e.zone ?? null,
          action: e.action ?? null,
        });
        return null;
      }
      const w = deps.world();
      syncWorld(w);
      if (w.panic) return null; // panic: no reactions, no history, no charge
      const cfg = config.charge;
      const isSource =
        !faceOnly &&
        cfg.enabled &&
        ((e.trigger === "pat" && cfg.sources.includes("pat")) ||
          (e.trigger === "action" && e.action === "pat" && cfg.sources.includes("action:pat")));
      if (isSource) {
        charge = Math.min(cfg.threshold, charge + 1);
        lastChargeAt = e.ts;
      }

      const scope = scopeOf(e, w);
      const matched = rules.filter(
        (c) =>
          c.triggers.includes(e.trigger) &&
          (c.zones === null || (e.zone != null && c.zones.includes(e.zone))) &&
          (c.actions === null || (e.action != null && c.actions.includes(e.action))) &&
          (c.cond === null || test(c.cond, scope)),
      );
      const ready = matched.filter((c) => {
        if (faceOnly) return true;
        if (c.rule.once && fired.has(c.rule.id)) return false;
        const cd = c.rule.cooldown_ms ?? config.limits.default_cooldown_ms;
        const last = lastFire.get(c.rule.id);
        return last === undefined || e.ts - last >= cd;
      });

      let outcome: ReactionOutcome | null = null;
      let chosen: CompiledRule | null = null;
      for (const c of ready) {
        if (!chosen || (c.rule.priority ?? 100) > (chosen.rule.priority ?? 100)) chosen = c; // ties: earlier wins
      }
      if (chosen) {
        if (!faceOnly) {
          lastFire.set(chosen.rule.id, e.ts);
          if (chosen.rule.once) fired.add(chosen.rule.id);
        }
        outcome = applyEffect(
          chosen.rule.do,
          chosen.rule.id,
          false,
          e.ts,
          e.trigger,
          faceOnly,
          perchOnly,
        );
        log(faceOnly ? "reaction_face_only" : perchOnly ? "reaction_perch_only" : "reaction", {
          rule_id: chosen.rule.id,
          trigger: e.trigger,
          zone: e.zone ?? null,
          action: e.action ?? null,
          emotion: outcome?.emotion ?? null,
          motion: outcome?.motion ?? null,
          replica: outcome?.replica !== undefined,
          charge,
        });
      } else if (matched.length > 0) {
        log("reaction_cooldown", {
          trigger: e.trigger,
          zone: e.zone ?? null,
          action: e.action ?? null,
        });
      } else {
        log("reaction_unmatched", {
          trigger: e.trigger,
          zone: e.zone ?? null,
          action: e.action ?? null,
        });
        if (config.fallback) {
          outcome = applyEffect(config.fallback, null, true, e.ts, e.trigger, false, perchOnly);
        }
      }
      if (!faceOnly) record(e);
      return outcome;
    },

    rebuild(next) {
      const compiled = compile(next); // throws before anything is swapped
      config = next;
      rules = compiled;
      charge = Math.min(charge, next.charge.threshold);
    },

    tick() {
      syncWorld(deps.world());
      if (charge <= 0) return;
      const now = nowFn();
      const decay = config.charge.decay_ms;
      while (charge > 0 && now - lastChargeAt >= decay) {
        charge -= 1;
        lastChargeAt += decay;
      }
    },

    getCharge: () => charge,
    getCounters: () => counters,
  };
}
