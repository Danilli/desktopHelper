import { describe, expect, it } from "vitest";
import { validateLen } from "./len";
import { ConfigError } from "./shared";

const FILE = "len.json";

describe("validateLen — configs/len.json (GR-P0-7 R3)", () => {
  it("defaults resume to true when the key or block is absent", () => {
    expect(validateLen(FILE, {})).toEqual({ resume: true });
  });

  it("accepts true and false", () => {
    expect(validateLen(FILE, { resume: false })).toEqual({ resume: false });
    expect(validateLen(FILE, { resume: true })).toEqual({ resume: true });
  });

  it("rejects a non-boolean resume, a non-object block and unknown keys are dropped", () => {
    for (const raw of [{ resume: "yes" }, 1, null]) {
      try {
        validateLen(FILE, raw);
        expect.unreachable(`validateLen should reject ${JSON.stringify(raw)}`);
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
      }
    }
    expect(validateLen(FILE, { resume: true, extra: 1 })).toEqual({ resume: true });
  });
});
