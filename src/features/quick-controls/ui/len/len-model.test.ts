import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultUserConfig,
  parseUserConfig,
  type UserConfig,
} from "../../../../config/user-config";
import { defaultLlmTriggers } from "../../../../config/validators/llm-triggers";
import { validateReactions } from "../../../../config/validators/reactions/reactions";
import { setLocale } from "../../../../ui/i18n";
import {
  buildCards,
  buildUserConfig,
  countChanges,
  createDraft,
  phraseGroups,
  resetLlmTriggers,
  setLlmTrigger,
  setPoseRate,
  updateCard,
  validateDraft,
} from "./len-model";

// Cards and validation messages are localized at call time; pin Russian for the text assertions.
setLocale("ru");

const shipped = (): any =>
  JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8"));
const base = () => validateReactions("reactions.json", shipped());
const MOTION_IDS = new Set(
  Object.keys(JSON.parse(readFileSync(resolve(process.cwd(), "configs/motions.json"), "utf-8"))),
);

describe("len-model: cards from the shipped config", () => {
  it("builds 14 cards: 8 tap + 6 action, with pat/action.pat twins collapsed", () => {
    const cards = buildCards(base());
    expect(cards).toHaveLength(14);
    expect(cards.filter((c) => c.section === "tap")).toHaveLength(8);
    expect(cards.filter((c) => c.section === "action")).toHaveLength(6);
    const pat = cards.find((c) => c.key === "pat.default")!;
    expect(pat.ruleIds).toEqual(["pat.default", "action.pat.default"]);
    expect(pat.title).toBe("Погладить");
    const dance = cards.find((c) => c.key === "pat.dance")!;
    expect(dance.ruleIds).toEqual(["pat.dance", "action.pat.dance"]);
    expect(dance.condition).toBe("заряд ≥ 3");
    expect(cards.find((c) => c.key === "tap.head")!.title).toBe("Голова");
    expect(cards.find((c) => c.key === "tap.shoulders")!.title).toBe("Плечи");
    expect(cards.find((c) => c.key === "tap.late")!.condition).toBe("после 23:00 · Лен в покое");
  });

  it("shows 7 phrase groups and 11 phrases from the shipped config", () => {
    const cards = buildCards(base());
    const draft = createDraft(cards, defaultUserConfig());
    const groups = phraseGroups(cards, draft);
    expect(groups).toHaveLength(7);
    expect(groups.reduce((n, g) => n + draft.cards[g.key]!.replica.length, 0)).toBe(11);
  });
});

describe("len-model: draft, validation and diff serialization", () => {
  const cards = buildCards(base());
  const user = (over: Partial<UserConfig> = {}): UserConfig => ({
    ...defaultUserConfig(),
    ...over,
  });

  it("editing one phrase writes only that rule's replica override, no emotion/motion", () => {
    let draft = createDraft(cards, user());
    draft = updateCard(draft, cards, "action.praise", { replica: ["Спасибо, родной!"] });
    const out = buildUserConfig(cards, draft, user());
    expect(out.reaction_rules).toEqual({
      "action.praise": { replica: { text: "Спасибо, родной!" } },
    });
    expect(out.avatar_scale_pct).toBe(100);
    const parsed = parseUserConfig(out);
    expect(parsed.kind).toBe("ok");
  });

  it("two phrases become a random pool; clearing all writes replica: null", () => {
    let draft = createDraft(cards, user());
    draft = updateCard(draft, cards, "tap.legs.ticklish", {
      replica: ["Ой, щекотно!", "Не надо!"],
    });
    expect(buildUserConfig(cards, draft, user()).reaction_rules["tap.legs.ticklish"]).toEqual({
      replica: { random: [{ text: "Ой, щекотно!" }, { text: "Не надо!" }] },
    });
    draft = updateCard(draft, cards, "tap.legs.ticklish", { replica: [] });
    expect(buildUserConfig(cards, draft, user()).reaction_rules["tap.legs.ticklish"]).toEqual({
      replica: null,
    });
  });

  it("changing only the motion keeps the base replica pool and weights (no override written)", () => {
    let draft = createDraft(cards, user());
    draft = updateCard(draft, cards, "tap.head", { motion: "laugh" });
    const out = buildUserConfig(cards, draft, user());
    expect(out.reaction_rules).toEqual({ "tap.head": { motion: { id: "laugh" } } });
    // the untouched emotion pool stays the shipped random one
    expect(draft.cards["tap.head"]!.emotion).toBe("happy");
  });

  it("a paired pat card writes the same override into both rule ids", () => {
    let draft = createDraft(cards, user());
    draft = updateCard(draft, cards, "pat.default", { emotion: "happy" });
    const out = buildUserConfig(cards, draft, user());
    expect(out.reaction_rules["pat.default"]).toEqual({ emotion: { id: "happy" } });
    expect(out.reaction_rules["action.pat.default"]).toEqual({ emotion: { id: "happy" } });
  });

  it("keeps orphan rule overrides from the saved file untouched", () => {
    const saved = user({
      reaction_rules: { "gone.rule": { replica: { text: "Старое" } } },
    });
    let draft = createDraft(cards, saved);
    draft = updateCard(draft, cards, "action.rest", { replica: ["Отдыхаю"] });
    const out = buildUserConfig(cards, draft, saved);
    expect(out.reaction_rules["gone.rule"]).toEqual({ replica: { text: "Старое" } });
    expect(out.reaction_rules["action.rest"]).toEqual({ replica: { text: "Отдыхаю" } });
  });

  it("counts changed fields and the avatar scale; validation blocks empty/long/unknown motion", () => {
    const saved = createDraft(cards, user());
    let draft = createDraft(cards, user());
    expect(countChanges(cards, draft, saved)).toBe(0);
    draft = updateCard(draft, cards, "tap.head", { replica: ["x".repeat(81)], motion: "nope" });
    draft = { ...draft, avatarScalePct: 80 };
    expect(countChanges(cards, draft, saved)).toBe(3);
    const issues = validateDraft(cards, draft, MOTION_IDS, user());
    expect(issues.some((i) => i.kind === "long" && i.blocking && i.cardKey === "tap.head")).toBe(
      true,
    );
    expect(issues.some((i) => i.kind === "motion" && i.blocking && i.cardKey === "tap.head")).toBe(
      true,
    );
    const withEmpty = updateCard(createDraft(cards, user()), cards, "tap.head", {
      replica: ["  "],
    });
    expect(
      validateDraft(cards, withEmpty, MOTION_IDS).some((i) => i.kind === "empty" && i.blocking),
    ).toBe(true);
    const dup = updateCard(createDraft(cards, user()), cards, "tap.head", { replica: ["a", "a"] });
    const dupIssue = validateDraft(cards, dup, MOTION_IDS).find((i) => i.kind === "duplicate");
    expect(dupIssue?.blocking).toBe(false);
  });

  it("buildUserConfig carries the draft's llm_triggers and counts each key as a change", () => {
    const saved = createDraft(cards, user());
    let draft = createDraft(cards, user());
    expect(countChanges(cards, draft, saved)).toBe(0);

    draft = setLlmTrigger(draft, "touch_head_pat", true);
    draft = setLlmTrigger(draft, "window_sit", true);
    expect(countChanges(cards, draft, saved)).toBe(2);
    const out = buildUserConfig(cards, draft, user());
    expect(Object.keys(out.llm_triggers)).toHaveLength(19);
    expect(out.llm_triggers.touch_head_pat).toBe(true);
    expect(out.llm_triggers.window_sit).toBe(true);
    expect(out.llm_triggers.touch_tap_bored).toBe(false);

    // Reset writes all 19 false («только при общении»).
    const reset = resetLlmTriggers(draft);
    expect(buildUserConfig(cards, reset, user()).llm_triggers).toEqual(defaultLlmTriggers());
    // Unchanged value leaves the draft alone (no extra change).
    expect(setLlmTrigger(reset, "idle_cue", false)).toBe(reset);
  });

  it("default user config keeps the shipped values (100 %, pose rate 1.0, no overrides)", () => {
    const draft = createDraft(cards, defaultUserConfig());
    expect(draft.avatarScalePct).toBe(100);
    expect(draft.poseRate).toEqual({ idle: 1, sit: 1 });
    expect(buildUserConfig(cards, draft, defaultUserConfig()).reaction_rules).toEqual({});
    const changed = updateCard(draft, cards, "tap.head", { emotion: "surprised" });
    const out = buildUserConfig(cards, changed, defaultUserConfig());
    expect(out.pose_rate).toEqual({ idle: 1, sit: 1 });
    const parsed = parseUserConfig(out);
    expect(parsed.kind).toBe("ok");
    const merged = validateReactions("reactions.json", {
      ...shipped(),
      rules: shipped().rules.map((r: any) =>
        r.id === "tap.head"
          ? { ...r, do: { ...r.do, emotion: out.reaction_rules["tap.head"]!.emotion } }
          : r,
      ),
    });
    expect(merged.rules.find((r) => r.id === "tap.head")!.do.emotion).toEqual({ id: "surprised" });
  });

  it("pose rate: reads saved values, clamps and snaps to 0.1, and counts each axis as a change", () => {
    const saved = user({ pose_rate: { idle: 1.4, sit: 0.7 } });
    const savedDraft = createDraft(cards, saved);
    expect(savedDraft.poseRate).toEqual({ idle: 1.4, sit: 0.7 });

    let draft = setPoseRate(savedDraft, "idle", 2.55);
    expect(draft.poseRate).toEqual({ idle: 2, sit: 0.7 });
    draft = setPoseRate(draft, "sit", 0.12);
    expect(draft.poseRate).toEqual({ idle: 2, sit: 0.5 });
    expect(setPoseRate(draft, "idle", Number.NaN)).toBe(draft);
    expect(countChanges(cards, draft, savedDraft)).toBe(2);

    const out = buildUserConfig(cards, draft, saved);
    expect(out.pose_rate).toEqual({ idle: 2, sit: 0.5 });
    // Other saved fields survive the pose edit.
    expect(out.avatar_scale_pct).toBe(saved.avatar_scale_pct);
    expect(out.reaction_rules).toEqual(saved.reaction_rules);
    const parsed = parseUserConfig(out);
    expect(parsed.kind).toBe("ok");
    if (parsed.kind === "ok") expect(parsed.config.pose_rate).toEqual({ idle: 2, sit: 0.5 });
  });

  it("pose rate: a corrupted draft value blocks save", () => {
    const draft = createDraft(cards, user());
    const bad = { ...draft, poseRate: { idle: 3, sit: 1 } };
    expect(
      validateDraft(cards, bad, MOTION_IDS).some((i) => i.field === "pose" && i.blocking),
    ).toBe(true);
    const offGrid = { ...draft, poseRate: { idle: 1.23, sit: 1 } };
    expect(
      validateDraft(cards, offGrid, MOTION_IDS).some((i) => i.field === "pose" && i.blocking),
    ).toBe(true);
  });
});
