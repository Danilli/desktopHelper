/** OpenANI-1 wiring: status mirror, sample state (reaction/activity) and gesture/speech hooks. */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigStore } from "../../config/store";
import {
  defaultNeuroMotionConfig,
  defaultSpringboneConfig,
  type SpringboneConfig,
} from "../../config/user-config";
import type { OpenaniStatus } from "../../contract/openani";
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

/** Lets pending microtasks run (fake timers do not advance promises). */
async function settle(n = 12): Promise<void> {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
}

function setup(
  opts: {
    ready?: boolean;
    configEnabled?: boolean;
    onRetry?: boolean;
    neuroDebug?: { w: number; reason: string };
    qaDebug?: Record<string, unknown>;
    qaEnabled?: boolean;
    springbone?: Partial<SpringboneConfig>;
    avatarUrl?: string;
    /** Awaited inside `client.start`; lets a test keep a start in flight while a swap arrives. */
    startGate?: () => Promise<void>;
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

  let avatarUrl = opts.avatarUrl ?? "/vrms/kagamine_len.vrm";
  let starts = 0;
  const calls = {
    start: [] as unknown[],
    stop: [] as string[],
    sample: [] as unknown[],
    gesture: [] as unknown[],
    speech: [] as unknown[],
    clear: 0,
    retry: 0,
  };
  const client: OpenaniClient = {
    start: vi.fn(async (p) => {
      calls.start.push(p);
      starts += 1;
      const session_id = `s${starts}`;
      if (opts.startGate) await opts.startGate();
      return { session_id, state: "starting" };
    }),
    retry: vi.fn(async () => {
      calls.retry += 1;
      return { session_id: "s2", state: "starting" };
    }),
    stop: vi.fn(async (id: string) => {
      calls.stop.push(id);
      return { ok: true };
    }),
    status: vi.fn(async () => ({
      state: opts.ready === false ? ("starting" as const) : ("ready" as const),
      session_id: "s1",
      face: true,
      gestures: ["wave", "heart"],
      sample_p50_ms: 0.002,
      sample_p95_ms: 0.004,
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
    qaEnabled: vi.fn(async () => opts.qaEnabled ?? false),
  };

  let hooks: import("../../renderer/types").OpenaniRendererHooks | null = null;
  let tick: ((ctx: TickContext) => void) | null = null;
  let emotion = "happy";
  const renderer = {
    setNeuroReader: vi.fn(),
    setSpringbone: vi.fn(),
    getNeuroDebug: () => opts.neuroDebug ?? { w: 0, reason: "idle" },
    getOpenaniQaDebug: opts.qaDebug ? () => opts.qaDebug : undefined,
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
  const vrmLoadedListeners = new Set<() => void>();
  wireOpenani({
    renderer,
    neuroMotionSettings: neuro,
    springboneSettings: springbone,
    config,
    getAvatarUrl: () => avatarUrl,
    onVrmLoaded: (cb) => {
      vrmLoadedListeners.add(cb);
      return () => vrmLoadedListeners.delete(cb);
    },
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
    /** Simulates a finished VRM load (hotswap): what the stage wires to `onVrmLoaded`. */
    setAvatar: (url: string) => {
      avatarUrl = url;
    },
    vrmLoaded: () => {
      for (const cb of [...vrmLoadedListeners]) cb();
    },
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

  it("logs openani_speech on send, openani_speech_rejected on accepted:false and the skip reasons", async () => {
    // Not ready: the hook must not call the client and must say why it returned.
    const starting = setup({ ready: false });
    await starting.ready();
    starting.hooks().speech?.(new Uint8Array([1, 2, 3]).buffer, 120);
    expect(starting.calls.speech).toHaveLength(0);
    expect(starting.log.info).toHaveBeenLastCalledWith("openani_speech_skipped", {
      reason: "not_ready",
    });
    starting.dispose();

    const t = setup();
    await t.ready();
    // Drive the playback clock so start_ms carries the last TTS elapsed time, as in the send test.
    t.tick(1.5);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    // Empty wav: skipped before encoding.
    t.hooks().speech?.(new ArrayBuffer(0), 120);
    expect(t.log.info).toHaveBeenLastCalledWith("openani_speech_skipped", { reason: "empty_wav" });

    // The speech layer switch is off in the shared store: skipped as fidelity_off.
    t.neuro.setFidelity("speech", false);
    t.hooks().speech?.(new Uint8Array([1, 2, 3]).buffer, 120);
    expect(t.calls.speech).toHaveLength(0);
    expect(t.log.info).toHaveBeenLastCalledWith("openani_speech_skipped", {
      reason: "fidelity_off",
    });
    t.neuro.setFidelity("speech", true);

    // Producer refuses the wav: warn with its byte size.
    vi.mocked(t.client.speech).mockResolvedValueOnce({ accepted: false });
    t.hooks().speech?.(new Uint8Array([1, 2, 3, 4]).buffer, 120.4);
    await Promise.resolve();
    expect(t.log.info).toHaveBeenLastCalledWith("openani_speech", {
      sent: true,
      bytes: 4,
      start_ms: 1500,
      duration_ms: 120,
    });
    expect(t.log.warn).toHaveBeenLastCalledWith("openani_speech_rejected", { bytes: 4 });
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
    // No pose arrived and the fake renderer has no SpringBone dump: both are explicit nulls.
    expect(snapshot.age_ms).toBeNull();
    expect(snapshot.last_pose_age_ms).toBeNull();
    expect(snapshot.pose_time_ms).toBeNull();
    expect(snapshot.springbone).toBeNull();
    t.dispose();
    expect("__yuiOpenaniDebug" in globalThis).toBe(false);
  });

  it("exposes the extended QA snapshot: face weights, bone diff, frame timing and sample latency", async () => {
    const qaDebug = {
      w: 0.75,
      reason: "idle",
      errors: 0,
      face: {
        active: true,
        weights: { blinkLeft: 0.4, aa: 0.1 },
        arkit: { eyeBlinkLeft: 0.4, jawOpen: 0.1 },
      },
      bones: { hips: { before: [0, 0, 0, 1], after: [0, 0, 0, 1], diff_deg: 0 } },
      frame: {
        n: 120,
        avg_ms: 33.3,
        p50_ms: 33.2,
        p95_ms: 45,
        max_ms: 60,
        fps: 30,
        frame_ms: [33, 33],
      },
    };
    const t = setup({ qaDebug });
    await t.ready();
    t.tick(1.5);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    const hook = (
      globalThis as {
        __yuiOpenaniDebug?: () => Record<string, unknown> & {
          face: { weights: Record<string, number> };
          frame: { fps: number };
          sample: { n: number };
          sample_rust: { p50_ms?: number; p95_ms?: number };
          bones: Record<string, { diff_deg: number }>;
        };
      }
    ).__yuiOpenaniDebug!;
    const snap = hook();
    expect(snap.state).toBe("ready");
    expect(snap.w).toBe(0.75);
    expect(snap.face.weights).toEqual({ blinkLeft: 0.4, aa: 0.1 });
    expect(snap.bones.hips!.diff_deg).toBe(0);
    expect(snap.frame.fps).toBe(30);
    expect(snap.sample.n).toBe(1);
    expect(snap.sample_rust).toEqual({ p50_ms: 0.002, p95_ms: 0.004 });
    t.dispose();
  });

  it("writes a periodic openani_qastat warn line only when the YUI_QADEBUG flag is on", async () => {
    const on = setup({ qaEnabled: true });
    await on.ready();
    await vi.advanceTimersByTimeAsync(3000);
    const onCalls = on.log.warn.mock.calls.filter(([event]) => event === "openani_qastat");
    expect(onCalls.length).toBeGreaterThanOrEqual(1);
    expect(onCalls[0]![1]).toMatchObject({ state: "ready", reason: "idle" });
    on.dispose();

    const off = setup({ qaEnabled: false });
    await off.ready();
    await vi.advanceTimersByTimeAsync(9000);
    expect(off.log.warn.mock.calls.filter(([event]) => event === "openani_qastat")).toHaveLength(0);
    off.dispose();
  });

  it("restarts the producer after a VRM hotswap when a 1 s status poll was in flight (BUG-C1)", async () => {
    const t = setup();
    await t.ready();
    expect(t.calls.start).toHaveLength(1);

    // The swap's stop() hangs; a status poll that began before the stop is still unanswered.
    let releaseStop!: () => void;
    vi.mocked(t.client.stop).mockImplementationOnce(
      (id: string) =>
        new Promise((resolve) => {
          t.calls.stop.push(id);
          releaseStop = () => resolve({ ok: true });
        }),
    );
    let resolveStale!: (s: OpenaniStatus) => void;
    const stale = new Promise<OpenaniStatus>((resolve) => {
      resolveStale = resolve;
    });
    vi.mocked(t.client.status).mockImplementationOnce(() => stale);
    await vi.advanceTimersByTimeAsync(1000); // poll fires, reply still in flight

    // hotswap Len → AvatarSample_A
    t.setAvatar("/vrms/AvatarSample_A.vrm");
    t.vrmLoaded();
    await settle();
    expect(t.calls.stop).toEqual(["s1"]);

    // The stale reply carries the old session id with state=ready; it must be dropped.
    resolveStale({ state: "ready", session_id: "s1", face: true });
    await settle();
    releaseStop();
    await settle();

    expect(t.calls.start).toHaveLength(2);
    expect((t.calls.start[1] as { avatarPath: string }).avatarPath).toBe(
      "/vrms/AvatarSample_A.vrm",
    );
    const skipped = t.log.info.mock.calls.filter(([event]) => event === "openani_start_skipped");
    expect(skipped).toHaveLength(0);
    t.dispose();
  });

  it("does not re-adopt the stopped session id from an off status reply during stop (BUG-C1)", async () => {
    const t = setup();
    await t.ready();
    expect(t.calls.start).toHaveLength(1);

    let releaseStop!: () => void;
    vi.mocked(t.client.stop).mockImplementationOnce(
      (id: string) =>
        new Promise((resolve) => {
          t.calls.stop.push(id);
          releaseStop = () => resolve({ ok: true });
        }),
    );
    // Rust already reports off but still carries the old id (the tester's exact snapshot).
    vi.mocked(t.client.status).mockResolvedValueOnce({ state: "off", session_id: "s1" });

    t.setAvatar("/vrms/AvatarSample_A.vrm");
    t.vrmLoaded();
    await settle();
    await vi.advanceTimersByTimeAsync(1000); // poll replies while the stop is still in flight
    await settle();
    releaseStop();
    await settle();

    expect(t.calls.start).toHaveLength(2);
    expect((t.calls.start[1] as { avatarPath: string }).avatarPath).toBe(
      "/vrms/AvatarSample_A.vrm",
    );
    t.dispose();
  });

  it("drops a start that finishes after the VRM was swapped and starts again for the new avatar", async () => {
    let releaseStart!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const t = setup({ startGate: () => gate });
    expect(t.calls.start).toHaveLength(1); // boot start is in flight

    t.setAvatar("/vrms/AvatarSample_A.vrm");
    t.vrmLoaded(); // stopSession bumps the epoch even with no id held; start is skipped (in flight)
    await settle();
    releaseStart();
    await settle();

    expect(t.calls.start).toHaveLength(2);
    expect((t.calls.start[1] as { avatarPath: string }).avatarPath).toBe(
      "/vrms/AvatarSample_A.vrm",
    );
    expect(t.calls.stop).toEqual(["s1"]); // the superseded session was torn down
    t.dispose();
  });

  it("reports pose age, producer time and the SpringBone dump in the QA snapshot and log", async () => {
    const springbone = {
      applied: true,
      reason: null,
      preset: "coat_hair",
      use_authored: false,
      hair_tune: false,
      authored_collider_groups: 10,
      new_collider_groups: [{ name: "openani:hips", radius: 0.1, length_m: 0.085 }],
      cloak: {
        joints: 14,
        cg: { min: 15, max: 15 },
        stiffness: { min: 0.75, max: 0.75 },
        drag: { min: 0.3, max: 0.3 },
        gravity: { min: 0.1, max: 0.1 },
        hit_radius: { min: 0.028, max: 0.028 },
        gravity_dir: [0, -1, 0],
        settings_authored: 0,
        cg_authored: 0,
      },
      hair: {
        joints: 16,
        groups: 16,
        cg: { min: 15, max: 15 },
        stiffness: { min: 0.57, max: 1 },
        drag: { min: 0.4, max: 0.4 },
        gravity: { min: 0, max: 0.28 },
        hit_radius: { min: 0.0034, max: 0.0686 },
        gravity_dir: [0, -1, 0],
        settings_authored: 16,
        cg_authored: 0,
      },
      hair_groups: [
        {
          name: "HairJoint-d63e9ed4-d482-447b-8d55-0eaaab066259",
          joints: 1,
          cg: { min: 15, max: 15 },
          stiffness: { min: 0.897369, max: 0.897369 },
          drag: { min: 0.4, max: 0.4 },
          gravity: { min: 0, max: 0 },
          hit_radius: { min: 0.00389, max: 0.00389 },
          gravity_dir: [0, -1, 0],
          settings_authored: true,
          cg_authored: false,
        },
      ],
    };
    const t = setup({ qaEnabled: true, qaDebug: { w: 1, reason: "idle", springbone } });
    await t.ready();
    vi.mocked(t.client.sample).mockResolvedValue({
      pose: {
        time_ms: 1467,
        rotations: {},
        face: {},
        support: 1,
        hem_contact: false,
        received_at_ms: 0,
      },
      age_ms: 3,
    });
    t.tick(1.5);
    await settle();
    t.advanceNow(120); // 120 ms since the sample reply arrived

    const hook = (
      globalThis as {
        __yuiOpenaniDebug?: () => Record<string, unknown>;
      }
    ).__yuiOpenaniDebug!;
    const snap = hook();
    expect(snap.age_ms).toBe(120);
    expect(snap.last_pose_age_ms).toBe(120);
    expect(snap.pose_time_ms).toBe(1467);
    expect(snap.springbone).toEqual(springbone);

    await vi.advanceTimersByTimeAsync(3000);
    const qastat = t.log.warn.mock.calls.find(([event]) => event === "openani_qastat")!;
    const payload = qastat[1] as Record<string, unknown>;
    expect(payload.age_ms).toBe(120);
    expect(payload.last_pose_age_ms).toBe(120);
    expect(payload.pose_time_ms).toBe(1467);
    expect(payload.springbone).toMatchObject({
      applied: true,
      preset: "coat_hair",
      use_authored: false,
      hair_tune: false,
      hair: { joints: 16, groups: 16, settings_authored: 16 },
    });
    // The per-chain list is moved to its own line, not repeated inside openani_qastat.
    expect((payload.springbone as Record<string, unknown>).hair_groups).toBeUndefined();

    const sbLine = t.log.warn.mock.calls.find(([event]) => event === "springbone_qastat")!;
    expect(sbLine[1]).toMatchObject({ ...springbone, t_ms: expect.any(Number) });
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
