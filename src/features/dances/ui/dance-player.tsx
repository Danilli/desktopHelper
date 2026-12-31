/** Dance player UI: library, queue and transport. */
import { type FC, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Logger } from "../../../logger";
import { Tip, TooltipHost } from "../../../ui/controls/tooltip";
import type { DanceEntry, DanceState, DanceStore } from "../dispatcher/dance-store";
import { activeOrderIds, filteredEntries, shuffleApplies } from "../dispatcher/dance-store";
import {
  buildPlayOrder,
  decideTrackEnd,
  keyIntent,
  neighborInOrder,
  stepClipClock,
  visibleAddableIds,
} from "../dispatcher/playback";
import { addManyToQueue, addToQueue, type QueueItem } from "../dispatcher/queue";
import { danceCountLabel } from "./dance-counts";
import { QueuePanel } from "./queue-panel";
import "./dance-player.css";
import { getLocale, subscribe as subscribeLocale, t } from "../../../ui/i18n";

/** AC-132: the header tooltips wait at least 300 ms before showing. */
const HEADER_TIP_DELAY_MS = 300;

function fmt(s: number | null): string {
  if (s === null || !Number.isFinite(s)) return "00:00";
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/** Header icons (AC-132): a recognizable folder outline and a circular refresh arrow. */
function FolderIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 12a8 8 0 1 1-2.34-5.66" />
      <path d="M20 4v4h-4" />
    </svg>
  );
}

interface Props {
  store: DanceStore;
  pet?: string;
  onScan(): void;
  onOpenFolder(): void;
  /** Hides this window (Esc); playback/audio keep running. */
  onHide?(): void;
  /** The dances-main window logger (contract events dance_play/dance_ended/dance_stop). */
  log: Pick<Logger, "info">;
}

export const DancePlayer: FC<Props> = ({ store, pet, onScan, onOpenFolder, onHide, log }) => {
  // Re-render labels when the locale changes (e.g. reloaded on window focus).
  useSyncExternalStore(subscribeLocale, getLocale);
  const [state, setState] = useState<DanceState>(() => store.get());
  const [tab, setTab] = useState<"library" | "queue">("library");
  const audio = useRef<HTMLAudioElement | null>(null);
  const timer = useRef<number | null>(null);
  const positionRef = useRef(0);
  const lastTickRef = useRef(0);
  const finishRef = useRef<() => Promise<void>>(async () => {});
  const tauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  useEffect(() => store.subscribe(setState), [store]);

  const emitGlobal = useCallback(
    async (name: string, payload: Record<string, unknown> = {}) => {
      if (!tauri) return;
      const { emit } = await import("@tauri-apps/api/event");
      await emit(name, payload);
    },
    [tauri],
  );

  const emit = useCallback(
    async (name: string, payload: Record<string, unknown> = {}) => {
      if (!tauri) return;
      const { emit, emitTo } = await import("@tauri-apps/api/event");
      if (pet) await emitTo(pet, name, payload);
      else await emit(name, payload);
    },
    [pet, tauri],
  );

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearInterval(timer.current);
      timer.current = null;
    }
  }, []);

  const stop = useCallback(
    async (reason = "user") => {
      clearTimer();
      const id = store.get().selected;
      const a = audio.current;
      if (a) {
        a.onended = null;
        a.ontimeupdate = null;
        a.onloadedmetadata = null;
        a.onerror = null;
        a.pause();
        a.currentTime = 0;
      }
      positionRef.current = 0;
      store.setStatus("stopped");
      store.setCurrentTime(0);
      // A natural track end is already reported as dance_ended; dance_stop is the user stop.
      if (reason !== "ended") log.info("dance_stop", { reason, id });
      await emit("dances:stop", { reason, pet });
    },
    [clearTimer, emit, log, pet, store],
  );

  const startClipTimer = useCallback(() => {
    clearTimer();
    lastTickRef.current = performance.now();
    timer.current = window.setInterval(() => {
      const s = store.get();
      const now = performance.now();
      const dt = now - lastTickRef.current;
      lastTickRef.current = now;
      const current = s.entries.find((e) => e.id === s.selected);
      const step = stepClipClock(positionRef.current, dt, s.speed, current?.clipDurationS ?? null);
      positionRef.current = step.position;
      store.setCurrentTime(step.position);
      if (step.ended) {
        clearTimer();
        void finishRef.current();
      }
    }, 100);
  }, [clearTimer, store]);

  const start = useCallback(
    async (entry: DanceEntry) => {
      clearTimer();
      const prev = audio.current;
      if (prev) {
        prev.onended = null;
        prev.ontimeupdate = null;
        prev.onloadedmetadata = null;
        prev.onerror = null;
        prev.pause();
        prev.currentTime = 0;
        audio.current = null;
      }
      store.select(entry.id);
      store.setStatus("playing");
      positionRef.current = 0;
      const s = store.get();
      const order = activeOrderIds(s);
      const loop = Boolean(entry.audioPath);
      const itemPlays =
        s.playSource === "queue" ? (s.queue.find((q) => q.id === entry.id)?.plays ?? 1) : 1;
      if (entry.audioPath && tauri) {
        const { convertFileSrc } = await import("@tauri-apps/api/core");
        const a = new Audio(convertFileSrc(entry.audioPath));
        audio.current = a;
        a.volume = s.volume;
        a.playbackRate = s.speed;
        a.preservesPitch = true;
        a.onloadedmetadata = () => {
          if (Number.isFinite(a.duration) && a.duration > 0) {
            store.setEntries(
              store
                .get()
                .entries.map((x) => (x.id === entry.id ? { ...x, durationS: a.duration } : x)),
              store.get().folder,
            );
          }
        };
        a.ontimeupdate = () => {
          positionRef.current = a.currentTime;
          store.setCurrentTime(a.currentTime);
        };
        a.onended = () => {
          void finishRef.current();
        };
        a.onerror = () => {
          void emit("dances:audio_failed", { file: entry.audioPath, pet });
        };
        try {
          await a.play();
        } catch {
          void emit("dances:audio_failed", { file: entry.audioPath, pet });
        }
      } else {
        // AC-72: without a song the clip clock drives time/progress and ends once by clip duration.
        startClipTimer();
      }
      // AC-133/134 log contract: track start carries the id and the loop flag the pet window gets.
      log.info("dance_play", {
        id: entry.id,
        source: entry.source ?? "builtin",
        loop,
        order_index: order.indexOf(entry.id),
        order_total: order.length,
        item_play: s.itemPlay,
        item_plays: itemPlays,
      });
      await emit("dances:play", {
        vrmaPath: entry.vrmaPath,
        speed: s.speed,
        loop,
        pet,
      });
    },
    [clearTimer, emit, log, pet, startClipTimer, store, tauri],
  );

  const pause = useCallback(async () => {
    const s = store.get();
    if (s.status !== "playing") return;
    clearTimer();
    const a = audio.current;
    if (a) {
      a.pause();
      positionRef.current = a.currentTime;
    }
    store.setStatus("paused");
    store.setCurrentTime(positionRef.current);
    await emit("dances:pause", { currentTime: positionRef.current, pet });
  }, [clearTimer, emit, pet, store]);

  const resume = useCallback(async () => {
    const s = store.get();
    if (s.status !== "paused") return;
    store.setStatus("playing");
    const a = audio.current;
    if (a) {
      try {
        await a.play();
      } catch {
        void emit("dances:audio_failed", { file: a.src, pet });
      }
    } else {
      startClipTimer();
    }
    await emit("dances:resume", { currentTime: positionRef.current, pet });
  }, [emit, pet, startClipTimer, store]);

  const finishTrack = useCallback(async () => {
    const s = store.get();
    const entry = s.entries.find((e) => e.id === s.selected);
    if (!entry) {
      await stop("ended");
      return;
    }
    clearTimer();
    // AC-133/S26: end of track walks the active order (queue when it is the source, else
    // the visible library); shuffle applies to the queue only (§9.1 S23).
    const plays =
      s.playSource === "queue" ? (s.queue.find((q) => q.id === entry.id)?.plays ?? 1) : 1;
    const decision = decideTrackEnd({
      order: activeOrderIds(s),
      currentId: entry.id,
      repeat: s.repeat,
      shuffle: shuffleApplies(s),
      seed: s.shuffleSeed,
      itemPlay: s.itemPlay,
      plays,
    });
    // AC-133/134 log contract: one dance_ended per finished track, naming the next id or null.
    log.info("dance_ended", {
      id: entry.id,
      reason: decision.reason,
      next: decision.nextId,
      mode: s.repeat,
      shuffle: shuffleApplies(s),
      item_play: s.itemPlay,
      item_plays: plays,
    });
    await emit("dances:ended", {
      id: entry.id,
      reason: decision.reason,
      next: decision.nextId,
      mode: s.repeat,
      shuffle: shuffleApplies(s),
      item_play: decision.nextItemPlay,
      item_plays: plays,
      pet,
    });
    if (decision.seed !== s.shuffleSeed) store.bumpShuffleSeed();
    const next = decision.nextId ? (s.entries.find((e) => e.id === decision.nextId) ?? null) : null;
    if (decision.nextId === entry.id) {
      // repeat_one / item_repeat: the same track again; keep the queue play counter.
      await start(entry);
      store.setItemPlay(decision.nextItemPlay);
      return;
    }
    if (next) await start(next);
    else await stop("ended");
  }, [clearTimer, emit, log, pet, start, stop, store]);

  const stepTrack = (delta: -1 | 1) => {
    const s = store.get();
    const order = activeOrderIds(s);
    if (!order.length) return;
    // Manual ⏭/⏮ wrap around the active order (queue order when playSource=queue).
    const arranged = buildPlayOrder(order, shuffleApplies(s), s.shuffleSeed);
    const id = neighborInOrder(arranged, s.selected, delta, true);
    const entry = id ? (s.entries.find((e) => e.id === id) ?? null) : null;
    if (!entry) return;
    if (s.status === "stopped") store.select(entry.id);
    else void start(entry);
  };

  finishRef.current = finishTrack;

  useEffect(
    () => () => {
      clearTimer();
      const a = audio.current;
      if (a) a.pause();
    },
    [clearTimer],
  );

  /** Clicking a library row makes the library the active order (§3.1). */
  const choose = (entry: DanceEntry) => {
    store.setPlaySource("library");
    if (state.status === "stopped") store.select(entry.id);
    else void start(entry);
  };

  /** Start/▶ with no queue pick: the selected entry when it is in the active order, else the first. */
  const startActive = useCallback(() => {
    const s = store.get();
    const arranged = buildPlayOrder(activeOrderIds(s), shuffleApplies(s), s.shuffleSeed);
    const id = s.selected && arranged.includes(s.selected) ? s.selected : arranged[0];
    const entry = id ? (s.entries.find((e) => e.id === id) ?? null) : null;
    if (entry) void start(entry);
  }, [start, store]);

  const togglePlay = () => {
    if (state.status === "playing") void pause();
    else if (state.status === "paused") void resume();
    else startActive();
  };

  const selected = state.entries.find((e) => e.id === state.selected) ?? null;
  const visible = filteredEntries(state);
  const addable = visibleAddableIds(visible, state.queue);
  const duration = selected?.durationS ?? selected?.clipDurationS ?? null;
  const progress = duration ? Math.min(100, (state.currentTime / duration) * 100) : 0;
  const hasUserEntries = state.entries.some((e) => e.source === "user");

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField = Boolean(target?.matches?.("input,textarea,select"));
      const intent = keyIntent(e.key, inField, state.status);
      if (intent === "hide") {
        // Prefer the direct hide prop; fall back to the window-local dances:hide listener.
        if (onHide) onHide();
        else void emitGlobal("dances:hide");
        return;
      }
      if (intent === "toggle") {
        e.preventDefault();
        if (state.status === "playing") void pause();
        else if (state.status === "paused") void resume();
        else startActive();
      }
      if (intent === "start" && selected) void start(selected);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [emitGlobal, onHide, pause, resume, selected, start, startActive, state.status]);

  const addVisible = () => store.setQueue(addManyToQueue(state.queue, addable));

  return (
    <TooltipHost>
      <div className="yui-dances">
        <header className="yui-dances__hd">
          <strong>{t("dances.menu_label")}</strong>
          <span className="yui-dances__hd-actions">
            <Tip text={t("dances.open_folder")} delayMs={HEADER_TIP_DELAY_MS}>
              <button type="button" aria-label={t("dances.open_folder")} onClick={onOpenFolder}>
                <FolderIcon />
              </button>
            </Tip>
            <Tip text={t("dances.refresh")} delayMs={HEADER_TIP_DELAY_MS}>
              <button type="button" aria-label={t("dances.refresh")} onClick={onScan}>
                <RefreshIcon />
              </button>
            </Tip>
          </span>
        </header>
        <div className="yui-dances__tabs">
          <button
            type="button"
            className={tab === "library" ? "is-active" : ""}
            onClick={() => setTab("library")}
          >
            {t("dances.tab_library")}
          </button>
          <button
            type="button"
            className={tab === "queue" ? "is-active" : ""}
            onClick={() => setTab("queue")}
          >
            {t("dances.queue")} · {state.queue.length}
          </button>
        </div>
        <div className="yui-dances__body">
          {tab === "library" ? (
            <>
              <div className="yui-dances__search">
                <input
                  placeholder={t("dances.search_placeholder")}
                  value={state.searchQuery}
                  onChange={(e) => store.setSearch(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => store.setFavoritesOnly(!state.favoritesOnly)}
                  aria-pressed={state.favoritesOnly}
                >
                  ♥
                </button>
              </div>
              <div className="yui-dances__listbar">
                <span>{danceCountLabel(visible.length)}</span>
                <button type="button" disabled={!addable.length} onClick={addVisible}>
                  ＋ {t("dances.add_visible", { n: addable.length })}
                </button>
              </div>
              {state.entries.length > 0 && !hasUserEntries && (
                <div className="yui-dances__foldernote">
                  <span>{t("dances.no_custom_hint")}</span>
                  <code>{state.folder}</code>
                  <button type="button" onClick={onOpenFolder}>
                    {t("dances.open_folder")}
                  </button>
                </div>
              )}
              {visible.length ? (
                <ul className="yui-dances__list">
                  {visible.map((entry) => (
                    <li
                      className={`yui-dances__row${selected?.id === entry.id ? " is-selected" : ""}`}
                      key={entry.id}
                    >
                      <button
                        type="button"
                        className="yui-dances__row-main"
                        onClick={() => choose(entry)}
                      >
                        <span>{entry.audioPath ? "♪" : ""}</span>
                        <span>{entry.name}</span>
                        <small>{fmt(entry.durationS ?? entry.clipDurationS ?? null)}</small>
                      </button>
                      <button
                        type="button"
                        aria-label={t("dances.favorite_aria", { name: entry.name })}
                        onClick={() => store.toggleFavorite(entry.id)}
                      >
                        ♥
                      </button>
                      <button
                        type="button"
                        disabled={state.queue.some((q) => q.id === entry.id)}
                        onClick={() => store.setQueue(addToQueue(state.queue, entry.id))}
                      >
                        {state.queue.some((q) => q.id === entry.id) ? "✓" : "+"}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="yui-dances__zero">
                  <strong>
                    {state.entries.length ? t("dances.nothing_found") : t("dances.empty")}
                  </strong>
                  {!state.entries.length && (
                    <>
                      <span>{state.folder}</span>
                      <button type="button" onClick={onOpenFolder}>
                        {t("dances.open_folder")}
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <QueuePanel
              queue={state.queue}
              entries={state.entries}
              selected={state.selected}
              shuffle={state.shuffle}
              onToggleShuffle={() => store.setShuffle(!store.get().shuffle)}
              onChange={(q: QueueItem[]) => store.setQueue(q)}
              onPlay={() => {
                store.setPlaySource("queue");
                const s = store.get();
                // "Play queue" starts at the first item of the active order (§3.1).
                const ids = activeOrderIds(s);
                const firstId = buildPlayOrder(ids, shuffleApplies(s), s.shuffleSeed)[0];
                const first = firstId ? s.entries.find((x) => x.id === firstId) : undefined;
                if (first) void start(first);
              }}
            />
          )}
        </div>
        <section className="yui-dances__player">
          <div className="yui-dances__nowrow">
            <div className="yui-dances__now">
              {state.status === "playing"
                ? t("dances.now_playing")
                : state.status === "paused"
                  ? t("dances.pause")
                  : selected
                    ? t("dances.status_selected")
                    : t("dances.status_none")}{" "}
              · {selected?.name ?? t("dances.select_hint")}
            </div>
            <button
              type="button"
              className="yui-dances__repeat"
              aria-label={t(`dances.repeat_${state.repeat}`)}
              aria-pressed={state.repeat !== "off"}
              onClick={() =>
                store.setRepeat(
                  state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off",
                )
              }
            >
              {t(`dances.repeat_${state.repeat}`)}
            </button>
          </div>
          <div className="yui-dances__progress">
            <div style={{ width: `${progress}%` }} />
          </div>
          <div className="yui-dances__time">
            <span>{fmt(state.currentTime)}</span>
            <span>{fmt(duration)}</span>
          </div>
          <div className="yui-dances__transport">
            <button type="button" aria-label={t("dances.prev")} onClick={() => stepTrack(-1)}>
              ⏮
            </button>
            <button type="button" className="yui-dances__play" onClick={togglePlay}>
              {state.status === "playing"
                ? `⏸ ${t("dances.pause")}`
                : state.status === "paused"
                  ? `▶ ${t("dances.resume")}`
                  : `▶ ${t("dances.start")}`}
            </button>
            <span className="yui-dances__transport-end">
              <button type="button" aria-label={t("dances.next")} onClick={() => stepTrack(1)}>
                ⏭
              </button>
              {/* AC-130: Stop sits right after next, carries a label and stays enabled in every state. */}
              <button
                type="button"
                className="yui-dances__stop"
                aria-label={t("dances.stop")}
                onClick={() => void stop()}
              >
                ■ {t("dances.stop")}
              </button>
            </span>
          </div>
          <label>
            {t("dances.volume")}{" "}
            <input
              type="range"
              min="0"
              max="1"
              step=".05"
              value={state.volume}
              disabled={!selected?.audioPath}
              onChange={(e) => {
                const v = Number(e.target.value);
                store.setVolume(v);
                if (audio.current) audio.current.volume = v;
              }}
            />
          </label>
          <label>
            {t("dances.speed")}{" "}
            <input
              type="range"
              min=".5"
              max="1.5"
              step=".05"
              value={state.speed}
              onChange={(e) => {
                const v = Number(e.target.value);
                store.setSpeed(v);
                if (audio.current) audio.current.playbackRate = v;
                void emit("dances:speed", { speed: v, pet });
              }}
            />{" "}
            <output>{t("dances.speed_value", { speed: state.speed.toFixed(2) })}</output>
          </label>
        </section>
      </div>
    </TooltipHost>
  );
};
