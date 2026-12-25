/** resolveAutoMonitorSource — the "Auto (screen with the avatar)" display and its fallbacks. */

import { describe, expect, it, vi } from "vitest";
import { resolveAutoMonitorSource } from "./auto-monitor";

const MONITORS = [
  { index: 0, label: "Built-in", primary: true },
  { index: 1, label: "Studio" },
];

describe("resolveAutoMonitorSource", () => {
  it("picks the display under the window centre and names it with the enumerated label", async () => {
    const monitorIndexAt = vi.fn(async () => 1);
    const source = await resolveAutoMonitorSource({
      windowCenter: async () => ({ point: { x: 2400, y: 500 }, scale: 1.5 }),
      monitorIndexAt,
      listMonitors: async () => MONITORS,
    });

    expect(monitorIndexAt).toHaveBeenCalledWith({ x: 2400, y: 500 }, 1.5);
    expect(source).toEqual({ kind: "monitor", index: 1, label: "Studio" });
  });

  it("falls back to the primary display when the point names no display", async () => {
    const source = await resolveAutoMonitorSource({
      windowCenter: async () => ({ point: { x: 0, y: 0 }, scale: 1 }),
      monitorIndexAt: async () => null,
      listMonitors: async () => MONITORS,
    });

    expect(source).toEqual({ kind: "monitor", index: 0, label: "Built-in" });
  });

  it("falls back to the primary display when the window frame cannot be read", async () => {
    const monitorIndexAt = vi.fn(async () => 1);
    const source = await resolveAutoMonitorSource({
      windowCenter: async () => {
        throw new Error("no window");
      },
      monitorIndexAt,
      listMonitors: async () => MONITORS,
    });

    expect(monitorIndexAt).not.toHaveBeenCalled();
    expect(source).toEqual({ kind: "monitor", index: 0, label: "Built-in" });
  });

  it("falls back to monitor 0 when the display list fails too", async () => {
    const source = await resolveAutoMonitorSource({
      windowCenter: async () => null,
      monitorIndexAt: async () => null,
      listMonitors: async () => {
        throw new Error("enumeration failed");
      },
    });

    expect(source).toEqual({ kind: "monitor", index: 0 });
  });
});
