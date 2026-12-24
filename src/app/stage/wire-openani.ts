/** Wires OpenANI-1 producer start/stop/status/sample, event hooks and SpringBone into the renderer. */

import type { ConfigStore } from "../../config/store";
import type { NeuroMotionConfig, SpringboneConfig } from "../../config/user-config";
import type { NeuroPoseRead, PoseFrame, SampleState } from "../../contract/openani";
import {
  createOpenaniClient,
  type OpenaniClient,
  openaniBonesFor,
} from "../../io/openani/openani-client";
import type { Logger } from "../../logger";
import type { Renderer } from "../../renderer";
import type { NeuroPoseReader } from "../../renderer/motion/neuro/neuro-motion";
import { createTimingRing } from "../../renderer/qa-stats";
import type { NeuroMotionSettingsStore } from "../../settings/avatar/neuro-motion-settings";
import { neuroStoreFieldsFromConfig } from "../../settings/avatar/neuro-motion-user-sync";
import {
  type OpenaniStatusStore,
  toOpenaniUiStatus,
} from "../../settings/avatar/openani-status-store";
import type { SpringboneSettingsStore } from "../../settings/avatar/springbone-settings";
import { springboneStoreFieldsFromConfig } from "../../settings/avatar/springbone-user-sync";

export interface OpenaniWiringDeps {
  renderer: Renderer;
  neuroMotionSettings: NeuroMotionSettingsStore;
  springboneSettings: SpringboneSettingsStore;
  config: ConfigStore;
  /** Logical active VRM url (`/vrms/...`), resolved by Rust. */
  getAvatarUrl: () => string;
  /** Subscribes to a finished VRM load so a hotswap restarts the producer with the new avatar. */
  onVrmLoaded?: (cb: () => void) => () => void;
  /** Live status for the settings window (mirrored over the cross-window bridge). */
  status?: OpenaniStatusStore;
  /** Retry presses from the settings window; the pet window owns the producer session. */
  onRetry?: (cb: () => void) => () => void;
  log: Logger;
  register: (dispose: () => void) => void;
  client?: OpenaniClient;
}

/** YUI EmotionId → producer `state.reaction` (the producer scales gesture intensity by it). */
export const OPENANI_REACTION_BY_EMOTION: Readonly<Record<string, string>> = {
  happy: "Happy",
  embarrassed: "Embarrassed",
  sad: "Frustrated",
  angry: "Irritated",
  surprised: "Puzzled",
  curious: "Puzzled",
  thinking: "Puzzled",
  neutral: "Neutral",
  relaxed: "Neutral",
  sleepy: "Neutral",
};

export function producerReaction(emotionId: string | null | undefined): string {
  return OPENANI_REACTION_BY_EMOTION[emotionId ?? ""] ?? "Neutral";
}

/** YUI gesture names come from `ready.gestures`; the producer rejects unknown names. */
const GESTURE_DURATION_SEC = 3;
const GESTURE_COOLDOWN_MS = 1200;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function wireOpenani(deps: OpenaniWiringDeps): void {
  const { renderer, neuroMotionSettings, springboneSettings, config, log, register } = deps;
  const client = deps.client ?? createOpenaniClient();

  // ── SpringBone override ────────────────────────────────────────────────
  // user.json `springbone` is the source of truth (same contract as neuro_motion): adopt it into
  // the store at boot, the store mirrors it across windows and carries the live toggle from the
  // settings window over the settings broadcast.
  springboneSettings.apply(springboneStoreFieldsFromConfig(config.getUserConfig().springbone));
  const applySpringbone = (): void => {
    const cfg: SpringboneConfig = config.getUserConfig().springbone;
    const st = springboneSettings.get();
    renderer.setSpringbone?.({
      preset: cfg.preset,
      use_authored: st.use_authored,
      hair_tune: st.hair_tune,
    });
  };
  applySpringbone();
  const unsubSpring = springboneSettings.subscribe(applySpringbone);
  const unsubSpringConfig = config.subscribeUser(applySpringbone);
  register(() => {
    unsubSpring();
    unsubSpringConfig();
  });

  // ── Neuro motion producer ──────────────────────────────────────────────
  let sessionId: string | null = null;
  let sessionStarting = false;
  // Session generation: bumped on every stop. A status poll or a `start` reply issued before the
  // bump describes the previous avatar/session and must not be adopted (BUG-C1: after a VRM
  // hotswap an in-flight 1 s status poll put the old id back, so startSession() returned early
  // and the producer stayed off without any log line).
  let sessionEpoch = 0;
  // Last session id we asked Rust to stop: never re-adopt it from a poll (a reply issued while
  // `stop` was in flight can still carry it with state=ready).
  let stoppedId: string | null = null;
  let latestPose: PoseFrame | null = null;
  let latestReceivedAt = 0;
  let latestAgeMs = 0;
  let ready = false;
  let faceReady = false;
  let readyGestures: string[] = [];
  let speaking = false;
  let lastElapsedMs = 0;
  let lastGestureAt = Number.NEGATIVE_INFINITY;
  let disposed = false;

  const reader: NeuroPoseReader = {
    read(): NeuroPoseRead {
      const cfg = effectiveConfig();
      const age = latestPose
        ? Math.max(latestAgeMs, performance.now() - latestReceivedAt)
        : Number.POSITIVE_INFINITY;
      return {
        pose: latestPose,
        age_ms: age,
        ready,
        face_ready: faceReady,
        face_enabled: cfg.fidelity.face && neuroMotionSettings.get().face,
      };
    },
  };
  renderer.setNeuroReader?.(reader);

  function effectiveConfig(): NeuroMotionConfig {
    return config.getUserConfig().neuro_motion;
  }

  function sampleState(cfg: NeuroMotionConfig): SampleState {
    const st = neuroMotionSettings.get();
    return {
      pose: "Front",
      activity: speaking ? "Speaking" : "Idle",
      reaction: producerReaction(renderer.getCurrentEmotion?.() ?? "neutral"),
      contact: null,
      motion_preset: st.motion_preset ?? cfg.motion_preset,
      idle: cfg.idle,
    };
  }

  function syncStatus(): void {
    if (!deps.status || !client.status) return;
    void client
      .status()
      .then((status) => {
        deps.status?.set(status);
      })
      .catch(() => {});
  }

  async function stopSession(): Promise<void> {
    speaking = false;
    readyGestures = [];
    // Bump even when no id is held: a `start` still in flight belongs to the avatar we are leaving.
    sessionEpoch += 1;
    if (!sessionId) return;
    const id = sessionId;
    sessionId = null;
    stoppedId = id;
    ready = false;
    faceReady = false;
    latestPose = null;
    try {
      await client.stop(id);
    } catch (err) {
      log.warn("openani_stop_failed", { error: String(err) });
    } finally {
      syncStatus();
    }
  }

  async function startSession(): Promise<void> {
    if (sessionStarting || sessionId) {
      // Visible in the log so a producer left off by a race is not silent.
      log.info("openani_start_skipped", {
        reason: sessionStarting ? "starting" : "session_id",
        session_id: sessionId,
      });
      return;
    }
    const cfg = effectiveConfig();
    if (!cfg.program.trim() || !cfg.args.length) {
      log.warn("openani_start_skipped", { reason: "program or args missing" });
      return;
    }
    sessionStarting = true;
    const epoch = sessionEpoch;
    const avatarPath = deps.getAvatarUrl();
    try {
      const started = await client.start({
        avatarPath,
        // VRM 0.x files name the thumb joints Proximal/Intermediate/Distal; the producer filters
        // its joints by exact raw humanoid names, so pass the matching spelling.
        bones: openaniBonesFor(renderer.getAvatarMetaVersion?.() ?? null),
        program: cfg.program,
        args: cfg.args,
      });
      if (disposed) {
        await client.stop(started.session_id).catch(() => {});
        return;
      }
      if (epoch !== sessionEpoch || deps.getAvatarUrl() !== avatarPath) {
        // The VRM was swapped while the producer was starting: this session carries the old
        // avatar. Drop it and start again for the model that is loaded now.
        log.info("openani_start_superseded", {
          session_id: started.session_id,
          avatar: avatarPath,
        });
        await client.stop(started.session_id).catch(() => {});
        sessionStarting = false;
        if (!disposed && isEnabled()) await startSession();
        return;
      }
      sessionId = started.session_id;
      syncStatus();
    } catch (err) {
      log.warn("openani_start_failed", { error: String(err) });
      syncStatus();
    } finally {
      sessionStarting = false;
    }
  }

  /** Replays the last start from Rust (same program/args/avatar); used by the Retry button. */
  async function retrySession(): Promise<void> {
    if (sessionStarting) return;
    // N-02: a Retry press must never start a producer while the toggle is off (the button is
    // disabled, but the window bridge event can still arrive from a stale settings window).
    if (!isEnabled()) {
      log.info("openani_retry_skipped", { reason: "disabled" });
      syncStatus();
      return;
    }
    sessionStarting = true;
    try {
      const started = await client.retry();
      sessionId = started.session_id;
      ready = false;
      faceReady = false;
      readyGestures = [];
      latestPose = null;
      speaking = false;
      log.info("openani_retry", { session_id: started.session_id });
      syncStatus();
    } catch (err) {
      // No stored start yet (e.g. program path was empty): fall back to a fresh start.
      log.warn("openani_retry_failed", { error: String(err) });
      // The old session is dead here; startSession() only starts when no session id is held.
      sessionId = null;
      sessionStarting = false;
      await startSession();
      return;
    } finally {
      sessionStarting = false;
    }
  }

  function isEnabled(): boolean {
    return neuroMotionSettings.get().enabled || effectiveConfig().enabled;
  }

  // user.json `neuro_motion` owns the switch: adopt enabled/preset/fidelity at boot, so the shared
  // store (and the settings toggle reading it) shows what the host actually runs.
  neuroMotionSettings.apply(neuroStoreFieldsFromConfig(effectiveConfig()));

  function syncEnabled(): void {
    if (isEnabled()) {
      void startSession();
    } else {
      void stopSession();
    }
  }
  syncEnabled();
  register(neuroMotionSettings.subscribe(syncEnabled));
  register(config.subscribeUser(syncEnabled));

  if (deps.onRetry) {
    const unsubRetry = deps.onRetry(() => {
      void retrySession();
    });
    register(unsubRetry);
  }

  // ── Event hooks: gestures (tap/emotion) and TTS speech wav ──────────────
  renderer.setOpenaniHooks?.({
    gesture(name) {
      const cfg = effectiveConfig();
      if (!sessionId || !ready || !isEnabled()) return;
      if (!cfg.fidelity.gestures || !neuroMotionSettings.get().gestures) return;
      if (readyGestures.length > 0 && !readyGestures.includes(name)) return;
      const now = performance.now();
      if (now - lastGestureAt < GESTURE_COOLDOWN_MS) return;
      lastGestureAt = now;
      void client
        .gesture(sessionId, name, Math.max(0, Math.round(lastElapsedMs)), GESTURE_DURATION_SEC)
        .then((res) => {
          if (res.accepted) log.info("openani_gesture", { name });
        })
        .catch((err) => log.warn("openani_gesture_failed", { name, error: String(err) }));
    },
    speech(wav, durationMs) {
      const cfg = effectiveConfig();
      // QA: every early return logs its reason, so a stand log shows whether the TTS hook
      // was never called or called and stopped at a specific guard.
      if (!sessionId) {
        log.info("openani_speech_skipped", { reason: "no_session" });
        return;
      }
      if (!ready) {
        log.info("openani_speech_skipped", { reason: "not_ready" });
        return;
      }
      if (!isEnabled()) {
        log.info("openani_speech_skipped", { reason: "disabled" });
        return;
      }
      if (!cfg.fidelity.speech || !neuroMotionSettings.get().speech) {
        log.info("openani_speech_skipped", { reason: "fidelity_off" });
        return;
      }
      const bytes = wav.byteLength;
      if (bytes === 0) {
        log.info("openani_speech_skipped", { reason: "empty_wav" });
        return;
      }
      let encoded: string;
      try {
        encoded = arrayBufferToBase64(wav);
      } catch (err) {
        log.warn("openani_speech_encode_failed", { error: String(err) });
        return;
      }
      speaking = true;
      const id = sessionId;
      const startMs = Math.max(0, Math.round(lastElapsedMs));
      const durationMsRounded = Math.max(0, Math.round(durationMs));
      void client
        .speech(id, "", startMs, encoded)
        .then((res) => {
          if (!res.accepted) {
            speaking = false;
            log.warn("openani_speech_rejected", { bytes });
          }
        })
        .catch((err) => {
          speaking = false;
          log.warn("openani_speech_failed", { error: String(err) });
        });
      log.info("openani_speech", {
        sent: true,
        bytes,
        start_ms: startMs,
        duration_ms: durationMsRounded,
      });
    },
    clearSpeech() {
      speaking = false;
      if (!sessionId || !ready) return;
      const id = sessionId;
      void client.clearSpeech(id).catch((err) => {
        log.warn("openani_clear_speech_failed", { error: String(err) });
      });
    },
  });

  // QA debug hook (AC-N2/N3/N4 and RDP-11/PERF): `window.__yuiOpenaniDebug()` reads the live
  // producer state, the neuro layer weight/reason, face weights, protected-bone diff, frame
  // times and `openani_sample` latency from the WebView without needing renderer devtools. A
  // plain function is written in release builds too; with `YUI_QADEBUG=1` the same snapshot is
  // also written to the YUI log as a WARN line every 3 s (the RDP stand has no WebView CDP).
  const sampleTimes = createTimingRing(120);
  const sampleSummary = () => sampleTimes.summary();
  // Rust-side `openani_sample` p50/p95 from the last `openani_status` poll (AC-P8 metric).
  let rustSampleLatency: { p50_ms?: number; p95_ms?: number } = {};
  const debugSnapshot = (): Record<string, unknown> => {
    const status = deps.status?.get();
    const qa = renderer.getOpenaniQaDebug?.();
    const neuroDebug = renderer.getNeuroDebug?.() ?? { w: 0, reason: "idle" };
    const w = qa?.w ?? neuroDebug.w;
    // AC-C4: age of the pose the neuro layer holds (same formula as `reader.read()`); null when
    // no pose arrived yet. While the window is hidden `t_ms` advances but this age keeps growing,
    // so a log reader sees that no new pose is being produced; `pose_time_ms` is the producer clock.
    const poseAge = latestPose ? Math.max(latestAgeMs, performance.now() - latestReceivedAt) : null;
    const poseAgeMs = poseAge === null ? null : Math.round(poseAge);
    return {
      state: status?.state ?? "off",
      w: Number(w.toFixed(2)),
      reason: qa?.reason ?? neuroDebug.reason,
      t_ms: Math.round(performance.now()),
      age_ms: poseAgeMs,
      last_pose_age_ms: poseAgeMs,
      pose_time_ms: latestPose?.time_ms ?? null,
      session_id: status?.session_id ?? sessionId,
      ready,
      face_ready: faceReady,
      face: qa?.face ?? { active: false, weights: {}, arkit: null },
      bones: qa?.bones ?? {},
      errors: qa?.errors ?? 0,
      springbone: qa?.springbone ?? null,
      frame: qa?.frame ?? {
        n: 0,
        avg_ms: 0,
        p50_ms: 0,
        p95_ms: 0,
        max_ms: 0,
        fps: 0,
        frame_ms: [],
      },
      sample: sampleSummary(),
      sample_rust: rustSampleLatency,
    };
  };
  const debugHook = (): Record<string, unknown> => debugSnapshot();
  (globalThis as Record<string, unknown>).__yuiOpenaniDebug = debugHook;

  // Periodic WARN copy for the RDP stand: gated by the `YUI_QADEBUG=1` env flag read in Rust
  // (`openani_qa_enabled`), so normal builds stay silent and no rebuild is needed to switch it on.
  let qaEnabled = false;
  void client
    .qaEnabled?.()
    .then((flag) => {
      qaEnabled = flag === true;
    })
    .catch(() => {});
  const qaTimer = setInterval(() => {
    if (!qaEnabled || disposed) return;
    const snap = debugSnapshot();
    const frame = snap.frame as { frame_ms?: number[] } | undefined;
    const springbone = snap.springbone as Record<string, unknown> | null;
    // The per-chain hair dump (16 chains) goes out on its own `springbone_qastat` line so the
    // 3 s `openani_qastat` snapshot stays readable; the summary (counts, cg, hair_tune, matches)
    // stays in `openani_qastat` under `springbone`.
    log.warn("openani_qastat", {
      ...snap,
      springbone: springbone ? { ...springbone, hair_groups: undefined } : null,
      frame: { ...frame, frame_ms: frame?.frame_ms?.slice(-20) ?? [] },
    });
    if (springbone) log.warn("springbone_qastat", { t_ms: snap.t_ms, ...springbone });
  }, 3000);
  register(() => clearInterval(qaTimer));

  // Status poll (ready / face / gestures / error); also adopts a session started by Retry.
  // One warn per distinct failure reason: a 1 s poll would otherwise fill the WARN log with the same line.
  let lastErrorReason: string | null = null;
  const statusTimer = setInterval(() => {
    const epoch = sessionEpoch;
    void client
      .status()
      .then((status) => {
        if (disposed) return;
        // BUG-C1: a reply to a poll issued before our own stop belongs to the previous session.
        // Adopting its session_id made startSession() return early after a VRM hotswap.
        if (epoch !== sessionEpoch) return;
        deps.status?.set(toOpenaniUiStatus(status));
        rustSampleLatency = {
          p50_ms: status.sample_p50_ms,
          p95_ms: status.sample_p95_ms,
        };
        // Only a live producer owns a session, and never resurrect the id we just stopped.
        if (
          status.state !== "off" &&
          status.session_id &&
          status.session_id !== stoppedId &&
          status.session_id !== sessionId
        ) {
          sessionId = status.session_id;
        }
        if (status.state === "off" && !sessionId) {
          ready = false;
          faceReady = false;
          readyGestures = [];
          return;
        }
        ready = status.state === "ready" || status.state === "degraded";
        faceReady = status.face === true;
        readyGestures = status.gestures ?? [];
        if (status.state === "error") {
          const reason = status.reason ?? "unknown";
          if (reason !== lastErrorReason) log.warn("openani_error", { reason });
          lastErrorReason = reason;
        } else {
          lastErrorReason = null;
        }
      })
      .catch(() => {});
  }, 1000);
  register(() => clearInterval(statusTimer));

  // Pull model: non-blocking openani_sample on a 30 fps throttle; the renderer reads the cache.
  let lastPull = 0;
  let pulling = false;
  const unsubTick = renderer.onTick((ctx) => {
    lastElapsedMs = ctx.elapsed * 1000;
    const now = performance.now();
    if (pulling || now - lastPull < 33) return;
    lastPull = now;
    if (!sessionId) return;
    pulling = true;
    const cfg = effectiveConfig();
    const timeMs = Math.round(ctx.elapsed * 1000);
    const sentAt = performance.now();
    void client
      .sample(timeMs, sampleState(cfg))
      .then((res) => {
        if (res.pose) {
          latestPose = res.pose;
          latestAgeMs = res.age_ms;
          latestReceivedAt = sentAt;
        }
      })
      .catch(() => {})
      .finally(() => {
        pulling = false;
        sampleTimes.push(performance.now() - sentAt);
      });
  });
  register(unsubTick);

  const unsubVrm = deps.onVrmLoaded?.(() => {
    if (!isEnabled()) return;
    void (async () => {
      await stopSession();
      await startSession();
    })();
  });
  if (unsubVrm) register(unsubVrm);

  register(() => {
    disposed = true;
    const g = globalThis as Record<string, unknown>;
    if (g.__yuiOpenaniDebug === debugHook) delete g.__yuiOpenaniDebug;
    renderer.setNeuroReader?.(null);
    renderer.setOpenaniHooks?.(null);
    void stopSession();
  });
}
