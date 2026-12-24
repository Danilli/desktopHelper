/** OpenANI-1 wiring: status mirror, sample state (reaction/activity) and gesture/speech hooks. */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigStore } from "../../config/store";
import {
  defaultNeuroMotionConfig,
  defaultSpringboneConfig,
  type SpringboneConfig,
} from "../../config/user-config";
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

function setup(
  opts: {
    ready?: boolean;
    configEnabled?: boolean;
    onRetry?: boolean;
    neuroDebug?: { w: number; reason: string };
    springbone?: Partial<SpringboneConfig>;
  } = {},
) {
  vi.useFakeTimers();
  let perfNow = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => perfNow);
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const status = createOpenaniStatusStore();
  const neuro = createNeuroMotionSettings();
  // Stale localStorage value: user.json is the source of truth and is adopted at boot.
  neuro.setEnabled(true);
  const springbone = createSpringboneSettings();
  // Stale localStorage value too: user.json `springbone` must win at boot.
  springbone.setUseAuthored(true);
  const cfg = { ...defaultNeuroMotionConfig(), enabled: opts.configEnabled ?? true };
  const springboneCfg: SpringboneConfig = {
    ...defaultSpringboneConfig(),
    ...(opts.springbone ?? {}),
  };
  const config = {
    getUserConfig: () => ({ neuro_motion: cfg, springbone: springboneCfg }),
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
    getNeuroDebug: () => opts.neuroDebug ?? { w: 0, reason: "idle" },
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
  let triggerRetry: (() => void) | null = null;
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
    onRetry: opts.onRetry
      ? (cb) => {
          triggerRetry = cb;
          return () => {};
        }
      : undefined,
  });

  async function ready(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  }

  return {
    status,
    neuro,
    springbone,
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
    retry: () => triggerRetry?.(),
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

  it("adopts springbone from user.json at boot and applies live store toggles to the renderer", () => {
    const t = setup({ springbone: { use_authored: true, hair_tune: true } });
    // user.json wins over the stale store value (true → true here; hair_tune comes from the file).
    expect(t.springbone.get()).toEqual({ use_authored: true, hair_tune: true });
    expect(t.renderer.setSpringbone).toHaveBeenCalledWith({
      preset: "coat_hair",
      use_authored: true,
      hair_tune: true,
    });

    // A toggle from the settings window arrives over the store broadcast and reaches the renderer.
    t.springbone.setUseAuthored(false);
    expect(t.renderer.setSpringbone).toHaveBeenLastCalledWith({
      preset: "coat_hair",
      use_authored: false,
      hair_tune: true,
    });
    t.dispose();
  });

  it("resets a stale springbone store to user.json false at boot", () => {
    const t = setup({ springbone: { use_authored: false, hair_tune: false } });
    expect(t.springbone.get()).toEqual({ use_authored: false, hair_tune: false });
    expect(t.renderer.setSpringbone).toHaveBeenLastCalledWith({
      preset: "coat_hair",
      use_authored: false,
      hair_tune: false,
    });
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

  it("does not start the producer on Retry while the neuro toggle is off (N-02)", async () => {
    const t = setup({ configEnabled: false, onRetry: true });
    await t.ready();
    expect(t.calls.start).toHaveLength(0);
    t.retry();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(t.calls.retry).toBe(0);
    expect(t.calls.start).toHaveLength(0);
    t.dispose();
  });

  it("retries the stored session on Retry while the toggle is on", async () => {
    const t = setup({ onRetry: true });
    await t.ready();
    expect(t.calls.start).toHaveLength(1);
    t.retry();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(t.calls.retry).toBe(1);
    t.dispose();
  });

  it("exposes the QA debug hook with state, weight and reason, and removes it on dispose", async () => {
    const t = setup({ neuroDebug: { w: 0.42, reason: "tap" } });
    await t.ready();
    const hook = (globalThis as { __yuiOpenaniDebug?: () => Record<string, unknown> })
      .__yuiOpenaniDebug;
    expect(typeof hook).toBe("function");
    const snapshot = hook!();
    expect(snapshot.state).toBe("ready");
    expect(snapshot.w).toBe(0.42);
    expect(snapshot.reason).toBe("tap");
    expect(typeof snapshot.t_ms).toBe("number");
    t.dispose();
    expect("__yuiOpenaniDebug" in globalThis).toBe(false);
  });

  it("maps YUI emotions to the producer reaction vocabulary", () => {
    expect(producerReaction("happy")).toBe("Happy");
    expect(producerReaction("angry")).toBe("Irritated");
    expect(producerReaction("surprised")).toBe("Puzzled");
    expect(producerReaction("neutral")).toBe("Neutral");
    expect(producerReaction(undefined)).toBe("Neutral");
  });
});
