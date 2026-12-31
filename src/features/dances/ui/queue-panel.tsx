import { type FC, useState } from "react";
import { t } from "../../../ui/i18n";
import type { DanceEntry } from "../dispatcher/dance-store";
import type { QueueItem } from "../dispatcher/queue";
import { moveQueueItem, removeFromQueue, setQueuePlays } from "../dispatcher/queue";
import { danceCountLabel, playCountLabel } from "./dance-counts";

interface Props {
  queue: QueueItem[];
  entries: DanceEntry[];
  selected: string | null;
  /** AC-131: shuffle is a queue-only setting and lives in this header. */
  shuffle: boolean;
  onToggleShuffle(): void;
  onChange(q: QueueItem[]): void;
  onPlay(): void;
}
export const QueuePanel: FC<Props> = ({
  queue,
  entries,
  selected,
  shuffle,
  onToggleShuffle,
  onChange,
  onPlay,
}) => {
  const [armed, setArmed] = useState(false);
  const total = queue.reduce((n, q) => n + q.plays, 0);
  const name = (id: string) => entries.find((e) => e.id === id)?.name ?? id;
  const clear = () => {
    if (!armed) {
      setArmed(true);
      setTimeout(() => setArmed(false), 3000);
    } else {
      onChange([]);
      setArmed(false);
    }
  };
  return (
    <div className="yui-dances__queue-panel">
      <div className="yui-dances__listbar yui-dances__queue-head">
        <span>
          {danceCountLabel(queue.length)} · {playCountLabel(total)}
        </span>
        <button
          type="button"
          className={`yui-dances__shuffle${shuffle ? " is-active" : ""}`}
          aria-pressed={shuffle}
          aria-label={t("dances.shuffle")}
          onClick={onToggleShuffle}
        >
          🔀 {t("dances.shuffle")}: {shuffle ? t("dances.on") : t("dances.off")}
        </button>
      </div>
      {queue.length === 0 ? (
        <div className="yui-dances__zero">
          <strong>{t("dances.queue_empty")}</strong>
          <span>{t("dances.queue_empty_hint")}</span>
        </div>
      ) : (
        <ul className="yui-dances__list">
          {queue.map((q, i) => (
            <li className={`yui-dances__qrow${selected === q.id ? " is-selected" : ""}`} key={q.id}>
              <span className="yui-dances__qidx">{i + 1}</span>
              <span className="yui-dances__qname">{name(q.id)}</span>
              <span className="yui-dances__stepper">
                <button
                  type="button"
                  aria-label={t("dances.queue_plays_less")}
                  disabled={q.plays <= 1}
                  onClick={() => onChange(setQueuePlays(queue, q.id, q.plays - 1))}
                >
                  −
                </button>
                <span>×{q.plays}</span>
                <button
                  type="button"
                  aria-label={t("dances.queue_plays_more")}
                  disabled={q.plays >= 9}
                  onClick={() => onChange(setQueuePlays(queue, q.id, q.plays + 1))}
                >
                  +
                </button>
              </span>
              <button
                type="button"
                aria-label={t("dances.queue_move_up")}
                disabled={i === 0}
                onClick={() => onChange(moveQueueItem(queue, q.id, -1))}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={t("dances.queue_move_down")}
                disabled={i === queue.length - 1}
                onClick={() => onChange(moveQueueItem(queue, q.id, 1))}
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={t("dances.queue_remove")}
                onClick={() => onChange(removeFromQueue(queue, q.id))}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="yui-dances__actbar">
        <button type="button" disabled={!queue.length} onClick={onPlay}>
          ▶ {t("dances.play_queue")}
        </button>
        <button type="button" disabled={!queue.length} onClick={clear}>
          {armed ? t("dances.clear_confirm") : t("dances.clear")}
        </button>
      </div>
    </div>
  );
};
