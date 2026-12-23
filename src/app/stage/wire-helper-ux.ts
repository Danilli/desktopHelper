/**
 * Helper UX wiring (pet window): helper.* frames (legacy len.* alias included) -> store / thought
 * queue -> layers, the reaction engine and player behind the tap source and the rail, native
 * LenExec calls, Click-through force-off while an L2 card or the STOP plank shows. One place that
 * composes the slices.
 */
import type { AppConfig } from "../../config/load";
import type { ConfigStore } from "../../config/store";
import type { ReactionActionId } from "../../config/validators/reactions/types";
import type { TapReactions } from "../../dispatcher/sources/gesture/tap-source";
import { wireDances } from "../../features/dances";
import {
  createHelperLayers,
  createHelperStore,
  createThoughtQueue,
  type HelperLayerGeometry,
  type HelperLayers,
  type HelperSnapshot,
  type HelperStore,
  type RailActionId,
} from "../../features/helper-ux";
import {
  createLocalSpeech,
  createReactionEngine,
  createReactionPlayer,
  type ReactionEngine,
  type WorldState,
} from "../../features/reactions";
import type { WebSocketClient } from "../../io/chat/websocket/websocket-client";
import { screenWindow } from "../../io/window/geometry/tauri-frame-window";
import { lenexecConfirm, lenexecErrorText, lenexecPanic } from "../../io/window/lenexec";
import {
  createHelperOverlayWindow,
  OVERLAY_WINDOW_LABEL,
  petMonitorWorkArea,
} from "../../io/window/openers/helper-overlay-window";
import type { HitTestController } from "../../io/window/pet/hit-test";
import type { Logger } from "../../logger";
import type { Renderer } from "../../renderer";
import { classifyZone, orderZones } from "../../renderer/geometry/hit/zone-hit";
import { isTauri } from "../../tauri-env";

export interface HelperUxWiring {
  /** Handed to the tap source: zone classification and event dispatch. */
  reactions: TapReactions;
  /** A hotkey / tray press: the same path as the rail's STOP. */
  stop(): Promise<void>;
  /** Opens the MMB actions panel (the character menu item «Действия: {name}…» calls it). */
  openActions(): void;
  store: HelperStore;
  engine: ReactionEngine;
  layers: HelperLayers;
  dispose(): void;
}

/**
 * The modal-relevant part of a snapshot: the overlay window only needs a new state when this
 * changes. The 5 s helper.status/helper.pending heartbeat changes `seq` every time but nothing here,
 * so heartbeats no longer cost an IPC frame and an overlay render.
 */
export function overlayStateKey(snap: HelperSnapshot): string {
  return JSON.stringify([
    snap.known,
    snap.status?.panic ?? false,
    snap.pending.map((p) => [p.action_id, p.what, p.where, p.risk, p.risk_text, p.expires_at]),
    snap.expired ? [snap.expired.action_id, snap.expired.until] : null,
  ]);
}

export function wireHelperUx(deps: {
  root: HTMLElement;
  /** The stage element that receives pointer gestures (MMB opens the actions panel, F-01). */
  stage?: HTMLElement;
  config: Pick<ConfigStore, "get" | "subscribe">;
  renderer: Pick<
    Renderer,
    | "getZoneAnchors"
    | "getSilhouetteBounds"
    | "showFace"
    | "playMotion"
    | "getCurrentMotion"
    | "onTick"
    | "onMotionChange"
  > & { hitTest?(x: number, y: number): boolean };
  socket: Pick<WebSocketClient, "onHelper" | "onTurnEnd" | "onState"> | undefined;
  hitTest: Pick<HitTestController, "holdCapture">;
  speech: Parameters<typeof createLocalSpeech>[0];
  /** Rail actions that are not reactions. */
  host: {
    stopTurn(): void;
    startRest(): void;
  };
  log: Logger;
  now?: () => number;
  /** How long an avatar tap peeks the idle status bubble (`avatar.json → helper_ux.status_peek_ms`). */
  statusPeekMs?: () => number;
  /** The character's display name (persona card): the panel label and the overlay card's copy. */
  characterName?: () => string;
  /** True while the masculine motion style is on (the «Погладить» tile is disabled with a reason). */
  masculineEnabled?: () => boolean;
  /** She sits or peeks on a window: a reaction then plays its emotion and replica, not its motion. */
  isPerched?: () => boolean;
  /** Masculine motion style: while on, a head-pat hold is suppressed (106 M-4). */
  isMasculine?: () => boolean;
  /** Takes her off the window she holds (and lets her fall or step down) before a dance starts. */
  leavePerch?: () => Promise<void>;
}): HelperUxWiring {
  const now = deps.now ?? Date.now;
  const store = createHelperStore(now);
  const thoughts = createThoughtQueue();

  const world = (): WorldState => {
    const s = store.get();
    const st = s.status;
    return {
      status: st?.state ?? "idle",
      turn_active: st?.turn_active ?? false,
      pending: s.pending.length,
      panic: st?.panic ?? false,
      offline: st?.state === "offline",
      state_age_ms: st ? Math.max(0, now() - st.since) : 0,
    };
  };

  const engine = createReactionEngine(deps.config.get().reactions, {
    world,
    now,
    ...(deps.isMasculine ? { masculine: deps.isMasculine } : {}),
    log: (e) => {
      if (e.event === "reaction" || e.event === "pat_suppressed") deps.log.info(e.event, e.data);
      else deps.log.debug(e.event, e.data);
    },
  });
  let isDancing = (): boolean => false;
  const player = createReactionPlayer({
    renderer: deps.renderer,
    say: createLocalSpeech(deps.speech),
    isPanic: () => world().panic,
  });
  let ordered = orderZones(deps.config.get().reactions.zones);

  const unsubConfig = deps.config.subscribe((cfg: AppConfig, changed) => {
    if (!changed.has("reactions")) return;
    try {
      engine.rebuild(cfg.reactions);
      ordered = orderZones(cfg.reactions.zones);
      deps.log.info("reactions_rebuilt", { rules: cfg.reactions.rules.length });
    } catch (error) {
      deps.log.warn("reactions_config_invalid", { error: String(error) });
    }
  });

  const dispatch = (event: Parameters<ReactionEngine["dispatch"]>[0]): void => {
    const options = isDancing()
      ? { faceOnly: true }
      : deps.isPerched?.()
        ? { perchOnly: true }
        : undefined;
    player.play(engine.dispatch(event, options));
  };

  const reactions: TapReactions = {
    zoneAt: (pos) => {
      const zone = classifyZone(
        pos,
        ordered,
        deps.renderer.getZoneAnchors(),
        deps.renderer.getSilhouetteBounds(),
      );
      deps.log.debug("zone_hit", { zone, x: Math.round(pos.x), y: Math.round(pos.y) });
      return zone;
    },
    dispatch: (e) => dispatch({ trigger: e.trigger, zone: e.zone, ts: e.ts }),
  };

  async function panic(on: boolean): Promise<{ ok: boolean; error?: string }> {
    const r = await lenexecPanic(on);
    return r.ok ? { ok: true } : { ok: false, error: lenexecErrorText(r.error) };
  }

  // DG-01/DG-02/F-08: the rail, the actions panel and the bubble anchor to the avatar's skeleton
  // (chest/head) and silhouette. The renderer's projections are already in window client CSS px;
  // the work area is the monitor's, shifted into the same space (refreshed on move/resize/scale).
  let workClient: HelperLayerGeometry["workArea"] = null;
  const geometry = (): HelperLayerGeometry | null => {
    const silhouette = deps.renderer.getSilhouetteBounds();
    const anchors = deps.renderer.getZoneAnchors();
    const head = anchors?.head ?? null;
    const chest = anchors?.chest ?? null;
    if (!silhouette && !head && !chest) return null;
    return {
      silhouette,
      head: head ? { x: head.x, y: head.y } : null,
      chest: chest ? { x: chest.x, y: chest.y } : null,
      workArea: workClient,
    };
  };

  // The actions panel keeps the window interactive while it shows (like an L2 card): it sits
  // outside the avatar's alpha, so the hit-test must not flip the window click-through on it.
  let releaseActionsCapture: (() => void) | null = null;
  const layers = createHelperLayers({
    root: deps.root,
    thoughts,
    now,
    geometry,
    // F-05: the rail is hidden by default in the Helper build; its actions live in the MMB panel.
    showRail: false,
    ...(deps.statusPeekMs ? { statusPeekMs: deps.statusPeekMs } : {}),
    ...(deps.characterName ? { characterName: deps.characterName } : {}),
    ...(deps.masculineEnabled ? { isPatDisabled: deps.masculineEnabled } : {}),
    onActionsOpenChange(open) {
      if (open && !releaseActionsCapture) {
        releaseActionsCapture = deps.hitTest.holdCapture("helper-actions");
      } else if (!open && releaseActionsCapture) {
        releaseActionsCapture();
        releaseActionsCapture = null;
      }
    },
    actions: {
      onRailAction(id: RailActionId) {
        if (world().panic) return;
        if (id === "dances") {
          void import("../../features/dances").then(({ openDancesWindow }) => openDancesWindow());
          return;
        }
        if (id === "stop_turn") return deps.host.stopTurn();
        if (id === "rest") deps.host.startRest();
        dispatch({ trigger: "action", action: id as ReactionActionId, ts: now() });
      },
      onStop: () => void panic(true),
      async onConfirm(actionId, decision) {
        store.decided(actionId);
        const r = await lenexecConfirm(actionId, decision);
        return r.ok ? { ok: true } : { ok: false, error: lenexecErrorText(r.error) };
      },
      onRestoreHands: () => panic(false),
    },
  });

  // Follow the avatar (renderer frames): the panel follows at ≤ 30 Hz while it is open (F-08),
  // the rest stays throttled to 100 ms. The window's work area refreshes on its own events.
  let disposed = false;
  let lastPanelAt = 0;
  let lastLayoutAt = 0;
  const unsubTick = deps.renderer.onTick(() => {
    const at = now();
    if (layers.isActionsOpen()) {
      if (at - lastPanelAt < 34) return;
      lastPanelAt = at;
      layers.relayout();
      return;
    }
    if (at - lastLayoutAt < 100) return;
    lastLayoutAt = at;
    layers.relayout();
  });
  const refreshWorkArea = async (): Promise<void> => {
    try {
      const wa = await petMonitorWorkArea();
      if (disposed) return;
      if (!wa) {
        workClient = null;
      } else {
        const frame = await screenWindow().frame();
        if (disposed) return;
        workClient = {
          left: wa.x - frame.x,
          top: wa.y - frame.y,
          right: wa.x + wa.width - frame.x,
          bottom: wa.y + wa.height - frame.y,
        };
      }
    } catch (error) {
      workClient = null;
      deps.log.debug("helper_work_area_failed", { error: String(error) });
    }
    layers.relayout();
  };
  const unsubWindow: Array<() => void> = [];
  if (isTauri()) {
    void refreshWorkArea();
    void import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }): Promise<Array<() => void>> => {
        if (disposed) return [];
        const win = getCurrentWindow();
        const refresh = () => void refreshWorkArea();
        return Promise.all([
          win.onMoved(refresh),
          win.onResized(refresh),
          win.onScaleChanged(refresh),
        ]);
      })
      .then((uns) => {
        if (disposed) {
          for (const un of uns) un();
          return;
        }
        unsubWindow.push(...uns);
      })
      .catch((error) => deps.log.debug("helper_window_watch_failed", { error: String(error) }));
  }

  // L2 card and STOP plank live in a separate overlay window (AC-20/27): created on the first
  // card/stamp/plank instead of hidden at boot (a hidden WebView2 costs memory in idle), then
  // handed the snapshot + the work area of the pet window's monitor on every store change.
  let overlayWindow: Promise<void> | null = null;
  const ensureOverlayWindow = (): Promise<void> => {
    if (!overlayWindow) {
      overlayWindow = createHelperOverlayWindow().catch((error) => {
        overlayWindow = null; // let the next snapshot try again
        throw error;
      });
    }
    return overlayWindow;
  };
  let overlayQueue: Promise<void> = Promise.resolve();
  let overlayKey = "";
  let eventApi: Promise<typeof import("@tauri-apps/api/event")> | null = null;
  const loadEventApi = () => (eventApi ??= import("@tauri-apps/api/event"));
  const syncOverlay = (snap: HelperSnapshot, force = false): void => {
    if (!isTauri()) return;
    const key = overlayStateKey(snap);
    if (!force && key === overlayKey) return;
    overlayKey = key;
    // The overlay needs the monitor work area only while a card, stamp or plank is up.
    const modal = (snap.status?.panic ?? false) || snap.pending.length > 0 || snap.expired !== null;
    // Nothing to show and no window yet: keep it uncreated.
    if (!modal && overlayWindow === null) return;
    overlayQueue = overlayQueue
      .then(async () => {
        const created = ensureOverlayWindow();
        const rect = modal ? await petMonitorWorkArea() : null;
        await created;
        const { emitTo } = await loadEventApi();
        await emitTo(OVERLAY_WINDOW_LABEL, "helper-overlay:state", {
          snapshot: snap,
          rect,
          name: deps.characterName?.() ?? "",
        });
      })
      .catch((error) => {
        overlayKey = ""; // let the next snapshot retry instead of staying silent
        deps.log.warn("helper_overlay_state_failed", { error: String(error) });
      });
  };
  // The overlay page may finish booting after the first snapshot was sent: it asks for the
  // current state when its listener is up, so the first card is not delayed to the next heartbeat.
  let unsubOverlayReady: (() => void) | null = null;
  if (isTauri()) {
    void loadEventApi()
      .then(({ listen }) => listen("helper-overlay:ready", () => syncOverlay(store.get(), true)))
      .then((unlisten) => {
        unsubOverlayReady = unlisten;
      })
      .catch((error) =>
        deps.log.warn("helper_overlay_ready_listen_failed", { error: String(error) }),
      );
  }

  // Click-through off for as long as an L2 card or the plank shows; the user's switch comes back after.
  let releaseCapture: (() => void) | null = null;
  let loggedState: string | null = null;
  const unsubStore = store.subscribe((snap) => {
    const state = snap.status?.state ?? null;
    if (state !== null && state !== loggedState) {
      loggedState = state;
      deps.log.info("status_bubble", { reason: "state", state });
    }
    const forced = (snap.status?.panic ?? false) || snap.pending.length > 0;
    if (forced && !releaseCapture) {
      // Do not raise/focus the pet window here: the overlay is ordered above it (window_order_front),
      // and focusing the pet would put the avatar back over the card's buttons (run2, LUX-33).
      releaseCapture = deps.hitTest.holdCapture("helper-ux");
    } else if (!forced && releaseCapture) {
      releaseCapture();
      releaseCapture = null;
    }
    if (snap.status?.panic) engine.tick(); // charge reset on panic
    layers.render(snap);
    syncOverlay(snap);
  });

  const unsubSocket = [
    deps.socket?.onHelper((frame) => {
      if (frame.type === "helper.thought") {
        thoughts.push(frame, now());
        layers.tick();
        return;
      }
      store.apply(frame);
    }),
    deps.socket?.onTurnEnd(() => thoughts.turnEnded(now())),
    deps.socket?.onState((s) => {
      // Ready = a new gateway epoch (a restarted gateway counts helper.status seq from 1 again).
      if (s.kind === "ready") store.reconnected();
      else store.disconnected();
    }),
  ];

  // F-01: MMB on the avatar toggles the actions panel. A middle click is a sub-4 px, sub-300 ms
  // press that passed the alpha hit-test; preventDefault suppresses the WebView autoscroll. The
  // wheel and window drag are untouched (they listen to the primary button only).
  let middleDown: { x: number; y: number; t: number; pointerId: number } | null = null;
  const onMiddleDown = (e: Event): void => {
    const pe = e as PointerEvent;
    if (pe.button !== 1) return;
    middleDown = { x: pe.clientX, y: pe.clientY, t: now(), pointerId: pe.pointerId };
    pe.preventDefault();
  };
  const onMiddleUp = (e: Event): void => {
    const pe = e as PointerEvent;
    if (pe.button !== 1 || !middleDown || pe.pointerId !== middleDown.pointerId) return;
    const down = middleDown;
    middleDown = null;
    const dist = Math.hypot(pe.clientX - down.x, pe.clientY - down.y);
    if (dist > 4 || now() - down.t > 300) return;
    if (deps.renderer.hitTest && !deps.renderer.hitTest(pe.clientX, pe.clientY)) return;
    if (layers.isActionsOpen()) {
      layers.closeActions();
      return;
    }
    layers.openActions();
  };
  const onMiddleAux = (e: Event): void => {
    if ((e as MouseEvent).button === 1) e.preventDefault();
  };
  // D24 / AC-116: a tap (primary, sub-4 px, sub-300 ms, over the avatar's alpha) peeks the idle
  // status bubble for status_peek_ms. It never swallows the tap: the reaction engine still fires.
  let tapDown: { x: number; y: number; t: number; pointerId: number } | null = null;
  const onTapDown = (e: Event): void => {
    const pe = e as PointerEvent;
    if (pe.button !== 0) return;
    tapDown = { x: pe.clientX, y: pe.clientY, t: now(), pointerId: pe.pointerId };
  };
  const onTapUp = (e: Event): void => {
    const pe = e as PointerEvent;
    if (!tapDown || pe.pointerId !== tapDown.pointerId) return;
    const down = tapDown;
    tapDown = null;
    const dist = Math.hypot(pe.clientX - down.x, pe.clientY - down.y);
    if (dist > 4 || now() - down.t > 300) return;
    if (deps.renderer.hitTest && !deps.renderer.hitTest(pe.clientX, pe.clientY)) return;
    // Only a tap that actually showed the bubble is logged as one (no status bubble = no event).
    if (layers.peekStatus()) {
      deps.log.info("status_bubble", { reason: "click", state: world().status });
    }
  };
  if (deps.stage) {
    deps.stage.addEventListener("pointerdown", onMiddleDown);
    deps.stage.addEventListener("pointerdown", onTapDown);
    deps.stage.addEventListener("auxclick", onMiddleAux);
    window.addEventListener("pointerup", onMiddleUp);
    window.addEventListener("pointerup", onTapUp);
  }

  const tickTimer = globalThis.setInterval(() => {
    engine.tick();
    if (store.tick()) layers.render(store.get());
  }, 1000);

  const dancesWiring = wireDances({
    renderer: deps.renderer,
    helperStore: store,
    log: deps.log,
    leavePerch: deps.leavePerch,
  });
  isDancing = dancesWiring.isDancing;

  return {
    reactions,
    stop: async () => void (await panic(true)),
    openActions: () => void layers.openActions(),
    store,
    engine,
    layers,
    dispose() {
      disposed = true;
      globalThis.clearInterval(tickTimer);
      unsubTick();
      if (deps.stage) {
        deps.stage.removeEventListener("pointerdown", onMiddleDown);
        deps.stage.removeEventListener("pointerdown", onTapDown);
        deps.stage.removeEventListener("auxclick", onMiddleAux);
        window.removeEventListener("pointerup", onMiddleUp);
        window.removeEventListener("pointerup", onTapUp);
      }
      releaseActionsCapture?.();
      releaseActionsCapture = null;
      for (const un of unsubWindow) un();
      unsubOverlayReady?.();
      unsubConfig();
      unsubStore();
      for (const u of unsubSocket) u?.();
      releaseCapture?.();
      player.dispose();
      layers.dispose();
      dancesWiring.dispose();
    },
  };
}
