import { describe, expect, it } from "vitest";
import { validateScreen } from "./screen";
import { ConfigError } from "./shared";

const FILE = "screen.json";

const GOOD = {
  prev_dwell_ms: 600000,
  settle_ms: 90000,
  long_session_ms: 2700000,
  capture: { on_unsupported: "omit" as const },
};

const KEYS = ["prev_dwell_ms", "settle_ms", "long_session_ms"] as const;

describe("validateScreen — capture.on_unsupported (GR-P0-5 R2)", () => {
  it("defaults to omit when the block is absent (older screen.json)", () => {
    const { capture: _capture, ...bare } = GOOD;
    expect(validateScreen(FILE, bare)).toEqual({
      prev_dwell_ms: GOOD.prev_dwell_ms,
      settle_ms: GOOD.settle_ms,
      long_session_ms: GOOD.long_session_ms,
      capture: { on_unsupported: "omit" },
    });
  });

  it("accepts legacy_source_line and omit", () => {
    for (const value of ["omit", "legacy_source_line"] as const) {
      expect(validateScreen(FILE, { ...GOOD, capture: { on_unsupported: value } }).capture).toEqual(
        {
          on_unsupported: value,
        },
      );
    }
  });

  it("rejects an unknown value or a non-object block", () => {
    for (const capture of [{ on_unsupported: "keep" }, "omit", 1]) {
      try {
        validateScreen(FILE, { ...GOOD, capture });
        expect.unreachable(`validateScreen should reject capture ${JSON.stringify(capture)}`);
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
        expect((e as ConfigError).issues.some((i) => i.startsWith("capture"))).toBe(true);
      }
    }
  });
});

describe("validateScreen — happy path", () => {
  it("accepts the full threshold bundle", () => {
    expect(validateScreen(FILE, { ...GOOD })).toEqual(GOOD);
  });

  it("accepts a screen section that carries no capture block and applies the default", () => {
    const raw = {
      prev_dwell_ms: 600000,
      settle_ms: 90000,
      long_session_ms: 2700000,
    };
    let out: ReturnType<typeof validateScreen> | undefined;
    try {
      out = validateScreen(FILE, raw);
    } catch {
      expect.unreachable("validateScreen must accept the shipped four-key screen section");
    }
    expect(out).toEqual({ ...raw, capture: { on_unsupported: "omit" } });
  });

  it("drops unknown keys rather than carrying them through", () => {
    expect(validateScreen(FILE, { ...GOOD, cues: { app_switched: { label: "x" } } })).toEqual(GOOD);
  });
});

describe("validateScreen — top-level shape", () => {
  it("rejects non-object raw", () => {
    for (const raw of [[], "x", null]) {
      try {
        validateScreen(FILE, raw);
        expect.unreachable("validateScreen should have thrown");
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
        expect((e as ConfigError).issues).toContain("not an object");
      }
    }
  });
});

describe("validateScreen — thresholds", () => {
  it("rejects a missing threshold", () => {
    for (const key of KEYS) {
      const raw: Record<string, unknown> = { ...GOOD };
      delete raw[key];
      try {
        validateScreen(FILE, raw);
        expect.unreachable(`validateScreen should have thrown for missing ${key}`);
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
        expect((e as ConfigError).file).toBe(FILE);
        expect((e as ConfigError).issues.some((i) => i.startsWith(key))).toBe(true);
      }
    }
  });

  it("rejects a negative or non-finite threshold", () => {
    for (const bad of [-1, Number.NaN, "90000"]) {
      try {
        validateScreen(FILE, { ...GOOD, settle_ms: bad });
        expect.unreachable(`validateScreen should have thrown for ${String(bad)}`);
      } catch (e) {
        expect((e as ConfigError).issues.some((i) => i.startsWith("settle_ms"))).toBe(true);
      }
    }
  });
});
