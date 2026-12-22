import { describe, expect, it } from "vitest";
import type { DanceEntry } from "../dispatcher/dance-store";
import { withAudioDurations } from "./audio-duration";

const base: DanceEntry = {
  id: "user:Song",
  source: "user",
  stem: "Song",
  name: "Song",
  vrmaPath: "/d/Song.vrma",
  audioPath: "/d/Song.mp3",
  clipDurationS: 15,
  durationS: null,
};

describe("withAudioDurations (AC-61)", () => {
  it("prefers the preloaded song duration over the clip duration", async () => {
    const out = await withAudioDurations([base], async () => 30);
    expect(out[0]!.durationS).toBe(30);
  });

  it("ignores NaN/Infinity/failed metadata and keeps the clip duration", async () => {
    const out = await withAudioDurations(
      [base, { ...base, id: "b", audioPath: null }],
      async () => Number.POSITIVE_INFINITY,
    );
    expect(out[0]!.durationS).toBeNull();
    expect(out[1]!.audioPath).toBeNull();
  });

  it("survives a rejected loader", async () => {
    const out = await withAudioDurations([base], async () => {
      throw new Error("boom");
    });
    expect(out[0]!.durationS).toBeNull();
  });
});
