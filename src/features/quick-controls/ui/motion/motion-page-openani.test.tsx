// @vitest-environment jsdom
/** Motion page: OpenANI-1 settings panel (status, Retry, path/args, preset, fidelity). */

import { fireEvent, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NeuroMotionConfig } from "../../../../config/user-config";
import { defaultNeuroMotionConfig } from "../../../../config/user-config";
import type { Logger } from "../../../../logger";
import { createLipsyncSettings } from "../../../../settings/avatar/lipsync-settings";
import { createNeuroMotionSettings } from "../../../../settings/avatar/neuro-motion-settings";
import type { NeuroConfigPatch } from "../../../../settings/avatar/neuro-motion-user-sync";
import {
  createOpenaniStatusStore,
  type OpenaniStatusStore,
} from "../../../../settings/avatar/openani-status-store";
import { createFlagSettings } from "../../../../settings/persisted-store";
import { createExcludedAppsSettings } from "../../../../settings/playful/excluded-apps-settings";
import { setLocale } from "../../../../ui/i18n";
import { renderPage } from "../test-helpers";
import { createMotionPage } from "./motion-page";
import type { OpenaniUiPort } from "./openani-ui-port";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pages: { unmount(): void }[] = [];

afterEach(() => {
  act(() => {
    for (const page of pages.splice(0)) page.unmount();
  });
  document.body.innerHTML = "";
});

function build(openaniUi: OpenaniUiPort) {
  const neuroMotionSettings = createNeuroMotionSettings();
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
      openani: openaniUi,
      listOpenApps: async () => [],
      onPreview: vi.fn(),
      onPreviewEnd: vi.fn(),
      log,
    }),
  );
  pages.push(page);
  return { page, neuroMotionSettings };
}

describe("Motion page — OpenANI-1 panel", () => {
  it("shows status, reason and stderr tail, and Retry calls the port", async () => {
    setLocale("en");
    const status: OpenaniStatusStore = createOpenaniStatusStore();
    status.set({ state: "error", reason: "program not found", stderr_tail: ["line a", "line b"] });
    const retry = vi.fn();
    const saveConfig = vi.fn(async () => {});
    const { page } = build({
      status,
      retry,
      loadConfig: async () => defaultNeuroMotionConfig(),
      saveConfig,
    });

    const block = within(page.el).getByRole("status");
    expect(block.textContent).toContain("Error");
    expect(block.textContent).toContain("program not found");
    expect(block.textContent).toContain("line b");

    act(() => fireEvent.click(within(block).getByRole("button", { name: "Retry" })));
    expect(retry).toHaveBeenCalledTimes(1);

    act(() => status.set({ state: "ready", ready_ms: 1200 }));
    expect(within(page.el).getByRole("status").textContent).toContain("Ready");
  });

  it("shows a dash instead of a stale stderr tail and disables Retry when off (N-01/N-02)", async () => {
    setLocale("en");
    const status: OpenaniStatusStore = createOpenaniStatusStore();
    // A previous run's tail left in the store must not read as the live log of an off producer.
    status.set({ state: "off", stderr_tail: ["OpenANI-1 ready on cpu: 43 joints"] });
    const retry = vi.fn();
    const { page } = build({
      status,
      retry,
      loadConfig: async () => defaultNeuroMotionConfig(),
      saveConfig: vi.fn(async () => {}),
    });

    const block = within(page.el).getByRole("status");
    expect(block.textContent).not.toContain("OpenANI-1 ready on cpu");
    expect(block.textContent).toContain("—");
    const button = within(block).getByRole("button", { name: "Retry" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    // The active look is the settings panel's accent text button, not a greyed UA control (T4-03).
    expect(button.className).toContain("yui-help-btn");
    act(() => fireEvent.click(button));
    expect(retry).not.toHaveBeenCalled();

    // Any live state (toggle on) keeps Retry active: starting, then ready.
    act(() => status.set({ state: "starting" }));
    expect(
      (within(block).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    act(() => status.set({ state: "ready" }));
    expect(
      (within(block).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("renders the panel directly under the neuro switch row, inside the switches group", async () => {
    setLocale("en");
    const status = createOpenaniStatusStore();
    const { page } = build({
      status,
      retry: vi.fn(),
      loadConfig: async () => defaultNeuroMotionConfig(),
      saveConfig: vi.fn(async () => {}),
    });

    const block = within(page.el).getByRole("status");
    const panel = block.closest(".yui-neuro-panel");
    expect(panel).not.toBeNull();
    // Same surface as the rows (not parked after the last switch, below the fold).
    expect(panel!.parentElement?.classList.contains("yui-group")).toBe(true);
    expect(panel!.previousElementSibling?.querySelector(".yui-neuro-motion-switch")).not.toBeNull();
    // DOC-04: the panel names the running build; data-build-id makes it greppable in a stand DOM.
    const buildLine = panel!.querySelector("[data-build-id]");
    expect(buildLine?.getAttribute("data-build-id")).toBe("test-build");
    expect(buildLine?.textContent).toContain("YUI 9.9.9 · build test-build");
    await within(page.el).findByLabelText("Python executable");
  });

  it("loads path/args from user.json and applies every field on change without a Save button", async () => {
    setLocale("en");
    const status = createOpenaniStatusStore();
    const saveConfig = vi.fn(async (_patch: NeuroConfigPatch) => {});
    const config: NeuroMotionConfig = {
      ...defaultNeuroMotionConfig(),
      program: "D:\\venv\\python.exe",
      args: ["producer.py", "--avatar", "{avatar}"],
    };
    const { page, neuroMotionSettings } = build({
      status,
      retry: vi.fn(),
      loadConfig: async () => config,
      saveConfig,
    });

    const program = (await within(page.el).findByLabelText(
      "Python executable",
    )) as HTMLInputElement;
    expect(program.value).toBe("D:\\venv\\python.exe");
    const args = within(page.el).getByLabelText("Arguments (one per line)") as HTMLTextAreaElement;
    expect(args.value).toBe("producer.py\n--avatar\n{avatar}");
    // No Save button: every field is applied by its own change.
    expect(within(page.el).queryByRole("button", { name: "Save" })).toBeNull();

    act(() => fireEvent.change(program, { target: { value: "D:\\new\\python.exe" } }));
    // The text field writes user.json after the typing pause, with no button to press.
    await waitFor(() =>
      expect(saveConfig).toHaveBeenLastCalledWith({
        program: "D:\\new\\python.exe",
        args: ["producer.py", "--avatar", "{avatar}"],
      }),
    );

    const preset = within(page.el).getByLabelText("Motion preset") as HTMLSelectElement;
    act(() => fireEvent.change(preset, { target: { value: "lively" } }));
    expect(neuroMotionSettings.get().motion_preset).toBe("lively");

    const speech = within(page.el).getByRole("checkbox", { name: "Speech" }) as HTMLInputElement;
    act(() => fireEvent.click(speech));
    expect(neuroMotionSettings.get().speech).toBe(false);

    // The args field saves its own edit on blur (the leaving-the-field flush).
    act(() => fireEvent.change(args, { target: { value: "producer.py\n--style 12" } }));
    act(() => fireEvent.blur(args));
    await waitFor(() =>
      expect(saveConfig).toHaveBeenLastCalledWith({
        program: "D:\\new\\python.exe",
        args: ["producer.py", "--style 12"],
      }),
    );
  });
});
