/** Reseeds untouched built-in cues when the display language changes. */
import { getLocale, type Locale, subscribe as subscribeLocale } from "../../ui/i18n";
import { type CueLocale, toCueLocale } from "../../settings/cues/cue-list-settings";

interface CueLocaleStore {
  syncLocale(next: CueLocale): void;
}

/** Reseeds the built-in cues left in another language: once now, then on each display-language change. */
export function wireCueLocaleSync(stores: {
  proactiveSettings: CueLocaleStore;
  scheduleSettings: CueLocaleStore;
}): () => void {
  const sync = (locale: Locale): void => {
    const cueLocale = toCueLocale(locale);
    stores.proactiveSettings.syncLocale(cueLocale);
    stores.scheduleSettings.syncLocale(cueLocale);
  };
  sync(getLocale());
  return subscribeLocale(sync);
}
