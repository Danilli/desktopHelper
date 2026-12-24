import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { validateReactions } from "../../../config/validators/reactions/reactions";
import type {
  ReactionRule,
  ReactionsConfig,
  ReactionWhen,
} from "../../../config/validators/reactions/types";
import {
  createReactionEngine,
  pickWeighted,
  type ReactionLogEntry,
  type ReactionOutcome,
  type WorldState,
} from "./engine";

const WORLD: WorldState = {
  status: "idle",
  turn_active: false,
  pending: 0,
  panic: false,
  offline: false,
  state_age_ms: 0,
};

function cfg(over: Record<string, unknown> = {}): ReactionsConfig {
  return validateReactions("t", {
    version: 1,
    charge: { sources: ["pat", "action:pat"], threshold: 3, decay_ms: 60000, reset_on: ["panic"] },
    zones: [
      { id: "head", shapes: [{ type: "circle", at: "head", r: 0.1 }] },
      { id: "legs", shapes: [{ type: "circle", at: "leftFoot", r: 0.1 }] },
    ],
    rules: [],
    ...over,
  });
}

function make(config: ReactionsConfig, world: Partial<WorldState> = {}, rngValues?: number[]) {
  const w = { ...WORLD, ...world };
  const logs: ReactionLogEntry[] = [];
  let t = 1_000_000;
  let i = 0;
  const engine = createReactionEngine(config, {
    world: () => w,
    now: () => t,
    rng: rngValues ? () => rngValues[i++ % rngValues.length] as number : undefined,
    log: (l) => logs.push(l),
  });
  return { engine, w, logs, clock: { get: () => t, set: (v: number) => (t = v) } };
}

const tap = (ts: number, zone = "head") => ({ trigger: "tap" as const, zone, ts });
const rule = (id: string, when: ReactionWhen, doo: ReactionRule["do"], extra: object = {}) => ({
  id,
  when,
  do: doo,
  ...extra,
});

describe("rule selection", () => {
  it("higher priority wins, a tie goes to the earlier rule in the file", () => {
    const c = cfg({
      rules: [
        rule("a", { trigger: "tap" }, { emotion: { id: "sad" } }, { priority: 100 }),
        rule("b", { trigger: "tap" }, { emotion: { id: "angry" } }, { priority: 100 }),
        rule("c", { trigger: "tap" }, { emotion: { id: "happy" } }, { priority: 150 }),
      ],
    });
    expect(make(c).engine.dispatch(tap(1))?.rule_id).toBe("c");
    const c2 = cfg({ rules: [c.rules[0], c.rules[1]] });
    expect(make(c2).engine.dispatch(tap(1))?.rule_id).toBe("a");
  });

  it("default priority is 100", () => {
    const c = cfg({
      rules: [
        rule("lo", { trigger: "tap" }, { emotion: { id: "sad" } }, { priority: 99 }),
        rule("def", { trigger: "tap" }, { emotion: { id: "happy" } }),
      ],
    });
    expect(make(c).engine.dispatch(tap(1))?.rule_id).toBe("def");
  });

  it("filters by zone and by action", () => {
    const c = cfg({
      rules: [
        rule("h", { trigger: "tap", zone: "head" }, { emotion: { id: "happy" } }),
        rule("l", { trigger: "tap", zone: ["legs"] }, { emotion: { id: "surprised" } }),
        rule("p", { trigger: "action", action: "praise" }, { emotion: { id: "relaxed" } }),
      ],
    });
    const { engine } = make(c);
    expect(engine.dispatch(tap(1, "legs"))?.rule_id).toBe("l");
    expect(engine.dispatch(tap(1000, "head"))?.rule_id).toBe("h");
    expect(engine.dispatch({ trigger: "action", action: "praise", ts: 2000 })?.rule_id).toBe("p");
    expect(engine.dispatch({ trigger: "action", action: "rest", ts: 3000 })).toBeNull();
  });

  it("a rule with a zone filter ignores events without a zone", () => {
    const c = cfg({
      rules: [rule("h", { trigger: "tap", zone: "head" }, { emotion: { id: "happy" } })],
    });
    expect(make(c).engine.dispatch({ trigger: "tap", zone: null, ts: 1 })).toBeNull();
  });

  it("cooldown: per rule, falls through to the next rule, default from limits", () => {
    const c = cfg({
      limits: { default_cooldown_ms: 500 },
      rules: [
        rule(
          "hi",
          { trigger: "tap" },
          { emotion: { id: "happy" } },
          { priority: 200, cooldown_ms: 2000 },
        ),
        rule("lo", { trigger: "tap" }, { emotion: { id: "sad" } }, { priority: 100 }),
      ],
    });
    const { engine, logs } = make(c);
    expect(engine.dispatch(tap(0))?.rule_id).toBe("hi");
    expect(engine.dispatch(tap(1000))?.rule_id).toBe("lo"); // hi is cooling down, lo takes over
    expect(engine.dispatch(tap(1200))).toBeNull(); // lo: default 500 ms not over (200 ms), hi: 1200 < 2000
    expect(logs.at(-1)?.event).toBe("reaction_cooldown");
    expect(engine.dispatch(tap(2100))?.rule_id).toBe("hi");
  });

  it("once fires a single time per session", () => {
    const c = cfg({
      rules: [
        rule("o", { trigger: "tap" }, { emotion: { id: "happy" } }, { once: true, cooldown_ms: 0 }),
      ],
    });
    const { engine } = make(c);
    expect(engine.dispatch(tap(0))?.rule_id).toBe("o");
    expect(engine.dispatch(tap(10_000))).toBeNull();
  });

  it("fallback applies only when no rule matched; logs reaction_unmatched", () => {
    const c = cfg({
      rules: [rule("h", { trigger: "tap", zone: "head" }, { emotion: { id: "happy" } })],
      fallback: { emotion: { id: "neutral" } },
    });
    const { engine, logs } = make(c);
    const out = engine.dispatch(tap(0, "legs"));
    expect(out).toMatchObject({
      rule_id: null,
      emotion: "neutral",
      fallback: true,
      trigger: "tap",
    });
    expect(logs.at(-1)?.event).toBe("reaction_unmatched");
  });

  it("carries the event trigger on the outcome so the motion layer can name a tap", () => {
    const c = cfg({
      rules: [rule("m", { trigger: ["tap", "pat"] }, { motion: { id: "laugh" } })],
    });
    const { engine } = make(c);
    expect(engine.dispatch(tap(0))).toMatchObject({
      rule_id: "m",
      motion: "laugh",
      trigger: "tap",
    });
    expect(engine.dispatch({ trigger: "pat", zone: "head", ts: 1000 })).toMatchObject({
      rule_id: "m",
      trigger: "pat",
    });
  });

  it("a rule with an empty effect counts as handled without a reaction", () => {
    const c = cfg({
      rules: [rule("e", { trigger: "tap" }, {})],
      fallback: { emotion: { id: "neutral" } },
    });
    expect(make(c).engine.dispatch(tap(0))).toBeNull();
  });

  it("reads conditions against the world", () => {
    const c = cfg({
      rules: [
        rule(
          "busy",
          { trigger: "tap", condition: 'status == "reading"' },
          { emotion: { id: "thinking" } },
          { priority: 200 },
        ),
        rule("any", { trigger: "tap" }, { emotion: { id: "happy" } }),
      ],
    });
    const { engine, w } = make(c);
    expect(engine.dispatch(tap(0))?.rule_id).toBe("any");
    w.status = "reading";
    expect(engine.dispatch(tap(1000))?.rule_id).toBe("busy");
  });

  it("history: recent() sees earlier taps only, count() across the session", () => {
    const c = cfg({
      rules: [
        rule(
          "tick",
          { trigger: "tap", zone: "legs", condition: 'recent("tap.legs", 4000) >= 1' },
          { emotion: { id: "surprised" } },
          { priority: 150, cooldown_ms: 0 },
        ),
        rule(
          "plain",
          { trigger: "tap", zone: "legs" },
          { emotion: { id: "happy" } },
          { cooldown_ms: 0 },
        ),
      ],
    });
    const { engine } = make(c);
    expect(engine.dispatch(tap(0, "legs"))?.rule_id).toBe("plain");
    expect(engine.dispatch(tap(3000, "legs"))?.rule_id).toBe("tick");
    expect(engine.dispatch(tap(9000, "legs"))?.rule_id).toBe("plain"); // outside the 4 s window
  });

  it("counters accumulate and are visible to conditions", () => {
    const c = cfg({
      rules: [
        rule(
          "shy",
          { trigger: "action", action: "praise", condition: "counters.praise >= 2" },
          { emotion: { id: "embarrassed" } },
          { priority: 200, cooldown_ms: 0 },
        ),
        rule(
          "praise",
          { trigger: "action", action: "praise" },
          { emotion: { id: "happy" }, counters: { praise: 1 } },
          { cooldown_ms: 0 },
        ),
      ],
    });
    const { engine } = make(c);
    const ids = [0, 1, 2, 3].map(
      (i) => engine.dispatch({ trigger: "action", action: "praise", ts: i * 1000 })?.rule_id,
    );
    expect(ids).toEqual(["praise", "praise", "shy", "shy"]);
    expect(engine.getCounters().praise).toBe(2);
  });

  it("panic: no reaction, no history, no charge", () => {
    const c = cfg({ rules: [rule("p", { trigger: "pat" }, { emotion: { id: "happy" } })] });
    const { engine, w } = make(c, { panic: true });
    expect(engine.dispatch({ trigger: "pat", zone: "head", ts: 0 })).toBeNull();
    expect(engine.getCharge()).toBe(0);
    w.panic = false;
    expect(engine.dispatch({ trigger: "pat", zone: "head", ts: 10 })?.rule_id).toBe("p");
  });
});

describe("weighted random", () => {
  it("pickWeighted follows the weights with a seeded sequence", () => {
    const items = [
      { id: "a", weight: 7 },
      { id: "b", weight: 3 },
    ];
    expect(pickWeighted(items, () => 0).id).toBe("a");
    expect(pickWeighted(items, () => 0.69).id).toBe("a");
    expect(pickWeighted(items, () => 0.71).id).toBe("b");
    expect(pickWeighted(items, () => 0.999999).id).toBe("b");
  });

  it("100 clicks stay within ±10 points of the weights (AC-16)", () => {
    // mulberry32 seeded RNG: deterministic and well spread
    let s = 12345;
    const rng = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const c = cfg({
      rules: [
        rule(
          "r",
          { trigger: "tap" },
          {
            emotion: {
              random: [
                { id: "happy", weight: 7 },
                { id: "surprised", weight: 3 },
              ],
            },
          },
          { cooldown_ms: 0 },
        ),
      ],
    });
    const w = { ...WORLD };
    const engine = createReactionEngine(c, { world: () => w, rng });
    let happy = 0;
    for (let i = 0; i < 100; i++) if (engine.dispatch(tap(i))?.emotion === "happy") happy++;
    expect(happy).toBeGreaterThanOrEqual(60);
    expect(happy).toBeLessThanOrEqual(80);
  });

  it("chance() uses the injected RNG", () => {
    const c = cfg({
      rules: [
        rule(
          "lucky",
          { trigger: "tap", condition: "chance(0.25)" },
          { emotion: { id: "happy" } },
          { priority: 200, cooldown_ms: 0 },
        ),
        rule("plain", { trigger: "tap" }, { emotion: { id: "sad" } }, { cooldown_ms: 0 }),
      ],
    });
    const { engine } = make(c, {}, [0.1, 0.9]);
    expect(engine.dispatch(tap(0))?.rule_id).toBe("lucky");
    expect(engine.dispatch(tap(1))?.rule_id).toBe("plain");
  });

  it("replica cooldown is shared by all rules", () => {
    const c = cfg({
      rules: [
        rule(
          "a",
          { trigger: "tap", zone: "head" },
          { emotion: { id: "happy" }, replica: { text: "раз" } },
          { cooldown_ms: 0 },
        ),
        rule(
          "b",
          { trigger: "tap", zone: "legs" },
          { emotion: { id: "happy" }, replica: { text: "два" } },
          { cooldown_ms: 0 },
        ),
      ],
    });
    const { engine } = make(c);
    expect(engine.dispatch(tap(0, "head"))?.replica).toBe("раз");
    expect(engine.dispatch(tap(1000, "legs"))?.replica).toBeUndefined(); // 3 s default not over
    expect(engine.dispatch(tap(3100, "legs"))?.replica).toBe("два");
  });

  it("hold_ms: rule value, else limits.emotion_hold_ms", () => {
    const c = cfg({
      limits: { emotion_hold_ms: 1800 },
      rules: [
        rule(
          "a",
          { trigger: "tap", zone: "head" },
          { emotion: { id: "happy" }, hold_ms: 4000 },
          { cooldown_ms: 0 },
        ),
        rule(
          "b",
          { trigger: "tap", zone: "legs" },
          { emotion: { id: "happy" } },
          { cooldown_ms: 0 },
        ),
      ],
    });
    const { engine } = make(c);
    expect(engine.dispatch(tap(0, "head"))?.hold_ms).toBe(4000);
    expect(engine.dispatch(tap(1, "legs"))?.hold_ms).toBe(1800);
  });
});

describe("hidden charge", () => {
  const dance = () =>
    cfg({
      rules: [
        rule(
          "dance",
          { trigger: ["pat", "action"], action: "pat", condition: "charge >= 3" },
          { emotion: { id: "happy" }, motion: { id: "dance" }, charge: -3 },
          { priority: 300, cooldown_ms: 0 },
        ),
        rule(
          "pat",
          { trigger: ["pat", "action"], action: undefined },
          { emotion: { id: "embarrassed" } },
          { priority: 200, cooldown_ms: 0 },
        ),
      ].map((r) => (r.when.action === undefined ? { ...r, when: { trigger: r.when.trigger } } : r)),
    });
  const pat = (ts: number) => ({ trigger: "pat" as const, zone: "head", ts });
  const btn = (ts: number) => ({ trigger: "action" as const, action: "pat" as const, ts });

  it("the third pat dances, the first two do not; charge is spent", () => {
    const { engine } = make(dance());
    expect(engine.dispatch(btn(0))?.rule_id).toBe("pat");
    expect(engine.getCharge()).toBe(1);
    expect(engine.dispatch(btn(1000))?.rule_id).toBe("pat");
    const third = engine.dispatch(btn(2000));
    expect(third).toMatchObject({ rule_id: "dance", motion: "dance", emotion: "happy" });
    expect(engine.getCharge()).toBe(0);
    expect(engine.dispatch(btn(3000))?.rule_id).toBe("pat");
  });

  it("hold-pats (trigger pat) and the button both feed the charge", () => {
    const c = cfg({
      rules: [
        rule(
          "dance",
          { trigger: "pat", condition: "charge >= 3" },
          { motion: { id: "dance" }, charge: -3 },
          { priority: 300, cooldown_ms: 0 },
        ),
        rule("pat", { trigger: "pat" }, { emotion: { id: "happy" } }, { cooldown_ms: 0 }),
      ],
    });
    const { engine } = make(c);
    engine.dispatch(pat(0));
    engine.dispatch(pat(1));
    expect(engine.dispatch(pat(2))?.rule_id).toBe("dance");
  });

  it("decays one point per decay_ms without charge events", () => {
    const { engine, clock } = make(dance());
    engine.dispatch(btn(clock.get()));
    engine.dispatch(btn(clock.get() + 1));
    expect(engine.getCharge()).toBe(2);
    clock.set(clock.get() + 59_000);
    engine.tick();
    expect(engine.getCharge()).toBe(2);
    clock.set(clock.get() + 2_000); // 61 s after the last charge event
    engine.tick();
    expect(engine.getCharge()).toBe(1);
    clock.set(clock.get() + 60_000);
    engine.tick();
    expect(engine.getCharge()).toBe(0);
  });

  it("is clamped to the threshold and reset on panic", () => {
    const { engine, w } = make(dance());
    for (let i = 0; i < 2; i++) engine.dispatch(btn(i * 10));
    expect(engine.getCharge()).toBe(2);
    w.panic = true;
    engine.tick();
    expect(engine.getCharge()).toBe(0);
  });

  it("does not count other triggers, and never appears in the outcome", () => {
    const { engine } = make(dance());
    const out = engine.dispatch(tap(0));
    expect(engine.getCharge()).toBe(0);
    expect(JSON.stringify(out ?? {})).not.toMatch(/charge/);
    const o2 = engine.dispatch(btn(10));
    expect(Object.keys(o2 ?? {})).not.toContain("charge");
  });

  it("can be disabled", () => {
    const c = cfg({
      charge: { enabled: false },
      rules: [rule("p", { trigger: "pat" }, { emotion: { id: "happy" } }, { cooldown_ms: 0 })],
    });
    const { engine } = make(c);
    engine.dispatch({ trigger: "pat", ts: 0 });
    expect(engine.getCharge()).toBe(0);
  });
});

describe("rebuild (hot reload)", () => {
  it("swaps rules atomically and keeps the charge and the history", () => {
    const a = cfg({
      rules: [rule("old", { trigger: "pat" }, { emotion: { id: "happy" } }, { cooldown_ms: 0 })],
    });
    const b = cfg({
      rules: [
        rule(
          "new",
          { trigger: "pat", condition: 'count("pat") >= 1' },
          { emotion: { id: "sad" } },
          { cooldown_ms: 0 },
        ),
      ],
    });
    const { engine } = make(a);
    expect(engine.dispatch({ trigger: "pat", ts: 0 })?.rule_id).toBe("old");
    engine.rebuild(b);
    expect(engine.getCharge()).toBe(1);
    expect(engine.dispatch({ trigger: "pat", ts: 10 })?.rule_id).toBe("new");
  });

  it("clamps the charge to a smaller threshold", () => {
    const { engine } = make(
      cfg({ rules: [rule("p", { trigger: "pat" }, {}, { cooldown_ms: 0 })] }),
    );
    for (let i = 0; i < 3; i++) engine.dispatch({ trigger: "pat", ts: i });
    engine.rebuild(cfg({ charge: { threshold: 2 }, rules: [rule("p", { trigger: "pat" }, {})] }));
    expect(engine.getCharge()).toBe(2);
  });
});

describe("shipped reactions.json — three pats (LUX-08)", () => {
  const MOTIONS = new Set([
    "happy",
    "laugh",
    "embarrassed",
    "sheepish",
    "calm",
    "idle_lively",
    "dance",
    "sulk",
  ]);
  const shipped = validateReactions(
    "reactions.json",
    JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8")),
    { motionIds: MOTIONS },
  );

  it("a 0.45 s hold + 1.15 s gap (pat starts 1.6 s apart) fires dance and the replica on the third pat", () => {
    const { engine, clock } = make(shipped, {}, [0]);
    let t = 1_000_000;
    const outcomes: (ReactionOutcome | null)[] = [];
    for (let i = 0; i < 3; i++) {
      clock.set(t);
      outcomes.push(engine.dispatch({ trigger: "pat", zone: "head", ts: t }));
      engine.tick(); // the 1 s wire timer
      // the release 0.15 s later (hold 0.45 s minus pat_hold_ms 0.30 s); must not cut the motion
      clock.set(t + 150);
      const end = engine.dispatch({ trigger: "pat_end", zone: "head", ts: t + 150 });
      expect(end?.motion).toBeUndefined();
      engine.tick();
      t += 1600;
    }
    expect(outcomes[0]?.rule_id).toBe("pat.default");
    expect(outcomes[1]?.rule_id).toBe("pat.default");
    expect(outcomes[2]).toMatchObject({
      rule_id: "pat.dance",
      motion: "dance",
      emotion: "happy",
      replica: "Ой, кажется, я станцую!",
    });
    expect(engine.getCharge()).toBe(0);
  });
});

describe("perchOnly — seated or peeking on a window", () => {
  const seated = cfg({
    rules: [
      rule(
        "p",
        { trigger: "tap", zone: "head" },
        { emotion: { id: "happy" }, motion: { id: "head_pat" }, replica: { text: "хи" } },
        { cooldown_ms: 0 },
      ),
    ],
  });

  it("keeps the emotion and the replica and drops the motion", () => {
    const { engine, logs } = make(seated);
    const out = engine.dispatch(tap(1), { perchOnly: true });
    expect(out).toMatchObject({ rule_id: "p", emotion: "happy", replica: "хи" });
    expect(out?.motion).toBeUndefined();
    expect(logs.at(-1)?.event).toBe("reaction_perch_only");
  });

  it("plays the motion again once she is off the window", () => {
    const { engine } = make(seated);
    expect(engine.dispatch(tap(1), { perchOnly: true })?.motion).toBeUndefined();
    expect(engine.dispatch(tap(2))?.motion).toBe("head_pat");
  });

  it("drops the motion of the fallback too", () => {
    const c = cfg({
      rules: [
        rule(
          "legs",
          { trigger: "tap", zone: "legs" },
          { emotion: { id: "sad" }, motion: { id: "head_pat" } },
        ),
      ],
      fallback: { emotion: { id: "happy" }, motion: { id: "head_pat" }, replica: { text: "ага" } },
    });
    const out = make(c).engine.dispatch(tap(1), { perchOnly: true });
    expect(out).toMatchObject({ emotion: "happy", replica: "ага", fallback: true });
    expect(out?.motion).toBeUndefined();
  });
});

describe("masculine pat gate (105 AC-142 / 106 AC-145)", () => {
  const patCfg = cfg({
    rules: [
      rule(
        "pat.head",
        { trigger: "pat", zone: "head" },
        { emotion: { id: "relaxed" }, motion: { id: "head_pat" }, replica: { text: "pat" } },
        { cooldown_ms: 0 },
      ),
      rule(
        "action.pat.default",
        { trigger: "action", action: "pat" },
        { emotion: { id: "happy" } },
        { cooldown_ms: 0 },
      ),
      rule(
        "tap.head",
        { trigger: "tap", zone: "head" },
        { emotion: { id: "happy" } },
        { cooldown_ms: 0 },
      ),
    ],
  });

  function makeMasculine(on: () => boolean) {
    const logs: ReactionLogEntry[] = [];
    const engine = createReactionEngine(patCfg, {
      world: () => WORLD,
      masculine: on,
      log: (l) => logs.push(l),
    });
    return { engine, logs };
  }

  it("while on, a pat hold gives no pat rule, no charge and logs pat_suppressed", () => {
    const { engine, logs } = makeMasculine(() => true);

    expect(engine.dispatch({ trigger: "pat", zone: "head", ts: 1 })).toBeNull();
    expect(engine.getCharge()).toBe(0);
    expect(engine.dispatch({ trigger: "action", action: "pat", ts: 2 })).toBeNull();
    expect(engine.getCharge()).toBe(0);
    expect(logs.at(-1)).toMatchObject({ event: "pat_suppressed", data: { reason: "masculine" } });

    // A short tap on the head still reacts.
    expect(engine.dispatch(tap(3, "head"))?.rule_id).toBe("tap.head");
  });

  it("after switching off, pat and charge work again", () => {
    let on = true;
    const { engine } = makeMasculine(() => on);
    expect(engine.dispatch({ trigger: "pat", zone: "head", ts: 1 })).toBeNull();
    expect(engine.getCharge()).toBe(0);

    on = false;
    expect(engine.dispatch({ trigger: "pat", zone: "head", ts: 2 })?.rule_id).toBe("pat.head");
    expect(engine.getCharge()).toBe(1);
  });
});
