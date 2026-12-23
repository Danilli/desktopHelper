/**
 * len-overlay.html entry: the L2 confirmation card (720 px) and the STOP plank (460 px), drawn in
 * an always-on-top window the size of the monitor work area (spec §2.1/§2.5/§2.6, AC-20/AC-27).
 * The pet window stays 400×600 for the avatar; this window is shown only while `pending` > 0, the
 * expired stamp is up or `panic` is on.
 *
 * Input: `helper-overlay:state` {snapshot, rect, name} from the pet window (wire-helper-ux): the
 * character's display name travels with the snapshot so the card copy names it. Clicks: the card
 * is modal (the dim takes everything); with the plank the window passes clicks through everywhere
 * except over the plank itself.
 */
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./len-overlay.css";
import {
  createHelperModal,
  createPlankHitGate,
  type HelperModalMode,
  type HelperSnapshot,
  overlayNeedsOrderFront,
} from "../features/helper-ux";
import { screenCursor, screenWindow } from "../io/window/geometry/tauri-frame-window";
import { lenexecConfirm, lenexecErrorText, lenexecPanic } from "../io/window/lenexec";
import { createLogger, initLogger } from "../logger";

const log = createLogger("len-overlay-main");

interface OverlayState {
  snapshot: HelperSnapshot;
  /** Work area of the monitor the pet window is on (screen points). */
  rect: { x: number; y: number; width: number; height: number } | null;
  /** The character's display name (persona card) for the card's copy; empty when unknown. */
  name?: string;
}

async function bootstrap(): Promise<void> {
  await initLogger();
  const app = document.querySelector<HTMLDivElement>("#app");
  if (!app) throw new Error("#app mount point not found");
  const win = getCurrentWindow();
  const modal = createHelperModal({
    root: app,
    actions: {
      async onConfirm(actionId, decision) {
        const r = await lenexecConfirm(actionId, decision);
        return r.ok ? { ok: true } : { ok: false, error: lenexecErrorText(r.error) };
      },
      async onRestoreHands() {
        const r = await lenexecPanic(false);
        return r.ok ? { ok: true } : { ok: false, error: lenexecErrorText(r.error) };
      },
    },
  });

  let mode: HelperModalMode = "none";
  // A hidden fresh window has click-through off; matching it here lets the first card show without
  // an extra IPC round-trip before show().
  let passThrough = false;
  let cursorTimer: ReturnType<typeof setInterval> | null = null;
  let frontTimer: ReturnType<typeof setInterval> | null = null;
  // Safety-net cadence only: the overlay re-orders immediately on appear/mode/rect/focus changes
  // (see apply + the focus listener), so an unchanged 5 s heartbeat no longer costs 4 IPC/s.
  const FRONT_FALLBACK_MS = 1000;
  // Cursor read cadence in plank mode; the click-through verdict is only re-sent on change.
  const CURSOR_POLL_MS = 200;
  const plankGate = createPlankHitGate();
  let lastRectKey = "";
  /** Rect key of the state the overlay is currently shown for (for order-front change detection). */
  let shownRectKey = "";
  // Window origin for the plank hit test: it only changes when the overlay itself moves, resizes
  // or changes scale — no need to ask Tauri for it every 100 ms tick.
  let frameOrigin: { x: number; y: number } | null = null;
  let cursorReader = screenCursor();
  const invalidateFrame = (): void => {
    frameOrigin = null;
    cursorReader = screenCursor();
  };
  void win.onMoved(invalidateFrame).catch(() => {});
  void win.onResized(invalidateFrame).catch(() => {});
  void win.onScaleChanged(invalidateFrame).catch(() => {});

  /**
   * Orders the overlay back above the pet window: both are always-on-top, so activating the pet
   * (a tap, a hotkey) would otherwise put the avatar over the card's buttons (run2, LUX-33).
   * No focus is taken.
   */
  function orderFront(): void {
    void invoke("window_order_front", { label: win.label }).catch((error) =>
      log.debug("overlay_order_front_failed", { error: String(error) }),
    );
  }

  function startFront(): void {
    if (frontTimer === null) {
      frontTimer = globalThis.setInterval(orderFront, FRONT_FALLBACK_MS);
    }
  }

  function stopFront(): void {
    if (frontTimer !== null) {
      globalThis.clearInterval(frontTimer);
      frontTimer = null;
    }
  }

  async function setPassthrough(ignore: boolean): Promise<void> {
    if (ignore === passThrough) return;
    passThrough = ignore;
    await invoke("set_click_through", { ignore });
  }

  /** While the plank is up, only the plank takes clicks; every other pixel falls through to the desktop. */
  async function syncPlankHit(): Promise<void> {
    if (mode !== "plank") return;
    try {
      let frameFresh = false;
      if (frameOrigin === null) {
        const frame = await screenWindow().frame();
        frameOrigin = { x: frame.x, y: frame.y };
        frameFresh = true;
      }
      const cursor = await cursorReader.point(frameFresh);
      // Stationary cursor: the over/not-over verdict cannot change without a rect change, and a
      // rect/mode change resets the gate in apply(). Skip the rect query and IPC entirely.
      if (!plankGate.cursorMoved(cursor)) return;
      const x = cursor.x - frameOrigin.x;
      const y = cursor.y - frameOrigin.y;
      const r = modal.el.querySelector<HTMLElement>(".helper-plank")?.getBoundingClientRect();
      const over = r ? x >= r.left && x <= r.right && y >= r.top && y <= r.bottom : false;
      if (!plankGate.overChanged(over)) return;
      await setPassthrough(!over);
    } catch (error) {
      log.warn("plank_hit_failed", { error: String(error) });
    }
  }

  function startCursor(): void {
    if (cursorTimer === null)
      cursorTimer = globalThis.setInterval(() => void syncPlankHit(), CURSOR_POLL_MS);
  }

  function stopCursor(): void {
    if (cursorTimer !== null) {
      globalThis.clearInterval(cursorTimer);
      cursorTimer = null;
    }
  }

  async function apply(state: OverlayState): Promise<void> {
    const next = modal.mode(state.snapshot);
    // The 5 s helper.status/helper.pending heartbeat re-sends an unchanged snapshot: while nothing modal
    // is up there is nothing to draw, move or show.
    if (next === "none" && mode === "none") return;
    const wasHidden = mode === "none";
    const rectKey = state.rect
      ? `${state.rect.x},${state.rect.y},${state.rect.width},${state.rect.height}`
      : shownRectKey;
    const orderNow = overlayNeedsOrderFront(mode, next, shownRectKey, rectKey);
    modal.setName(state.name ?? "");
    modal.render(state.snapshot);
    if (next === "none") {
      stopCursor();
      stopFront();
      shownRectKey = "";
      mode = "none";
      await win.hide();
      return;
    }
    if (state.rect) {
      const r = state.rect;
      // Only move/resize when the work area actually changed; the overlay is reused between cards.
      if (rectKey !== lastRectKey) {
        await screenWindow().setFrame(r);
        lastRectKey = rectKey;
        frameOrigin = null;
        cursorReader = screenCursor();
      }
    }
    // A new card/plank/rect must re-evaluate the hit test even with a stationary cursor.
    plankGate.reset();
    if (next === "card") {
      stopCursor();
      await setPassthrough(false); // modal: the card and its dim take every click
    } else {
      await syncPlankHit();
      startCursor();
    }
    mode = next;
    shownRectKey = rectKey;
    if (wasHidden) await win.show();
    startFront();
    if (orderNow) orderFront();
  }

  // Serialize: two quick snapshots must not interleave their place/show calls.
  let chain: Promise<void> = Promise.resolve();
  void listen<OverlayState>("helper-overlay:state", (event) => {
    const state = event.payload;
    chain = chain
      .then(() => apply(state))
      .catch((error) => log.warn("overlay_state_failed", { error: String(error) }));
  });

  // Focus changes while a card/plank is up are the second event that can put the pet above it.
  globalThis.addEventListener("focus", () => {
    if (mode !== "none") orderFront();
  });
  await win.hide();
  // A snapshot emitted while this page was still booting must not wait for the next heartbeat.
  void emit("helper-overlay:ready");
}

void bootstrap().catch((error) => {
  log.error("boot_failed", { error: String(error) });
});
