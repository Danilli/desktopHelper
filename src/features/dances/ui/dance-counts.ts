import { getLocale, t } from "../../../ui/i18n";

/** Picks one/few/many/other from the locale rules so each dictionary owns its noun forms. */
function countLabel(baseKey: string, n: number): string {
  const form = new Intl.PluralRules(getLocale()).select(n);
  return t(`${baseKey}_${form}`, { n });
}

export const danceCountLabel = (n: number): string => countLabel("dances.dance_count", n);
export const playCountLabel = (n: number): string => countLabel("dances.play_count", n);
