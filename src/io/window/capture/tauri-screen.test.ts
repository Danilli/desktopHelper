/**
 * tauri-screen.test.ts — Tauri-backed screen source provider + capturer.
 *
 * Verifies:
 *  - createTauriScreenSourceProvider: DTO → MonitorInfo mapping (label fallback when name is null, primary mapping)
 *  - createTauriScreenCapturer: capture_screen DTO → ScreenCapture mapping (data_url)
 *  - createTauriScreenCapturer: passes { index, maxEdge } to invoke
 *  - createTauriScreenCapturer: returns null for a kind !== "monitor" source (invoke not called)
 *  - createTauriScreenCapturer: returns null when invoke rejects (does not throw)
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScreenSource } from "../../../contract";
import { createTauriScreenCapturer, createTauriScreenSourceProvider } from "./tauri-screen";

// The geometry adapter reads the real window's outer frame and backing scale; resolveAuto tests
// feed them per case (physical px, like Tauri returns on Windows).
const win = vi.hoisted(() => ({
  outerPosition: vi.fn(),
  outerSize: vi.fn(),
  scaleFactor: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: vi.fn(async () => []),
  cursorPosition: vi.fn(async () => ({ x: 0, y: 0 })),
  getCurrentWindow: vi.fn(() => win),
  primaryMonitor: vi.fn(async () => null),
}));

// ─── createTauriScreenSourceProvider ──────────────────────────────────────────

describe("createTauriScreenSourceProvider — DTO mapping", () => {
  it("maps a single DTO with name to MonitorInfo", async () => {
    const fakeInvoke = vi.fn().mockResolvedValue([
      {
        index: 0,
        name: "Built-in Retina Display",
        width: 2560,
        height: 1600,
        isPrimary: true,
        x: 0,
        y: 0,
      },
    ]);
    const provider = createTauriScreenSourceProvider(fakeInvoke);
    const monitors = await provider.listMonitors();
    expect(fakeInvoke).toHaveBeenCalledWith("list_screen_sources");
    expect(monitors).toHaveLength(1);
    expect(monitors[0]).toEqual({
      index: 0,
      label: "Built-in Retina Display",
      width: 2560,
      height: 1600,
      primary: true,
    });
  });

  it("uses fallback label 'Display N+1' when name is null", async () => {
    const fakeInvoke = vi.fn().mockResolvedValue([
      { index: 0, name: null, width: 1920, height: 1080, isPrimary: true, x: 0, y: 0 },
      { index: 1, name: null, width: 2560, height: 1440, isPrimary: false, x: 1920, y: 0 },
    ]);
    const provider = createTauriScreenSourceProvider(fakeInvoke);
    const monitors = await provider.listMonitors();
    expect(monitors[0].label).toBe("Display 1");
    expect(monitors[1].label).toBe("Display 2");
  });

  it("maps isPrimary to primary field", async () => {
    const fakeInvoke = vi.fn().mockResolvedValue([
      { index: 0, name: "Primary", width: 1920, height: 1080, isPrimary: true, x: 0, y: 0 },
      { index: 1, name: "Secondary", width: 1920, height: 1080, isPrimary: false, x: 1920, y: 0 },
    ]);
    const provider = createTauriScreenSourceProvider(fakeInvoke);
    const monitors = await provider.listMonitors();
    expect(monitors[0].primary).toBe(true);
    expect(monitors[1].primary).toBe(false);
  });

  it("maps width and height from DTO", async () => {
    const fakeInvoke = vi
      .fn()
      .mockResolvedValue([
        { index: 2, name: "External", width: 3840, height: 2160, isPrimary: false, x: 0, y: 0 },
      ]);
    const provider = createTauriScreenSourceProvider(fakeInvoke);
    const monitors = await provider.listMonitors();
    expect(monitors[0].width).toBe(3840);
    expect(monitors[0].height).toBe(2160);
    expect(monitors[0].index).toBe(2);
  });
});

// ─── createTauriScreenCapturer ────────────────────────────────────────────────

describe("createTauriScreenCapturer — monitor source", () => {
  it("maps capture_screen DTO to ScreenCapture", async () => {
    const fakeInvoke = vi.fn().mockResolvedValue({
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
    const capturer = createTauriScreenCapturer(1280, fakeInvoke);
    const source: ScreenSource = { kind: "monitor", index: 0 };
    const result = await capturer.capture(source);
    expect(result).toEqual({ data_url: "data:image/png;base64,iVBORw0KGgo=" });
  });

  it("calls invoke with { index, maxEdge } matching the source and config", async () => {
    const fakeInvoke = vi.fn().mockResolvedValue({
      dataUrl: "data:image/png;base64,abc",
      width: 640,
      height: 400,
    });
    const capturer = createTauriScreenCapturer(960, fakeInvoke);
    const source: ScreenSource = { kind: "monitor", index: 3 };
    await capturer.capture(source);
    expect(fakeInvoke).toHaveBeenCalledWith("capture_screen", { index: 3, maxEdge: 960 });
  });

  it("uses default maxEdge of 1280 when not specified", async () => {
    const fakeInvoke = vi.fn().mockResolvedValue({
      dataUrl: "data:image/png;base64,def",
      width: 1280,
      height: 720,
    });
    const capturer = createTauriScreenCapturer(undefined, fakeInvoke);
    const source: ScreenSource = { kind: "monitor", index: 0 };
    await capturer.capture(source);
    expect(fakeInvoke).toHaveBeenCalledWith("capture_screen", { index: 0, maxEdge: 1280 });
  });
});

describe("createTauriScreenCapturer — non-monitor source", () => {
  it("returns null for browser_tab source without calling invoke", async () => {
    const fakeInvoke = vi.fn();
    const capturer = createTauriScreenCapturer(1280, fakeInvoke);
    const source: ScreenSource = { kind: "browser_tab", browser: "Chrome", tab_title: "Google" };
    const result = await capturer.capture(source);
    expect(result).toBeNull();
    expect(fakeInvoke).not.toHaveBeenCalled();
  });

  it("returns null for window source without calling invoke", async () => {
    const fakeInvoke = vi.fn();
    const capturer = createTauriScreenCapturer(1280, fakeInvoke);
    const source: ScreenSource = { kind: "window", app: "Finder", window_title: "Downloads" };
    const result = await capturer.capture(source);
    expect(result).toBeNull();
    expect(fakeInvoke).not.toHaveBeenCalled();
  });
});

describe("createTauriScreenCapturer — invoke failure", () => {
  it("returns null when invoke rejects (never throws)", async () => {
    const fakeInvoke = vi.fn().mockRejectedValue(new Error("capture permission denied"));
    const capturer = createTauriScreenCapturer(1280, fakeInvoke);
    const source: ScreenSource = { kind: "monitor", index: 0 };
    await expect(capturer.capture(source)).resolves.toBeNull();
  });
});

describe("createTauriScreenCapturer — Screen Recording denied", () => {
  const denied = () => vi.fn().mockRejectedValue("screen_recording_denied");

  it("capture reports blocked and calls the denial callback for the reserved token", async () => {
    const onBlocked = vi.fn();
    const capturer = createTauriScreenCapturer(1280, denied(), onBlocked);
    const source: ScreenSource = { kind: "monitor", index: 0 };

    await expect(capturer.capture(source)).resolves.toBe("blocked");
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  it("captureAt reports blocked and calls the denial callback for the reserved token", async () => {
    const onBlocked = vi.fn();
    const capturer = createTauriScreenCapturer(1280, denied(), onBlocked);

    await expect(capturer.captureAt({ x: 10, y: 20 }, 1)).resolves.toBe("blocked");
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });
});

describe("Tauri point capture", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("passes a screen point to capture_screen_at unchanged at scale 1", async () => {
    const invoke = vi.fn().mockResolvedValue({ dataUrl: "data:image/jpeg;base64,YQ==" });
    const capturer = createTauriScreenCapturer(undefined, invoke);
    await expect(capturer.captureAt({ x: -600, y: -100 }, 1)).resolves.toEqual({
      data_url: "data:image/jpeg;base64,YQ==",
    });
    expect(invoke).toHaveBeenCalledWith("capture_screen_at", { x: -600, y: -100, maxEdge: 1280 });
  });

  it("rounds a fractional screen point to whole capture coordinates", async () => {
    const invoke = vi.fn().mockResolvedValue({ dataUrl: "data:image/jpeg;base64,YQ==" });
    const capturer = createTauriScreenCapturer(undefined, invoke);
    await capturer.captureAt({ x: 1750.5, y: -449.5 }, 1);
    expect(invoke).toHaveBeenCalledWith("capture_screen_at", { x: 1751, y: -449, maxEdge: 1280 });
  });

  it("Windows: scales the screen point into the capture's physical px", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    const invoke = vi.fn().mockResolvedValue({ dataUrl: "data:image/jpeg;base64,YQ==" });
    const capturer = createTauriScreenCapturer(undefined, invoke);
    await capturer.captureAt({ x: 10, y: 20 }, 1.5);
    expect(invoke).toHaveBeenCalledWith("capture_screen_at", { x: 15, y: 30, maxEdge: 1280 });
  });

  it("point capture resolves null when invoke rejects", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("capture denied"));
    await expect(
      createTauriScreenCapturer(1280, invoke).captureAt({ x: 10, y: 20 }, 1),
    ).resolves.toBeNull();
  });
});

describe("createTauriScreenCapturer — resolveAuto (auto: screen with the avatar)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const MONITORS = [
    { index: 0, name: "Unknown Monitor 65655", width: 1920, height: 1080, isPrimary: true },
    { index: 1, name: "24MP55", width: 2560, height: 1440, isPrimary: false },
  ];

  it("picks display 1 when the avatar window sits on the second display", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    // Tester's stand: window outer frame [2038.4, 228, 476, 712] in screen points on a 1.25 display,
    // i.e. physical (2548, 285) 595×890 as Tauri reports it.
    win.outerPosition.mockResolvedValue({ x: 2548, y: 285 });
    win.outerSize.mockResolvedValue({ width: 595, height: 890 });
    win.scaleFactor.mockResolvedValue(1.25);
    const invoke = vi.fn();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_screen_sources") return MONITORS;
      if (cmd === "monitor_index_at") return 1;
      return null;
    });

    const capturer = createTauriScreenCapturer(undefined, invoke);
    await expect(capturer.resolveAuto?.()).resolves.toEqual({
      kind: "monitor",
      index: 1,
      label: "24MP55",
    });
    // Window centre (2276.4, 584) screen points × 1.25 = physical px the OS hit-test reads.
    expect(invoke).toHaveBeenCalledWith("monitor_index_at", { x: 2846, y: 730 });
  });

  it("falls back to the primary display when the lookup is refused (ACL or no display)", async () => {
    vi.stubGlobal("navigator", { platform: "Win32" });
    win.outerPosition.mockResolvedValue({ x: 2548, y: 285 });
    win.outerSize.mockResolvedValue({ width: 595, height: 890 });
    win.scaleFactor.mockResolvedValue(1.25);
    const invoke = vi.fn();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_screen_sources") return MONITORS;
      if (cmd === "monitor_index_at") throw new Error("monitor_index_at not allowed");
      return null;
    });

    const capturer = createTauriScreenCapturer(undefined, invoke);
    await expect(capturer.resolveAuto?.()).resolves.toEqual({
      kind: "monitor",
      index: 0,
      label: "Unknown Monitor 65655",
    });
  });
});
