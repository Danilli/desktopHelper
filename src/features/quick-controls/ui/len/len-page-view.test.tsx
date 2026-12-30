// @vitest-environment jsdom
/** The «Поведение» tab view: the Avatar segment's two pose-speed sliders and the footer without reset. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultUserConfig } from "../../../../config/user-config";
import { validateReactions } from "../../../../config/validators/reactions/reactions";
import { setLocale } from "../../../../ui/i18n";
import { renderPage } from "../test-helpers";
import type { LenSettingsPort } from "./len-page";
import { createLenPage } from "./len-page-view";

// React's act() only flushes in a test environment that says so.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The view resolves every string through t() at render time; pin Russian for the assertions.
setLocale("ru");

const shipped = (): any =>
  JSON.parse(readFileSync(resolve(process.cwd(), "configs/reactions.json"), "utf-8"));
const motions = (): string[] =>
  Object.entries(JSON.parse(readFileSync(resolve(process.cwd(), "configs/motions.json"), "utf-8")))
    .filter(([, entry]: any) => entry.kind === "oneshot")
    .map(([id]) => id);

const pages: { unmount(): void }[] = [];

async function buildPage() {
  const base = validateReactions("reactions.json", shipped());
  const port: LenSettingsPort = {
    base: () => ({ reactions: base, motions: motions() }),
    loadUser: async () => ({
      status: "missing",
      config: defaultUserConfig(),
    }),
    saveUser: vi.fn(async () => {}),
    previewScale: () => {},
    log: () => {},
  };
  const page = renderPage(createLenPage(port));
  pages.push(page);
  await act(async () => {
    page.refresh();
    await new Promise((r) => setTimeout(r, 0));
  });
  return page;
}

function openAvatarSegment(page: Awaited<ReturnType<typeof buildPage>>): void {
  const tab = [
    ...page.el.querySelectorAll<HTMLButtonElement>(".len-settings__seg .yui-seg__btn"),
  ].find((b) => b.textContent?.includes("Аватар"))!;
  act(() => tab.click());
}

function openThoughtsSegment(page: Awaited<ReturnType<typeof buildPage>>): void {
  const tab = [
    ...page.el.querySelectorAll<HTMLButtonElement>(".len-settings__seg .yui-seg__btn"),
  ].find((b) => b.textContent?.trim() === "Размышления")!;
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

describe("LenPageView — pose-change speed sliders (83 AC-128)", () => {
  it("shows two 0.5…2.0 sliders with the ×1.0 label and keyboard step / edges", async () => {
    const page = await buildPage();
    openAvatarSegment(page);

    const idle = slider(page, "Смена поз: Стоя (idle)");
    const sit = slider(page, "Смена поз: Сидя (на окне)");
    expect(idle).not.toBeNull();
    expect(sit).not.toBeNull();
    expect([idle.getAttribute("aria-valuetext"), sit.getAttribute("aria-valuetext")]).toEqual([
      "×1.0",
      "×1.0",
    ]);
    expect(page.el.querySelector(".len-settings__pose-value")?.textContent).toBe("×1.0");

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
    expect(page.el.querySelector(".len-settings__footer-links")).toBeNull();

    const idle = slider(page, "Смена поз: Стоя (idle)");
    act(() => idle.focus());
    act(() => fireEvent.keyDown(idle, { key: "ArrowRight" }));

    const labels = [
      ...page.el.querySelectorAll<HTMLButtonElement>(".len-settings__savebar button"),
    ].map((b) => b.textContent);
    expect(labels).toEqual(["Отмена", "Сохранить"]);
  });
});

describe("LenPageView — «Размышления» triggers (AC-LT-09)", () => {
  it("renders 4 segments, 8 family headers, 19 switches and the always-on chat row", async () => {
    const page = await buildPage();
    const segs = [
      ...page.el.querySelectorAll<HTMLButtonElement>(".len-settings__seg .yui-seg__btn"),
    ].map((b) => b.textContent?.trim());
    expect(segs).toEqual(["Фразы", "Реакции", "Размышления", "Аватар"]);

    openThoughtsSegment(page);
    expect(page.el.querySelectorAll("[data-family]")).toHaveLength(8);
    expect(page.el.querySelectorAll('[role="switch"]')).toHaveLength(19);
    expect(page.el.textContent).toContain("Общение в чате и голосом");
    expect(page.el.textContent).toContain("всегда включено");
    expect(page.el.textContent).toContain("Только при общении");
    expect(page.el.textContent).toContain("0 из 19 вкл");
  });

  it("shows the enabled count with the right plural form; a switch click marks a change", async () => {
    const page = await buildPage();
    openThoughtsSegment(page);

    const switches = [...page.el.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
    const pat = switches.find((s) => s.getAttribute("aria-label") === "Поглаживание по голове")!;
    const sit = switches.find((s) => s.getAttribute("aria-label") === "Посадка на окно")!;
    act(() => pat.click());
    act(() => sit.click());

    expect(page.changes()).toBe(2);
    expect(page.el.textContent).toContain("При общении и ещё 2 повода");
    expect(page.el.textContent).toContain("2 из 19 вкл");
  });
});
