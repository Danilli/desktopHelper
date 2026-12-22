/** Evaluator of a parsed condition. Pure: all randomness/time/history come through the scope. */
import type { CondNode, LitValue } from "./parser";

/** Read-only view of the world a condition is evaluated against (condition-grammar.md §2–3). */
export interface ConditionScope {
  status: string;
  turn_active: boolean;
  pending: number;
  panic: boolean;
  offline: boolean;
  charge: number;
  state_age_ms: number;
  zone: string | null;
  action: string | null;
  trigger: string;
  now: number;
  hour: number;
  weekday: number;
  counters: Readonly<Record<string, number>>;
  count(key: string): number;
  recent(key: string, windowMs: number): number;
  since_last(key: string): number;
  chance(p: number): boolean;
}

type Value = LitValue;

function value(n: CondNode, s: ConditionScope): Value {
  switch (n.k) {
    case "lit":
      return n.v;
    case "ref":
      if (n.name.startsWith("counters.")) return s.counters[n.name.slice(9)] ?? 0;
      return s[n.name as keyof ConditionScope] as Value;
    case "call": {
      const a = n.args.map((x) => value(x, s));
      switch (n.name) {
        case "count":
          return s.count(a[0] as string);
        case "recent":
          return s.recent(a[0] as string, a[1] as number);
        case "since_last":
          return s.since_last(a[0] as string);
        case "chance":
          return s.chance(a[0] as number);
        case "min":
          return Math.min(a[0] as number, a[1] as number);
        case "max":
          return Math.max(a[0] as number, a[1] as number);
        default:
          return Math.abs(a[0] as number);
      }
    }
    default:
      return test(n, s);
  }
}

/** Evaluates a (boolean) condition node. Never throws for a node produced by parseCondition. */
export function test(n: CondNode, s: ConditionScope): boolean {
  switch (n.k) {
    case "and":
      return test(n.l, s) && test(n.r, s);
    case "or":
      return test(n.l, s) || test(n.r, s);
    case "not":
      return !test(n.e, s);
    case "cmp": {
      const l = value(n.l, s);
      if (n.op === "in" || n.op === "not in") {
        const items = n.r.k === "list" ? n.r.items : [];
        const hit = items.some((x) => x === l);
        return n.op === "in" ? hit : !hit;
      }
      if (n.op === "matches") return typeof l === "string" && (n.re as RegExp).test(l);
      const r = value(n.r, s);
      switch (n.op) {
        case "==":
          return l === r;
        case "!=":
          return l !== r;
        case "<":
          return (l as number) < (r as number);
        case "<=":
          return (l as number) <= (r as number);
        case ">":
          return (l as number) > (r as number);
        default:
          return (l as number) >= (r as number);
      }
    }
    default:
      return value(n, s) === true;
  }
}
