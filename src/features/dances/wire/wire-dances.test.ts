import { describe, expect, it, vi } from "vitest";

// wire-dances is integration-level (requires Tauri IPC).
// Unit tests confirm the no-Tauri path is safe.

describe("wire-dances (outside Tauri)", () => {
  it("dispose is callable when isTauri() is false", async () => {
    const { wireDances } = await import("./wire-dances");
    const renderer = {
      playMotion: vi.fn(),
      onMotionChange: vi.fn(() => vi.fn()),
    };
    const helperStore = {
      subscribe: vi.fn(() => vi.fn()),
      get: vi.fn(),
    };
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
      error: vi.fn(),
    };
    const wiring = wireDances({
      renderer: renderer as any,
      helperStore: helperStore as any,
      log: log as any,
    });
    expect(() => wiring.dispose()).not.toThrow();
  });
});
