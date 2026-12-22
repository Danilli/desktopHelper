/** Scanner adapter for the Rust dance catalog. */
import { invoke } from "@tauri-apps/api/core";
import type { DanceEntry } from "../dispatcher/dance-store";

export interface DanceScanResult {
  folder: string;
  vrmaFiles: string[];
  audioFiles: string[];
  entries?: DanceEntry[];
  skipped?: Array<{ file: string; reason: string }>;
  clipDurations?: Record<string, number>;
}

/** §5.7 names (data labels; i18n mirrors them with `·` for i18n-wording). */
export const BUILTIN_LABELS: Record<string, string> = {
  dance_01: "Танец 01 — Оборот",
  dance_02: "Танец 02 — Частый",
  dance_03: "Танец 03 — Спокойный",
  dance_04: "Танец 04 — Поворот",
  dance_05: "Танец 05 — Короткий",
  dance_06: "Танец 06 — Разворот",
  dance_07: "Танец 07 — Медленный",
  dance_08: "Танец 08 — Тихий",
  dance_09: "Танец 09 — Ритмичный",
  dance_10: "Танец 10 — Ритмичный оборот",
  dance_11: "Танец 11 — Долгий переход",
  dance_12: "Танец 12 — Быстрый",
  dance_13: "Танец 13 — Долгий с оборотом",
};

/** §5.7 clip durations: fallback when the bundled VRMA has no accessor max. */
export const BUILTIN_DURATIONS: Record<string, number> = {
  dance_01: 14.17,
  dance_02: 1.3,
  dance_03: 3.8,
  dance_04: 2.23,
  dance_05: 1.67,
  dance_06: 2.37,
  dance_07: 4.97,
  dance_08: 2.3,
  dance_09: 4.43,
  dance_10: 21.73,
  dance_11: 27.3,
  dance_12: 6.3,
  dance_13: 19.6,
};

const BUILTIN_STEM = /^dance_(0[1-9]|1[0-3])$/i;

export function stemToName(stem: string): string {
  return stem
    .replace(/[-_]+/g, " ")
    .replace(/(^|\s)(\p{L})/gu, (_, p: string, c: string) => p + c.toLocaleUpperCase())
    .trim();
}

export function pathStem(p: string): string {
  const b = p.replace(/\\/g, "/").split("/").pop() ?? p;
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(0, i) : b;
}

function dirOf(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const i = norm.lastIndexOf("/");
  return (i >= 0 ? norm.slice(0, i) : "").toLocaleLowerCase();
}

function isBundledMotionPath(p: string): boolean {
  return p.replace(/\\/g, "/").toLocaleLowerCase().includes("/motions/");
}

function audioFor(files: string[], vrmaPath: string, stem: string): string | null {
  const lower = stem.toLocaleLowerCase();
  const sameDir = dirOf(vrmaPath);
  // Pair only in the VRMA's own folder; .mp3 wins over .ogg (S4).
  const matches = files.filter(
    (a) => pathStem(a).toLocaleLowerCase() === lower && dirOf(a) === sameDir,
  );
  return (
    matches.find((a) => a.toLocaleLowerCase().endsWith(".mp3")) ??
    matches.find((a) => a.toLocaleLowerCase().endsWith(".ogg")) ??
    matches[0] ??
    null
  );
}

function builtinNumber(stem: string): number {
  return Number(stem.slice(6));
}

export function buildEntries(result: DanceScanResult): DanceEntry[] {
  if (result.entries) return result.entries;
  const raw = result.vrmaFiles.map((vrmaPath) => {
    const stem = pathStem(vrmaPath);
    const key = stem.toLocaleLowerCase();
    const builtin = BUILTIN_STEM.test(key) && isBundledMotionPath(vrmaPath);
    return {
      id: `${builtin ? "builtin" : "user"}:${stem}`,
      source: builtin ? ("builtin" as const) : ("user" as const),
      stem,
      name: builtin ? (BUILTIN_LABELS[key] ?? stemToName(stem)) : stemToName(stem),
      vrmaPath,
      audioPath: builtin ? null : audioFor(result.audioFiles, vrmaPath, stem),
      durationS: null,
      clipDurationS: builtin
        ? (BUILTIN_DURATIONS[key] ?? result.clipDurations?.[vrmaPath] ?? null)
        : (result.clipDurations?.[vrmaPath] ?? null),
      _key: key,
    };
  });

  // AC-67: a user file shadows the bundled dance with the same stem.
  const userStems = new Set(raw.filter((e) => e.source === "user").map((e) => e._key));
  const visible = raw.filter((e) => !(e.source === "builtin" && userStems.has(e._key)));
  const users = visible
    .filter((e) => e.source === "user")
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const builtins = visible
    .filter((e) => e.source === "builtin")
    .sort((a, b) => builtinNumber(a.stem) - builtinNumber(b.stem));
  return [...users, ...builtins].map(({ _key: _drop, ...entry }) => entry);
}

export async function scanDances(): Promise<{
  entries: DanceEntry[];
  folder: string;
  skipped: Array<{ file: string; reason: string }>;
}> {
  const result = await invoke<DanceScanResult>("scan_dances");
  return { entries: buildEntries(result), folder: result.folder, skipped: result.skipped ?? [] };
}
