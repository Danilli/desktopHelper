// @vitest-environment jsdom
/**
 * A settings page that fails to render keeps the panel usable: the page area shows the fallback,
 * the rail and search keep working, the page renders again when selected, and one line is logged.
 */

import { act, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPresetRegistry } from "../../../settings/preset/preset-registry";
import type { TabsHandle } from "../../../ui/controls/tabs";
import type { TooltipHostHandle } from "../../../ui/controls/tooltip";
import { setLocale } from "../../../ui/i18n";
import { mountReactRoot } from "../../../ui/react-root/mount-react-root";
import type { PageRecord } from "./page-lifecycle";
import { createQuickControls } from "./quick-controls";
import { SettingsPanel } from "./settings-panel";
import { defaultQcArgs } from "./test-helpers";

const { log } = vi.hoisted(() => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../logger", () => ({ createLogger: () => log }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The injected Local files section throws while `fault.on` is set (83 AC-125 boundary probe). */
function brokenLocalAccess() {
  const fault = { on: true };
  const localAccessSection = () => {
    if (fault.on) throw new Error("unreadable local access section");
    return <div className="yui-local-stub">Local files and commands</div>;
  };
  return { fault, localAccessSection };
}

describe("createQuickControls — a settings page that fails to render", () => {
  let mount: HTMLElement;
  let roots: { unmount(): void }[];

  beforeEach(() => {
    mount = document.body.appendChild(document.createElement("div"));
    roots = [];
    log.error.mockClear();
    setLocale("en");
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.clear();
  });

  afterEach(() => {
    act(() => {
      for (const qc of roots.splice(0)) qc.unmount();
    });
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    localStorage.clear();
  });

  function build(extra: Partial<Parameters<typeof createQuickControls>[0]>) {
    const qc = createQuickControls({
      ...defaultQcArgs(mount),
      presetRegistry: createPresetRegistry(),
      ...extra,
    });
    roots.push({ unmount: qc.dispose });
    return qc;
  }

  const tab = (el: HTMLElement, page: string) =>
    el.querySelector<HTMLButtonElement>(`#yui-tab-${page}`)!;
  const panel = (el: HTMLElement, page: string) =>
    el.querySelector<HTMLElement>(`#yui-panel-${page}`)!;

  it("keeps the rail, the search and the preset header while the failed page shows the fallback", () => {
    const { localAccessSection } = brokenLocalAccess();
    const qc = build({ localAccessSection });
    qc.open();

    expect(panel(qc.el, "perms")).not.toBeNull();
    const perms = panel(qc.el, "perms");
    const title = perms.querySelector<HTMLElement>(".yui-tabpanel__title")!;
    const fallback = perms.querySelector<HTMLElement>(".yui-root-fallback")!;
    expect(fallback.querySelector(".yui-root-fallback__title")?.textContent).toBe(
      "Could not load this page",
    );
    // The page title stays above the fallback.
    expect(title.textContent).toBe("Permissions");
    expect(title.compareDocumentPosition(fallback) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(qc.el.querySelector(".yui-preset")).not.toBeNull();

    const generalTab = tab(qc.el, "general");
    act(() => generalTab.click());
    expect(generalTab.getAttribute("aria-selected")).toBe("true");
    expect(panel(qc.el, "general").hidden).toBe(false);
    expect(panel(qc.el, "general").querySelector(".yui-lang-seg")).not.toBeNull();

    const input = qc.el.querySelector<HTMLInputElement>(".yui-search__input")!;
    act(() => {
      input.value = "language";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(
      panel(qc.el, "general").querySelector(".yui-row.is-match .yui-row__label")?.textContent,
    ).toBe("Language");

    act(() => tab(qc.el, "perms").click());
    expect(panel(qc.el, "perms").hidden).toBe(false);
    expect(panel(qc.el, "perms").querySelector(".yui-root-fallback")).not.toBeNull();
  }, 15000);

  it("renders a page again when it is selected after the fault clears", () => {
    const { fault, localAccessSection } = brokenLocalAccess();
    const qc = build({ localAccessSection });
    qc.open();
    expect(panel(qc.el, "perms").querySelector(".yui-root-fallback")).not.toBeNull();
    expect(panel(qc.el, "perms").querySelector(".yui-local-stub")).toBeNull();

    fault.on = false;
    act(() => tab(qc.el, "general").click());
    act(() => tab(qc.el, "perms").click());
    expect(panel(qc.el, "perms").querySelector(".yui-root-fallback")).toBeNull();
    expect(panel(qc.el, "perms").querySelector(".yui-local-stub")).not.toBeNull();
  });

  it("logs one render_failed for the failed page, never one for the panel root", () => {
    const { localAccessSection } = brokenLocalAccess();
    const qc = build({ localAccessSection });
    qc.open();

    expect(log.error.mock.calls.filter(([event]) => event === "render_failed")).toEqual([
      ["render_failed", expect.objectContaining({ root: "settings-page:perms" })],
    ]);
    expect(log.error).not.toHaveBeenCalledWith(
      "render_failed",
      expect.objectContaining({ root: "settings-panel" }),
    );
  });

  // Every page factory builds a pageStack element, so only the panel's own view map can throw here.
  it("keeps the panel when a page's view factory itself throws", () => {
    const el = document.body.appendChild(document.createElement("div"));
    roots.push(
      mountReactRoot(
        el,
        <SettingsPanel
          pages={
            {
              general: {
                view: () => {
                  throw new Error("bad view factory");
                },
              },
            } as unknown as PageRecord
          }
          initial="general"
          tabs={createRef<TabsHandle>()}
          onSelect={() => {}}
          tooltip={createRef<TooltipHostHandle>()}
          dropHost={createRef<HTMLDivElement>()}
        />,
        { name: "settings-panel", title: "root_fallback.settings_title" },
      ),
    );

    expect(el.querySelector(".yui-rail")).not.toBeNull();
    expect(el.querySelector(".yui-search__input")).not.toBeNull();
    expect(el.querySelector("#yui-panel-general .yui-root-fallback__title")?.textContent).toBe(
      "Could not load this page",
    );
    expect(log.error.mock.calls.filter(([event]) => event === "render_failed")).toEqual([
      ["render_failed", expect.objectContaining({ root: "settings-page:general" })],
    ]);
  });
});
