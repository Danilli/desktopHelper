/**
 * Single owner of `<app_data>/configs/user.json` — one serialized queue for ALL writes.
 *
 * Three writers used to touch user.json through three independent queues (the «Поведение» tab's
 * full-file save, the neuro_motion writer and the springbone writer), so interleaved read→write
 * pairs could drop each other's edits and a newer-version file was not blocked consistently. This
 * module is the one place that reads, parses, merges and writes the file; the three writers are
 * thin section patches on top of it.
 *
 * Every update runs inside one promise chain: read the raw text, parse it, merge the patch into the
 * fresh config, serialize and write — so a patch always sees the result of the patch before it. A
 * patch that leaves the file unchanged is not rewritten; a failed write (or a blocked
 * unsupported_version) does not break the queue.
 */

import {
  defaultUserConfig,
  parseUserConfigText,
  serializeUserConfig,
  type UserConfig,
  type UserConfigIo,
} from "../../config/user-config";

/** Raised when user.json was written by a newer YUI: every write is blocked, the file is untouched. */
export class UnsupportedUserConfigVersionError extends Error {
  readonly version: number;
  constructor(version: number) {
    super(`user.json was written by a newer YUI (version ${version}); write blocked`);
    this.name = "UnsupportedUserConfigVersionError";
    this.version = version;
  }
}

/** A patch applied to the freshly-read config inside the queue. */
export type UserConfigMerge = (current: UserConfig) => UserConfig;

export interface UserConfigOwner {
  /**
   * Queues a read-merge-write of user.json. Resolves when the write settled (or was skipped as
   * unchanged); rejects on unsupported_version or an I/O failure, without breaking the queue for
   * the edits queued after it.
   */
  update(merge: UserConfigMerge): Promise<void>;
  /** True while any queued update is still running (readers must not adopt the file then). */
  busy(): boolean;
}

export function createUserConfigOwner(deps: { io: UserConfigIo }): UserConfigOwner {
  const { io } = deps;
  let chain: Promise<void> = Promise.resolve();
  let running = 0;

  const updateOnce = async (merge: UserConfigMerge): Promise<void> => {
    const raw = await io.read();
    const parsed = parseUserConfigText(raw);
    if (parsed.kind === "unsupported_version") {
      // The «Поведение» UI promises to block saving a file from a newer YUI; enforce it atomically
      // here for every writer, not just for the save that happens to check the status first.
      throw new UnsupportedUserConfigVersionError(parsed.version);
    }
    // invalid / missing file: saving is allowed on top of defaults (Rust moves the old file to .bak).
    const base = parsed.kind === "ok" ? parsed.config : defaultUserConfig();
    const next = merge(base);
    // An unchanged file is not rewritten (mirroring a value the file already holds costs no I/O).
    if (serializeUserConfig(next) === serializeUserConfig(base)) return;
    await io.write(serializeUserConfig(next));
  };

  return {
    update(merge) {
      running += 1;
      const attempt = chain.then(() => updateOnce(merge));
      // The queue keeps running past any failure; the caller still sees the rejection (a section
      // writer routes it to onError, the «Поведение» save lets it reach the page's error line).
      chain = attempt
        .catch(() => {})
        .finally(() => {
          running -= 1;
        });
      return attempt;
    },
    busy: () => running > 0,
  };
}
