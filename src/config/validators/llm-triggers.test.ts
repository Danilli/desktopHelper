import { describe, expect, it } from "vitest";
import {
  defaultLlmTriggers,
  LLM_TRIGGER_KEYS,
  normalizeLlmTriggers,
} from "./llm-triggers";

describe("llm-triggers: the 19 flat keys", () => {
  it("holds exactly 19 unique keys, all off by default (AC-LT-01)", () => {
    expect(LLM_TRIGGER_KEYS).toHaveLength(19);
    expect(new Set(LLM_TRIGGER_KEYS).size).toBe(19);
    const d = defaultLlmTriggers();
    expect(Object.keys(d)).toEqual([...LLM_TRIGGER_KEYS]);
    expect(Object.values(d).every((v) => v === false)).toBe(true);
  });

  it("normalizes: only a strict true enables a key, everything else is false (AC-LT-07)", () => {
    const n = normalizeLlmTriggers({
      touch_tap_bored: true,
      touch_head_pat: "yes",
      idle_cue: 1,
      enabled: true,
      unknown_future_key: true,
    });
    expect(n.touch_tap_bored).toBe(true);
    expect(n.touch_head_pat).toBe(false);
    expect(n.idle_cue).toBe(false);
    expect(Object.keys(n)).toEqual([...LLM_TRIGGER_KEYS]);
    expect("enabled" in n).toBe(false);
    expect("unknown_future_key" in n).toBe(false);
  });

  it("reads a non-object block (null, array, string) as all off", () => {
    for (const bad of [null, [true], "touch_tap_bored", 1, undefined]) {
      const n = normalizeLlmTriggers(bad);
      expect(Object.values(n).every((v) => v === false)).toBe(true);
      expect(Object.keys(n)).toEqual([...LLM_TRIGGER_KEYS]);
    }
  });
});
