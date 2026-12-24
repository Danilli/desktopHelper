/**
 * Serialized read-merge-write for one user.json section (e.g. `neuro_motion`, `springbone`).
 *
 * user.json is the source of truth for these sections; a localStorage settings store only mirrors
 * it across windows. One read-merge-write runs at a time so two quick edits (toggle + panel Save)
 * cannot lose each other, and a patch that leaves the section unchanged is skipped — mirroring a
 * value the file already holds costs no extra I/O.
 */

export interface UserSectionWriter<Patch> {
  /** Queues a read-merge-write of the section; resolves when that write settled. */
  write(patch: Patch): Promise<void>;
  /** True while any queued write is still running (readers must not adopt the file then). */
  busy(): boolean;
}

export function createUserSectionWriter<T, Patch>(deps: {
  load: () => Promise<T>;
  save: (next: T) => Promise<void>;
  /** Applies a partial edit over the freshly loaded section (nested objects merge field by field). */
  merge: (current: T, patch: Patch) => T;
  onError?: (err: unknown) => void;
}): UserSectionWriter<Patch> {
  let chain: Promise<void> = Promise.resolve();
  let running = 0;

  const writeOnce = async (patch: Patch): Promise<void> => {
    const current = await deps.load();
    const next = deps.merge(current, patch);
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    await deps.save(next);
  };

  return {
    write(patch) {
      running += 1;
      const settled = chain
        .then(() => writeOnce(patch))
        .catch((err) => {
          deps.onError?.(err);
        })
        .finally(() => {
          running -= 1;
        });
      chain = settled;
      return settled;
    },
    busy: () => running > 0,
  };
}
