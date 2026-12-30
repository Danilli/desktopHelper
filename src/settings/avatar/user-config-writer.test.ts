/** Single user.json owner: one queue, section patches, unsupported_version blocking, skip-unchanged. */

import { describe, expect, it, vi } from "vitest";
import { defaultUserConfig, serializeUserConfig, type UserConfig } from "../../config/user-config";
import { createNeuroUserWriter } from "./neuro-motion-user-sync";
import { createSpringboneUserWriter } from "./springbone-user-sync";
import {
  createUserConfigOwner,
  UnsupportedUserConfigVersionError,
  type UserConfigMerge,
} from "./user-config-writer";

function fakeIo(initialText: string | null, delayMs = 0) {
  let disk = initialText;
  const writes: string[] = [];
  const write = vi.fn(async (json: string) => {
    if (delayMs > 0) await new Promise<void>((r) => setTimeout(r, delayMs));
    disk = json;
    writes.push(json);
  });
  return {
    io: { read: vi.fn(async () => disk), write },
    writes,
    /** Live view of the on-disk text (re-reads the closure, unlike a destructured getter). */
    current: () => disk,
  };
}

const parse = (json: string | null): UserConfig => JSON.parse(json!) as UserConfig;

describe("createUserConfigOwner", () => {
  it("writes a section patch over the fresh file and keeps every other section", async () => {
    const initial = {
      ...defaultUserConfig(),
      avatar_scale_pct: 90,
      springbone: { preset: "coat_hair", use_authored: true, hair_tune: false },
    };
    const f = fakeIo(serializeUserConfig(initial));

    const owner = createUserConfigOwner({ io: f.io });
    await owner.update((current) => ({
      ...current,
      neuro_motion: { ...current.neuro_motion, enabled: true },
    }));

    expect(f.writes).toHaveLength(1);
    const saved = parse(f.current());
    expect(saved.neuro_motion.enabled).toBe(true);
    expect(saved.avatar_scale_pct).toBe(90);
    expect(saved.springbone).toEqual({ preset: "coat_hair", use_authored: true, hair_tune: false });
  });

  it("serializes behavior + neuro_motion + springbone edits in one queue, losing none", async () => {
    const f = fakeIo(serializeUserConfig(defaultUserConfig()), 5);
    const owner = createUserConfigOwner({ io: f.io });
    const neuro = createNeuroUserWriter({ owner });
    const springbone = createSpringboneUserWriter({ owner });

    const behaviorPatch: UserConfigMerge = (current) => ({
      ...current,
      avatar_scale_pct: 80,
      reaction_rules: { "tap.head": { emotion: { id: "happy" } } },
    });

    const p1 = owner.update(behaviorPatch);
    const p2 = neuro.write({ enabled: true });
    const p3 = springbone.write({ use_authored: true });
    await Promise.all([p1, p2, p3]);

    const saved = parse(f.current());
    expect(saved.avatar_scale_pct).toBe(80);
    expect(saved.reaction_rules["tap.head"]).toEqual({ emotion: { id: "happy" } });
    expect(saved.neuro_motion.enabled).toBe(true);
    expect(saved.springbone.use_authored).toBe(true);
    expect(f.writes).toHaveLength(3);
  });

  it("skips a no-op patch (an unchanged file is not rewritten)", async () => {
    const f = fakeIo(serializeUserConfig(defaultUserConfig()));
    const owner = createUserConfigOwner({ io: f.io });

    await owner.update((current) => ({ ...current }));

    expect(f.writes).toHaveLength(0);
  });

  it("keeps the queue alive after a failed write", async () => {
    const f = fakeIo(serializeUserConfig(defaultUserConfig()));
    let calls = 0;
    const original = f.io.write;
    f.io.write = vi.fn(async (json: string) => {
      calls += 1;
      if (calls === 1) throw new Error("disk full");
      await original(json);
    });
    const owner = createUserConfigOwner({ io: f.io });

    await expect(owner.update((c) => ({ ...c, avatar_scale_pct: 80 }))).rejects.toThrow(
      "disk full",
    );
    await owner.update((c) => ({ ...c, springbone: { ...c.springbone, use_authored: true } }));

    const saved = parse(f.current());
    expect(saved.avatar_scale_pct).toBe(defaultUserConfig().avatar_scale_pct); // first write failed
    expect(saved.springbone.use_authored).toBe(true); // second write landed
  });

  describe("unsupported_version", () => {
    const NEWER = '{"version": 99, "avatar_scale_pct": 100}';

    it("blocks the owner update and surfaces the version to the caller", async () => {
      const f = fakeIo(NEWER);
      const owner = createUserConfigOwner({ io: f.io });

      await expect(owner.update((c) => ({ ...c, avatar_scale_pct: 80 }))).rejects.toMatchObject({
        name: "UnsupportedUserConfigVersionError",
        version: 99,
      });
      expect(f.writes).toHaveLength(0);
      expect(f.current()).toBe(NEWER);
    });

    it("reports unsupported_version via onError for neuro and springbone, never writing", async () => {
      const f = fakeIo(NEWER);
      const owner = createUserConfigOwner({ io: f.io });
      const neuroOnError = vi.fn();
      const springOnError = vi.fn();
      const neuro = createNeuroUserWriter({ owner, onError: neuroOnError });
      const springbone = createSpringboneUserWriter({ owner, onError: springOnError });

      await neuro.write({ enabled: true });
      await springbone.write({ use_authored: true });

      expect(f.writes).toHaveLength(0);
      expect(f.current()).toBe(NEWER);
      expect(neuroOnError).toHaveBeenCalledTimes(1);
      expect(springOnError).toHaveBeenCalledTimes(1);
      expect(neuroOnError.mock.calls[0]![0]).toBeInstanceOf(UnsupportedUserConfigVersionError);
      expect(springOnError.mock.calls[0]![0]).toBeInstanceOf(UnsupportedUserConfigVersionError);
    });
  });
});
