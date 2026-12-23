// The helper-ux slice: what app/ and windows/ use.

export { createHoldGate, formatCountdown, HOLD_MS, type HoldGate } from "./dispatcher/hold";
export {
  type BubbleLines,
  bubbleLines,
  COUNTER_FROM_S,
  counterSeconds,
  STALLED_AFTER_MS,
  STALLED_TEXT,
  type Tone,
  tone,
  truncMiddle,
} from "./dispatcher/status-text";
export {
  createHelperStore,
  EXPIRED_NOTICE_MS,
  type ExpiredNotice,
  type HelperSnapshot,
  type HelperStore,
  type HelperView,
  viewOf,
} from "./dispatcher/store";
export {
  createThoughtQueue,
  LIFE_MS,
  MIN_SHOW_MS,
  type ThoughtQueue,
  type ThoughtView,
} from "./dispatcher/thought-queue";
export {
  createHelperLayers,
  type HelperLayerActions,
  type HelperLayerGeometry,
  type HelperLayers,
  type HelperLayersDeps,
  type RailActionId,
  STATUS_PEEK_DEFAULT_MS,
} from "./ui/helper-layers";
export {
  createHelperModal,
  type HelperModal,
  type HelperModalActions,
  type HelperModalDeps,
  type HelperModalMode,
} from "./ui/helper-modal";
export {
  createPlankHitGate,
  overlayNeedsOrderFront,
  type PlankHitGate,
} from "./ui/overlay-policy";
