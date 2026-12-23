// The dances slice's window entry: what src/windows/dances-main.ts uses.

export { createDanceStore, type DanceState, type DanceStore } from "./dispatcher/dance-store";
export type { QueueItem } from "./dispatcher/queue";
export { createAudioDurationLoader, withAudioDurations } from "./io/audio-duration";
export { scanDances } from "./io/dance-scanner";
export { DancePlayer } from "./ui/dance-player";
export { listenDancesHide } from "./wire/dances-hide";
