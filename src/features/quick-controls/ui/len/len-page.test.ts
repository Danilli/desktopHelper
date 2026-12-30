import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  defaultUserConfig,
  parseUserConfigText,
  serializeUserConfig,
  type UserConfig,
} from "../../../../config/user-config";
import { validateReactions } from "../../../../config/validators/reactions/reactions";
import { createLenPageCore, type LenSettingsPort } from "./len-page";

const shipped = (): any =>
  JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8"));
const motions = (): string[] =>
  Object.entries(JSON.parse(readFileSync(resolve(process.cwd(), "configs/motions.json"), "utf-8")))
    .filter(([, entry]: any) => entry.kind === "oneshot")
    .map(([id]) => id);

function harness(initial: {
  raw: string | null;
  status?: "ok" | "missing" | "invalid" | "unsupported_version";
}) {
  const base = validateReactions("reactions.json", shipped());
  let stored = initial.raw;
  const previews: Array<number | null> = [];
  const port: LenSettingsPort = {
    base: () => ({ reactions: base, motions: motions() }),
    loadUser: async () => {
      if (initial.status && initial.status !== "ok" && initial.status !== "missing") {
        return { status: initial.status, config: defaultUserConfig(), reason: "x" };
      }
      const parsed = parseUserConfigText(stored);
      if (parsed.kind === "ok") {
        return { status: stored === null ? "missing" : "ok", config: parsed.config };
      }
      return { status: "invalid", config: defaultUserConfig(), reason: "bad" };
    },
    saveUser: vi.fn(async (cfg: UserConfig) => {
      stored = serializeUserConfig(cfg);
    }),
    previewScale: (pct) => previews.push(pct),
    log: () => {},
  };
  const page = createLenPageCore(port);
  return {
    page,
    port,
    previews,
    stored: () => stored,
    setRaw: (raw: string) => {
      stored = raw;
    },
  };
}

describe("len-page controller", () => {
  it("loads the shipped base on a missing user.json: 13 cards, no changes, avatar 100%", async () => {
    const { page } = harness({ raw: null });
    await page.refresh();
    const s = page.getState();
    expect(s.savedStatus).toBe("missing");
    expect(s.cards).toHaveLength(14);
    expect(s.draft.avatarScalePct).toBe(100);
    expect(page.changes()).toBe(0);
    expect(page.blocking()).toEqual([]);
  });

  it("saves only the edited field into user.json and clears the draft", async () => {
    const { page, port, stored } = harness({ raw: null });
    await page.refresh();
    page.setCardReplica("action.praise", "Спасибо, родной!");
    expect(page.changes()).toBe(1);
    await page.save();
    expect(port.saveUser).toHaveBeenCalledTimes(1);
    const raw = JSON.parse(stored()!);
    const defaults = defaultUserConfig();
    expect(raw).toEqual({
      version: 1,
      avatar_scale_pct: 100,
      pose_rate: { idle: 1, sit: 1 },
      reaction_rules: { "action.praise": { replica: { text: "Спасибо, родной!" } } },
      llm_triggers: defaults.llm_triggers,
      // The neuro and SpringBone sections ship with their defaults and survive an unrelated save.
      neuro_motion: defaults.neuro_motion,
      springbone: defaults.springbone,
    });
    expect(page.changes()).toBe(0);
    expect(page.getState().toast).toBe(true);
    expect(page.getState().savedStatus).toBe("ok");
  });

  it("validation blocks save on an empty or over-long phrase (AC-44)", async () => {
    const { page, port } = harness({ raw: null });
    await page.refresh();
    page.addPhrase("tap.late");
    expect(page.blocking().length).toBeGreaterThan(0);
    await page.save();
    expect(port.saveUser).not.toHaveBeenCalled();
    page.removePhrase("tap.late", 1);
    page.editPhrase("tap.late", 0, "x".repeat(81));
    expect(page.blocking().some((i) => i.kind === "long")).toBe(true);
    await page.save();
    expect(port.saveUser).not.toHaveBeenCalled();
  });

  it("avatar scale: slider value marks a change, previews, and saves as avatar_scale_pct=80", async () => {
    const { page, previews, stored } = harness({ raw: null });
    await page.refresh();
    page.setScale(80);
    expect(page.getState().draft.avatarScalePct).toBe(80);
    expect(previews.at(-1)).toBe(80);
    await page.save();
    expect(JSON.parse(stored()!).avatar_scale_pct).toBe(80);
    expect(page.changes()).toBe(0);
  });

  it("a paired pat card writes both ids; cancel only touches the draft (reset buttons are gone)", async () => {
    const { page, stored } = harness({ raw: null });
    await page.refresh();
    page.setCardEmotion("pat.default", "happy");
    await page.save();
    const raw = JSON.parse(stored()!);
    expect(raw.reaction_rules["pat.default"]).toEqual({ emotion: { id: "happy" } });
    expect(raw.reaction_rules["action.pat.default"]).toEqual({ emotion: { id: "happy" } });
    // arm cancel: draft reverts to saved without writing
    page.setCardEmotion("pat.default", "angry");
    page.armCancel();
    page.confirmCancel();
    expect(page.getState().draft.cards["pat.default"]!.emotion).toBe("happy");
    expect(page.changes()).toBe(0);
  });

  it("pose rate sliders mark changes, save pose_rate, and keep every other saved field", async () => {
    const raw =
      '{"version":1,"avatar_scale_pct":80,"pose_rate":{"idle":0.8,"sit":1.2},' +
      '"reaction_rules":{"tap.head":{"replica":{"text":"Привет"}}}}';
    const { page, stored } = harness({ raw });
    await page.refresh();
    expect(page.getState().draft.poseRate).toEqual({ idle: 0.8, sit: 1.2 });

    page.setPoseRate("idle", 1.5);
    expect(page.getState().draft.poseRate).toEqual({ idle: 1.5, sit: 1.2 });
    expect(page.changes()).toBe(1);

    await page.save();
    const saved = JSON.parse(stored()!);
    const defaults = defaultUserConfig();
    expect(saved).toEqual({
      version: 1,
      avatar_scale_pct: 80,
      pose_rate: { idle: 1.5, sit: 1.2 },
      reaction_rules: { "tap.head": { replica: { text: "Привет" } } },
      llm_triggers: defaults.llm_triggers,
      neuro_motion: defaults.neuro_motion,
      springbone: defaults.springbone,
    });
    expect(page.changes()).toBe(0);
  });

  it("toggling triggers then saving writes the llm_triggers block (AC-LT-08)", async () => {
    const { page, stored } = harness({ raw: null });
    await page.refresh();
    page.setLlmTrigger("touch_head_pat", true);
    page.setLlmTrigger("window_sit", true);
    expect(page.changes()).toBe(2);
    await page.save();
    const saved = JSON.parse(stored()!);
    expect(Object.keys(saved.llm_triggers)).toHaveLength(19);
    const on = Object.entries(saved.llm_triggers)
      .filter(([, v]) => v === true)
      .map(([k]) => k);
    expect(on).toEqual(["touch_head_pat", "window_sit"]);
    expect(page.changes()).toBe(0);
  });

  it("reset all triggers writes all 19 false (AC-LT-08)", async () => {
    const raw = '{"version":1,"llm_triggers":{"touch_head_pat":true,"window_sit":true}}';
    const { page, stored } = harness({ raw });
    await page.refresh();
    expect(page.getState().draft.llmTriggers.touch_head_pat).toBe(true);
    expect(page.getState().draft.llmTriggers.window_sit).toBe(true);
    expect(page.changes()).toBe(0);
    page.resetLlmTriggers();
    expect(page.changes()).toBe(2);
    await page.save();
    const saved = JSON.parse(stored()!);
    expect(Object.keys(saved.llm_triggers)).toHaveLength(19);
    expect(Object.values(saved.llm_triggers).every((v) => v === false)).toBe(true);
    expect(page.changes()).toBe(0);
  });

  it("save re-reads user.json, so a Motion-panel write since load survives (neuro_motion, springbone)", async () => {
    const { page, stored, setRaw } = harness({ raw: null });
    await page.refresh();
    page.setCardReplica("action.praise", "Спасибо, родной!");
    // The Motion panel switches write user.json directly, without «Сохранить».
    const defaults = defaultUserConfig();
    setRaw(
      serializeUserConfig({
        ...defaults,
        neuro_motion: { ...defaults.neuro_motion, enabled: true },
        springbone: { ...defaults.springbone, use_authored: true },
      }),
    );

    await page.save();
    const saved = JSON.parse(stored()!);
    expect(saved.reaction_rules).toEqual({
      "action.praise": { replica: { text: "Спасибо, родной!" } },
    });
    expect(saved.neuro_motion).toEqual({ ...defaults.neuro_motion, enabled: true });
    expect(saved.springbone).toEqual({ ...defaults.springbone, use_authored: true });
    expect(page.changes()).toBe(0);
  });

  it("an unsupported user.json version blocks saving", async () => {
    const { page, port } = harness({ raw: '{"version":99}', status: "unsupported_version" });
    await page.refresh();
    expect(page.getState().savedStatus).toBe("unsupported_version");
    page.setScale(80);
    await page.save();
    expect(port.saveUser).not.toHaveBeenCalled();
  });
});
