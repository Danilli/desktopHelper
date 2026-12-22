/** The hotkeys.json accelerator type and its validation. */
import { assertValid, ConfigError, isObject } from "./shared";

/** configs/hotkeys.json — OS global-hotkey accelerators. */
export interface HotkeysConfig {
  /** Global summon input (e.g. "CmdOrCtrl+Shift+Y"). Empty string / no key = disabled. */
  summon_global: string;
  /** Global hold-to-record push-to-talk (e.g. "CmdOrCtrl+Shift+Space"). Empty string / no key = disabled. */
  push_to_talk: string;
  /** Len UX emergency STOP (e.g. "Ctrl+Alt+Shift+S"). Present only when the file sets the key; empty = disabled. */
  len_stop?: string;
  /** Dance window global summon. */
  dances_window?: string;
  /** Len UX: brings the character windows back from Step aside (empty = disabled). */
  len_step_aside_resume?: string;
}

function accelerator(raw: Record<string, unknown>, key: string, issues: string[]): string {
  const v = raw[key];
  if (v === undefined || v === "") {
    // Missing key / empty string = disabled.
    return "";
  }
  if (typeof v !== "string") {
    issues.push(`${key} must be a string (got: ${JSON.stringify(v)})`);
    return "";
  }
  // Accelerator syntax validation is the plugin/OS's job at registration time — pass here (fail-soft).
  return v;
}

export function validateHotkeys(file: string, raw: unknown): HotkeysConfig {
  if (!isObject(raw)) throw new ConfigError(file, ["not an object"]);
  const issues: string[] = [];

  const summon_global = accelerator(raw, "summon_global", issues);
  const push_to_talk = accelerator(raw, "push_to_talk", issues);
  const len_stop = "len_stop" in raw ? accelerator(raw, "len_stop", issues) : undefined;
  const dances_window = "dances_window" in raw ? accelerator(raw, "dances_window", issues) : undefined;
  const len_step_aside_resume =
    "len_step_aside_resume" in raw ? accelerator(raw, "len_step_aside_resume", issues) : undefined;

  const configured = [
    summon_global,
    push_to_talk,
    len_stop ?? "",
    dances_window ?? "",
    len_step_aside_resume ?? "",
  ].filter(Boolean);
  const duplicates = configured.filter((key, i) => configured.indexOf(key) !== i);
  if (duplicates.length) issues.push(`hotkey_duplicate: ${[...new Set(duplicates)].join(", ")}`);

  assertValid(file, issues);
  return {
    summon_global,
    push_to_talk,
    ...(len_stop !== undefined ? { len_stop } : {}),
    ...(dances_window !== undefined ? { dances_window } : {}),
    ...(len_step_aside_resume !== undefined ? { len_step_aside_resume } : {}),
  };
}
