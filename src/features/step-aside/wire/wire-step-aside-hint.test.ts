import { describe, expect, it, vi } from "vitest";
import { setLocale } from "../../../ui/i18n";
import type { StepAsideClient, StepAsideState } from "../io/step-aside-client";
import { resolveHintMs, stepAsideHintText, wireStepAsideHint } from "./wire-step-aside-hint";

function fakeClient(initial: StepAsideState) {
  let state = initial;
  const subs = new Set<(s: StepAsideState) => void>();
  const client: Pick<StepAsideClient, "get" | "subscribe"> = {
    get: () => state,
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
  };
  return {
    client,
    set(next: StepAsideState) {
      state = next;
      for (const cb of subs) cb(state);
    },
  };
}

function fakeSurfaces() {
  const said: string[] = [];
  const calls: string[] = [];
  return {
    said,
    calls,
    surfaces: {
      beginSpeech: () => calls.push("begin"),
      pushSpeech: (text: string) => {
        calls.push(`push:${text}`);
        said.push(text);
      },
      endSpeech: () => calls.push("end"),
    },
  };
}

const log = { warn: vi.fn() };

describe("step aside hint (AC-119)", () => {
  // The hint text is localized; these Russian expectations are the ru bundle's.
  setLocale("ru");

  it("names the accelerator, or the tray path when the hotkey is off", () => {
    expect(stepAsideHintText("Ctrl+Alt+Shift+R")).toBe("Отошёл · вернуть: Ctrl+Alt+Shift+R");
    expect(stepAsideHintText("")).toBe("Отошёл · вернуть: трей → Resume");
    expect(stepAsideHintText("   ")).toBe("Отошёл · вернуть: трей → Resume");
  });

  it("clamps an out-of-range hint duration to the 1500 ms default; 0 stays off", () => {
    expect(resolveHintMs(1500)).toBe(1500);
    expect(resolveHintMs(0)).toBe(0);
    expect(resolveHintMs(5000)).toBe(5000);
    expect(resolveHintMs(-1)).toBe(1500);
    expect(resolveHintMs(5001)).toBe(1500);
    expect(resolveHintMs(Number.NaN)).toBe(1500);
  });

  it("shows the hint once on a manual hide edge, not on resume, presentation hold or repeat", () => {
    const c = fakeClient({ manual: false, presentation: false });
    const s = fakeSurfaces();
    const off = wireStepAsideHint({
      client: c.client,
      surfaces: s.surfaces,
      hintMs: () => 1500,
      accelerator: () => "Ctrl+Alt+Shift+R",
      log,
    });

    c.set({ manual: true, presentation: false });
    expect(s.calls).toEqual(["begin", "push:Отошёл · вернуть: Ctrl+Alt+Shift+R", "end"]);

    // Adding a presentation hold while already away is not a new leave.
    c.set({ manual: true, presentation: true });
    expect(s.said).toHaveLength(1);

    // Resume shows nothing; a fresh manual hide shows again.
    c.set({ manual: false, presentation: false });
    expect(s.said).toHaveLength(1);
    c.set({ manual: true, presentation: false });
    expect(s.said).toHaveLength(2);
    off();
  });

  it("stays silent on a presentation-only hold and when the hint is off (hint_ms = 0)", () => {
    const c = fakeClient({ manual: false, presentation: false });
    const s = fakeSurfaces();
    const off = wireStepAsideHint({
      client: c.client,
      surfaces: s.surfaces,
      hintMs: () => 1500,
      accelerator: () => "",
      log,
    });
    c.set({ manual: false, presentation: true });
    expect(s.said).toEqual([]);
    off();

    const c2 = fakeClient({ manual: false, presentation: false });
    const s2 = fakeSurfaces();
    wireStepAsideHint({
      client: c2.client,
      surfaces: s2.surfaces,
      hintMs: () => 0,
      accelerator: () => "Ctrl+Alt+Shift+R",
      log,
    });
    c2.set({ manual: true, presentation: false });
    expect(s2.said).toEqual([]);
  });

  it("uses the tray wording when the accelerator is empty", () => {
    const c = fakeClient({ manual: false, presentation: false });
    const s = fakeSurfaces();
    wireStepAsideHint({
      client: c.client,
      surfaces: s.surfaces,
      hintMs: () => 1500,
      accelerator: () => "",
      log,
    });
    c.set({ manual: true, presentation: false });
    expect(s.said).toEqual(["Отошёл · вернуть: трей → Resume"]);
  });
});
