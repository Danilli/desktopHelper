// The dances slice: what app/ and windows/ use.

export {
  createDanceStore,
  type DanceEntry,
  type DanceState,
  type DanceStore,
  filteredEntries,
  nextEntry,
  type PlayMode,
  prevEntry,
  randomEntry,
} from "./dispatcher/dance-store";
export {
  addManyToQueue,
  addToQueue,
  buildOrder,
  moveQueueItem,
  normalizeQueue,
  onTrackEnd,
  orderNeighbors,
  pruneQueue,
  removeFromQueue,
  setQueuePlays,
} from "./dispatcher/queue";
export { buildEntries, pathStem, scanDances, stemToName } from "./io/dance-scanner";
export { QueuePanel } from "./ui/queue-panel";
export { createLeavePerch } from "./wire/leave-perch";
export { DANCES_WINDOW_LABEL, openDancesWindow } from "./wire/open-dances-window";
export { type DancesWiring, type DancesWiringDeps, wireDances } from "./wire/wire-dances";
