/** OpenANI-1 wiring: status mirror, sample state (reaction/activity) and gesture/speech hooks. */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigStore } from "../../config/store";
import { defaultNeuroMotionConfig } from "../../config/user-config";
import type { OpenaniClient } from "../../io/openani/openani-client";
import type { Renderer, TickContext } from "../../renderer";
import { createNeuroMotionSettings } from "../../settings/avatar/neuro-motion-settings";
import { createOpenaniStatusStore } from "../../settings/avatar/openani-status-store";
import { createSpringboneSettings } from "../../settings/avatar/springbone-settings";
import { producerReaction, wireOpenani } from "./wire-openani";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(opts: { ready?: boolean; configEnabled?: boolean } = {}) {
  vi.useFakeTimers();
  let perfNow = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => perfNow);
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const status = createOpenaniStatusStore();
  const neuro = createNeuroMotionSettings();
  // Stale localStorage value: user.json is the source of truth and is adopted at boot.
  neuro.setEnabled(true);
  const springbone = createSpringboneSettings();
  const cfg = { ...defaultNeuroMotionConfig(), enabled: opts.configEnabled ?? true };
  const config = {
    getUserConfig: () => ({ neuro_motion: cfg, springbone: { preset: "coat_hair" } }),
    subscribeUser: () => () => {},
  } as unknown as ConfigStore;

  const calls = {
    start: [] as unknown[],
    sample: [] as unknown[],
    gesture: [] as unknown[],
    speech: [] as unknown[],
    clear: 0,
    retry: 0,
  };
  const client: OpenaniClient = {
    start: vi.fn(async (p) => {
      calls.start.push(p);
      return { session_id: "s1", state: "starting" };
    }),
    retry: vi.fn(async () => {
      calls.retry += 1;
      return { session_id: "s2", state: "starting" };
    }),
    stop: vi.fn(async () => ({ ok: true })),
    status: vi.fn(async () => ({
      state: opts.ready === false ? ("starting" as const) : ("ready" as const),
      session_id: "s1",
      face: true,
      gestures: ["wave", "heart"],
    })),
    sample: vi.fn(async (timeMs, state) => {
      calls.sample.push({ timeMs, state });
      return { pose: null, age_ms: 0 };
    }),
    gesture: vi.fn(async (...args) => {
      calls.gesture.push(args);
      return { accepted: true };
    }),
    speech: vi.fn(async (...args) => {
      calls.speech.push(args);
      return { accepted: true };
    }),
    clearSpeech: vi.fn(async () => {
      calls.clear += 1;
      return { accepted: true };
    }),
  };

  let hooks: import("../../renderer/types").OpenaniRendererHooks | null = null;
  let tick: ((ctx: TickContext) => void) | null = null;
  let emotion = "happy";
  const renderer = {
    setNeuroReader: vi.fn(),
    setSpringbone: vi.fn(),
    setOpenaniHooks: vi.fn((h) => {
      hooks = h;
    }),
    getAvatarMetaVersion: () => "0",
    getCurrentEmotion: () => emotion,
    onTick: (fn: (ctx: TickContext) => void) => {
      tick = fn;
      return () => {};
    },
  } as unknown as Renderer;

  const disposers: Array<() => void> = [];
  wireOpenani({
    renderer,
    neuroMotionSettings: neuro,
    springboneSettings: springbone,
    config,
    getAvatarUrl: () => "/vrms/kagamine_len.vrm",
    status,
    log,
    register: (d) => disposers.push(d),
    client,
  });

  async function ready(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  }

  return {
    status,
    neuro,
    client,
    calls,
    renderer,
    log,
    hooks: () => hooks!,
    tick: (elapsed = 2.5) => tick?.({ elapsed, dt: 1 / 30, vrm: {} } as unknown as TickContext),
    setEmotion: (id: string) => {
      emotion = id;
    },
    advanceNow: (ms: number) => {
      perfNow += ms;
    },
    ready,
    dispose: () => {
      for (const d of disposers) d();
    },
  };
}

describe("wireOpenani", () => {
  it("starts with VRM 0.x thumb names, mirrors status and updates the UI store", async () => {
    const t = setup();
    await t.ready();
    expect(t.calls.start).toHaveLength(1);
    expect((t.calls.start[0] as { bones: string[] }).bones).toContain("leftThumbIntermediate");
    expect(t.status.get().state).toBe("ready");
    expect(t.status.get().gestures).toEqual(["wave", "heart"]);
    t.dispose();
  });

  it("takes enabled, preset and fidelity from user.json at boot over a stale localStorage store", () => {
    const t = setup({ configEnabled: false });
    expect(t.neuro.get().enabled).toBe(false);
    expect(t.calls.start).toHaveLength(0);
    t.dispose();
  });

  it("sends sample reaction/activity from the current emotion and speech playback", async () => {
    const t = setup();
    await t.ready();
    t.setEmotion("happy");
    t.tick(1.5);
    // First tick pulls a sample (30 fps throttle allows it).
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    const state = (t.calls.sample[0] as { state: { reaction: string; activity: string } }).state;
    expect(state.reaction).toBe("Happy");
    expect(state.activity).toBe("Idle");

    t.hooks().speech?.(new Uint8Array([1, 2, 3]).buffer, 120);
    await Promise.resolve();
    expect(t.calls.speech).toHaveLength(1);
    const [sessionId, wavPath, startMs, b64] = t.calls.speech[0] as [
      string,
      string,
      number,
      string,
    ];
    expect(sessionId).toBe("s1");
    expect(wavPath).toBe("");
    expect(startMs).toBe(1500);
    expect(b64).toBe("AQID");

    // While speaking, the next sample declares activity Speaking.
    t.advanceNow(50);
    t.tick(1.8);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    const speakingState = (t.calls.sample[1] as { state: { activity: string } }).state;
    expect(speakingState.activity).toBe("Speaking");

    t.hooks().clearSpeech?.();
    await Promise.resolve();
    expect(t.calls.clear).toBe(1);
    t.dispose();
  });

  it("forwards mapped gestures only when ready and cooldown elapsed", async () => {
    const t = setup();
    await t.ready();
    t.hooks().gesture?.("wave");
    await Promise.resolve();
    expect(t.calls.gesture).toHaveLength(1);
    expect((t.calls.gesture[0] as unknown[]).slice(0, 2)).toEqual(["s1", "wave"]);
    // Immediately repeated gesture is rate-limited.
    t.hooks().gesture?.("heart");
    await Promise.resolve();
    expect(t.calls.gesture).toHaveLength(1);
    // Unknown gesture is skipped even after cooldown.
    vi.advanceTimersByTime(2000);
    t.hooks().gesture?.("nope");
    await Promise.resolve();
    expect(t.calls.gesture).toHaveLength(1);
    t.dispose();
  });

  it("logs one openani_error per distinct failure reason, not once per poll", async () => {
    const t = setup();
    const statusMock = vi.mocked(t.client.status);
    statusMock.mockResolvedValue({
      state: "error",
      session_id: "s1",
      reason: "exit code 1",
    });
    const errors = () =>
      t.log.warn.mock.calls.filter(([event]) => event === "openani_error").length;

    await t.ready();
    await t.ready();
    expect(errors()).toBe(1);

    statusMock.mockResolvedValue({
      state: "error",
      session_id: "s1",
      reason: "invalid frames: time_ms mismatch",
    });
    await t.ready();
    expect(errors()).toBe(2);
    expect(t.log.warn).toHaveBeenLastCalledWith("openani_error", {
      reason: "invalid frames: time_ms mismatch",
    });
    t.dispose();
  });

  it("maps YUI emotions to the producer reaction vocabulary", () => {
    expect(producerReaction("happy")).toBe("Happy");
    expect(producerReaction("angry")).toBe("Irritated");
    expect(producerReaction("surprised")).toBe("Puzzled");
    expect(producerReaction("neutral")).toBe("Neutral");
    expect(producerReaction(undefined)).toBe("Neutral");
  });
});
