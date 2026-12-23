/**
 * Wiring for the dances feature on the PET WINDOW side.
 *
 * Listens for dances:play / dances:stop from the dances window,
 * drives renderer.playMotion() with clip overrides, forwards motion-ended
 * and helper-ux panic back to the dances window.
 */

import type { Logger } from "../../../logger";
import type { Renderer } from "../../../renderer";
import { isTauri } from "../../../tauri-env";

export interface DancesWiring {
  dispose(): void;
  isDancing(): boolean;
}

export interface DancesWiringDeps {
  renderer: Pick<Renderer, "playMotion" | "onMotionChange"> & {
    setMotionPaused?: (paused: boolean) => void;
    setMotionSpeed?: (speed: number) => void;
  };
  /** What the wiring reads of the Helper store: the panic switch from each snapshot. */
  helperStore: {
    subscribe(fn: (s: { status: { panic: boolean } | null }) => void): () => void;
  };
  log: Logger;
  pet?: string;
  /** Takes her off a window she sits or peeks on, so the dance does not start on a seat. */
  leavePerch?: () => Promise<void>;
}

/** Motion id used as the base entry for dance clip overrides. */
// `idle` is always present in the motion registry; `clip` replaces its VRMA path.
// A dance is kept separate from the registry so user files need no config edit.
const DANCE_MOTION_ID = "idle";

export function wireDances(deps: DancesWiringDeps): DancesWiring {
  if (!isTauri()) return { dispose() {}, isDancing: () => false };

  let disposed = false;
  let dancing = false;
  /** The claim of the clip the dance started; releasing it returns to the idle baseline. */
  let danceClaim: ReturnType<Renderer["playMotion"]> = null;
  const releaseDance = (): void => {
    danceClaim?.release();
    danceClaim = null;
    dancing = false;
  };
  const unlisteners: Array<() => void> = [];

  async function setup(): Promise<void> {
    const { listen, emitTo } = await import("@tauri-apps/api/event");
    const { convertFileSrc } = await import("@tauri-apps/api/core");

    const danceLabel = "dances";

    // Listen for play request from the dances window.
    /** Accepts a song: the play payload carries loop so the clip spins while the song runs (AC-134). */
    const unPlay = await listen<{ vrmaPath: string; speed: number; loop?: boolean; pet?: string }>(
      "dances:play",
      async (event) => {
        if (disposed) return;
        const { vrmaPath, speed, loop, pet } = event.payload;
        if (deps.pet && pet && deps.pet !== pet) return;
        // A dance never starts from a seat: step down first, and start anyway if she cannot.
        try {
          await deps.leavePerch?.();
        } catch (err) {
          deps.log.warn("dances_leave_perch_failed", { degrade: true, error: String(err) });
        }
        if (disposed) return;
        const url = convertFileSrc(vrmaPath);
        danceClaim = deps.renderer.playMotion({
          id: DANCE_MOTION_ID,
          clip: url,
          speed: speed ?? 1,
          fade_ms: 400,
          loop: loop === true,
        });
        deps.renderer.setMotionPaused?.(false);
        deps.renderer.setMotionSpeed?.(speed ?? 1);
        dancing = true;
        // The canonical dance_play/dance_ended/dance_stop log contract is written by the dances
        // window (dances-main); this pet-side wiring only drives the renderer.
      },
    );

    // Listen for stop request.
    const unStop = await listen<{ pet?: string }>("dances:stop", (event) => {
      if (disposed) return;
      if (deps.pet && event.payload?.pet && deps.pet !== event.payload.pet) return;
      releaseDance();
    });

    const unPause = await listen<{ pet?: string }>("dances:pause", (event) => {
      if (disposed) return;
      if (deps.pet && event.payload?.pet && deps.pet !== event.payload.pet) return;
      deps.renderer.setMotionPaused?.(true);
    });
    const unResume = await listen<{ pet?: string }>("dances:resume", (event) => {
      if (disposed) return;
      if (deps.pet && event.payload?.pet && deps.pet !== event.payload.pet) return;
      deps.renderer.setMotionPaused?.(false);
    });
    const unSpeed = await listen<{ speed?: number; pet?: string }>("dances:speed", (event) => {
      if (disposed) return;
      if (deps.pet && event.payload?.pet && deps.pet !== event.payload.pet) return;
      if (typeof event.payload?.speed === "number") {
        deps.renderer.setMotionSpeed?.(event.payload.speed);
      }
    });

    unlisteners.push(unPlay, unStop, unPause, unResume, unSpeed);

    // Forward motion-ended events so the dances window can loop.
    const unMotion = deps.renderer.onMotionChange((e) => {
      if (disposed) return;
      if (e.type === "ended" && e.id === DANCE_MOTION_ID) {
        void emitTo(danceLabel, "dances:motion-ended", {}).catch(() => {});
      }
    });
    unlisteners.push(unMotion);

    // Forward panic state so audio stops immediately.
    const unStore = deps.helperStore.subscribe((snap) => {
      if (disposed) return;
      if (snap.status?.panic) {
        releaseDance();
        void emitTo(danceLabel, "dances:panic", {}).catch(() => {});
      }
    });
    unlisteners.push(unStore);
  }

  void setup().catch((err) => deps.log.warn("wire_dances_setup_failed", { error: String(err) }));

  return {
    dispose() {
      disposed = true;
      for (const u of unlisteners) u();
    },
    isDancing() {
      return dancing;
    },
  };
}
