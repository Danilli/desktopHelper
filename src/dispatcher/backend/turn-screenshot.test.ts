/**
 * turn-screenshot — the GR-P0-5 outcome matrix (AC-ARCH-51 / AC-ARCH-53):
 * WS without capability → omitted:no_capability, no capture, no source line;
 * WS with capability → attached; HTTP → attached / omitted:disabled; capture failure → code.
 */

import { describe, expect, it, vi } from "vitest";
import type { ClientContext, InputContext } from "../../contract";
import type { ScreenshotSettings } from "../../settings/capture/screenshot-settings";
import { renderClientContext } from "./client-context-text";
import { resolveTurnScreenshot, type TurnScreenshotInput } from "./turn-screenshot";

const ON: ScreenshotSettings = {
  enabled: true,
  allowRequests: false,
  source: { kind: "monitor", index: 0 },
};

function input(over: Partial<TurnScreenshotInput> = {}): TurnScreenshotInput {
  return {
    settings: ON,
    onUnsupported: "omit",
    isWebSocket: true,
    maxTurnBytes: 100_000,
    capture: vi.fn(async () => ({ data_url: "data:image/png;base64,AAA" })),
    ...over,
  };
}

describe("resolveTurnScreenshot — AC-ARCH-53 invariant", () => {
  it("WS without max_turn_bytes: omitted:no_capability, no capture, no source line", async () => {
    const capture = vi.fn(async () => ({ data_url: "data:image/png;base64,AAA" }));
    const result = await resolveTurnScreenshot(input({ maxTurnBytes: undefined, capture }));

    expect(result).toEqual({ outcome: "omitted:no_capability" });
    expect(capture).not.toHaveBeenCalled();
    expect("screenshot" in result).toBe(false);
  });

  it("HTTP: attached, the capture runs and carries its pixels", async () => {
    const capture = vi.fn(async () => ({ data_url: "data:image/png;base64,AAA" }));
    const result = await resolveTurnScreenshot(
      input({ isWebSocket: false, maxTurnBytes: undefined, capture }),
    );

    expect(capture).toHaveBeenCalledOnce();
    expect(result).toEqual({
      outcome: "attached",
      screenshot: { enabled: true, source: ON.source, data_url: "data:image/png;base64,AAA" },
    });
  });

  it("WS with stated max_turn_bytes: attached", async () => {
    const result = await resolveTurnScreenshot(input());
    expect(result.outcome).toBe("attached");
  });

  it("screenshot switch off: omitted:disabled and no capture", async () => {
    const capture = vi.fn(async () => ({ data_url: "data:image/png;base64,AAA" }));
    const result = await resolveTurnScreenshot(
      input({ settings: { ...ON, enabled: false }, capture }),
    );

    expect(result).toEqual({ outcome: "omitted:disabled" });
    expect(capture).not.toHaveBeenCalled();
  });
});

describe("resolveTurnScreenshot — AC-51 unsupported policy", () => {
  const contextOf = (screenshot: InputContext["screenshot"]): ClientContext => ({
    env: { timestamp: "2026-08-18T10:17:05+09:00", timezone: "Asia/Seoul" },
    trigger: { kind: "user" },
    ...(screenshot ? { screenshot } : {}),
  });

  it("omit (default): the rendered context carries no screenshot source line", async () => {
    const result = await resolveTurnScreenshot(input({ maxTurnBytes: undefined }));
    expect(result).toEqual({ outcome: "omitted:no_capability" });
    expect(renderClientContext(contextOf(result.screenshot), Date.now())).not.toContain(
      "screenshot source:",
    );
  });

  it("legacy_source_line: the source line returns without pixels and still no capture", async () => {
    const capture = vi.fn(async () => ({ data_url: "data:image/png;base64,AAA" }));
    const result = await resolveTurnScreenshot(
      input({ maxTurnBytes: undefined, onUnsupported: "legacy_source_line", capture }),
    );

    expect(capture).not.toHaveBeenCalled();
    expect(result.outcome).toBe("omitted:no_capability");
    expect(renderClientContext(contextOf(result.screenshot), Date.now())).toContain(
      "screenshot source: monitor 0",
    );
  });
});

describe("resolveTurnScreenshot — capture outcomes", () => {
  it("OS-blocked permission keeps the blocked source line and no capability outcome", async () => {
    const result = await resolveTurnScreenshot(
      input({ capture: async () => "blocked", isWebSocket: false }),
    );
    expect(result).toEqual({
      outcome: "omitted:no_capability",
      screenshot: { enabled: true, source: ON.source, blocked: true },
    });
  });

  it("a failed capture is omitted:capture_error with the fixed code, never text", async () => {
    const result = await resolveTurnScreenshot(input({ capture: async () => null }));
    expect(result).toEqual({ outcome: "omitted:capture_error", reason: "capture_failed" });
  });
});

describe("resolveTurnScreenshot — auto source", () => {
  const AUTO: ScreenshotSettings = {
    enabled: true,
    allowRequests: false,
    source: { kind: "auto" },
  };

  it("captures the display resolveAuto names and sends that display as the source", async () => {
    const capture = vi.fn(async () => ({ data_url: "data:image/png;base64,AAA" }));
    const display = { kind: "monitor" as const, index: 1, label: "Studio" };
    const resolveAuto = vi.fn(async () => display);

    const result = await resolveTurnScreenshot(input({ settings: AUTO, capture, resolveAuto }));

    expect(resolveAuto).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledWith(display);
    expect(result).toEqual({
      outcome: "attached",
      screenshot: { enabled: true, source: display, data_url: "data:image/png;base64,AAA" },
    });
  });

  it("falls back to the primary display (monitor 0) when the auto lookup fails", async () => {
    const capture = vi.fn(async () => null);
    const result = await resolveTurnScreenshot(
      input({
        settings: AUTO,
        capture,
        resolveAuto: async () => {
          throw new Error("no window");
        },
      }),
    );

    expect(capture).toHaveBeenCalledWith({ kind: "monitor", index: 0 });
    expect(result).toEqual({ outcome: "omitted:capture_error", reason: "capture_failed" });
  });
});
