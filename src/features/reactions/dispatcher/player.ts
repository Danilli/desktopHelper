/**
 * Reaction player: applies a ReactionOutcome to the renderer and the speech bubble.
 *
 * Emotion → renderer.showFace() (a FaceLease on the face stack). The lease is given back after
 * `hold_ms`; the stack returns only OUR face, so a face another source showed meanwhile is never
 * cancelled (spec 5.2 "ease only if the emotion is still ours").
 * Motion → renderer.playMotion({id}); skipped when that motion already plays unless `force`.
 * Replica → local speech bubble line, never chat, history or backend.
 */
import type { ReactionTrigger } from "../../../config/validators/reactions/types";
import type { FaceLease } from "../../../renderer/types";
import type { ReactionOutcome } from "./engine";

export interface PlayerRenderer {
  showFace(signal: { id: string }): FaceLease;
  /** `trigger` tags the clip with the user event that asked for it (the neuro layer logs `tap`). */
  playMotion(signal: { id: string; trigger?: ReactionTrigger }): unknown;
  getCurrentMotion(): { id: string } | null;
}

export interface ReactionPlayerDeps {
  renderer: PlayerRenderer;
  /** Shows a local line in the speech bubble for `ms`. */
  say(text: string, ms: number): void;
  isPanic(): boolean;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  /** How long a replica stays (spec: 2–3 s). */
  replicaMs?: number;
}

export interface ReactionPlayer {
  play(outcome: ReactionOutcome | null): void;
  dispose(): void;
}

export const REPLICA_MS = 2500;

export function createReactionPlayer(deps: ReactionPlayerDeps): ReactionPlayer {
  const setTimeoutImpl = deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutImpl = deps.clearTimeout ?? ((id) => globalThis.clearTimeout(id as number));
  let lease: FaceLease | null = null;
  let timer: unknown = null;

  function giveBack(): void {
    if (timer !== null) clearTimeoutImpl(timer);
    timer = null;
    lease?.release();
    lease = null;
  }

  return {
    play(outcome) {
      if (!outcome || deps.isPanic()) return;
      if (outcome.emotion) {
        const next = deps.renderer.showFace({ id: outcome.emotion });
        // Show the new face first, then give the old one back (no dip toward the face beneath).
        const old = lease;
        if (timer !== null) clearTimeoutImpl(timer);
        lease = next;
        old?.release();
        timer = setTimeoutImpl(giveBack, outcome.hold_ms);
      }
      if (outcome.motion) {
        const playing = deps.renderer.getCurrentMotion()?.id;
        if (outcome.force || playing !== outcome.motion) {
          deps.renderer.playMotion({ id: outcome.motion, trigger: outcome.trigger });
        }
      }
      if (outcome.replica) deps.say(outcome.replica, deps.replicaMs ?? REPLICA_MS);
    },
    dispose: giveBack,
  };
}
