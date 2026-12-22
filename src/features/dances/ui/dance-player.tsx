/** Dance player UI: library, queue and transport. */
import { type FC, useCallback, useEffect, useRef, useState } from "react";
import type { DanceEntry, DanceState, DanceStore } from "../dispatcher/dance-store";
import { filteredEntries, nextEntry, prevEntry } from "../dispatcher/dance-store";
import {
  buildPlayOrder,
  keyIntent,
  neighborInOrder,
  shuffleEndOfTrack,
  stepClipClock,
  visibleAddableIds,
} from "../dispatcher/playback";
import { addManyToQueue, addToQueue, type QueueItem } from "../dispatcher/queue";
import { QueuePanel } from "./queue-panel";
import "./dance-player.css";
import { t } from "../../../ui/i18n";

function fmt(s: number | null): string {
  if (s === null || !Number.isFinite(s)) return "00:00";
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

/** Active ids for shuffle: queue when it is the source and not empty, else visible library. */
function activeIdsFor(s: DanceState): string[] {
  if (s.playSource === "queue" && s.queue.length > 0) {
    const known = new Set(s.entries.map((e) => e.id));
    return s.queue.map((q) => q.id).filter((id) => known.has(id));
  }
  return filteredEntries(s).map((e) => e.id);
}

interface Props {
  store: DanceStore;
  pet?: string;
  onScan(): void;
  onOpenFolder(): void;
  /** Hides this window (Esc); playback/audio keep running. */
  onHide?(): void;
}

export const DancePlayer: FC<Props> = ({ store, pet, onScan, onOpenFolder, onHide }) => {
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
      await emit("dances:stop", { reason, pet });
    },
    [clearTimer, emit, pet, store],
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
      await emit("dances:play", {
        vrmaPath: entry.vrmaPath,
        speed: s.speed,
        loop: Boolean(entry.audioPath),
        pet,
      });
    },
    [clearTimer, emit, pet, startClipTimer, store, tauri],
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
    await emit("dances:ended", { id: entry.id, reason: "ended", mode: s.repeat, pet });
    const visible = filteredEntries(s);
    let next: DanceEntry | null = null;
    if (s.repeat === "one") {
      next = entry;
    } else if (s.shuffle) {
      // §3.1: off → shuffled order to the end then stop; all → new shuffled round.
      const end = shuffleEndOfTrack(activeIdsFor(s), s.shuffleSeed, entry.id, s.repeat);
      if (end.roundWrapped) store.bumpShuffleSeed();
      next = end.id ? (s.entries.find((e) => e.id === end.id) ?? null) : null;
    } else {
      // repeat=off/shuffle=off: behavior intentionally unchanged (pending Dan's decision).
      const idx = visible.findIndex((e) => e.id === entry.id);
      if (idx >= 0 && idx + 1 < visible.length) next = visible[idx + 1] ?? null;
      else if (s.repeat === "all" && visible.length) next = visible[0] ?? null;
    }
    if (next) await start(next);
    else await stop("ended");
  }, [clearTimer, emit, pet, start, stop, store]);

  const stepTrack = (delta: -1 | 1) => {
    const s = store.get();
    let entry: DanceEntry | null = null;
    if (s.shuffle) {
      const order = buildPlayOrder(activeIdsFor(s), true, s.shuffleSeed);
      const id = neighborInOrder(order, s.selected, delta, true);
      entry = id ? (s.entries.find((e) => e.id === id) ?? null) : null;
    } else {
      const vis = filteredEntries(s);
      entry = delta > 0 ? nextEntry(vis, s.selected) : prevEntry(vis, s.selected);
    }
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

  const choose = (entry: DanceEntry) => {
    if (state.status === "stopped") store.select(entry.id);
    else void start(entry);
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
        else if (selected) void start(selected);
        else if (visible[0]) void start(visible[0]);
      }
      if (intent === "start" && selected) void start(selected);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [emitGlobal, onHide, pause, resume, selected, start, state.status, visible]);

  const addVisible = () => store.setQueue(addManyToQueue(state.queue, addable));

  return (
    <div className="yui-dances">
      <header className="yui-dances__hd">
        <strong>Танцы</strong>
        <span>
          <button type="button" onClick={onOpenFolder} title={t("dances.open_folder")}>
            ⌁
          </button>
          <button type="button" onClick={onScan} title={t("dances.refresh")}>
            ↻
          </button>
        </span>
      </header>
      <div className="yui-dances__tabs">
        <button
          type="button"
          className={tab === "library" ? "is-active" : ""}
          onClick={() => setTab("library")}
        >
          Библиотека
        </button>
        <button
          type="button"
          className={tab === "queue" ? "is-active" : ""}
          onClick={() => setTab("queue")}
        >
          Очередь · {state.queue.length}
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
              <span>{visible.length} танцев</span>
              <button type="button" disabled={!addable.length} onClick={addVisible}>
                ＋ В очередь видимое ({addable.length})
              </button>
            </div>
            {state.entries.length > 0 && !hasUserEntries && (
              <div className="yui-dances__foldernote">
                <span>Своих танцев пока нет — папка:</span>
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
                    <button type="button" onClick={() => store.toggleFavorite(entry.id)}>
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
                <strong>{state.entries.length ? "Ничего не найдено" : t("dances.empty")}</strong>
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
            onChange={(q: QueueItem[]) => store.setQueue(q)}
            onPlay={() => {
              store.setPlaySource("queue");
              const first = state.queue
                .map((q) => state.entries.find((x) => x.id === q.id))
                .find(Boolean);
              if (first) void start(first);
            }}
          />
        )}
      </div>
      <section className="yui-dances__player">
        <div className="yui-dances__now">
          {state.status === "playing"
            ? "Играет"
            : state.status === "paused"
              ? "Пауза"
              : selected
                ? "Выбран"
                : "Не выбран"}{" "}
          · {selected?.name ?? t("dances.select_hint")}
        </div>
        <div className="yui-dances__progress">
          <div style={{ width: `${progress}%` }} />
        </div>
        <div className="yui-dances__time">
          <span>{fmt(state.currentTime)}</span>
          <span>{fmt(duration)}</span>
        </div>
        <div className="yui-dances__transport">
          <button
            type="button"
            onClick={() =>
              store.setRepeat(
                state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off",
              )
            }
          >
            ↻ {state.repeat}
          </button>
          <button type="button" onClick={() => stepTrack(-1)}>
            ⏮
          </button>
          <button
            type="button"
            className="yui-dances__play"
            onClick={() => {
              if (state.status === "playing") void pause();
              else if (state.status === "paused") void resume();
              else if (selected) void start(selected);
              else if (visible[0]) void start(visible[0]);
            }}
          >
            {state.status === "playing"
              ? "⏸ Пауза"
              : state.status === "paused"
                ? "▶ Продолжить"
                : "▶ Старт"}
          </button>
          <button type="button" onClick={() => stepTrack(1)}>
            ⏭
          </button>
          <button type="button" onClick={() => void stop()}>
            ■
          </button>
        </div>
        <div className="yui-dances__modes">
          <button
            type="button"
            className={state.shuffle ? "is-active" : ""}
            aria-pressed={state.shuffle}
            title="Shuffle"
            onClick={() => store.setShuffle(!state.shuffle)}
          >
            🔀 Shuffle: {state.shuffle ? "вкл" : "выкл"}
          </button>
        </div>
        <label>
          Громкость{" "}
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
          Скорость{" "}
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
          <output>{state.speed.toFixed(2)}x</output>
        </label>
      </section>
    </div>
  );
};
