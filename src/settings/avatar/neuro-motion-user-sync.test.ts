/** user.json `neuro_motion` ↔ localStorage store: field mapping and the serialized writer. */

import { describe, expect, it, vi } from "vitest";
import { defaultNeuroMotionConfig, type NeuroMotionConfig } from "../../config/user-config";
import { createNeuroMotionSettings } from "./neuro-motion-settings";
import { createNeuroUserWriter, neuroStoreFieldsFromConfig } from "./neuro-motion-user-sync";

function config(over: Partial<NeuroMotionConfig> = {}): NeuroMotionConfig {
  return {
    ...defaultNeuroMotionConfig(),
    ...over,
    fidelity: { ...defaultNeuroMotionConfig().fidelity, ...(over.fidelity ?? {}) },
  };
}

describe("neuroStoreFieldsFromConfig", () => {
  it("maps enabled, preset and the three fidelity switches into the store shape", () => {
    const fields = neuroStoreFieldsFromConfig(
      config({
        enabled: true,
        motion_preset: "lively",
        fidelity: { face: true, gestures: false, speech: true },
      }),
    );
    expect(fields).toEqual({
      enabled: true,
      motion_preset: "lively",
      face: true,
      gestures: false,
      speech: true,
    });
    const store = createNeuroMotionSettings({ storage: { load: () => null, save: () => {} } });
    store.apply(fields);
    expect(store.get()).toEqual({
      enabled: true,
      motion_preset: "lively",
      face: true,
      gestures: false,
      speech: true,
    });
  });
});

describe("createNeuroUserWriter", () => {
  it("merges a patch over the fresh file, field by field for fidelity", async () => {
    let disk = config({ fidelity: { face: true, gestures: true, speech: true } });
    const save = vi.fn(async (next: NeuroMotionConfig) => {
      disk = next;
    });
    const writer = createNeuroUserWriter({
      load: async () => disk,
      save,
    });

    await writer.write({ enabled: true });
    await writer.write({ fidelity: { speech: false } });
    await writer.write({ motion_preset: "weight-shift" });

    expect(save).toHaveBeenCalledTimes(3);
    expect(disk.enabled).toBe(true);
    expect(disk.fidelity).toEqual({ face: true, gestures: true, speech: false });
    expect(disk.motion_preset).toBe("weight-shift");
    // Untouched fields stay as the file had them.
    expect(disk.program).toBe(defaultNeuroMotionConfig().program);
    expect(disk.timing).toEqual(defaultNeuroMotionConfig().timing);
    expect(writer.busy()).toBe(false);
  });

  it("skips a write that leaves user.json unchanged (mirroring costs no I/O)", async () => {
    const disk = config({ enabled: true });
    const save = vi.fn(async (_next: NeuroMotionConfig) => {});
    const writer = createNeuroUserWriter({ load: async () => disk, save });

    await writer.write({ enabled: true });
    await writer.write({ enabled: true, fidelity: { face: true } });

    expect(save).not.toHaveBeenCalled();
  });

  it("serializes overlapping edits: the later patch sees the earlier one's file", async () => {
    let disk = config();
    const order: string[] = [];
    const save = vi.fn(async (next: NeuroMotionConfig) => {
      order.push(next.enabled ? "on" : "off");
      await new Promise<void>((r) => setTimeout(r, 5));
      disk = next;
    });
    const writer = createNeuroUserWriter({ load: async () => disk, save });

    // Toggle on and then a preset change before the first write lands.
    const first = writer.write({ enabled: true });
    expect(writer.busy()).toBe(true);
    const second = writer.write({ motion_preset: "lively" });
    await Promise.all([first, second]);

    expect(order).toEqual(["on", "on"]);
    expect(disk.enabled).toBe(true);
    expect(disk.motion_preset).toBe("lively");
    expect(writer.busy()).toBe(false);
  });

  it("reports a failed write to onError and keeps the queue alive for the next edit", async () => {
    let disk = config();
    const onError = vi.fn();
    const save = vi.fn(async (next: NeuroMotionConfig) => {
      if (next.enabled) throw new Error("disk full");
      disk = next;
    });
    const writer = createNeuroUserWriter({ load: async () => disk, save, onError });

    await writer.write({ enabled: true });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(disk.enabled).toBe(false);

    await writer.write({ motion_preset: "lively" });
    expect(disk.motion_preset).toBe("lively");
    expect(writer.busy()).toBe(false);
  });
});
