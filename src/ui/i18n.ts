/**
 * Core i18n module.
 *
 * Single source for locale type, persisted locale, lookup, interpolation, and
 * subscriber notification. Dictionaries live in ./i18n/{en,ja,ko,ru}.ts.
 */

import { localStorageStore } from "../settings/persisted-store";
import en from "./i18n/en";
import ja from "./i18n/ja";
import ko from "./i18n/ko";
import ru from "./i18n/ru";

export type Locale = "en" | "ja" | "ko" | "ru";

export const DEFAULT_LOCALE: Locale = "en";

export const LOCALES: Locale[] = ["en", "ja", "ko", "ru"];

export const LOCALE_DISPLAY_NAMES: Record<Locale, string> = {
  en: "English",
  ja: "日本語",
  ko: "한국어",
  ru: "Русский",
};

const VALID_LOCALES = new Set<string>(LOCALES);

const STORAGE_KEY = "yui.locale";
const _storage = localStorageStore<string>(STORAGE_KEY);

const _dicts: Record<Locale, Record<string, string>> = { en, ja, ko, ru };

function _isValidLocale(v: unknown): v is Locale {
  return typeof v === "string" && VALID_LOCALES.has(v);
}

// Maps navigator.language to the closest supported locale for first-run detection.
function _detectLocale(): Locale {
  const lang = typeof navigator !== "undefined" ? navigator.language : "";
  if (lang.startsWith("ko")) return "ko";
  if (lang.startsWith("ja")) return "ja";
  if (lang.startsWith("ru")) return "ru";
  return DEFAULT_LOCALE;
}

// Hydrate from storage; when nothing is persisted, detect from the OS language.
function _hydrate(): Locale {
  const raw = _storage.load();
  return _isValidLocale(raw) ? raw : _detectLocale();
}

let _locale: Locale = _hydrate();

const _subscribers = new Set<(l: Locale) => void>();

export function getLocale(): Locale {
  return _locale;
}

export function setLocale(l: Locale): void {
  _locale = l;
  _storage.save(l);
  if (typeof document !== "undefined") {
    document.documentElement.lang = l;
  }
  for (const fn of _subscribers) fn(l);
}

/**
 * Re-reads the persisted locale and applies it if it changed (cross-window sync
 * via the settings bridge). Does not re-persist; notifies subscribers so hosts
 * re-render. No-op when the stored locale matches the in-memory one.
 */
export function reloadFromStorage(): void {
  const next = _hydrate();
  if (next === _locale) return;
  _locale = next;
  if (typeof document !== "undefined") {
    document.documentElement.lang = next;
  }
  for (const fn of _subscribers) fn(next);
}

/**
 * Looks up a translation key.
 * Order: dict[locale][key] → dict.en[key] → key itself. An empty string counts as missing so a
 * partially translated bundle falls back to English instead of showing a blank label.
 * If vars is provided, replaces {name}-style placeholders in the resolved value.
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const own = _dicts[_locale][key];
  const value = (own !== undefined && own !== "" ? own : _dicts.en[key]) ?? key;
  if (!vars) return value;
  return value.replace(/\{(\w+)\}/g, (match, name) => {
    const v = vars[name];
    return v !== undefined ? String(v) : match;
  });
}

/**
 * Registers a subscriber invoked on every setLocale call.
 * Returns an unsubscribe function.
 */
export function subscribe(fn: (l: Locale) => void): () => void {
  _subscribers.add(fn);
  return () => _subscribers.delete(fn);
}
