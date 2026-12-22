// The reactions slice: what app/ and windows/ use.

export {
  createReactionEngine,
  eventKeys,
  pickWeighted,
  type ReactionEngine,
  type ReactionEngineDeps,
  type ReactionLogEntry,
  type ReactionOutcome,
  type WorldState,
} from "./dispatcher/engine";
export { createLocalSpeech, type LocalSpeechBubble } from "./dispatcher/local-speech";
export {
  createReactionPlayer,
  type PlayerRenderer,
  REPLICA_MS,
  type ReactionPlayer,
  type ReactionPlayerDeps,
} from "./dispatcher/player";
