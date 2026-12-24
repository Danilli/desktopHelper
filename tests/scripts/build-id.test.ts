import { describe, expect, it } from "vitest";
import { resolveBuildId } from "../../scripts/build-id.mjs";

describe("resolveBuildId", () => {
  it("prefers a non-empty YUI_BUILD_ID override over git and the clock", () => {
    const gitSha = () => {
      throw new Error("must not be called");
    };
    expect(resolveBuildId({ env: { YUI_BUILD_ID: " rc-7 " }, gitSha })).toBe("rc-7");
  });

  it("falls back to <short sha>-<UTC date>", () => {
    const id = resolveBuildId({
      env: {},
      gitSha: () => "abc1234",
      now: () => new Date("2026-12-24T23:30:00Z"),
    });
    expect(id).toBe("abc1234-2026-12-24");
  });

  it("returns unknown when git is unavailable", () => {
    const gitSha = () => {
      throw new Error("not a git repository");
    };
    expect(resolveBuildId({ env: {}, gitSha })).toBe("unknown");
  });
});
