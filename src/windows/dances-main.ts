/** dances.html entry: the Dance Player window. */
import "../styles.css";
import "./dances-main.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createDanceStore } from "../features/dances/dispatcher/dance-store";
import {
  createAudioDurationLoader,
  withAudioDurations,
} from "../features/dances/io/audio-duration";
import { scanDances } from "../features/dances/io/dance-scanner";
import { DancePlayer } from "../features/dances/ui/dance-player";
import { listenDancesHide } from "../features/dances/wire/dances-hide";
import { preventCurrentWindowClose } from "../io/window/current-window";
import { createLogger, initLogger } from "../logger";
import {
  createThemeSettings,
  localStorageThemeStorage,
} from "../settings/appearance/theme-settings";
import { isTauri } from "../tauri-env";
import { reloadFromStorage as reloadLocale } from "../ui/i18n";
import { applyTheme } from "../ui/theme/apply-theme";

const log = createLogger("dances-main");

async function bootstrap(): Promise<void> {
  await initLogger();
  reloadLocale();
  const app = document.querySelector<HTMLDivElement>("#app");
  if (!app) throw new Error("#app mount point not found");

  const themeSettings = createThemeSettings({ storage: localStorageThemeStorage() });
  const disposeTheme = applyTheme({
    store: themeSettings,
    root: document.documentElement,
    setNativeTheme: isTauri() ? (theme) => getCurrentWindow().setTheme(theme) : undefined,
  });

  const store = createDanceStore();
  const pet = new URLSearchParams(globalThis.location.search).get("pet") ?? undefined;
  const persisted = localStorage.getItem("yui.dances-settings");
  if (persisted) {
    try {
      const settings = JSON.parse(persisted) as {
        volume?: number;
        speed?: number;
        repeat?: "off" | "all" | "one";
        shuffle?: boolean;
        favorites?: string[];
        queue?: import("../features/dances/dispatcher/queue").QueueItem[];
      };
      if (typeof settings.volume === "number") store.setVolume(settings.volume);
      if (typeof settings.speed === "number") store.setSpeed(settings.speed);
      if (settings.repeat) store.setRepeat(settings.repeat);
      if (typeof settings.shuffle === "boolean") store.setShuffle(settings.shuffle);
      if (settings.favorites)
        for (const id of settings.favorites)
          if (!store.get().favorites.includes(id)) store.toggleFavorite(id);
      if (settings.queue) store.setQueue(settings.queue);
    } catch {
      /* defaults */
    }
  }
  store.subscribe((s) =>
    localStorage.setItem(
      "yui.dances-settings",
      JSON.stringify({
        volume: s.volume,
        speed: s.speed,
        repeat: s.repeat,
        shuffle: s.shuffle,
        favorites: s.favorites,
        queue: s.queue,
      }),
    ),
  );

  async function doScan(): Promise<void> {
    store.setScanning(true);
    try {
      const scanned = await scanDances();
      let { entries } = scanned;
      const { folder } = scanned;
      if (isTauri() && entries.some((entry) => entry.audioPath)) {
        const { convertFileSrc } = await import("@tauri-apps/api/core");
        // AC-61: the row shows the song duration when a pair has audio.
        entries = await withAudioDurations(entries, createAudioDurationLoader(convertFileSrc));
      }
      store.setEntries(entries, folder);
      const available = new Set(entries.map((entry) => entry.id));
      store.setQueue(store.get().queue.filter((item) => available.has(item.id)));
      log.info("dances_scanned", { count: entries.length, folder });
    } catch (err) {
      store.setScanError(String(err));
      log.warn("scan_failed", { error: String(err) });
    }
  }

  async function openFolder(): Promise<void> {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("open_dances_folder");
    } catch (err) {
      log.warn("open_folder_failed", { error: String(err) });
    }
  }

  const root = createRoot(app);
  const hideWindow = async (): Promise<void> => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().hide();
  };
  root.render(
    createElement(DancePlayer, {
      store,
      pet,
      onScan: doScan,
      onOpenFolder: openFolder,
      onHide: () => void hideWindow(),
      log,
    }),
  );

  // BUG-133-01: also accept dances:hide events (e.g. emitted from another place) → hide window.
  let unlistenHide: () => void = () => {};
  try {
    unlistenHide = await listenDancesHide(hideWindow);
  } catch (err) {
    log.warn("dances_hide_listen_failed", { error: String(err) });
  }

  const unclose = await preventCurrentWindowClose(async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().hide();
  });
  window.addEventListener("focus", () => {
    themeSettings.reloadFromStorage();
    void doScan();
  });
  window.addEventListener("beforeunload", () => {
    unlistenHide();
    disposeTheme();
    themeSettings.dispose();
  });
  void unclose;

  // Initial scan on open.
  void doScan();
}

void bootstrap().catch((err) => {
  log.error("boot_failed", { error: String(err) });
});
