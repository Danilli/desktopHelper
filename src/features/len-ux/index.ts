// The len-ux slice: what app/ and windows/ use.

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
  createLenStore,
  EXPIRED_NOTICE_MS,
  type ExpiredNotice,
  type LenSnapshot,
  type LenStore,
  type LenView,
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
  createLenLayers,
  type LenLayerActions,
  type LenLayerGeometry,
  type LenLayers,
  type LenLayersDeps,
  type RailActionId,
} from "./ui/len-layers";
export { STATUS_PEEK_DEFAULT_MS } from "./ui/len-layers";
export {
  createLenModal,
  type LenModal,
  type LenModalActions,
  type LenModalDeps,
  type LenModalMode,
} from "./ui/len-modal";
export {
  createPlankHitGate,
  overlayNeedsOrderFront,
  type PlankHitGate,
} from "./ui/overlay-policy";
