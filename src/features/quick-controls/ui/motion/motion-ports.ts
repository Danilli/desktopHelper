/** What the Motion page reads, each repainting at once, and only while the panel is open. */

import { flushSync } from "react-dom";
import type { NeuroMotionPreset } from "../../../../config/user-config";
import type {
  createLipsyncSettings,
  LipsyncSettings,
} from "../../../../settings/avatar/lipsync-settings";
import type { ExcludedAppsSettings } from "../../../../settings/playful/excluded-apps-settings";
import type { SwitchRowStore } from "../switches/store-switch-row";
import type { OpenaniUiPort } from "./openani-ui-port";

/** The swap of the neuro switch row plus the preset/fidelity fields the panel edits. */
export interface NeuroMotionPort extends SwitchRowStore {
  current?(): {
    motion_preset: NeuroMotionPreset;
    face: boolean;
    gestures: boolean;
    speech: boolean;
  };
  setPreset?(preset: NeuroMotionPreset): void;
  setFidelity?(key: "face" | "gestures" | "speech", on: boolean): void;
}

type Subscribe = (cb: () => void) => () => void;
type LipsyncStore = ReturnType<typeof createLipsyncSettings>;

/** The excluded-apps list the group reads, adds to and removes from. */
interface ExcludedAppsPort {
  get(): string[];
  subscribe: Subscribe;
  add(app: string): void;
  remove(app: string): void;
  includes(app: string): boolean;
  isFull(): boolean;
}

export interface MotionPorts {
  lipsync: {
    current(): Readonly<LipsyncSettings>;
    subscribe: Subscribe;
    setGain(gain: number): void;
  };
  /** Each motion switch row's store; an absent one's row is not rendered. */
  neuroMotion?: NeuroMotionPort;
  springbone?: SwitchRowStore;
  /** OpenANI-1 host panel (status, Retry, path/args, preset, fidelity); absent in bare tests. */
  openani?: OpenaniUiPort;
  gaze?: SwitchRowStore;
  toolPanels?: SwitchRowStore;
  climb?: SwitchRowStore;
  fall?: SwitchRowStore;
  dropStay?: SwitchRowStore;
  masculine?: SwitchRowStore;
  windowSugar?: SwitchRowStore;
  entrance?: SwitchRowStore;
  idleThrottle: SwitchRowStore;
  stepAsidePresentations: SwitchRowStore;
  /** Device-wide Playful reactions switch (menu resistance and control reactions). */
  playfulReactions: SwitchRowStore;
  /** Device-wide excluded apps where playful reactions pause while frontmost. */
  excludedApps: ExcludedAppsPort;
  /** Names of currently open apps for the excluded-apps quick picks; [] when none can be read. */
  listOpenApps: () => Promise<readonly string[]>;
}

export function createMotionPorts(deps: {
  lipsync: LipsyncStore;
  neuroMotionSettings?: NeuroMotionPort;
  openani?: OpenaniUiPort;
  springboneSettings?: {
    get(): { use_authored: boolean };
    setUseAuthored(on: boolean): void;
    subscribe(onChange: () => void): () => void;
  };
  gazeSettings?: SwitchRowStore;
  toolPanelsSettings?: SwitchRowStore;
  climbSettings?: SwitchRowStore;
  fallSettings?: SwitchRowStore;
  dropStaySettings?: SwitchRowStore;
  masculineSettings?: SwitchRowStore;
  windowSugarSettings?: SwitchRowStore;
  entranceSettings?: SwitchRowStore;
  idleThrottleSettings: SwitchRowStore;
  stepAsidePresentationsSettings: SwitchRowStore;
  playfulReactionsSettings: SwitchRowStore;
  excludedAppsSettings: ExcludedAppsSettings;
  listOpenApps?: () => Promise<readonly string[]>;
}): MotionPorts {
  const { lipsync, excludedAppsSettings } = deps;
  // A change repaints synchronously, so the DOM is current when the event that wrote the store returns.
  const whileOpen =
    (subscribe: Subscribe): Subscribe =>
    (cb) =>
      subscribe(() => flushSync(cb));
  const rowStore = <T extends SwitchRowStore>(store: T): T => ({
    ...store,
    subscribe: whileOpen(store.subscribe),
  });
  return {
    lipsync: { ...lipsync, subscribe: whileOpen(lipsync.subscribe) },
    neuroMotion: deps.neuroMotionSettings && rowStore(deps.neuroMotionSettings),
    openani: deps.openani,
    springbone: deps.springboneSettings
      ? rowStore({
          get: () => ({ enabled: deps.springboneSettings!.get().use_authored }),
          setEnabled: (on) => deps.springboneSettings!.setUseAuthored(on),
          subscribe: deps.springboneSettings.subscribe,
        })
      : undefined,
    gaze: deps.gazeSettings && rowStore(deps.gazeSettings),
    toolPanels: deps.toolPanelsSettings && rowStore(deps.toolPanelsSettings),
    climb: deps.climbSettings && rowStore(deps.climbSettings),
    fall: deps.fallSettings && rowStore(deps.fallSettings),
    dropStay: deps.dropStaySettings && rowStore(deps.dropStaySettings),
    masculine: deps.masculineSettings && rowStore(deps.masculineSettings),
    windowSugar: deps.windowSugarSettings && rowStore(deps.windowSugarSettings),
    entrance: deps.entranceSettings && rowStore(deps.entranceSettings),
    idleThrottle: rowStore(deps.idleThrottleSettings),
    stepAsidePresentations: rowStore(deps.stepAsidePresentationsSettings),
    playfulReactions: rowStore(deps.playfulReactionsSettings),
    excludedApps: {
      get: excludedAppsSettings.get,
      add: excludedAppsSettings.add,
      remove: excludedAppsSettings.remove,
      includes: excludedAppsSettings.includes,
      isFull: excludedAppsSettings.isFull,
      subscribe: whileOpen((cb) => excludedAppsSettings.subscribe(() => cb())),
    },
    listOpenApps: deps.listOpenApps ?? (async () => []),
  };
}
