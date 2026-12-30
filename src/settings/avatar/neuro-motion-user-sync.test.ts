/** user.json `neuro_motion` ↔ localStorage store: field mapping and the section writer. */

import { describe, expect, it, vi } from "vitest";
import {
  defaultNeuroMotionConfig,
  defaultUserConfig,
  type NeuroMotionConfig,
  serializeUserConfig,
  type UserConfig,
} from "../../config/user-config";
import { createNeuroMotionSettings } from "./neuro-motion-settings";
import { createNeuroUserWriter, neuroStoreFieldsFromConfig } from "./neuro-motion-user-sync";
import { createUserConfigOwner } from "./user-config-writer";

function config(over: Partial<NeuroMotionConfig> = {}): NeuroMotionConfig {
  return {
    ...defaultNeuroMotionConfig(),
    ...over,
    fidelity: { ...defaultNeuroMotionConfig().fidelity, ...(over.fidelity ?? {}) },
  };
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
    const { owner, save, getDisk } = ownerWith({
      ...defaultUserConfig(),
      neuro_motion: config({ fidelity: { face: true, gestures: true, speech: true } }),
    });
    const writer = createNeuroUserWriter({ owner });

    await writer.write({ enabled: true });
    await writer.write({ fidelity: { speech: false } });
    await writer.write({ motion_preset: "weight-shift" });

    expect(save).toHaveBeenCalledTimes(3);
    const disk = parse(getDisk());
    expect(disk.neuro_motion.enabled).toBe(true);
    expect(disk.neuro_motion.fidelity).toEqual({ face: true, gestures: true, speech: false });
    expect(disk.neuro_motion.motion_preset).toBe("weight-shift");
    // Untouched fields stay as the file had them.
    expect(disk.neuro_motion.program).toBe(defaultNeuroMotionConfig().program);
    expect(disk.neuro_motion.timing).toEqual(defaultNeuroMotionConfig().timing);
    expect(writer.busy()).toBe(false);
  });

  it("skips a write that leaves user.json unchanged (mirroring costs no I/O)", async () => {
    const { owner, save } = ownerWith({
      ...defaultUserConfig(),
      neuro_motion: config({ enabled: true }),
    });
    const writer = createNeuroUserWriter({ owner });

    await writer.write({ enabled: true });
    await writer.write({ enabled: true, fidelity: { face: true } });

    expect(save).not.toHaveBeenCalled();
  });

  it("serializes overlapping edits: the later patch sees the earlier one's file", async () => {
    let disk = serializeUserConfig(defaultUserConfig());
    const order: string[] = [];
    const save = vi.fn(async (json: string) => {
      order.push(parse(json).neuro_motion.enabled ? "on" : "off");
      await new Promise<void>((r) => setTimeout(r, 5));
      disk = json;
    });
    const io = { read: vi.fn(async () => disk), write: save };
    const owner = createUserConfigOwner({ io });
    const writer = createNeuroUserWriter({ owner });

    // Toggle on and then a preset change before the first write lands.
    const first = writer.write({ enabled: true });
    expect(writer.busy()).toBe(true);
    const second = writer.write({ motion_preset: "lively" });
    await Promise.all([first, second]);

    expect(order).toEqual(["on", "on"]);
    const result = parse(disk);
    expect(result.neuro_motion.enabled).toBe(true);
    expect(result.neuro_motion.motion_preset).toBe("lively");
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
    const writer = createNeuroUserWriter({ owner, onError });

    await writer.write({ enabled: true });
    expect(onError).toHaveBeenCalledTimes(1);

    await writer.write({ motion_preset: "lively" });
    expect(parse(disk).neuro_motion.motion_preset).toBe("lively");
    expect(writer.busy()).toBe(false);
  });
});
