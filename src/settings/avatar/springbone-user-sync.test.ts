/** user.json `springbone` ↔ localStorage store: field mapping and the section writer. */

import { describe, expect, it, vi } from "vitest";
import {
  defaultSpringboneConfig,
  defaultUserConfig,
  type SpringboneConfig,
  serializeUserConfig,
  type UserConfig,
} from "../../config/user-config";
import { createSpringboneSettings } from "./springbone-settings";
import {
  createSpringboneUserWriter,
  springboneStoreFieldsFromConfig,
} from "./springbone-user-sync";
import { createUserConfigOwner } from "./user-config-writer";

function config(over: Partial<SpringboneConfig> = {}): SpringboneConfig {
  return { ...defaultSpringboneConfig(), ...over };
}

/** An owner over an in-memory user.json whose write is a spy. */
function ownerWith(initial: UserConfig) {
  let disk = serializeUserConfig(initial);
  const save = vi.fn(async (json: string) => {
    disk = json;
  });
  const io = { read: vi.fn(async () => disk), write: save };
  return { owner: createUserConfigOwner({ io }), save, getDisk: () => disk };
}

const parse = (json: string): UserConfig => JSON.parse(json) as UserConfig;

describe("springboneStoreFieldsFromConfig", () => {
  it("maps use_authored and hair_tune into the store shape", () => {
    const fields = springboneStoreFieldsFromConfig(config({ use_authored: true, hair_tune: true }));
    expect(fields).toEqual({ use_authored: true, hair_tune: true });
    const store = createSpringboneSettings({ storage: { load: () => null, save: () => {} } });
    store.apply(fields);
    expect(store.get()).toEqual({ use_authored: true, hair_tune: true });
  });
});

describe("createSpringboneUserWriter", () => {
  it("merges a patch over the fresh file without wiping preset or the other switch", async () => {
    const { owner, save, getDisk } = ownerWith({
      ...defaultUserConfig(),
      springbone: config({ use_authored: false, hair_tune: true }),
    });
    const writer = createSpringboneUserWriter({ owner });

    await writer.write({ use_authored: true });

    expect(save).toHaveBeenCalledTimes(1);
    expect(parse(getDisk()).springbone).toEqual({
      preset: "coat_hair",
      use_authored: true,
      hair_tune: true,
    });
    expect(writer.busy()).toBe(false);
  });

  it("skips a write that leaves user.json unchanged (mirroring costs no I/O)", async () => {
    const { owner, save } = ownerWith({
      ...defaultUserConfig(),
      springbone: config({ use_authored: true }),
    });
    const writer = createSpringboneUserWriter({ owner });

    await writer.write({ use_authored: true });
    await writer.write({ preset: "coat_hair", hair_tune: false });

    expect(save).not.toHaveBeenCalled();
  });

  it("serializes overlapping toggles: the later patch sees the earlier one's file", async () => {
    let disk = serializeUserConfig(defaultUserConfig());
    const order: boolean[] = [];
    const save = vi.fn(async (json: string) => {
      order.push(parse(json).springbone.use_authored);
      await new Promise<void>((r) => setTimeout(r, 5));
      disk = json;
    });
    const io = { read: vi.fn(async () => disk), write: save };
    const owner = createUserConfigOwner({ io });
    const writer = createSpringboneUserWriter({ owner });

    const first = writer.write({ use_authored: true });
    expect(writer.busy()).toBe(true);
    const second = writer.write({ use_authored: false });
    await Promise.all([first, second]);

    expect(order).toEqual([true, false]);
    expect(parse(disk).springbone.use_authored).toBe(false);
    expect(writer.busy()).toBe(false);
  });

  it("reports a failed write to onError and keeps the queue alive for the next edit", async () => {
    let disk = serializeUserConfig(defaultUserConfig());
    const onError = vi.fn();
    let calls = 0;
    const save = vi.fn(async (json: string) => {
      calls += 1;
      if (calls === 1) throw new Error("disk full");
      disk = json;
    });
    const io = { read: vi.fn(async () => disk), write: save };
    const owner = createUserConfigOwner({ io });
    const writer = createSpringboneUserWriter({ owner, onError });

    await writer.write({ use_authored: true });
    expect(onError).toHaveBeenCalledTimes(1);

    await writer.write({ hair_tune: true });
    expect(parse(disk).springbone.hair_tune).toBe(true);
    expect(writer.busy()).toBe(false);
  });
});
