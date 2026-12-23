/** `configs/len.json` — Len UX client switches (GR-P0-7). */

import { assertValid, ConfigError, isObject } from "./shared";

export interface LenConfig {
  /**
   * Send `hello.resume` and drop a repeated `len.result` by `result_id` (GR-P0-7 R3).
   * Default true; false keeps the pre-resume client behavior (rollback switch).
   */
  resume: boolean;
}

const DEFAULT_RESUME = true;

export function validateLen(file: string, raw: unknown): LenConfig {
  if (!isObject(raw)) throw new ConfigError(file, ["not an object"]);
  const issues: string[] = [];
  const resume = raw.resume ?? DEFAULT_RESUME;
  if (typeof resume !== "boolean") issues.push("resume must be a boolean");
  assertValid(file, issues);
  return { resume: resume as boolean };
}
