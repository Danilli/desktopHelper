/** user.json `springbone` ↔ localStorage store: field mapping and the serialized writer. */

import { describe, expect, it, vi } from "vitest";
import { defaultSpringboneConfig, type SpringboneConfig } from "../../config/user-config";
import { createSpringboneSettings } from "./springbone-settings";
import {
  createSpringboneUserWriter,
  springboneStoreFieldsFromConfig,
} from "./springbone-user-sync";

function config(over: Partial<SpringboneConfig> = {}): SpringboneConfig {
  return { ...defaultSpringboneConfig(), ...over };
}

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
    let disk = config({ use_authored: false, hair_tune: true });
    const save = vi.fn(async (next: SpringboneConfig) => {
      disk = next;
    });
    const writer = createSpringboneUserWriter({ load: async () => disk, save });

    await writer.write({ use_authored: true });

    expect(save).toHaveBeenCalledTimes(1);
    expect(disk).toEqual({ preset: "coat_hair", use_authored: true, hair_tune: true });
    expect(writer.busy()).toBe(false);
  });

  it("skips a write that leaves user.json unchanged (mirroring costs no I/O)", async () => {
    const disk = config({ use_authored: true });
    const save = vi.fn(async (_next: SpringboneConfig) => {});
    const writer = createSpringboneUserWriter({ load: async () => disk, save });

    await writer.write({ use_authored: true });
    await writer.write({ preset: "coat_hair", hair_tune: false });

    expect(save).not.toHaveBeenCalled();
  });

  it("serializes overlapping toggles: the later patch sees the earlier one's file", async () => {
    let disk = config();
    const order: boolean[] = [];
    const save = vi.fn(async (next: SpringboneConfig) => {
      order.push(next.use_authored);
      await new Promise<void>((r) => setTimeout(r, 5));
      disk = next;
    });
    const writer = createSpringboneUserWriter({ load: async () => disk, save });

    const first = writer.write({ use_authored: true });
    expect(writer.busy()).toBe(true);
    const second = writer.write({ use_authored: false });
    await Promise.all([first, second]);

    expect(order).toEqual([true, false]);
    expect(disk.use_authored).toBe(false);
    expect(writer.busy()).toBe(false);
  });

  it("reports a failed write to onError and keeps the queue alive for the next edit", async () => {
    let disk = config();
    const onError = vi.fn();
    const save = vi.fn(async (next: SpringboneConfig) => {
      if (next.use_authored) throw new Error("disk full");
      disk = next;
    });
    const writer = createSpringboneUserWriter({ load: async () => disk, save, onError });

    await writer.write({ use_authored: true });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(disk.use_authored).toBe(false);

    await writer.write({ hair_tune: true });
    expect(disk.hair_tune).toBe(true);
    expect(writer.busy()).toBe(false);
  });
});
