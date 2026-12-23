// @vitest-environment jsdom
/** The «Движения» tab view: the Avatar segment's two pose-speed sliders and the footer without reset. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultUserConfig } from "../../../../config/user-config";
import { validateReactions } from "../../../../config/validators/reactions/reactions";
import { renderPage } from "../test-helpers";
import type { MotionsSettingsPort } from "./motions-page";
import { createMotionsPage } from "./motions-page-view";

// React's act() only flushes in a test environment that says so.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shipped = (): any =>
  JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8"));
const motions = (): string[] =>
  Object.entries(JSON.parse(readFileSync(resolve(process.cwd(), "configs/motions.json"), "utf-8")))
    .filter(([, entry]: any) => entry.kind === "oneshot")
    .map(([id]) => id);

const pages: { unmount(): void }[] = [];

async function buildPage() {
  const base = validateReactions("reactions.json", shipped());
  const port: MotionsSettingsPort = {
    base: () => ({ reactions: base, motions: motions() }),
    loadUser: async () => ({
      status: "missing",
      config: defaultUserConfig(),
    }),
    saveUser: vi.fn(async () => {}),
    previewScale: () => {},
    log: () => {},
  };
  const page = renderPage(createMotionsPage(port));
  pages.push(page);
  await act(async () => {
    page.refresh();
    await new Promise((r) => setTimeout(r, 0));
  });
  return page;
}

function openAvatarSegment(page: Awaited<ReturnType<typeof buildPage>>): void {
  const tab = [
    ...page.el.querySelectorAll<HTMLButtonElement>(".motions-settings__seg .yui-seg__btn"),
  ].find((b) => b.textContent?.includes("Аватар"))!;
  act(() => tab.click());
}

function slider(page: Awaited<ReturnType<typeof buildPage>>, name: string): HTMLElement {
  return page.el.querySelector<HTMLElement>(`input[type="range"][aria-label="${name}"]`)!;
}

afterEach(() => {
  act(() => {
    for (const page of pages.splice(0)) page.unmount();
  });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("MotionsPageView — pose-change speed sliders (83 AC-128)", () => {
  it("shows two 0.5…2.0 sliders with the ×1.0 label and keyboard step / edges", async () => {
    const page = await buildPage();
    openAvatarSegment(page);

    const idle = slider(page, "Смена поз — Стоя (idle)");
    const sit = slider(page, "Смена поз — Сидя (на окне)");
    expect(idle).not.toBeNull();
    expect(sit).not.toBeNull();
    expect([idle.getAttribute("aria-valuetext"), sit.getAttribute("aria-valuetext")]).toEqual([
      "×1.0",
      "×1.0",
    ]);
    expect(page.el.querySelector(".motions-settings__pose-value")?.textContent).toBe("×1.0");

    act(() => idle.focus());
    act(() => fireEvent.keyDown(idle, { key: "ArrowRight" }));
    expect(page.getState().draft.poseRate).toEqual({ idle: 1.1, sit: 1 });
    expect(idle.getAttribute("aria-valuetext")).toBe("×1.1");

    act(() => fireEvent.keyDown(idle, { key: "Home" }));
    expect(page.getState().draft.poseRate.idle).toBe(0.5);
    act(() => fireEvent.keyDown(idle, { key: "End" }));
    expect(page.getState().draft.poseRate.idle).toBe(2);
    act(() => fireEvent.keyDown(idle, { key: "ArrowLeft" }));
    expect(page.getState().draft.poseRate).toEqual({ idle: 1.9, sit: 1 });
    expect(page.changes()).toBe(1);
  });

  it("renders no reset button and keeps Cancel / Save in the draft bar", async () => {
    const page = await buildPage();
    openAvatarSegment(page);

    expect(page.el.textContent).not.toContain("Сбросить всё к умолчанию");
    expect(page.el.querySelector(".motions-settings__footer-links")).toBeNull();

    const idle = slider(page, "Смена поз — Стоя (idle)");
    act(() => idle.focus());
    act(() => fireEvent.keyDown(idle, { key: "ArrowRight" }));

    const labels = [
      ...page.el.querySelectorAll<HTMLButtonElement>(".motions-settings__savebar button"),
    ].map((b) => b.textContent);
    expect(labels).toEqual(["Отмена", "Сохранить"]);
  });
});
