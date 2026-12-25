/** What the Motion page needs from the OpenANI-1 host: live status, Retry, and user.json fields. */

import type { NeuroMotionConfig } from "../../../../config/user-config";
import type { NeuroConfigPatch } from "../../../../settings/avatar/neuro-motion-user-sync";
import type { OpenaniUiStatus } from "../../../../settings/avatar/openani-status-store";

export interface OpenaniUiPort {
  /** Live host status mirrored from the pet window (or polled locally). */
  status: {
    get(): OpenaniUiStatus;
    subscribe(cb: (value: OpenaniUiStatus) => void): () => void;
  };
  /** Asks the pet window to restart the producer with its last start parameters. */
  retry(): void;
  /** Reads `neuro_motion` from user.json. */
  loadConfig(): Promise<NeuroMotionConfig>;
  /** Merges a field edit into `neuro_motion` in user.json (the other fields stay as stored). */
  saveConfig(patch: NeuroConfigPatch): Promise<void>;
}
