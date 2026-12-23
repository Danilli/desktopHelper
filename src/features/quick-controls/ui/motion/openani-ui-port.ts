/** What the Motion page needs from the OpenANI-1 host: live status, Retry, and user.json fields. */

import type { NeuroMotionConfig } from "../../../../config/user-config";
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
  /** Writes `neuro_motion` back to user.json (preserving the other fields). */
  saveConfig(next: NeuroMotionConfig): Promise<void>;
}
