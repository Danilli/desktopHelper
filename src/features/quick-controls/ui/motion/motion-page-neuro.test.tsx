// @vitest-environment jsdom
/** Motion page neuro-motion and SpringBone switch rows (spec §3.5). */

import { fireEvent, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../../../../logger";
import { createLipsyncSettings } from "../../../../settings/avatar/lipsync-settings";
import { createNeuroMotionSettings } from "../../../../settings/avatar/neuro-motion-settings";
import { createSpringboneSettings } from "../../../../settings/avatar/springbone-settings";
import { createFlagSettings } from "../../../../settings/persisted-store";
import { createExcludedAppsSettings } from "../../../../settings/playful/excluded-apps-settings";
import { setLocale } from "../../../../ui/i18n";
import { renderPage } from "../test-helpers";
import { createMotionPage } from "./motion-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pages: { unmount(): void }[] = [];

afterEach(() => {
  act(() => {
    for (const page of pages.splice(0)) page.unmount();
  });
  document.body.innerHTML = "";
});

describe("Motion page — neuro-motion and SpringBone rows", () => {
  it("renders both switches off by default and toggles their stores", () => {
    setLocale("en");
    const neuroMotionSettings = createNeuroMotionSettings();
    const springboneSettings = createSpringboneSettings();
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } satisfies Logger;
    const page = renderPage(
      createMotionPage({
        windows: false,
        idleThrottleSettings: createFlagSettings(true),
        stepAsidePresentationsSettings: createFlagSettings(true),
        lipsync: createLipsyncSettings({ storage: { load: () => null, save: () => {} } }),
        playfulReactionsSettings: createFlagSettings(true),
        excludedAppsSettings: createExcludedAppsSettings(),
        neuroMotionSettings,
        springboneSettings,
        listOpenApps: async () => [],
        onPreview: vi.fn(),
        onPreviewEnd: vi.fn(),
        log,
      }),
    );
    pages.push(page);

    const neuro = within(page.el).getByRole("switch", { name: "Neural motion (OpenANI-1)" });
    expect(neuro.getAttribute("aria-checked")).toBe("false");
    act(() => fireEvent.click(neuro));
    expect(neuroMotionSettings.get().enabled).toBe(true);
    expect(neuro.getAttribute("aria-checked")).toBe("true");

    const springbone = within(page.el).getByRole("switch", {
      name: "Physics: authored VRM settings",
    });
    expect(springbone.getAttribute("aria-checked")).toBe("false");
    act(() => fireEvent.click(springbone));
    expect(springboneSettings.get().use_authored).toBe(true);
    expect(springbone.getAttribute("aria-checked")).toBe("true");
  });
});
