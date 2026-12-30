/** Stores, config, cross-window sync, and the settings panel remounted on locale change, bound to the query's preset when it names one, and editing the preset `?edit=` names. */
import { invoke } from "@tauri-apps/api/core";
import { CHAT_API_KEY_SECRET, STT_API_KEY_SECRET } from "../../config/secrets";
import {
  createUserConfigIo,
  defaultUserConfig,
  type NeuroMotionConfig,
  parseUserConfigText,
  type SpringboneConfig,
} from "../../config/user-config";
import {
  createLocalAccessSection,
  createPresetNameResolver,
  createSettingsLocalAccessClient,
} from "../../features/local-access/settings-window";
import {
  createMirroredRefusedShortcut,
  createPushToTalkRow,
} from "../../features/push-to-talk/settings-window";
import {
  createQuickControls,
  createSettingsStage,
  type LenSettingsPort,
  listOpenApps,
  type OpenaniUiPort,
} from "../../features/quick-controls";
import { createStepAsideClient } from "../../features/step-aside";
import { createSettingsMotionsSection } from "../../features/user-motions/settings-window";
import { importVrmFromFile, removeUserVrm } from "../../io/assets/vrm-import";
import { importVrmaFiles, removeUserVrma } from "../../io/assets/vrma-import";
import { createStateMirror } from "../../io/bridge/core/state-mirror";
import { createDelegationHistory } from "../../io/bridge/delegations/delegation-history";
import { createMirroredDelegations } from "../../io/bridge/delegations/delegations-bridge";
import { createSettingsBridge } from "../../io/bridge/settings-bridge";
import { selectFetch } from "../../io/http/select-fetch";
import { createMcpHost, mcpHostManage } from "../../io/mcp-host/mcp-host";
import { createSttServerCheck } from "../../io/voice/stt-server-check";
import { resolveScreenSourceProvider } from "../../io/window/capture/tauri-screen";
import { subscribeFileDrop } from "../../io/window/file-drop/file-drop";
import { sendStageSpot } from "../../io/window/geometry/stage-spot";
import {
  closeSettingsWindow,
  titleSettingsWindow,
  wireStorageSync,
} from "../../io/window/openers/settings-window";
import { createLogger } from "../../logger";
import type { NeuroMotionSettingsStore } from "../../settings/avatar/neuro-motion-settings";
import {
  createNeuroUserWriter,
  neuroStoreFieldsFromConfig,
} from "../../settings/avatar/neuro-motion-user-sync";
import type { OpenaniUiStatus } from "../../settings/avatar/openani-status-store";
import type { SpringboneSettingsStore } from "../../settings/avatar/springbone-settings";
import {
  createSpringboneUserWriter,
  springboneStoreFieldsFromConfig,
} from "../../settings/avatar/springbone-user-sync";
import { createUserConfigOwner } from "../../settings/avatar/user-config-writer";
import { createStageMood } from "../../settings/mood/stage-mood";
import type { PageRequest } from "../../settings/panels/settings-pages";
import { presetIdForWindow } from "../../settings/preset/active-preset";
import { readBoundPresetId } from "../../settings/preset/bound-preset";
import type { PresetRegistry } from "../../settings/preset/preset-registry";
import { createUnifiedShown } from "../../settings/unified/unified-shown";
import { mergePushToTalk } from "../../settings/voice/push-to-talk-settings";
import { currentOs, isTauri, isWindows } from "../../tauri-env";
import { createVoiceInputStatus } from "../../ui/chips/voice-input-status";
import { subscribe as subscribeLocale, t } from "../../ui/i18n";
import { createImportGate } from "../card-io/import-gate";
import { wireCardIo } from "../card-io/wire-card-io";
import type { Disposers } from "../disposers";
import { wirePetWindowsSync } from "../pet-windows/wire-pet-windows-sync";
import { quickControlsConfigDefaults } from "../settings/config-defaults";
import { wireCueLocaleSync } from "../settings/wire-cue-locale-sync";
import { wirePresetSwitch } from "../settings/wire-preset";
import { wireWindowSettings } from "../settings/wire-window-settings";
import { editTargetUrl } from "./edit-target-url";
import { opensOnConnection, takeRequestedPage, wireSettingsPage } from "./wire-settings-page";
import { wireVoiceMirror } from "./wire-voice-mirror";

const log = createLogger("settings-bootstrap");

/** Wires the settings window into `app`: stores, cross-window sync, and the re-mounting quick controls. */
export async function wireSettingsWindow(deps: {
  app: HTMLElement;
  lifecycle: Disposers;
  presetRegistry: PresetRegistry;
  createQuickControls?: typeof createQuickControls;
  wireWindowSettings?: typeof wireWindowSettings;
}): Promise<void> {
  const { app } = deps;
  const makeQuickControls = deps.createQuickControls ?? createQuickControls;
  const initWindowSettings = deps.wireWindowSettings ?? wireWindowSettings;
  const { register, dispose } = deps.lifecycle;
  const boundId = readBoundPresetId();
  const requested = takeRequestedPage();
  const reloadOnCharacter = (id: string, request?: PageRequest): void =>
    location.replace(
      editTargetUrl(location.href, id, boundId ?? deps.presetRegistry.get().active, request),
    );
  // Listens from the start: an opener may ask for a page while this window still boots.
  const bridge = createSettingsBridge(undefined, { windowKind: "settings" });
  const settingsPage = wireSettingsPage({
    bridge,
    boundId,
    editing: presetIdForWindow,
    active: () => deps.presetRegistry.get().active,
    retarget: reloadOnCharacter,
  });
  register(settingsPage.dispose);

  const shared = await initWindowSettings({
    bridge,
    register,
    isDisposed: deps.lifecycle.isDisposed,
    presetRegistry: deps.presetRegistry,
    log,
  });
  if (!shared) return;
  const {
    settingsStores,
    conversationStores,
    presetRegistry,
    petWindows,
    config,
    vrmSelection,
    swapVrm,
    webSocketClient,
    sessionReset,
  } = shared;
  const {
    speakerSelection,
    swapSpeaker,
    refreshSpeaker,
    pickVoiceImport,
    dropVoiceImport,
    commitVoiceImport,
    registerCopiedVoice,
    removeVoice,
    refreshVoiceList,
    canManageVoices,
    canReuploadVoices,
    canPasteVoiceId,
    checkTtsServer,
  } = shared.speaker;
  const {
    screenshotSettings,
    idleThrottleSettings,
    stepAsidePresentationsSettings,
    playfulReactionsSettings,
    excludedAppsSettings,
    proactiveSettings,
    scheduleSettings,
    workflowSettings,
    agentNotifySettings,
    threadTurnsSettings,
    threadReactionsSettings,
    threadReactionThresholdsSettings,
    presenceSettings,
    proactiveGapSettings,
    screenSettings,
    screenKnobSettings,
    guardrailsSettings,
    lipsyncSettings,
    neuroMotionSettings,
    springboneSettings,
    vadSettings,
    fillerSettings,
    ttsParamsSettings,
    activeHoursSettings,
    basePaceSettings,
    readingsSettings,
    ttsSettings,
    agentSettings,
    userNameSettings,
    themeSettings,
    textSizeSettings,
    endpointsSettings,
    sttServerSettings,
    chatKeySettings,
    sttKeySettings,
    ttsKeySettings,
    cameraSettings,
    gazeSettings,
    toolPanelsSettings,
    dominantHandSettings,
    climbSettings,
    fallSettings,
    dropStaySettings,
    masculineSettings,
    windowSugarSettings,
    entranceSettings,
    bubbleDisplaySettings,
    oneVoiceSettings,
    messageWindowSettings,
    userMotions,
    motionSettings,
    relationsSwitch,
    moodSwitch,
    unifiedChatSwitch,
    pushToTalkSettings,
  } = settingsStores;
  // Quick Controls' session reset and History tab read the same instances the sync reloads.
  const { sessionDiagnostics, chatHistoryStore, signalHistoryStore } = conversationStores;
  const voiceInputStatus = createVoiceInputStatus();
  const sourceProvider = resolveScreenSourceProvider();

  // BYO-VRM import (settings window) — no renderer, delegate load/metadata to pet window. Copy file,
  // add option with filename stem label, select only. Pet window performs actual load cross-window.
  // Cancel (null) silently ignored.
  const importVrm = async (): Promise<void> => {
    const option = await importVrmFromFile(vrmSelection);
    if (option === null) return;
    vrmSelection.addUserOption(option);
    vrmSelection.select(option.id);
  };

  const unifiedShown = createUnifiedShown({
    switch: unifiedChatSwitch,
    onPetWindowsChanged: bridge.onPetWindowsChanged,
  });
  register(unifiedShown.dispose);
  // The delegations list rides the same bridge; this window mirrors it, never a second socket.
  const delegations = createMirroredDelegations({ bridge });
  // The pet window writes the history to storage before it emits the live list, so each emit is the cue to re-read it.
  const delegationHistory = createDelegationHistory();
  const unsubscribeDelegationHistory = delegations.subscribe(() =>
    delegationHistory.reloadFromStorage(),
  );
  const stageMood = createStageMood({
    footPresetId: boundId ?? presetRegistry.get().active,
    windowPresetId: presetIdForWindow(),
    windowStore: conversationStores.moodStore,
    moodSwitch,
  });

  const refusedShortcut =
    boundId === null && isTauri() ? createMirroredRefusedShortcut({ bridge }) : undefined;
  if (refusedShortcut) register(refusedShortcut.dispose);

  const onWindowFocus = (): void => {
    delegations.refresh();
    delegationHistory.reloadFromStorage();
    stageMood.reload();
    refusedShortcut?.refresh();
  };
  window.addEventListener("focus", onWindowFocus);

  // One host across the panel's re-mounts; outside Tauri there is no host and no Plugins page.
  const mcpHost = isTauri() ? createMcpHost() : undefined;
  if (mcpHost) register(mcpHost.dispose);

  const cardImportGate = createImportGate();

  // Len user settings port (83 §1/§9): reads/writes user.json through the native command, edits
  // against the shipped (unmerged) reactions base, lists the oneshot motions + user clips, and
  // previews the avatar scale on the docked pet window through a Tauri event.
  const userConfigIo = createUserConfigIo();
  // One owner serializes every user.json write (the «Поведение» save, neuro_motion and springbone)
  // through a single read-merge-write queue, so concurrent edits never lose each other.
  const userConfigOwner = createUserConfigOwner({ io: userConfigIo });
  const lenSettings: LenSettingsPort = {
    base: () => {
      try {
        const baseCfg = config.getBase();
        const builtIn = Object.entries(baseCfg.motions)
          .filter(([, entry]) => entry.kind === "oneshot")
          .map(([id]) => id);
        const clips = userMotions?.get().clips.map((c) => c.motionId) ?? [];
        return {
          reactions: baseCfg.reactions,
          motions: [...new Set([...builtIn, ...clips])],
        };
      } catch {
        return null; // config failed to load — the page shows a quiet message
      }
    },
    loadUser: async () => {
      const raw = await userConfigIo.read();
      const parsed = parseUserConfigText(raw);
      if (parsed.kind === "ok") {
        return { status: raw === null ? "missing" : "ok", config: parsed.config };
      }
      if (parsed.kind === "unsupported_version") {
        return {
          status: "unsupported_version",
          config: defaultUserConfig(),
          reason: `version ${parsed.version}`,
        };
      }
      return { status: "invalid", config: defaultUserConfig(), reason: parsed.reason };
    },
    saveUser: async (cfg) => {
      // Only the «Поведение» fields come from the page's draft; every other section is patched onto
      // a fresh read inside the owner's queue, so a concurrent neuro/springbone toggle is never lost
      // and a newer-version file blocks the write atomically (the rejection reaches the page's error
      // line via its try/catch around port.saveUser).
      await userConfigOwner.update((current) => ({
        ...current,
        avatar_scale_pct: cfg.avatar_scale_pct,
        pose_rate: cfg.pose_rate,
        reaction_rules: cfg.reaction_rules,
        llm_triggers: cfg.llm_triggers,
      }));
    },
    previewScale: (pct) => {
      if (!isTauri()) return;
      void import("@tauri-apps/api/event")
        .then(({ emit }) => emit("len-scale-preview", { pct }))
        .catch(() => {});
    },
    log: (event, data) => log.info(event, data),
  };

  // OpenANI-1 panel: live status mirrored from the pet window, Retry routed to it, and the
  // program/args/preset/fidelity fields read and written through user.json.
  const openaniStatusMirror = createStateMirror<OpenaniUiStatus>({
    initial: { state: "off" },
    on: (cb) => bridge.onOpenaniStatus((value) => cb(value as OpenaniUiStatus)),
    ask: bridge.emitOpenaniStatusAsk,
  });
  register(openaniStatusMirror.dispose);

  // user.json `neuro_motion` owns the neuro switch, preset and fidelity. The localStorage store
  // mirrors them (the pet window reacts instantly over the settings broadcast) and every edit of
  // the switch or the panel is written back, so a hand-edited `enabled: true` and the toggle agree.
  const readUserNeuro = async (): Promise<NeuroMotionConfig> =>
    (await lenSettings.loadUser()).config.neuro_motion;
  const neuroWriter = createNeuroUserWriter({
    owner: userConfigOwner,
    onError: (err) => log.warn("neuro_config_save_failed", { error: String(err) }),
  });
  const syncNeuroStoreFromUser = (cfg: NeuroMotionConfig): void => {
    neuroMotionSettings?.apply(neuroStoreFieldsFromConfig(cfg));
  };
  // Window open (also: user.json was edited while the app ran): adopt the file's values into the store.
  void readUserNeuro()
    .then((cfg) => {
      if (!deps.lifecycle.isDisposed() && !neuroWriter.busy()) syncNeuroStoreFromUser(cfg);
    })
    .catch((err) => log.warn("neuro_config_load_failed", { error: String(err) }));

  // The switch row and the panel edit the store, which broadcasts at once; the same edit goes to user.json.
  const neuroRowStore: NeuroMotionSettingsStore | undefined = neuroMotionSettings
    ? {
        get: neuroMotionSettings.get,
        current: neuroMotionSettings.current,
        subscribe: neuroMotionSettings.subscribe,
        reloadFromStorage: neuroMotionSettings.reloadFromStorage,
        dispose: neuroMotionSettings.dispose,
        apply: (patch) => neuroMotionSettings.apply(patch),
        setEnabled: (on) => {
          neuroMotionSettings.setEnabled(on);
          void neuroWriter.write({ enabled: on });
        },
        setPreset: (preset) => {
          neuroMotionSettings.setPreset(preset);
          void neuroWriter.write({ motion_preset: preset });
        },
        setFidelity: (key, on) => {
          neuroMotionSettings.setFidelity(key, on);
          const st = neuroMotionSettings.current();
          void neuroWriter.write({
            fidelity: { face: st.face, gestures: st.gestures, speech: st.speech },
          });
        },
      }
    : undefined;

  // user.json `springbone` owns the authored-physics switch and hair tune (same contract as
  // neuro_motion): the store mirrors it and every toggle is written back, so it survives a restart.
  const readUserSpringbone = async (): Promise<SpringboneConfig> =>
    (await lenSettings.loadUser()).config.springbone;
  const springboneWriter = createSpringboneUserWriter({
    owner: userConfigOwner,
    onError: (err) => log.warn("springbone_config_save_failed", { error: String(err) }),
  });
  const syncSpringboneStoreFromUser = (cfg: SpringboneConfig): void => {
    springboneSettings?.apply(springboneStoreFieldsFromConfig(cfg));
  };
  void readUserSpringbone()
    .then((cfg) => {
      if (!deps.lifecycle.isDisposed() && !springboneWriter.busy())
        syncSpringboneStoreFromUser(cfg);
    })
    .catch((err) => log.warn("springbone_config_load_failed", { error: String(err) }));

  // The SpringBone switch row edits the store (broadcast at once) and the same edit goes to user.json.
  const springboneRowSettings: SpringboneSettingsStore | undefined = springboneSettings
    ? {
        ...springboneSettings,
        setUseAuthored: (on) => {
          springboneSettings.setUseAuthored(on);
          void springboneWriter.write({ use_authored: on });
        },
        setEnabled: (on) => {
          springboneSettings.setEnabled(on);
          void springboneWriter.write({ use_authored: on });
        },
        setHairTune: (on) => {
          springboneSettings.setHairTune(on);
          void springboneWriter.write({ hair_tune: on });
        },
      }
    : undefined;

  const openaniUi: OpenaniUiPort = {
    status: openaniStatusMirror,
    retry: () => {
      void bridge.emitOpenaniRetry();
    },
    loadConfig: async () => {
      const loaded = await lenSettings.loadUser();
      const cfg = loaded.config.neuro_motion;
      // Re-entering the Motion page re-reads the file; skip while an edit is still being written.
      if (!neuroWriter.busy()) syncNeuroStoreFromUser(cfg);
      if (!springboneWriter.busy()) syncSpringboneStoreFromUser(loaded.config.springbone);
      return cfg;
    },
    saveConfig: async (patch) => {
      await neuroWriter.write(patch);
    },
  };

  // Read once: a locale change rebuilds the panel, and the page stays until the window closes.
  const openOnConnection = opensOnConnection(shared.getEndpoints());
  const localAccess = createSettingsLocalAccessClient();
  register(localAccess.dispose);
  const localAccessSection = createLocalAccessSection({
    client: localAccess,
    presetName: createPresetNameResolver({
      getPresets: presetRegistry.get,
      getPersona: quickControlsConfigDefaults(config).getPersona,
    }),
  });
  const stepAside = createStepAsideClient();
  register(stepAside.dispose);
  const motionsSection =
    userMotions && motionSettings
      ? createSettingsMotionsSection({
          config,
          userMotions,
          motionSettings,
          agentSettings,
          presetRegistry,
          petWindows,
          editedPresetId: presetIdForWindow(),
          importVrmaFiles,
          removeUserVrma,
          onPreview: bridge.emitMotionPreview,
          stepAside,
        })
      : undefined;
  const pushToTalkRow = refusedShortcut
    ? createPushToTalkRow({
        store: pushToTalkSettings,
        getEffective: () =>
          mergePushToTalk(
            quickControlsConfigDefaults(config).getPushToTalkDefault(),
            pushToTalkSettings.get(),
          ),
        refused: refusedShortcut,
        getEndpoints: shared.getEndpoints,
        subscribeSttServer: sttServerSettings.subscribe,
        os: currentOs(),
        log,
      })
    : undefined;

  // The window is a row: the stage, then the panel's host.
  const stage = createSettingsStage({
    mount: app,
    presetRegistry,
    petWindows,
    boundId,
    agentSettings,
    getPersona: quickControlsConfigDefaults(config).getPersona,
    onSettingsChanged: bridge.onSettingsChanged,
    mood: stageMood.reader,
  });
  const panelHost = app.appendChild(document.createElement("div"));
  panelHost.className = "yui-settings-panel";

  const buildQuickControls = (): ReturnType<typeof createQuickControls> => {
    titleSettingsWindow(t("settings.title"));
    return makeQuickControls({
      mount: panelHost,
      webSocketClient,
      announceSessionReset: sessionReset.announce,
      delegations: {
        get: delegationHistory.get,
        subscribe: delegationHistory.subscribe,
        refresh: delegationHistory.reloadFromStorage,
      },
      // Escape closes the settings window.
      onCloseWindow: closeSettingsWindow,
      agentSettings,
      userNameSettings,
      themeSettings,
      textSizeSettings,
      settings: screenshotSettings,
      idleThrottleSettings,
      stepAsidePresentationsSettings,
      playfulReactionsSettings,
      excludedAppsSettings,
      listOpenApps: () => listOpenApps({ isTauri, invoke }),
      windows: isTauri() && isWindows(),
      gazeSettings,
      toolPanelsSettings,
      dominantHandSettings,
      climbSettings,
      fallSettings,
      dropStaySettings,
      masculineSettings,
      windowSugarSettings,
      entranceSettings,
      proactiveSettings,
      scheduleSettings,
      workflowSettings,
      agentNotifySettings,
      threadTurnsSettings,
      threadReactionsSettings,
      threadReactionThresholdsSettings,
      presenceSettings,
      proactiveGapSettings,
      rateLimitSettings: guardrailsSettings,
      screenSettings,
      screenKnobSettings,
      sourceProvider,
      voiceStatus: voiceInputStatus,
      lipsync: lipsyncSettings,
      neuroMotionSettings: neuroRowStore,
      springboneSettings: springboneRowSettings,
      openaniUi,
      vad: vadSettings,
      fillerSettings,
      ttsParamsSettings,
      activeHoursSettings,
      basePaceSettings,
      readingsSettings,
      ttsSettings,
      vrmSelection,
      swapVrm,
      importVrm,
      removeUserVrm,
      speakerSelection,
      swapSpeaker,
      refreshSpeaker,
      pickVoiceImport,
      dropVoiceImport,
      commitVoiceImport,
      removeVoice,
      refreshVoiceList,
      canManageVoices,
      canReuploadVoices,
      canPasteVoiceId,
      ...wireCardIo({
        registry: presetRegistry,
        vrmSelection,
        speakerSelection,
        removeVoice,
        registerCopiedVoice,
        gate: cardImportGate,
      }),
      ...(isTauri() ? { subscribeFileDrop } : {}),
      // Renderer in main window, pass gain preview via bridge → main window VRM mouth moves.
      onGainPreview: (mouthOpen) => bridge.emitMouthPreview(mouthOpen),
      onGainPreviewEnd: () => bridge.emitMouthPreview(null),
      // The user row's drag preview: this preset's pet window stages each attitude crossing.
      onRelationPreview: bridge.emitRelationPreview,
      // The pet window owns the input source: the request travels there and is submitted.
      onGuide: (guide, text) => bridge.emitHelpGuide({ guide, text }),
      getChatApiKey: () => config.secrets.get(CHAT_API_KEY_SECRET),
      getFetch: selectFetch,
      checkSttServer: createSttServerCheck({
        getEndpoints: shared.getEndpoints,
        getApiKey: () => config.secrets.get(STT_API_KEY_SECRET),
      }),
      checkTtsServer,
      getEndpoints: shared.getEndpoints,
      onResetViewpoint: () => cameraSettings.resetOrbit(),
      endpointsSettings,
      sttServerSettings,
      chatKeySettings,
      sttKeySettings,
      ttsKeySettings,
      ...quickControlsConfigDefaults(config),
      plugins: mcpHost && { host: mcpHost, manage: mcpHostManage },
      sessionDiagnostics,
      transcript: chatHistoryStore,
      signalHistory: signalHistoryStore,
      bubbleDisplaySettings,
      oneVoiceSettings,
      messageWindowSettings,
      presetRegistry,
      petWindows,
      relationsStore: conversationStores.relationsStore,
      relationsSwitch,
      moodSwitch,
      unifiedChatSwitch,
      unifiedShown,
      boundId,
      onEditTarget: (id) => reloadOnCharacter(id),
      showVoiceInput: boundId === null,
      openOnConnection,
      onFirstConversationConnected: bridge.emitFirstConversationConnected,
      onReplayFirstConversation: bridge.emitFirstConversationReplay,
      onOpenDevtools: bridge.emitOpenDevtools,
      localAccessSection,
      motionsSection,
      pushToTalkRow,
      clearLocalAccess: () => localAccess.clearPreset(presetIdForWindow()),
      // Len build (86 §B / 87) + the «Поведение» tab (83/82).
      hideSettings: true,
      lenSettings,
      // The Proactive page's muted hints read the 19 llm_triggers keys and follow user.json edits.
      llmTriggers: {
        get: () => config.getUserConfig().llm_triggers,
        subscribe: (fn) => config.subscribeUser(() => fn()),
      },
    });
  };

  // quick-controls fully re-mounts on display language change (setLocale → i18n.subscribe).
  // Defer to microtask so component doesn't destroy itself during its own click handler.
  let quickControls = buildQuickControls();
  // The panel opens on creation; open() is idempotent and lands on the requested page.
  quickControls.open(requested ?? undefined);
  settingsPage.attach((request) => quickControls.open(request));

  const unsubscribeCueSync = wireCueLocaleSync(settingsStores);
  const unsubscribeLocale = subscribeLocale(() => {
    queueMicrotask(() => {
      if (deps.lifecycle.isDisposed()) return;
      const tab = quickControls.selectedTab();
      quickControls.dispose();
      quickControls = buildQuickControls();
      quickControls.open({ page: tab });
    });
  });

  const disposeVoiceMirror =
    boundId === null ? wireVoiceMirror({ voiceInputStatus, bridge }).dispose : () => {};

  // The pet window stops the turn on the same switch; this window only follows it.
  const disposePresetSwitch = wirePresetSwitch({ registry: presetRegistry, bridge, boundId });

  // Drains LIFO, so registered in reverse of the teardown order.
  register(wirePetWindowsSync({ petWindows, bridge }));
  register(disposePresetSwitch);
  register(() => voiceInputStatus.dispose());
  register(() => window.removeEventListener("focus", onWindowFocus));
  register(disposeVoiceMirror);
  register(() => delegationHistory.dispose());
  register(unsubscribeDelegationHistory);
  register(() => delegations.dispose());
  register(unsubscribeLocale);
  register(stageMood.dispose);
  register(wireStorageSync([{ reloadFromStorage: stageMood.reload }]));
  register(bridge.onSettingsChanged(stageMood.reload));
  register(stage.dispose);
  register(
    sendStageSpot({
      emit: bridge.emitSettingsStage,
      onAsk: bridge.onSettingsStageAsk,
      preset: boundId,
      stage: stage.el,
    }),
  );
  register(unsubscribeCueSync);
  // Runs first: disposing the controls commits dirty endpoint/key fields, which must still
  // reach the broadcast path and a live bridge.
  register(() => quickControls.dispose());
  window.addEventListener("beforeunload", dispose);
}
