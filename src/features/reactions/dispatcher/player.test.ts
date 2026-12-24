import { describe, expect, it, vi } from "vitest";
import { createReactionPlayer } from "./player";

describe("reaction player — the motion signal carries the reaction trigger (T4-02)", () => {
  it("passes the trigger with the motion so the neuro layer logs a tap", () => {
    const playMotion = vi.fn();
    const player = createReactionPlayer({
      renderer: {
        showFace: () => ({ release: () => {}, releaseAfterHold: () => {} }),
        playMotion,
        getCurrentMotion: () => null,
      },
      say: vi.fn(),
      isPanic: () => false,
    });
    player.play({
      rule_id: "tap.head",
      trigger: "tap",
      motion: "laugh",
      hold_ms: 1000,
      force: false,
      fallback: false,
    });
    expect(playMotion).toHaveBeenCalledTimes(1);
    expect(playMotion).toHaveBeenCalledWith({ id: "laugh", trigger: "tap" });
  });
});
