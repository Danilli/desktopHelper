// @vitest-environment jsdom
/** The Behavior tab's availability by locale: shown on en/ru, hidden on ja/ko with no dead links. */

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultUserConfig } from "../../../../config/user-config";
import { defaultLlmTriggers } from "../../../../config/validators/llm-triggers";
import { readSettingsPage } from "../../../../settings/preset/bound-preset";
import { setLocale } from "../../../../ui/i18n";
import { createQuickControls } from "../quick-controls";
import { defaultQcArgs } from "../test-helpers";
import type { LenSettingsPort } from "./len-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A Len settings port that never has a base: the page shows its quiet fatal note, no crash. */
function makeLenSettings(): LenSettingsPort {
  return {
    base: () => null,
    loadUser: async () => ({ status: "missing", config: defaultUserConfig() }),
    saveUser: vi.fn(async () => {}),
    previewScale: () => {},
    log: () => {},
  };
}

describe("createQuickControls — Behavior tab availability by locale", () => {
  let mount: HTMLElement;

  beforeEach(() => {
    let rafId = 0;
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return ++rafId;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
    mount = document.createElement("div");
    document.body.appendChild(mount);
    try {
      globalThis.localStorage?.clear();
    } catch {
      /* Ignore environments without localStorage */
    }
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  function buildQc(extra?: Partial<Parameters<typeof createQuickControls>[0]>) {
    return createQuickControls({
      ...defaultQcArgs(mount),
      lenSettings: makeLenSettings(),
      ...extra,
    });
  }

  it.each(["en", "ru"] as const)("shows #yui-tab-len with the page in %s", (locale) => {
    setLocale(locale);
    const qc = buildQc();
    qc.open();

    const tab = qc.el.querySelector<HTMLButtonElement>("#yui-tab-len");
    expect(tab).not.toBeNull();
    expect(tab!.getAttribute("aria-label")).toBe(locale === "en" ? "Behavior" : "Поведение");
    expect(qc.el.querySelector("#yui-panel-len")).not.toBeNull();

    qc.dispose();
  });

  it.each(["ja", "ko"] as const)("hides #yui-tab-len and its panel in %s", (locale) => {
    setLocale(locale);
    const qc = buildQc();
    qc.open();

    expect(qc.el.querySelector("#yui-tab-len")).toBeNull();
    expect(qc.el.querySelector("#yui-panel-len")).toBeNull();

    qc.dispose();
  });

  it.each(["ja", "ko"] as const)(
    "open({ page: 'len' }) lands on a visible page without a len tab in %s",
    (locale) => {
      setLocale(locale);
      const qc = buildQc();
      qc.open({ page: "len" });

      expect(qc.el.querySelector("#yui-tab-len")).toBeNull();
      expect(qc.selectedTab()).toBe("persona");

      qc.dispose();
    },
  );

  it.each(["ja", "ko"] as const)(
    "a ?page=len deep-link resolves and lands on a visible page in %s",
    (locale) => {
      setLocale(locale);
      const qc = buildQc();
      const requested = readSettingsPage("?page=len");
      expect(requested).toBe("len");
      qc.open({ page: requested! });

      expect(qc.el.querySelector("#yui-tab-len")).toBeNull();
      expect(qc.selectedTab()).toBe("persona");

      qc.dispose();
    },
  );

  it("shows the Proactive hint link in en when a trigger is off", () => {
    setLocale("en");
    const triggers = { ...defaultLlmTriggers(), idle_cue: false };
    const qc = buildQc({
      llmTriggers: {
        get: () => triggers,
        subscribe: () => () => {},
      },
    });
    qc.open({ page: "react" });

    expect(qc.el.querySelector(".yui-proactive__llm-hint")).not.toBeNull();

    qc.dispose();
  });

  it.each(["ja", "ko"] as const)(
    "hides the Proactive hint link in %s even while a trigger is off",
    (locale) => {
      setLocale(locale);
      const triggers = { ...defaultLlmTriggers(), idle_cue: false, schedule_cue: false };
      const qc = buildQc({
        llmTriggers: {
          get: () => triggers,
          subscribe: () => () => {},
        },
      });
      act(() => qc.open({ page: "react" }));

      expect(qc.el.querySelector(".yui-proactive__llm-hint")).toBeNull();
      expect(qc.el.querySelector(".yui-proactive__llm-link")).toBeNull();

      qc.dispose();
    },
  );
});
