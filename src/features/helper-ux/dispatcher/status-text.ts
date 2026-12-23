/**
 * Status bubble text (spec 2.3): line 1 from the catalog, line 2 ≤ 60 chars cut in the middle,
 * tone and the seconds counter. Pure, so the timers are testable without a DOM.
 */
import type { HelperState, HelperStatusFrame } from "../../../contract/helper-events";

export type Tone = "calm" | "work" | "attention" | "alarm" | "offline";

export const STALLED_AFTER_MS = 120_000;
export const COUNTER_FROM_S = 5;
const LINE2_MAX = 60;
export const STALLED_TEXT = "Ещё работаю…";

const LINE1: Partial<Record<HelperState, string>> = {
  idle: "Свободен",
  thinking: "Думаю…",
  reading: "Читаю…",
  typing: "Пишу…",
  running: "Делаю…",
  waiting_confirmation: "Нужно ваше решение",
  success: "Готово ✓",
  error: "Не получилось",
  stopped: "СТОП: руки отключены",
  offline: "Нет связи",
};

const TONES: Partial<Record<HelperState, Tone>> = {
  idle: "calm",
  success: "calm",
  thinking: "work",
  reading: "work",
  typing: "work",
  running: "work",
  waiting_confirmation: "attention",
  error: "alarm",
  stopped: "alarm",
  offline: "offline",
};

const WORK_STATES: ReadonlySet<HelperState> = new Set(["thinking", "reading", "typing", "running"]);

export const tone = (s: HelperState): Tone => TONES[s] ?? "calm";

/** Cut in the middle to `max` chars: the start and the end (file name, domain) stay readable. */
export function truncMiddle(text: string, max = LINE2_MAX): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - (keep - head)).join("")}`;
}

export interface BubbleLines {
  line1: string;
  line2: string | null;
  /** Full line 2 for the tooltip, only when it was cut. */
  title: string | null;
  dots: boolean;
}

export function bubbleLines(s: HelperStatusFrame, now: number): BubbleLines {
  // `speaking`/`listening` are reserved and never drawn: they fall back to idle.
  const state = LINE1[s.state] ? s.state : "idle";
  const stalled = WORK_STATES.has(state) && s.turn_active && now - s.since >= STALLED_AFTER_MS;
  const raw = stalled ? STALLED_TEXT : s.context && s.context.trim() !== "" ? s.context : null;
  const cut = raw === null ? null : truncMiddle(raw);
  return {
    line1: LINE1[state] as string,
    line2: cut,
    title: raw !== null && cut !== raw ? raw : null,
    dots: WORK_STATES.has(state),
  };
}

/** Whole seconds in the current state, shown from the 5th; null when not counted. */
export function counterSeconds(s: HelperStatusFrame, now: number): number | null {
  if (!WORK_STATES.has(s.state)) return null;
  const sec = Math.floor((now - s.since) / 1000);
  return sec >= COUNTER_FROM_S ? sec : null;
}
