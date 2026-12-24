// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultNeuroMotionConfig,
  defaultUserConfig,
  serializeUserConfig,
} from "../../config/user-config";
import type { createQuickControls as createQuickControlsType } from "../../features/quick-controls/ui/quick-controls";
import { createSettingsBridge } from "../../io/bridge/settings-bridge";
import { createNeuroMotionSettings } from "../../settings/avatar/neuro-motion-settings";
import { createSpringboneSettings } from "../../settings/avatar/springbone-settings";
import { createEndpointsSettings } from "../../settings/backend/endpoints-settings";
import { createSttServerSettings } from "../../settings/backend/stt-server-settings";
import { createProactiveSettings } from "../../settings/cues/proactive-settings";
import { createScheduleSettings } from "../../settings/cues/schedule-settings";
import { createMoodStore } from "../../settings/mood/mood-store";
import { createFlagSettings } from "../../settings/persisted-store";
import { createPetWindows } from "../../settings/preset/pet-windows";
import { createPresetRegistry } from "../../settings/preset/preset-registry";
import { createPushToTalkSettings } from "../../settings/voice/push-to-talk-settings";
import { setLocale } from "../../ui/i18n";
import { createDisposers } from "../disposers";
import { wireWindowSettings as realWireWindowSettings } from "../settings/wire-window-settings";
import { wireSettingsWindow } from "./wire-settings-window";

const createQuickControls = vi.fn<typeof createQuickControlsType>();
const wireWindowSettings = vi.fn<typeof realWireWindowSettings>();

const settle = () => new Promise<void>((r) => setTimeout(r, 0));
const lifecycle = { current: createDisposers() };

async function open(chatUrl: () => string, extraStores: Record<string, unknown> = {}) {
  const presetRegistry = createPresetRegistry();
  createQuickControls.mockReset();
  wireWindowSettings.mockReset();
  createQuickControls.mockImplementation(
    () =>
      ({
        open: vi.fn(),
        dispose: vi.fn(),
        selectedTab: () => "conn",
      }) as never,
  );
  wireWindowSettings.mockResolvedValue({
    settingsStores: {
      unifiedChatSwitch: createFlagSettings(false),
      moodSwitch: createFlagSettings(true),
      endpointsSettings: createEndpointsSettings(),
      sttServerSettings: createSttServerSettings(),
      pushToTalkSettings: createPushToTalkSettings(),
      proactiveSettings: createProactiveSettings({ locale: "en" }),
      scheduleSettings: createScheduleSettings({ locale: "en" }),
      ...extraStores,
    },
    conversationStores: {
      moodStore: createMoodStore(),
    },
    presetRegistry,
    petWindows: createPetWindows(),
    config: {},
    speaker: {},
    sessionReset: {},
    getEndpoints: () => ({ chat_base_url: chatUrl() }),
  } as never);
  lifecycle.current = createDisposers();
  const app = document.createElement("div");
  await wireSettingsWindow({
    app,
    lifecycle: lifecycle.current,
    presetRegistry,
    createQuickControls,
    wireWindowSettings,
  });
  return { app, presetRegistry };
}

describe("wireSettingsWindow", () => {
  afterEach(async () => {
    lifecycle.current.dispose();
    await settle();
    setLocale("en");
    vi.unstubAllGlobals();
  });

  it("keeps opening on Connection through a locale rebuild after the key connected", async () => {
    let chatUrl = "";
    setLocale("en");
    await open(() => chatUrl);

    chatUrl = "http://localhost:8643/v1";
    setLocale("ko");
    await settle();

    expect(createQuickControls.mock.calls.map(([deps]) => deps.openOnConnection)).toEqual([
      true,
      true,
    ]);
  });

  it("mounts the panel beside the stage, rebuilds only the panel on a new language, and disposes both on close", async () => {
    setLocale("en");
    const { app } = await open(() => "http://localhost:8643/v1");
    const [stage, panelHost] = app.children;

    setLocale("ko");
    await settle();

    expect(stage?.className).toBe("yui-settings-stage");
    expect([...app.children]).toEqual([stage, panelHost]);
    expect(createQuickControls.mock.calls.map(([deps]) => deps.mount)).toEqual([
      panelHost,
      panelHost,
    ]);
    const panel = createQuickControls.mock.results.at(-1)!.value;
    lifecycle.current.dispose();
    expect(panel.dispose).toHaveBeenCalledOnce();
    expect(app.querySelector(".yui-settings-stage")).toBeNull();
  });

  describe("the stage", () => {
    const shown = (app: HTMLElement) =>
      [".yui-settings-stage__name", ".yui-settings-stage__meta"].map(
        (s) => app.querySelector(s)?.textContent,
      );

    beforeEach(() => {
      localStorage.setItem(
        "yui.presets",
        JSON.stringify({
          active: "default",
          list: [
            { id: "default", name: "Yui" },
            { id: "b", name: "Mio" },
          ],
        }),
      );
      localStorage.setItem("yui.live-window.settings-b", "1");
    });
    afterEach(() => localStorage.clear());

    it.each([
      ["main's", "/settings.html", ["Yui", "Main window"]],
      ["a bound window's", "/settings.html?preset=b", ["Mio", "Window open"]],
    ])("names %s own character over its window state", async (_, url, text) => {
      history.replaceState(null, "", url);
      const { app } = await open(() => "http://localhost:8643/v1");

      await vi.waitFor(() => expect(shown(app)).toEqual(text));
    });
  });

  it("opens the panel on the page and key focus the window's URL asks for", async () => {
    history.replaceState(null, "", "/settings.html?page=conn&focus=chat_key");
    await open(() => "http://localhost:8643/v1");

    const panel = createQuickControls.mock.results.at(-1)!.value;
    expect(panel.open).toHaveBeenCalledExactlyOnceWith({ page: "conn", focus: "chat_key" });
  });

  it("opens an open window's panel on the page and key focus a pet window asks for", async () => {
    history.replaceState(null, "", "/settings.html");
    await open(() => "http://localhost:8643/v1");
    const panel = createQuickControls.mock.results.at(-1)!.value;
    panel.open.mockClear();

    await createSettingsBridge(undefined, { windowKind: "pet" }).emitSettingsPage({
      preset: null,
      page: "conn",
      focus: "chat_key",
    });

    await vi.waitFor(() =>
      expect(panel.open).toHaveBeenCalledExactlyOnceWith({ page: "conn", focus: "chat_key" }),
    );
  });

  it("does not open on Connection while chat is configured at window open", async () => {
    await open(() => "http://localhost:8643/v1");

    expect(createQuickControls.mock.calls[0]![0].openOnConnection).toBe(false);
  });

  it("the STT line's check sends the stored STT key", async () => {
    const requests: { url: string; authorization: string | null }[] = [];
    vi.stubGlobal("fetch", ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      requests.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      // The bundled configs load for real, so the window's effective endpoints exist.
      let body = "";
      if (url.startsWith("/configs/")) {
        try {
          body = readFileSync(join(process.cwd(), url), "utf8");
        } catch {
          body = "";
        }
      }
      return Promise.resolve(new Response(body, { status: body ? 200 : 404 }));
    }) as typeof fetch);
    // The real window wiring, so the secret provider the check reads is the one under review.
    const presetRegistry = createPresetRegistry();
    createQuickControls.mockReset();
    createQuickControls.mockImplementation(
      () =>
        ({
          open: vi.fn(),
          dispose: vi.fn(),
          selectedTab: () => "conn",
        }) as never,
    );
    lifecycle.current = createDisposers();
    await wireSettingsWindow({
      app: document.createElement("div"),
      lifecycle: lifecycle.current,
      presetRegistry,
      createQuickControls,
      wireWindowSettings: realWireWindowSettings,
    });

    const deps = createQuickControls.mock.calls.at(-1)![0];
    deps.sttServerSettings.set({ stt_base_url: "https://stt.test/v1" });
    deps.sttKeySettings.setApiKey("stt-key-1841");
    await deps.checkSttServer!();

    const models = requests.find((r) => r.url === "https://stt.test/v1/models");
    expect(models?.authorization).toBe("Bearer stt-key-1841");
  });

  it("injects pushToTalkRow only on an unbound Tauri settings window, and asks for the refusal again on focus", async () => {
    const invoke = vi.fn(async (_command: string, _args?: { event?: string }) => null);
    vi.stubGlobal("__TAURI_INTERNALS__", {
      invoke,
      transformCallback: vi.fn(() => 0),
      metadata: {
        currentWindow: { label: "settings" },
        currentWebview: { label: "settings" },
      },
    });
    vi.stubGlobal("__TAURI_EVENT_PLUGIN_INTERNALS__", { unregisterListener: vi.fn() });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    history.replaceState(null, "", "/settings.html");
    await open(() => "http://localhost:8643/v1");
    expect(typeof createQuickControls.mock.calls[0]![0].pushToTalkRow).toBe("function");

    const asks = () =>
      invoke.mock.calls.filter(([, args]) => args?.event === "yui://push-to-talk-refused-ask")
        .length;
    await vi.waitFor(() => expect(asks()).toBe(1));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(asks()).toBe(2));

    lifecycle.current.dispose();
    history.replaceState(null, "", "/settings.html?preset=b");
    await open(() => "http://localhost:8643/v1");
    expect(createQuickControls.mock.calls[0]![0].pushToTalkRow).toBeUndefined();

    lifecycle.current.dispose();
    await settle();
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/settings.html");
    await open(() => "http://localhost:8643/v1");
    expect(createQuickControls.mock.calls[0]![0].pushToTalkRow).toBeUndefined();
  });

  it("shows user.json enabled at open and writes the neuro switch, preset and fidelity back to user.json", async () => {
    // The browser-dev user.json lives in localStorage under this key (createUserConfigIo).
    const USER_KEY = "yui.dev.len_user_config";
    const stored = JSON.parse(
      serializeUserConfig({
        ...defaultUserConfig(),
        neuro_motion: { ...defaultNeuroMotionConfig(), enabled: true },
      }),
    ) as { neuro_motion: Record<string, unknown> };
    localStorage.setItem(USER_KEY, JSON.stringify(stored));
    const neuroMotionSettings = createNeuroMotionSettings();
    expect(neuroMotionSettings.get().enabled).toBe(false);
    setLocale("en");

    await open(() => "http://localhost:8643/v1", { neuroMotionSettings });
    const deps = createQuickControls.mock.calls.at(-1)![0];
    const store = deps.neuroMotionSettings!;
    // user.json enabled=true is adopted into the store (the switch reads the store, not a stale default).
    await vi.waitFor(() => expect(store.get().enabled).toBe(true));

    act(() => store.setEnabled(false));
    await vi.waitFor(() =>
      expect(
        (JSON.parse(localStorage.getItem(USER_KEY)!) as typeof stored).neuro_motion.enabled,
      ).toBe(false),
    );

    act(() => store.setPreset("lively"));
    act(() => store.setFidelity("speech", false));
    await vi.waitFor(() => {
      const saved = (JSON.parse(localStorage.getItem(USER_KEY)!) as typeof stored).neuro_motion as {
        motion_preset: string;
        fidelity: { speech: boolean };
      };
      expect(saved.motion_preset).toBe("lively");
      expect(saved.fidelity.speech).toBe(false);
    });
    localStorage.removeItem(USER_KEY);
  });

  it("shows user.json springbone at open and writes the authored-physics toggle back without wiping hair_tune", async () => {
    const USER_KEY = "yui.dev.len_user_config";
    const stored = JSON.parse(
      serializeUserConfig({
        ...defaultUserConfig(),
        springbone: { preset: "coat_hair", use_authored: true, hair_tune: true },
      }),
    ) as { springbone: Record<string, unknown> };
    localStorage.setItem(USER_KEY, JSON.stringify(stored));
    const springboneSettings = createSpringboneSettings();
    expect(springboneSettings.get().use_authored).toBe(false);
    setLocale("en");

    await open(() => "http://localhost:8643/v1", { springboneSettings });
    const deps = createQuickControls.mock.calls.at(-1)![0];
    const store = deps.springboneSettings!;
    // user.json is adopted into the store, so the switch shows the saved value.
    await vi.waitFor(() => expect(store.get().use_authored).toBe(true));

    act(() => store.setUseAuthored(false));
    expect(springboneSettings.get().use_authored).toBe(false);
    await vi.waitFor(() =>
      expect((JSON.parse(localStorage.getItem(USER_KEY)!) as typeof stored).springbone).toEqual({
        preset: "coat_hair",
        use_authored: false,
        hair_tune: true,
      }),
    );
    localStorage.removeItem(USER_KEY);
  });
});
