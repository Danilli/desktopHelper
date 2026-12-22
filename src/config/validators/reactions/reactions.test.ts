import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError } from "../shared";
import { validateReactions } from "./reactions";

const shipped = (): any => JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8"));
const MOTIONS = new Set(["happy", "laugh", "embarrassed", "sheepish", "calm", "idle_lively", "dance", "sulk"]);

function issuesOf(raw: unknown, opts = {}): string[] {
  try {
    validateReactions("reactions.json", raw, opts);
  } catch (e) {
    if (e instanceof ConfigError) return e.issues;
    throw e;
  }
  return [];
}

/** Applies `mutate` to a fresh copy of the shipped config. */
function mut(mutate: (c: any) => void): any {
  const c = shipped();
  mutate(c);
  return c;
}

describe("validateReactions: valid", () => {
  it("accepts the shipped config and fills defaults", () => {
    const cfg = validateReactions("reactions.json", shipped(), { motionIds: MOTIONS });
    expect(cfg.zones.map((z) => z.id)).toEqual(["head", "shoulders", "chest", "hands", "hips", "legs"]);
    expect(cfg.charge.threshold).toBe(3);
    expect(cfg.limits.replica_cooldown_ms).toBe(3000);
    expect(cfg.rules.length).toBeGreaterThan(10);
  });

  it("defaults limits and charge when omitted", () => {
    const cfg = validateReactions("r", {
      version: 1,
      zones: [{ id: "head", shapes: [{ type: "rect", x: 0, y: 0, w: 1, h: 1 }] }],
      rules: [{ id: "a", when: { trigger: "tap" }, do: {} }],
    });
    expect(cfg.limits.emotion_hold_ms).toBe(2600);
    expect(cfg.charge).toMatchObject({ enabled: true, threshold: 3, decay_ms: 60000 });
    expect(cfg.zones[0]?.hit_priority).toBe(0);
  });

  it("accepts polygon and normalized circle shapes", () => {
    const raw = mut((c) => {
      c.zones[0].shapes = [
        {
          type: "polygon",
          points: [
            [0, 0],
            [1, 0],
            [0.5, 1],
          ],
        },
        { type: "circle", at: [0.5, 0.5], r: 0.1 },
      ];
    });
    expect(issuesOf(raw)).toEqual([]);
  });
});

describe("validateReactions: rejected (whole file)", () => {
  const cases: Array<[string, (c: any) => void, RegExp]> = [
    ["wrong version", (c) => (c.version = 2), /version/],
    ["unknown root key", (c) => (c.extra = 1), /unknown key "extra"/],
    ["no zones", (c) => (c.zones = []), /zones: needs 1/],
    [
      "more than 16 zones",
      (c) => {
        while (c.zones.length <= 16) {
          const copy = JSON.parse(JSON.stringify(c.zones[0]));
          copy.id = `z${c.zones.length}`;
          c.zones.push(copy);
        }
      },
      /zones: needs 1\.\.16/,
    ],
    ["no rules", (c) => (c.rules = []), /rules: needs 1/],
    ["duplicate zone id", (c) => (c.zones[1].id = "head"), /duplicate zone id/],
    ["duplicate rule id", (c) => (c.rules[1].id = c.rules[0].id), /duplicate rule id/],
    ["bad id pattern", (c) => (c.rules[0].id = "Bad Id"), /rules\[0\]\.id/],
    ["unknown zone in rule", (c) => (c.rules[2].when.zone = "tail"), /not declared in zones/],
    [
      "action with tap trigger",
      (c) => (c.rules[2].when = { trigger: "tap", action: "praise" }),
      /only with trigger "action"/,
    ],
    ["unknown action", (c) => (c.rules[0].when.action = "hug"), /unknown action/],
    ["unknown trigger", (c) => (c.rules[0].when.trigger = "swipe"), /unknown trigger/],
    ["unknown emotion", (c) => (c.rules[2].do.emotion = { id: "ecstatic" }), /unknown emotion/],
    ["motion id with a leading space", (c) => (c.rules[2].do.motion = { id: " walk" }), /unknown motion/],
    ["motion id empty", (c) => (c.rules[2].do.motion = { id: "" }), /unknown motion/],
    ["random emotion bad id", (c) => (c.rules[2].do.emotion = { random: [{ id: "nope" }] }), /random\[0\]\.id/],
    ["zero weight", (c) => (c.rules[2].do.emotion = { random: [{ id: "happy", weight: 0 }] }), /weight/],
    ["empty random", (c) => (c.rules[2].do.motion = { random: [] }), /needs 1\.\.10/],
    ["replica too long", (c) => (c.rules[2].do.replica = { text: "я".repeat(81) }), /1\.\.80/],
    ["empty replica", (c) => (c.rules[2].do.replica = { text: "" }), /1\.\.80/],
    ["hold_ms too small", (c) => (c.rules[2].do.hold_ms = 100), /hold_ms/],
    ["hold_ms too big", (c) => (c.rules[2].do.hold_ms = 30001), /hold_ms/],
    ["negative cooldown", (c) => (c.rules[2].cooldown_ms = -1), /cooldown_ms/],
    ["negative replica cooldown", (c) => (c.limits.replica_cooldown_ms = -5), /replica_cooldown_ms/],
    ["limits hold out of range", (c) => (c.limits.emotion_hold_ms = 50), /emotion_hold_ms/],
    ["charge enabled without sources", (c) => (c.charge.sources = []), /sources: must not be empty/],
    ["charge bad source", (c) => (c.charge.sources = ["tap"]), /charge\.sources/],
    ["charge threshold 0", (c) => (c.charge.threshold = 0), /threshold/],
    [
      "unknown bone",
      (c) => {
        c.zones[0].shapes = [{ type: "circle", at: "tail", r: 0.1 }];
      },
      /unknown bone/,
    ],
    [
      "circle radius too big",
      (c) => {
        c.zones[0].shapes = [{ type: "circle", at: [0.5, 0.5], r: 0.9 }];
      },
      /\.r:/,
    ],
    [
      "rect out of range",
      (c) => {
        c.zones[0].shapes = [{ type: "rect", x: 1.5, y: 0, w: 0.5, h: 0.5 }];
      },
      /\.x:/,
    ],
    [
      "polygon with two points",
      (c) =>
        (c.zones[0].shapes = [
          {
            type: "polygon",
            points: [
              [0, 0],
              [1, 1],
            ],
          },
        ]),
      /3\.\.128/,
    ],
    [
      "polygon with too many points",
      (c) =>
        (c.zones[0].shapes = [
          {
            type: "polygon",
            points: Array.from({ length: 129 }, (_, i) => [i / 128, 0.5]),
          },
        ]),
      /3\.\.128/,
    ],
    [
      "normalized point out of range",
      (c) => (c.zones[0].shapes = [{ type: "circle", at: [2, 0], r: 0.1 }]),
      /0\.\.1/,
    ],
    ["unknown shape type", (c) => (c.zones[0].shapes = [{ type: "star" }]), /shapes\[0\]\.type/],
    [
      "too many counters",
      (c) => {
        c.limits.max_counters = 1;
        c.rules[2].do.counters = { a: 1, b: 1 };
      },
      /max_counters/,
    ],
    ["counter delta out of range", (c) => (c.rules[2].do.counters = { a: 500 }), /counters\.a/],
    ["charge delta out of range", (c) => (c.rules[0].do.charge = -50), /charge: must be/],
    ["fallback with bad emotion", (c) => (c.fallback = { emotion: { id: "x" } }), /fallback\.emotion/],
  ];
  it.each(cases)("%s", (_name, mutate, re) => {
    const issues = issuesOf(mut(mutate));
    expect(issues.join("\n")).toMatch(re);
  });

  it("reports ConfigError with the file name", () => {
    expect(() => validateReactions("reactions.json", [])).toThrowError(/reactions\.json/);
    expect(() => validateReactions("reactions.json", null)).toThrow(ConfigError);
  });

  it("rejects a motion missing from configs/motions.json (runtime registry check)", () => {
    const reg = new Set(["happy", "laugh", "embarrassed", "sheepish", "calm", "idle_lively", "sulk"]);
    expect(issuesOf(shipped(), { motionIds: reg }).join("\n")).toMatch(/unknown motion "dance"/);
  });

  it("accepts any motion id from the active catalog, not only the original 8 (83 §3.5)", () => {
    const raw = mut((c) => (c.rules[2].do.motion = { id: "walk" }));
    expect(issuesOf(raw, { motionIds: new Set([...MOTIONS, "walk"]) })).toEqual([]);
    expect(issuesOf(raw, { motionIds: MOTIONS }).join("\n")).toMatch(/unknown motion "walk"/);
  });
});

describe("validateReactions: conditions", () => {
  const withCond = (cond: string): string[] =>
    issuesOf(
      mut((c) => {
        c.rules[0].when.condition = cond;
      }),
    );

  it.each([
    'status != "stopped" and not panic',
    'hour >= 23 and status == "idle"',
    "charge >= 3",
    'recent("tap.legs", 4000) >= 1',
    'count("action.praise") >= 4 and recent("action.praise", 60000) >= 3',
    'since_last("user") > 600000',
    'status in ["idle", "success"] and weekday in [6, 7] and hour < 12',
    'zone == "head" and chance(0.25)',
    "max(pending, 0) == 0 and not offline",
    'status not in ["error", "offline"]',
    'status matches "^(idle|success)$"',
    "counters.praise >= 2",
    "zone == null",
    "panic",
    "not (panic or offline)",
    "chance(0.5)",
  ])("accepts %s", (cond) => {
    expect(withCond(cond)).toEqual([]);
  });

  it.each([
    ["charge >=", /unexpected/],
    ["charge >= 3 and", /unexpected/],
    ["mood == 1", /unknown reference `mood`/],
    ["foo(1)", /unknown function/],
    ['charge == "3"', /cannot compare/],
    ["status > 3", /numbers only/],
    ["charge", /not a boolean/],
    ["not charge", /not a boolean/],
    ['count("tap.tail") > 0', /unknown event key/],
    ['count("whatever") > 0', /unknown event key/],
    ["count(status) > 0", /string literal event key/],
    ['recent("user") > 1', /takes 2 argument/],
    ["chance(1.5)", /0 <= p <= 1/],
    ['status matches "["', /invalid regex/],
    ["status matches status", /string literal pattern/],
    ["status in [idle]", /list items must be literals/],
    ["status in 5", /list literal/],
    ['status == "idle', /unterminated/],
    ["status == 'idle'", /unexpected character/],
    ["charge >= 3 ; 1", /unexpected character/],
    ["x".repeat(501), /longer than 500/],
    [`${"(".repeat(17)}panic${")".repeat(17)}`, /nested deeper than 16/],
    // 60 × "1==1" = 476 chars (under the 500 limit) but 239 nodes (over the 200 limit)
    [Array.from({ length: 60 }, () => "1==1").join(" or "), /more than 200 nodes/],
    ["zone in [1]", /does not match/],
  ])("rejects %s", (cond, re) => {
    expect(withCond(cond as string).join("\n")).toMatch(re as RegExp);
  });
});
