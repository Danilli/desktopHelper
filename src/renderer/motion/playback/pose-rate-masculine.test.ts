/** Pose rate formula (106 M5/R-3, AC-146/147) and masculine pool selection (106 M2/M3, AC-143/144). */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { validateMotions } from "../../../config/validators/motions";
import type { MotionRegistry } from "../../../contract";
import { createMotionController, poseRateCycles, scaleCycles } from "./motion-controller";

const poolRegistry: MotionRegistry = {
  idle: {
    vrma_path: "/motions/calm.vrma",
    variants: ["/motions/calm.vrma", "/motions/idle_04.vrma"],
    masculine_variants: ["/motions/masculine_idle_01.vrma", "/motions/masculine_idle_02.vrma"],
    variant_policy: "random",
    pingpong: true,
    loop_cycles: [1, 3],
    kind: "ambient",
    loop: true,
    priority: 0,
    interrupt_policy: "replace",
    grounded: true,
  },
  window_sit: {
    vrma_path: "/motions/sit_01.vrma",
    variants: ["/motions/sit_01.vrma", "/motions/sit_02.vrma"],
    variant_policy: "random",
    pingpong: true,
    loop_cycles: [1, 3],
    cycle_dwell_ms: 0,
    kind: "state",
    loop: true,
    priority: 55,
    interrupt_policy: "replace",
  },
  dance: {
    vrma_path: "/motions/dance_01.vrma",
    variants: ["/motions/dance_01.vrma", "/motions/dance_02.vrma"],
    masculine_variants: ["/motions/masculine_dance_01.vrma", "/motions/masculine_dance_02.vrma"],
    variant_policy: "random",
    kind: "oneshot",
    loop: false,
    priority: 70,
    interrupt_policy: "replace",
  },
};

/** rng that walks a fixed sequence (loops when exhausted). */
function seqRng(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length] as number;
}

describe("pose rate cycles (106 M5)", () => {
  it("rate 1.0 leaves the draw unchanged", () => {
    for (const v of [0, 0.34, 0.67, 0.99]) {
      expect(poseRateCycles(1, 3, 1.0, () => v)).toBe(1 + Math.floor(v * 3));
    }
  });

  it("rate 2.0 halves the cycles: {1,2,3} → {1,2}", () => {
    const rng = seqRng([0, 0.4, 0.9]);
    expect([
      poseRateCycles(1, 3, 2.0, rng),
      poseRateCycles(1, 3, 2.0, rng),
      poseRateCycles(1, 3, 2.0, rng),
    ]).toEqual([1, 1, 2]);
  });

  it("rate 0.5 doubles the cycles: {1,2,3} → {2,4,6}", () => {
    const rng = seqRng([0, 0.4, 0.9]);
    expect([
      poseRateCycles(1, 3, 0.5, rng),
      poseRateCycles(1, 3, 0.5, rng),
      poseRateCycles(1, 3, 0.5, rng),
    ]).toEqual([2, 4, 6]);
  });

  it("never returns fewer than 1 cycle", () => {
    expect(scaleCycles(1, 2.0)).toBe(1);
    expect(scaleCycles(1, 10)).toBe(1);
  });

  it("controller: idle loop_reps = 2n scaled by pose_rate.idle", () => {
    // rng 0 → raw 1; rate 0.5 → n 2 → loop_reps 4.
    const slow = createMotionController(poolRegistry, {
      rng: () => 0,
      poseRate: { idle: 0.5, sit: 1 },
    });
    expect(slow.resolve({ id: "idle" })!.loop_reps).toBe(4);

    // rng 0.99 → raw 3; rate 2.0 → n 2 (round(1.5)) → loop_reps 4.
    const fast = createMotionController(poolRegistry, {
      rng: () => 0.99,
      poseRate: { idle: 2.0, sit: 1 },
    });
    expect(fast.resolve({ id: "idle" })!.loop_reps).toBe(4);

    // rate 1.0 matches the unscaled draw.
    const base = createMotionController(poolRegistry, { rng: () => 0.99 });
    expect(base.resolve({ id: "idle" })!.loop_reps).toBe(6);
  });

  it("controller: window_sit uses pose_rate.sit and scales cycle_dwell_ms", () => {
    const mc = createMotionController(poolRegistry, {
      rng: () => 0,
      poseRate: { idle: 1, sit: 0.5 },
    });
    const sit = mc.resolve({ id: "window_sit" })!;
    expect(sit.loop_reps).toBe(4);

    const fast = createMotionController(poolRegistry, {
      rng: () => 0.99,
      poseRate: { idle: 1, sit: 2.0 },
    });
    expect(fast.resolve({ id: "window_sit" })!.loop_reps).toBe(4);

    // cycle_dwell_ms 600 at rate 0.5 → 1200; at 2.0 → 300.
    const dwellReg: MotionRegistry = {
      idle: {
        ...poolRegistry.idle,
        loop_cycles: [1, 1],
        cycle_dwell_ms: 600,
      },
    };
    const slow = createMotionController(dwellReg, {
      rng: () => 0,
      poseRate: { idle: 0.5, sit: 1 },
    });
    expect(slow.resolve({ id: "idle" })!.cycle_dwell_ms).toBe(1200);
    const fastDwell = createMotionController(dwellReg, {
      rng: () => 0,
      poseRate: { idle: 2.0, sit: 1 },
    });
    expect(fastDwell.resolve({ id: "idle" })!.cycle_dwell_ms).toBe(300);
  });

  it("controller: other motions ignore pose_rate", () => {
    const mc = createMotionController(poolRegistry, {
      rng: () => 0,
      poseRate: { idle: 2.0, sit: 2.0 },
    });
    const dance = mc.resolve({ id: "dance" })!;
    expect(dance.cycle_dwell_ms).toBe(0);
    expect(dance.loop_reps).toBe(0); // oneshot, not pingpong
  });

  it("setPoseRate applies on the next resolve without recreating the controller", () => {
    const mc = createMotionController(poolRegistry, {
      rng: () => 0,
      poseRate: { idle: 1, sit: 1 },
    });
    expect(mc.resolve({ id: "idle" })!.loop_reps).toBe(2);
    mc.setPoseRate({ idle: 0.5, sit: 1 });
    expect(mc.resolve({ id: "idle" })!.loop_reps).toBe(4);
  });
});

describe("masculine pool selection (106 M2/M3)", () => {
  it("idle picks only from the masculine pool when on, without immediate repeats", () => {
    const mc = createMotionController(poolRegistry, {
      masculine: true,
      rng: seqRng([0, 0, 0.999, 0.1]),
    });
    const seen: string[] = [];
    let prev = "";
    for (let i = 0; i < 30; i++) {
      const path = mc.resolve({ id: "idle" })!.vrma_path;
      expect(path).toMatch(/masculine_idle_/);
      expect(path).not.toBe(prev);
      seen.push(path);
      prev = path;
    }
    expect(new Set(seen).size).toBe(2);
  });

  it("dance picks the masculine pool when on and the normal 13 pool when off", () => {
    const on = createMotionController(poolRegistry, { masculine: true, rng: () => 0 });
    expect(on.resolve({ id: "dance" })!.vrma_path).toBe("/motions/masculine_dance_01.vrma");

    const off = createMotionController(poolRegistry, { masculine: false, rng: () => 0 });
    expect(off.resolve({ id: "dance" })!.vrma_path).toBe("/motions/dance_01.vrma");
  });

  it("empty/missing masculine pool falls back to the normal pool", () => {
    const reg: MotionRegistry = {
      idle: { ...poolRegistry.idle, masculine_variants: [] },
      dance: { ...poolRegistry.dance, masculine_variants: undefined },
    };
    const mc = createMotionController(reg, { masculine: true, rng: () => 0 });
    expect(mc.resolve({ id: "idle" })!.vrma_path).toBe("/motions/calm.vrma");
    expect(mc.resolve({ id: "dance" })!.vrma_path).toBe("/motions/dance_01.vrma");
  });

  it("setMasculine toggles the pool on the next resolve", () => {
    const mc = createMotionController(poolRegistry, { rng: () => 0 });
    expect(mc.resolve({ id: "idle" })!.vrma_path).toBe("/motions/calm.vrma");
    mc.setMasculine(true);
    expect(mc.resolve({ id: "idle" })!.vrma_path).toBe("/motions/masculine_idle_01.vrma");
    mc.setMasculine(false);
    expect(mc.resolve({ id: "idle" })!.vrma_path).toBe("/motions/calm.vrma");
  });

  it("window_sit is not affected by masculine", () => {
    const mc = createMotionController(poolRegistry, { masculine: true, rng: () => 0 });
    expect(mc.resolve({ id: "window_sit" })!.vrma_path).toBe("/motions/sit_01.vrma");
  });

  it("shipped configs/motions.json: masculine ON resolves to the HUSBANDO clips", () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), "configs/motions.json"), "utf8"));
    const registry = validateMotions("configs/motions.json", raw);
    expect(registry.idle.masculine_variants).toHaveLength(9);
    expect(registry.dance.masculine_variants).toHaveLength(4);

    const on = createMotionController(registry, { masculine: true, rng: seqRng([0, 0.5, 0.99]) });
    for (let i = 0; i < 12; i++) {
      expect(on.resolve({ id: "idle" })!.vrma_path).toMatch(/^\/motions\/hus_idle_0[1-9]\.vrma$/);
    }
    expect(on.resolve({ id: "dance" })!.vrma_path).toMatch(/^\/motions\/hus_dance_0[1-4]\.vrma$/);

    const off = createMotionController(registry, { masculine: false, rng: () => 0 });
    expect(off.resolve({ id: "idle" })!.vrma_path).not.toMatch(/hus_/);
    expect(off.resolve({ id: "dance" })!.vrma_path).not.toMatch(/hus_/);
  });
});
