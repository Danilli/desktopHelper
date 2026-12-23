/** Exclusive lease over a fixed set of VRM expression keys while the neuro-face layer is active. */

export interface FaceKeyLease {
  /** Takes the keys for the face layer; no-op if the same set is already held. */
  acquire(keys: readonly string[]): void;
  /** Gives the keys back to their regular owners. */
  release(): void;
  /** True while `key` belongs to the holder. */
  isLeased(key: string): boolean;
}

export function createFaceKeyLease(): FaceKeyLease {
  const keys = new Set<string>();
  return {
    acquire(next) {
      for (const key of next) keys.add(key);
    },
    release() {
      keys.clear();
    },
    isLeased(key) {
      return keys.has(key);
    },
  };
}
