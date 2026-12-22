/** Preloads song metadata so the library shows the audio duration, not the clip duration. */
import type { DanceEntry } from "../dispatcher/dance-store";

export type DurationLoader = (audioPath: string) => Promise<number | null>;

/** Loads metadata durations concurrently; failed/Infinity/NaN metadata stays null. */
export async function withAudioDurations(
  entries: DanceEntry[],
  load: DurationLoader,
): Promise<DanceEntry[]> {
  return Promise.all(
    entries.map(async (entry) => {
      if (!entry.audioPath) return entry;
      const duration = await load(entry.audioPath).catch(() => null);
      return duration !== null && Number.isFinite(duration) && duration > 0
        ? { ...entry, durationS: duration }
        : entry;
    }),
  );
}

/** Browser loader backed by a real <audio> element; resolves null on error/timeout. */
export function createAudioDurationLoader(
  convertFileSrc: (path: string) => string,
  timeoutMs = 2500,
): DurationLoader {
  return (audioPath: string) =>
    new Promise<number | null>((resolve) => {
      const audio = new Audio(convertFileSrc(audioPath));
      audio.preload = "metadata";
      let settled = false;
      const done = (value: number | null) => {
        if (settled) return;
        settled = true;
        audio.onloadedmetadata = null;
        audio.onerror = null;
        resolve(value);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        const d = audio.duration;
        done(Number.isFinite(d) ? d : null);
      };
      audio.onerror = () => {
        clearTimeout(timer);
        done(null);
      };
    });
}
