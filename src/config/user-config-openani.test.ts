import { describe, expect, it } from "vitest";
import {
  defaultNeuroMotionConfig,
  defaultSpringboneConfig,
  defaultUserConfig,
  parseUserConfig,
  parseUserConfigText,
  serializeUserConfig,
} from "./user-config";

describe("user-config: neuro_motion and springbone (spec §3.5)", () => {
  it("fills the spec defaults when the fields are absent", () => {
    const r = parseUserConfig({ version: 1 });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.config.neuro_motion).toEqual(defaultNeuroMotionConfig());
    expect(r.config.springbone).toEqual(defaultSpringboneConfig());
    expect(r.config.neuro_motion.enabled).toBe(false);
    expect(r.config.neuro_motion.motion_preset).toBe("calm");
    expect(r.config.neuro_motion.timing).toEqual({
      startup_timeout_ms: 60000,
      sample_timeout_ms: 2000,
      stale_hold_ms: 500,
      stale_fallback_ms: 1500,
    });
    expect(r.config.springbone).toEqual({
      preset: "coat_hair",
      use_authored: false,
      hair_tune: false,
    });
  });

  it("parses valid fields and falls back field-by-field on bad ones", () => {
    const r = parseUserConfig({
      version: 1,
      neuro_motion: {
        enabled: true,
        program: "python.exe",
        args: ["producer.py", "--avatar", "{avatar}"],
        style: 12,
        motion_preset: "lively",
        idle: { torso_gain: 0.3, arm_gain: 0.2, hand_gain: 0.1, smoothing: 0.4 },
        fidelity: { face: false, gestures: true, speech: false },
        timing: {
          startup_timeout_ms: 30000,
          sample_timeout_ms: 1500,
          stale_hold_ms: 400,
          stale_fallback_ms: 1200,
        },
      },
      springbone: { preset: "weird", use_authored: true, hair_tune: true },
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.config.neuro_motion.enabled).toBe(true);
    expect(r.config.neuro_motion.program).toBe("python.exe");
    expect(r.config.neuro_motion.args).toEqual(["producer.py", "--avatar", "{avatar}"]);
    expect(r.config.neuro_motion.style).toBe(12);
    expect(r.config.neuro_motion.motion_preset).toBe("lively");
    expect(r.config.neuro_motion.fidelity).toEqual({ face: false, gestures: true, speech: false });
    expect(r.config.neuro_motion.timing.startup_timeout_ms).toBe(30000);
    expect(r.config.springbone).toEqual({
      preset: "coat_hair",
      use_authored: true,
      hair_tune: true,
    });

    const bad = parseUserConfig({
      version: 1,
      neuro_motion: {
        motion_preset: "warp",
        style: 999,
        idle: { torso_gain: 5 },
        timing: { sample_timeout_ms: -1 },
      },
      springbone: "nope",
    });
    expect(bad.kind).toBe("ok");
    if (bad.kind !== "ok") return;
    expect(bad.config.neuro_motion.motion_preset).toBe("calm");
    expect(bad.config.neuro_motion.style).toBeNull();
    expect(bad.config.neuro_motion.idle.torso_gain).toBe(1);
    expect(bad.config.neuro_motion.timing.sample_timeout_ms).toBe(2000);
    expect(bad.config.springbone).toEqual(defaultSpringboneConfig());
  });

  it("round-trips through serializeUserConfig and accepts the new root keys", () => {
    const cfg = defaultUserConfig();
    cfg.neuro_motion = { ...cfg.neuro_motion, enabled: true, motion_preset: "weight-shift" };
    cfg.springbone = { preset: "coat_hair", use_authored: true, hair_tune: false };
    const parsed = parseUserConfigText(serializeUserConfig(cfg));
    expect(parsed.kind).toBe("ok");
    if (parsed.kind !== "ok") return;
    expect(parsed.config.neuro_motion).toEqual(cfg.neuro_motion);
    expect(parsed.config.springbone).toEqual(cfg.springbone);
  });
});
