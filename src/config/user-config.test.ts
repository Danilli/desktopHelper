import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  defaultUserConfig,
  dominantEmotion,
  dominantMotion,
  mergeReactions,
  normalizeAvatarScalePct,
  parseUserConfig,
  parseUserConfigText,
  replicaFromTexts,
  replicaTexts,
  serializeUserConfig,
  type UserConfig,
} from "./user-config";
import { validateReactions } from "./validators/reactions/reactions";
import { defaultLlmTriggers, LLM_TRIGGER_KEYS } from "./validators/llm-triggers";

const shipped = (): any => JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8"));
const base = () => validateReactions("reactions.json", shipped());
const MOTIONS = new Set(Object.keys(shippedMotions()));
function shippedMotions(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), "configs/motions.json"), "utf-8"));
}
const user = (over: Partial<UserConfig> = {}): UserConfig => ({
  ...defaultUserConfig(),
  reaction_rules: {},
  ...over,
});

describe("user-config: parse + scale", () => {
  it("clamps the avatar scale to 60..120 and snaps to steps of 5", () => {
    expect(normalizeAvatarScalePct(80)).toBe(80);
    expect(normalizeAvatarScalePct(82)).toBe(80);
    expect(normalizeAvatarScalePct(83)).toBe(85);
    expect(normalizeAvatarScalePct(10)).toBe(60);
    expect(normalizeAvatarScalePct(999)).toBe(120);
    expect(normalizeAvatarScalePct("80")).toBe(100);
    expect(normalizeAvatarScalePct(undefined)).toBe(100);
  });

  it("parses a valid file and fills defaults for absent fields", () => {
    const r = parseUserConfig({ version: 1, avatar_scale_pct: 80 });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.config.avatar_scale_pct).toBe(80);
    expect(r.config.reaction_rules).toEqual({});
    const missing = parseUserConfig({});
    expect(missing.kind === "ok" && missing.config.avatar_scale_pct).toBe(100);
  });

  it("reports an unsupported version separately and never reads it as overrides", () => {
    expect(parseUserConfig({ version: 99, avatar_scale_pct: 80 })).toEqual({
      kind: "unsupported_version",
      version: 99,
    });
  });

  it("treats broken JSON and unknown root keys as invalid", () => {
    expect(parseUserConfigText("{").kind).toBe("invalid");
    expect(parseUserConfig({ version: 1, extra: true }).kind).toBe("invalid");
    expect(parseUserConfigText(null).kind).toBe("ok");
  });

  it("drops bad overrides, keeps the valid ones and reports why", () => {
    const r = parseUserConfig({
      version: 1,
      reaction_rules: {
        "tap.head": { replica: { text: "Привет" } },
        "tap.chest": { emotion: { id: "nope" } },
        "tap.hips": { motion: { id: "ok" }, when: { trigger: "tap" } },
        "Bad Id": { replica: null },
      },
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(Object.keys(r.config.reaction_rules)).toEqual(["tap.head"]);
    expect(r.skipped.map((s) => s.rule_id).sort()).toEqual(["Bad Id", "tap.chest", "tap.hips"]);
  });
});

describe("user-config: llm_triggers (AC-LT-01, AC-LT-07)", () => {
  it("defaults to 19 keys all false; an old file without the block parses to the same", () => {
    const d = defaultUserConfig().llm_triggers;
    expect(Object.keys(d)).toEqual([...LLM_TRIGGER_KEYS]);
    expect(Object.values(d).every((v) => v === false)).toBe(true);
    const r = parseUserConfig({ version: 1, avatar_scale_pct: 80 });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.config.llm_triggers).toEqual(defaultLlmTriggers());
  });

  it("is in the allowlist: a file carrying the block stays ok and keeps its true keys", () => {
    const r = parseUserConfig({ version: 1, llm_triggers: { touch_head_pat: true } });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.config.llm_triggers.touch_head_pat).toBe(true);
    expect(r.config.llm_triggers.touch_tap_bored).toBe(false);
  });

  it("a broken block keeps the file ok and reads all false; unknown sub-keys are ignored", () => {
    for (const bad of [null, ["touch_tap_bored"], "on"]) {
      const r = parseUserConfig({ version: 1, llm_triggers: bad });
      expect(r.kind).toBe("ok");
      if (r.kind !== "ok") return;
      expect(r.config.llm_triggers).toEqual(defaultLlmTriggers());
    }
    const strict = parseUserConfig({
      version: 1,
      llm_triggers: { touch_tap_bored: "yes", enabled: true, future_key: true },
    });
    expect(strict.kind).toBe("ok");
    if (strict.kind !== "ok") return;
    expect(strict.config.llm_triggers.touch_tap_bored).toBe(false);
    expect(Object.keys(strict.config.llm_triggers)).toEqual([...LLM_TRIGGER_KEYS]);
  });

  it("serialize always writes the 19-key block in contract order and round-trips", () => {
    const cfg = defaultUserConfig();
    cfg.llm_triggers = { ...cfg.llm_triggers, window_sit: true, ui_resisted: true };
    const text = serializeUserConfig(cfg);
    const raw = JSON.parse(text);
    expect(raw.llm_triggers).toEqual(cfg.llm_triggers);
    expect(Object.keys(raw.llm_triggers)).toEqual([...LLM_TRIGGER_KEYS]);
    expect(Object.keys(raw).indexOf("llm_triggers")).toBeGreaterThan(
      Object.keys(raw).indexOf("reaction_rules"),
    );
    const parsed = parseUserConfigText(text);
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") expect(parsed.config).toEqual(cfg);
  });
});

describe("user-config: merge (user > install)", () => {
  it("replaces only the overridden do field; order, when, priority, cooldown stay from install", () => {
    const baseCfg = base();
    const before = baseCfg.rules.find((r) => r.id === "action.praise")!;
    const u = user({ reaction_rules: { "action.praise": { replica: { text: "Спасибо, родной!" } } } });
    const { config } = mergeReactions(baseCfg, u, { knownMotionIds: MOTIONS });
    const after = config.rules.find((r) => r.id === "action.praise")!;
    expect(after.do.replica).toEqual({ text: "Спасибо, родной!" });
    expect(after.do.emotion).toEqual(before.do.emotion);
    expect(after.do.motion).toEqual(before.do.motion);
    expect(after.do.counters).toEqual(before.do.counters);
    expect(after.priority).toBe(before.priority);
    expect(after.when).toEqual(before.when);
    expect(config.rules.map((r) => r.id)).toEqual(baseCfg.rules.map((r) => r.id));
  });

  it("an untouched field keeps its base random pool with weights", () => {
    const baseCfg = base();
    const u = user({ reaction_rules: { "tap.chest": { emotion: { id: "curious" } } } });
    const { config } = mergeReactions(baseCfg, u, { knownMotionIds: MOTIONS });
    const rule = config.rules.find((r) => r.id === "tap.chest")!;
    expect(rule.do.emotion).toEqual({ id: "curious" });
    expect(rule.do.motion).toEqual(baseCfg.rules.find((r) => r.id === "tap.chest")!.do.motion);
  });

  it("writes one override into paired pat ids and skips an orphan rule quietly", () => {
    const baseCfg = base();
    const u = user({
      reaction_rules: {
        "pat.default": { emotion: { id: "happy" } },
        "action.pat.default": { emotion: { id: "happy" } },
        "gone.rule": { replica: null },
      },
    });
    const skipped: string[] = [];
    const { config } = mergeReactions(baseCfg, u, {
      knownMotionIds: MOTIONS,
      onSkipped: (s) => skipped.push(s.rule_id),
    });
    expect(config.rules.find((r) => r.id === "pat.default")!.do.emotion).toEqual({ id: "happy" });
    expect(config.rules.find((r) => r.id === "action.pat.default")!.do.emotion).toEqual({ id: "happy" });
    expect(skipped).toEqual(["gone.rule"]);
  });

  it("skips an override whose motion is not in the catalog; the shipped rule stays", () => {
    const baseCfg = base();
    const u = user({ reaction_rules: { "tap.head": { motion: { id: "dance_old" } } } });
    const skipped: Array<{ rule_id: string; reason: string }> = [];
    const { config } = mergeReactions(baseCfg, u, {
      knownMotionIds: MOTIONS,
      onSkipped: (s) => skipped.push(s),
    });
    expect(skipped).toEqual([{ rule_id: "tap.head", reason: "motion_unavailable" }]);
    expect(config.rules.find((r) => r.id === "tap.head")!.do.motion).toEqual(
      baseCfg.rules.find((r) => r.id === "tap.head")!.do.motion,
    );
  });

  it("a replica: null override silences the rule", () => {
    const u = user({ reaction_rules: { "tap.late": { replica: null } } });
    const { config } = mergeReactions(base(), u, { knownMotionIds: MOTIONS });
    expect(config.rules.find((r) => r.id === "tap.late")!.do.replica).toBeNull();
  });

  it("merged config passes the reactions validator with catalog motion ids", () => {
    const u = user({ reaction_rules: { "tap.head": { motion: { id: "walk" } } } });
    const known = new Set([...MOTIONS, "walk"]);
    const { config } = mergeReactions(base(), u, { knownMotionIds: known });
    expect(() => validateReactions("reactions.json", config, { motionIds: known })).not.toThrow();
  });
});

describe("user-config: helpers", () => {
  it("picks the dominant member of a random pool", () => {
    expect(dominantEmotion({ random: [{ id: "happy", weight: 2 }, { id: "relaxed", weight: 3 }] })).toBe("relaxed");
    expect(dominantMotion({ id: "laugh" })).toBe("laugh");
    expect(dominantEmotion(undefined)).toBeNull();
  });

  it("converts replicas both ways (0 phrases → null, 1 → {text}, n → random)", () => {
    expect(replicaTexts({ random: [{ text: "a" }, { text: "b" }] })).toEqual(["a", "b"]);
    expect(replicaTexts(null)).toEqual([]);
    expect(replicaFromTexts([])).toBeNull();
    expect(replicaFromTexts(["a"])).toEqual({ text: "a" });
    expect(replicaFromTexts(["a\n", " b "])).toEqual({ random: [{ text: "a" }, { text: "b" }] });
  });

  it("serializes a normalized config with default() round-tripping through parse", () => {
    const text = serializeUserConfig(defaultUserConfig());
    const parsed = parseUserConfigText(text);
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") expect(parsed.config).toEqual(defaultUserConfig());
    expect(text).toMatch(/\n$/);
  });
});

// A skipped override is logged by the store; the parser itself stays pure.
it("keeps the pure helpers free of side effects", () => {
  const spy = vi.fn();
  mergeReactions(base(), user(), { onSkipped: spy });
  expect(spy).not.toHaveBeenCalled();
});
