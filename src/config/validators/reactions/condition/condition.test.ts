import { describe, expect, it } from "vitest";
import { type ConditionScope, test } from "./eval";
import { parseCondition } from "./parser";

const ZONES = new Set(["head", "legs"]);

function scope(over: Partial<ConditionScope> = {}): ConditionScope {
  return {
    status: "idle",
    turn_active: false,
    pending: 0,
    panic: false,
    offline: false,
    charge: 0,
    state_age_ms: 0,
    zone: null,
    action: null,
    trigger: "tap",
    now: 0,
    hour: 12,
    weekday: 3,
    counters: {},
    count: () => 0,
    recent: () => 0,
    since_last: () => 9007199254740991,
    chance: () => false,
    ...over,
  };
}

const ev = (src: string, s: ConditionScope = scope()): boolean => test(parseCondition(src, { zones: ZONES }), s);

describe("condition eval", () => {
  it("compares numbers and strings", () => {
    expect(ev("charge >= 3", scope({ charge: 3 }))).toBe(true);
    expect(ev("charge >= 3", scope({ charge: 2 }))).toBe(false);
    expect(ev('status == "idle"')).toBe(true);
    expect(ev('status != "idle"')).toBe(false);
    expect(ev("hour < 12", scope({ hour: 11 }))).toBe(true);
    expect(ev("hour <= 12")).toBe(true);
    expect(ev("hour > 12")).toBe(false);
  });

  it("applies precedence: comparison > not > and > or", () => {
    expect(ev("panic or turn_active and offline")).toBe(false);
    expect(ev("panic or (turn_active and offline)", scope({ panic: true }))).toBe(true);
    expect(ev("not panic and not offline")).toBe(true);
    expect(ev("not (panic or offline)", scope({ offline: true }))).toBe(false);
    // `and` binds tighter than `or`: (not panic) or (panic and offline)
    expect(ev("not panic or panic and offline")).toBe(true);
  });

  it("handles in / not in with lists", () => {
    expect(ev('status in ["idle", "success"]')).toBe(true);
    expect(ev('status not in ["idle", "success"]')).toBe(false);
    expect(ev("weekday in [6, 7]", scope({ weekday: 7 }))).toBe(true);
    expect(ev("weekday in []")).toBe(false);
  });

  it("matches a regex", () => {
    expect(ev('status matches "^(idle|success)$"')).toBe(true);
    expect(ev('status matches "^err"')).toBe(false);
    expect(ev('zone matches "^h"')).toBe(false); // null zone never matches
    expect(ev('zone matches "^h"', scope({ zone: "head" }))).toBe(true);
  });

  it("handles null zone / action", () => {
    expect(ev("zone == null")).toBe(true);
    expect(ev('zone == "head"', scope({ zone: "head" }))).toBe(true);
    expect(ev("action != null", scope({ action: "praise" }))).toBe(true);
  });

  it("reads counters (0 when absent)", () => {
    expect(ev("counters.praise == 0")).toBe(true);
    expect(ev("counters.praise >= 2", scope({ counters: { praise: 2 } }))).toBe(true);
  });

  it("calls history functions through the scope", () => {
    const s = scope({
      count: (k) => (k === "action.praise" ? 4 : 0),
      recent: (k, w) => (k === "tap.legs" && w === 4000 ? 2 : 0),
      since_last: (k) => (k === "user" ? 700000 : 0),
    });
    expect(ev('count("action.praise") >= 4', s)).toBe(true);
    expect(ev('recent("tap.legs", 4000) >= 1', s)).toBe(true);
    expect(ev('recent("tap.legs", 1000) >= 1', s)).toBe(false);
    expect(ev('since_last("user") > 600000', s)).toBe(true);
    expect(ev('count("tap.head") == 0', s)).toBe(true);
  });

  it("does arithmetic helpers", () => {
    expect(ev("max(pending, 0) == 0")).toBe(true);
    expect(ev("min(hour, 5) == 5")).toBe(true);
    expect(ev("abs(-3) == 3")).toBe(true);
  });

  it("uses the injected RNG for chance()", () => {
    let roll = 0.1;
    const s = scope({ chance: (p) => roll < p });
    expect(ev("chance(0.25)", s)).toBe(true);
    roll = 0.9;
    expect(ev("chance(0.25)", s)).toBe(false);
    expect(ev('zone == "head" and chance(0.25)', scope({ zone: "head", chance: () => true }))).toBe(true);
  });

  it("parses JSON string escapes", () => {
    expect(ev('status == "a\\"b"', scope({ status: 'a"b' }))).toBe(true);
  });
});
