/** The hotkeys.json accelerator type and its validation. */
import { assertValid, ConfigError, isObject } from "./shared";

/** configs/hotkeys.json — OS global-hotkey accelerators. */
export interface HotkeysConfig {
  /** Global summon input (e.g. "CmdOrCtrl+Shift+Y"). Empty string / no key = disabled. */
  summon_global: string;
  /** Global hold-to-record push-to-talk (e.g. "CmdOrCtrl+Shift+Space"). Empty string / no key = disabled. */
  push_to_talk: string;
  /** Helper UX emergency STOP (e.g. "Ctrl+Alt+Shift+S"). Present only when the file sets the key; empty = disabled. */
  helper_stop?: string;
  /** Dance window global summon. */
  dances_window?: string;
  /** Helper UX: brings the character windows back from Step aside (empty = disabled). */
  step_aside_resume?: string;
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

/** Reads `key`, falling back to its legacy `legacy` alias; undefined when neither is present. */
function pickAccelerator(
  raw: Record<string, unknown>,
  key: string,
  legacy: string,
  issues: string[],
): string | undefined {
  if (key in raw) return accelerator(raw, key, issues);
  if (legacy in raw) return accelerator(raw, legacy, issues);
  return undefined;
}

export function validateHotkeys(file: string, raw: unknown): HotkeysConfig {
  if (!isObject(raw)) throw new ConfigError(file, ["not an object"]);
  const issues: string[] = [];

  const summon_global = accelerator(raw, "summon_global", issues);
  const push_to_talk = accelerator(raw, "push_to_talk", issues);
  // Legacy aliases: a hotkeys.json written before the helper namespace names these `len_stop` and
  // `len_step_aside_resume`; the helper_* key wins when a file carries both.
  const helper_stop = pickAccelerator(raw, "helper_stop", "len_stop", issues);
  const dances_window =
    "dances_window" in raw ? accelerator(raw, "dances_window", issues) : undefined;
  const step_aside_resume = pickAccelerator(
    raw,
    "step_aside_resume",
    "len_step_aside_resume",
    issues,
  );

  const configured = [
    summon_global,
    push_to_talk,
    helper_stop ?? "",
    dances_window ?? "",
    step_aside_resume ?? "",
  ].filter(Boolean);
  const duplicates = configured.filter((key, i) => configured.indexOf(key) !== i);
  if (duplicates.length) issues.push(`hotkey_duplicate: ${[...new Set(duplicates)].join(", ")}`);

  assertValid(file, issues);
  return {
    summon_global,
    push_to_talk,
    ...(helper_stop !== undefined ? { helper_stop } : {}),
    ...(dances_window !== undefined ? { dances_window } : {}),
    ...(step_aside_resume !== undefined ? { step_aside_resume } : {}),
  };
}
