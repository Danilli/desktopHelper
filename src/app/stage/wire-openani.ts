/** Wires OpenANI-1 producer start/stop/status/sample and the SpringBone config into the renderer. */

import type { ConfigStore } from "../../config/store";
import type { NeuroMotionConfig, SpringboneConfig } from "../../config/user-config";
import type { NeuroPoseRead, PoseFrame, SampleState } from "../../contract/openani";
import {
  createOpenaniClient,
  OPENANI_BONES,
  type OpenaniClient,
} from "../../io/openani/openani-client";
import type { Logger } from "../../logger";
import type { Renderer } from "../../renderer";
import type { NeuroPoseReader } from "../../renderer/motion/neuro/neuro-motion";
import type { NeuroMotionSettingsStore } from "../../settings/avatar/neuro-motion-settings";
import type { SpringboneSettingsStore } from "../../settings/avatar/springbone-settings";

export interface OpenaniWiringDeps {
  renderer: Renderer;
  neuroMotionSettings: NeuroMotionSettingsStore;
  springboneSettings: SpringboneSettingsStore;
  config: ConfigStore;
  /** Logical active VRM url (`/vrms/...`), resolved by Rust. */
  getAvatarUrl: () => string;
  /** Subscribes to a finished VRM load so a hotswap restarts the producer with the new avatar. */
  onVrmLoaded?: (cb: () => void) => () => void;
  log: Logger;
  register: (dispose: () => void) => void;
  client?: OpenaniClient;
}

export function wireOpenani(deps: OpenaniWiringDeps): void {
  const { renderer, neuroMotionSettings, springboneSettings, config, log, register } = deps;
  const client = deps.client ?? createOpenaniClient();

  // ── SpringBone override ────────────────────────────────────────────────
  const applySpringbone = (): void => {
    const cfg: SpringboneConfig = config.getUserConfig().springbone;
    const st = springboneSettings.get();
    renderer.setSpringbone?.({
      preset: "coat_hair",
      use_authored: st.use_authored || cfg.use_authored,
      hair_tune: st.hair_tune || cfg.hair_tune,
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
  let latestPose: PoseFrame | null = null;
  let latestReceivedAt = 0;
  let latestAgeMs = 0;
  let ready = false;
  let faceReady = false;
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
      activity: "Idle",
      reaction: "Neutral",
      contact: null,
      motion_preset: st.motion_preset ?? cfg.motion_preset,
      idle: cfg.idle,
    };
  }

  async function stopSession(): Promise<void> {
    if (!sessionId) return;
    const id = sessionId;
    sessionId = null;
    ready = false;
    faceReady = false;
    latestPose = null;
    try {
      await client.stop(id);
    } catch (err) {
      log.warn("openani_stop_failed", { error: String(err) });
    }
  }

  async function startSession(): Promise<void> {
    if (sessionStarting || sessionId) return;
    const cfg = effectiveConfig();
    if (!cfg.program.trim() || !cfg.args.length) {
      log.warn("openani_start_skipped", { reason: "program or args missing" });
      return;
    }
    sessionStarting = true;
    try {
      const started = await client.start({
        avatarPath: deps.getAvatarUrl(),
        bones: [...OPENANI_BONES],
        program: cfg.program,
        args: cfg.args,
      });
      if (disposed) {
        await client.stop(started.session_id).catch(() => {});
        return;
      }
      sessionId = started.session_id;
    } catch (err) {
      log.warn("openani_start_failed", { error: String(err) });
    } finally {
      sessionStarting = false;
    }
  }

  function isEnabled(): boolean {
    return neuroMotionSettings.get().enabled || effectiveConfig().enabled;
  }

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

  // Status poll (ready / face / gestures).
  const statusTimer = setInterval(() => {
    if (!sessionId) return;
    void client
      .status()
      .then((status) => {
        if (!sessionId && status.state === "off") return;
        ready = status.state === "ready" || status.state === "degraded";
        faceReady = status.face === true;
        if (status.state === "error") {
          log.warn("openani_error", { reason: status.reason ?? "unknown" });
        }
      })
      .catch(() => {});
  }, 1000);
  register(() => clearInterval(statusTimer));

  // Pull model: non-blocking openani_sample on a 30 fps throttle; the renderer reads the cache.
  let lastPull = 0;
  let pulling = false;
  const unsubTick = renderer.onTick((ctx) => {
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
    renderer.setNeuroReader?.(null);
    void stopSession();
  });
}
