/**
 * Len UX layers in the pet window (variant B «Рейка»): status bubble, thought cloud, rail and the
 * MMB actions panel. Plain DOM, driven by `render()` from the store snapshot and `tick()` once a
 * second-ish for the counters and the thought queue.
 *
 * The modal L2 card and the STOP plank are NOT here: they live in the overlay window
 * (`len-modal.ts`) so their 720/460 px width is never squeezed by the 400 px avatar window
 * (AC-20 / AC-27). There is no charge, no hearts and no shoulder pill anywhere in this file
 * (spec D1/D2).
 *
 * MMB panel (81 §3.2 F-04/F-06/F-08, 80 §2): 176×281 plate anchored to the chest bone with
 * EMA smoothing, dimmed to 0.25 while it overlaps a thought cloud / speech bubble. The rail is
 * hidden by default (F-05) and returns only through the `showRail` opt-in.
 */

import type { LenState, LenStatusFrame } from "../../../contract/len-events";
import { t } from "../../../ui/i18n";
import { createHoldGate, HOLD_MS } from "../dispatcher/hold";
import { bubbleLines, counterSeconds, tone } from "../dispatcher/status-text";
import { type LenSnapshot, viewOf } from "../dispatcher/store";
import type { ThoughtQueue } from "../dispatcher/thought-queue";
import "./len-layers.css";

export type RailActionId = "encourage" | "pat" | "praise" | "stop_turn" | "rest" | "dances";

export interface LenLayerActions {
  onRailAction(id: RailActionId): void;
  /** STOP held for 1.5 s. */
  onStop(): void;
  /** Modal actions stay in the shared actions object; only the overlay window calls them. */
  onConfirm?(
    actionId: string,
    decision: "allow" | "allow_turn" | "deny",
  ): Promise<{ ok: boolean; error?: string }>;
  onRestoreHands?(): Promise<{ ok: boolean; error?: string }>;
}

/** Where the rail / panel / status bubble anchor: the avatar's silhouette, head and chest in
 *  window CSS px (the same space the layer lives in), and the work area clipped to the window. */
export interface LenLayerGeometry {
  silhouette: { left: number; right: number; top: number; bottom: number } | null;
  head: { x: number; y: number } | null;
  /** Projection of the chest bone (`upperChest ?? chest`) — the MMB panel's anchor (F-08). */
  chest?: { x: number; y: number } | null;
  workArea: { left: number; top: number; right: number; bottom: number } | null;
}

export interface LenLayersDeps {
  root: HTMLElement;
  thoughts: ThoughtQueue;
  actions: LenLayerActions;
  /** Avatar geometry for DG-01/DG-02/F-08 anchoring; absent → the CSS fallback positions apply. */
  geometry?: () => LenLayerGeometry | null;
  /** Opt-in rail (F-05): hidden by default in the Len build; restore it from settings (P1). */
  showRail?: boolean;
  /** Notified whenever the MMB panel opens or closes (the wiring holds click-through capture). */
  onActionsOpenChange?: (open: boolean) => void;
  /** How long a tap on the avatar peeks the idle status bubble (`avatar.json → len_ux.status_peek_ms`). */
  statusPeekMs?: () => number;
  /** True while the masculine motion style is on: the «Погладить» tile is disabled with a reason. */
  isPatDisabled?: () => boolean;
  now?: () => number;
  /** Timers bound locally (WebKit throws on `deps.setInterval`). */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

export interface LenLayers {
  render(snapshot: LenSnapshot): void;
  tick(): void;
  /** Re-anchors the rail, the actions panel and the bubble after the avatar, the window or the work area moved. */
  relayout(): void;
  /** Opens the MMB actions panel (no-op while L2/panic/stopped hide the layer). */
  openActions(): boolean;
  closeActions(opts?: { immediate?: boolean }): void;
  toggleActions(): void;
  isActionsOpen(): boolean;
  /** A tap on the avatar: shows the idle status bubble for `status_peek_ms`; true when it shows. */
  peekStatus(): boolean;
  /** Layer root, for the interactive-overlay selectors and tests. */
  readonly el: HTMLElement;
  dispose(): void;
}

/** DG-01/DG-02 geometry: the rail sits 8 px left of the silhouette, the bubble 40 px above the head. */
const RAIL_WIDTH = 66;
const RAIL_GAP = 8;
const EDGE = 4;
/** Status bubble gap above the head and size of its pointer diamond (both CSS px). */
const BUBBLE_GAP = 40;
const TAIL_SIZE = 14;
/** Thought cloud beside the head: clearance from the head bone to the cloud's near (right) edge,
 *  and its margin to the window / work-area edge (CSS px). The cloud's tail is on that near edge. */
const CLOUD_HEAD_GAP = 56;
const CLOUD_EDGE = 4;
/** Head bone height under the hair top when only the silhouette is known (measured: 48 px). */
const HEAD_BONE_DY = 48;
/** Fallback heights when layout is not readable (jsdom / display:none). */
const RAIL_FALLBACK_QTY = 376;
const BUBBLE_FALLBACK_H = 44;
const CLOUD_FALLBACK_H = 34;
/** Default idle status-bubble peek after a tap (ms) when the config omits or breaks the value. */
export const STATUS_PEEK_DEFAULT_MS = 4000;
const STATUS_PEEK_MIN_MS = 1000;
const STATUS_PEEK_MAX_MS = 10000;
/** Minimum on-screen time for a terminal state before the bubble may leave (spec 2.3). */
const MIN_SHOW_MS: Partial<Record<LenState, number>> = { success: 2000, error: 3000 };

/** MMB panel geometry (80 §2.1/§2.3). */
const PANEL_W = 176;
const PANEL_H = 281;
const PANEL_GAP = 70; // distance from the chest to the panel's near edge
const PANEL_Y_OFFSET = 8; // vertical centre = chest.y − 8
const PANEL_EDGE = 8; // clamp to the window / work area
/** Anchor smoothing (F-08): EMA τ, deadband, snap threshold, snap after a pause. */
const ANCHOR_TAU_MS = 120;
const ANCHOR_DEADBAND_PX = 2;
const ANCHOR_SNAP_PX = 48;
const ANCHOR_SNAP_GAP_MS = 500;
/** Overlap dimming (F-06): panel bbox inflation, exit gap, absence window. */
const DIM_INFLATE = 4;
const DIM_GAP = 8;
const DIM_CLEAR_MS = 120;
const DIM_CHECK_MS = 50;
const CLOSE_ANIM_MS = 100;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const clamp = (v: number, lo: number, hi: number): number =>
  Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Rail left/top from the silhouette: left of it when there is room, else mirrored to its right. */
function railPosition(s: Box, railH: number, wa: Box): { left: number; top: number } | null {
  if (!(railH > 0)) return null;
  const minLeft = wa.left + EDGE;
  const maxLeft = wa.right - EDGE - RAIL_WIDTH;
  const leftOfSilhouette = s.left - RAIL_GAP - RAIL_WIDTH;
  const rightOfSilhouette = s.right + RAIL_GAP;
  const left =
    leftOfSilhouette >= minLeft
      ? leftOfSilhouette
      : rightOfSilhouette <= maxLeft
        ? rightOfSilhouette
        : leftOfSilhouette;
  return {
    left: clamp(left, minLeft, maxLeft),
    top: clamp((s.top + s.bottom) / 2 - railH / 2, wa.top + EDGE, wa.bottom - EDGE - railH),
  };
}

/**
 * Panel top-left from the chest (80 §2.3): right edge = chest.x − 70, centre = chest.y − 8.
 * Mirrored to the right when the left side lacks room, clamped 8 px into the window ∩ work area.
 * Fallback without bones: silhouette centre X and silhouette.top + 0.4·h (never a hand).
 */
function panelTargetPosition(
  g: LenLayerGeometry,
  win: Box,
  wa: Box,
): { left: number; top: number } | null {
  const s = g.silhouette;
  const chest = g.chest ?? null;
  const cx = chest?.x ?? (s ? (s.left + s.right) / 2 : null);
  const cy = chest?.y ?? (s ? s.top + 0.4 * (s.bottom - s.top) : null);
  if (cx === null || cy === null) return null;
  const box: Box = {
    left: Math.max(win.left, wa.left),
    top: Math.max(win.top, wa.top),
    right: Math.min(win.right, wa.right),
    bottom: Math.min(win.bottom, wa.bottom),
  };
  const minLeft = box.left + PANEL_EDGE;
  const maxLeft = box.right - PANEL_EDGE - PANEL_W;
  const leftSide = cx - PANEL_GAP - PANEL_W;
  const rightSide = cx + PANEL_GAP;
  let left: number;
  if (leftSide >= minLeft) left = leftSide;
  else if (rightSide <= maxLeft) left = rightSide;
  else left = leftSide;
  left = clamp(left, minLeft, maxLeft);
  const top = clamp(
    cy - PANEL_Y_OFFSET - PANEL_H / 2,
    box.top + PANEL_EDGE,
    box.bottom - PANEL_EDGE - PANEL_H,
  );
  return { left, top };
}

interface BubblePlacement {
  left: number;
  top: number;
  /** Which edge the pointer diamond sits on: the bottom while the bubble is above the head. */
  tail: "bottom" | "top";
  /** Diamond's left inside the bubble. */
  tailX: number;
}

/** Bubble left/top over the head (hair top = silhouette top, else the head bone less half a head). */
function bubblePosition(
  g: LenLayerGeometry,
  sbW: number,
  sbH: number,
  wa: Box,
): BubblePlacement | null {
  const { silhouette: s, head } = g;
  const hairTop = s ? s.top : head ? head.y - 24 : null;
  const cx = head ? head.x : s ? (s.left + s.right) / 2 : null;
  if (hairTop === null || cx === null || !(sbW > 0) || !(sbH > 0)) return null;
  const top = clamp(hairTop - BUBBLE_GAP - sbH, wa.top + EDGE, wa.bottom - EDGE - sbH);
  const left = clamp(cx - sbW / 2, wa.left + EDGE, wa.right - EDGE - sbW);
  // A bubble clamped onto the head would cover it: point the diamond up instead.
  const tail = top + sbH <= hairTop - 8 ? "bottom" : "top";
  const tailX = clamp(cx - left - TAIL_SIZE / 2, 8, sbW - TAIL_SIZE - 8);
  return { left, top, tail, tailX };
}

interface CloudPlacement {
  left: number;
  top: number;
}

/**
 * Thought cloud beside the head (guide: «a cloud beside her head»): its near edge sits
 * CLOUD_HEAD_GAP left of the head bone and its middle at the head bone's height, so the tail on
 * that edge points at the head. Below the hair top by the gap, the cloud clears the hair, and the
 * status bubble hangs 40 px above the hair — the cloud never covers either. Without the head bone
 * it falls back to the silhouette centre and the measured head height under the hair top.
 */
function cloudPosition(
  g: LenLayerGeometry,
  cloudW: number,
  cloudH: number,
  wa: Box,
): CloudPlacement | null {
  const { silhouette: s, head } = g;
  const cx = head ? head.x : s ? (s.left + s.right) / 2 : null;
  const cy = head ? head.y : s ? s.top + HEAD_BONE_DY : null;
  if (cx === null || cy === null || !(cloudW > 0) || !(cloudH > 0)) return null;
  return {
    left: clamp(cx - CLOUD_HEAD_GAP - cloudW, wa.left + CLOUD_EDGE, wa.right - CLOUD_EDGE - cloudW),
    top: clamp(cy - cloudH / 2, wa.top + CLOUD_EDGE, wa.bottom - CLOUD_EDGE - cloudH),
  };
}

const RAIL: ReadonlyArray<{ id: RailActionId; icon: string; tip: string } | { sep: true }> = [
  { id: "encourage", icon: "✦", tip: "Подбодрить" },
  { id: "pat", icon: "✋", tip: "Погладить" },
  { id: "praise", icon: "☆", tip: "Похвалить" },
  { id: "stop_turn", icon: "▢", tip: "Остановить ход" },
  { sep: true },
  { id: "rest", icon: "☾", tip: "Отдохнуть" },
  { sep: true },
];

/** The 6 action tiles of the MMB panel in 2×3 grid order (80 §2.2, D23): no «Позвать». */
interface PanelTile {
  id: RailActionId;
  label: string[];
  icon: string;
}

const PANEL_TILES: readonly PanelTile[] = [
  {
    id: "encourage",
    label: ["Подбодрить"],
    icon: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" fill="currentColor"/>',
  },
  {
    id: "pat",
    label: ["Погладить"],
    icon: '<path d="M8.2 12.5V6.3a1.2 1.2 0 0 1 2.4 0v4.2M10.6 10V4.8a1.2 1.2 0 0 1 2.4 0V10M13 10V5.2a1.2 1.2 0 0 1 2.4 0v5M15.4 10.2V7a1.2 1.2 0 0 1 2.4 0v6.3a6.3 6.3 0 0 1-6.3 6.3h-.8a6 6 0 0 1-4.8-2.4l-2.6-3.5a1.2 1.2 0 0 1 1.8-1.6l1.9 1.6"/>',
  },
  {
    id: "praise",
    label: ["Похвалить"],
    icon: '<path d="M12 3.8l2.5 5.1 5.6.8-4.1 4 1 5.6-5-2.6-5 2.6 1-5.6-4.1-4 5.6-.8L12 3.8Z"/>',
  },
  {
    id: "stop_turn",
    label: ["Остановить", "ход"],
    icon: '<rect x="7" y="5.5" width="3.2" height="13" rx="1"/><rect x="13.8" y="5.5" width="3.2" height="13" rx="1"/>',
  },
  {
    id: "rest",
    label: ["Отдохнуть"],
    icon: '<path d="M14.5 4.2a7.6 7.6 0 1 0 5.3 11.1A6.4 6.4 0 0 1 14.5 4.2Z"/>',
  },
  {
    id: "dances",
    label: ["Танцы"],
    icon: '<path d="M8 5v14l11-7L8 5Z"/>',
  },
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** An inline 20 px stroke icon from raw path markup (outline style, 80 §2.2). */
function iconSvg(markup: string): HTMLElement {
  const span = el("span", "len-actions__icon");
  span.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${markup}</svg>`;
  return span;
}

function wireHold(
  button: HTMLElement,
  fill: HTMLElement,
  gate: ReturnType<typeof createHoldGate>,
  now: () => number,
  onFire: () => void,
  setIntervalImpl: (fn: () => void, ms: number) => unknown,
  clearIntervalImpl: (id: unknown) => void,
): void {
  let timer: unknown = null;
  const stop = (): void => {
    gate.cancel();
    if (timer !== null) clearIntervalImpl(timer);
    timer = null;
    fill.style.height = "0";
  };
  button.addEventListener("pointerdown", (e) => {
    if ((button as HTMLButtonElement).disabled) return;
    if (timer !== null) return; // a second press without a release must not leak the interval
    e.preventDefault();
    gate.start(now());
    timer = setIntervalImpl(() => {
      const r = gate.tick(now());
      fill.style.height = `${Math.round(r.progress * 100)}%`;
      if (r.fired) {
        stop();
        onFire();
      }
    }, 40);
  });
  for (const ev of ["pointerup", "pointerleave", "pointercancel", "blur"])
    button.addEventListener(ev, stop);
}

const intersects = (a: Box, b: Box): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Rectangles of the bubbles the panel dims for: thought cloud, status bubble, speech/chat bubble. */
function visibleBubbleRects(doc: Document): Box[] {
  const out: Box[] = [];
  for (const selector of [
    ".len-cloud",
    ".len-sb.is-visible",
    ".yui-bubble.is-visible:not([data-cmd-aside])",
  ]) {
    for (const node of doc.querySelectorAll<HTMLElement>(selector)) {
      if (node.hidden || node.closest("[hidden]")) continue;
      const r = node.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) continue;
      out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
  }
  return out;
}

export function createLenLayers(deps: LenLayersDeps): LenLayers {
  let snap: LenSnapshot | null = null;
  // The 250 ms tick timer exists only while the layer is on screen: a hidden layer has nothing to
  // refresh, and in idle it is the only thing this timer would wake for.
  let timer: unknown = null;
  const setText = (node: HTMLElement, text: string): void => {
    // Writing the same textContent re-creates the text node and invalidates layout.
    if (node.textContent !== text) node.textContent = text;
  };
  const setHidden = (node: HTMLElement, hidden: boolean): void => {
    if (node.hidden !== hidden) node.hidden = hidden;
  };
  const now = deps.now ?? Date.now;
  const setIntervalImpl = deps.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearIntervalImpl = deps.clearInterval ?? ((id) => globalThis.clearInterval(id as number));
  const setTimeoutImpl = deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimeoutImpl = deps.clearTimeout ?? ((id) => globalThis.clearTimeout(id as number));
  const syncTimer = (): void => {
    const want = !layer.hidden;
    if (want && timer === null) {
      timer = setIntervalImpl(tick, 250);
    } else if (!want && timer !== null) {
      clearIntervalImpl(timer);
      timer = null;
    }
  };

  const layer = el("div", "len-layer");
  layer.hidden = true;

  // status bubble
  const sb = el("div", "len-sb");
  const sbDot = el("span", "len-sb__dot");
  const sbL1 = el("span", "len-sb__l1");
  const sbSide = el("span", "len-sb__side");
  const sbDots = el("span", "len-sb__dots");
  const sbCount = el("span", "len-sb__count");
  sbSide.append(sbDots, sbCount);
  const sbL2 = el("span", "len-sb__l2");
  const sbTail = el("span", "len-sb__tail");
  sb.append(sbDot, sbL1, sbSide, sbL2, sbTail);

  // thought cloud
  const cloud = el("div", "len-cloud");
  const cloudText = el("span", "len-cloud__text");
  const cloudMore = el("span", "len-cloud__more");
  cloud.append(cloudText, cloudMore);
  cloud.hidden = true;

  // rail (opt-in; hidden by default in the Len build)
  const rail = el("div", "len-rail");
  const railButtons = new Map<RailActionId, HTMLButtonElement>();
  for (const item of RAIL) {
    if ("sep" in item) {
      rail.append(el("div", "len-rail__sep"));
      continue;
    }
    const b = el("button", "len-rail__btn", item.icon);
    b.type = "button";
    b.dataset.tip = item.tip;
    b.dataset.action = item.id;
    b.setAttribute("aria-label", item.tip);
    b.addEventListener("click", () => deps.actions.onRailAction(item.id));
    railButtons.set(item.id, b);
    rail.append(b);
  }
  const stop = el("button", "len-rail__btn len-rail__stop");
  stop.type = "button";
  stop.dataset.action = "stop";
  stop.dataset.tip = "СТОП · удержите 1,5 с";
  stop.setAttribute("aria-label", "СТОП, удержите 1,5 секунды");
  const stopFill = el("span", "len-rail__fill");
  const stopLabel = el("small", "", "СТОП");
  stop.append(stopFill, el("span", "", "⏻"), stopLabel);
  wireHold(
    stop,
    stopFill,
    createHoldGate(HOLD_MS),
    now,
    () => deps.actions.onStop(),
    setIntervalImpl,
    clearIntervalImpl,
  );
  rail.append(stop);
  rail.hidden = true;

  // MMB actions panel (80 §2): header + 2×3 tiles + separator + STOP hold
  const panel = el("div", "len-actions");
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Действия Лена");
  const plate = el("div", "len-actions__plate");
  const head = el("div", "len-actions__head");
  head.append(el("span", "len-actions__title", "ДЕЙСТВИЯ"));
  const closeBtn = el("button", "len-actions__close");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Закрыть");
  closeBtn.innerHTML =
    '<svg viewBox="0 0 24 24" width="8" height="8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>';
  closeBtn.addEventListener("click", () => closeActions());
  head.append(closeBtn);
  const grid = el("div", "len-actions__grid");
  const panelButtons = new Map<RailActionId, HTMLButtonElement>();
  for (const tile of PANEL_TILES) {
    const b = el("button", "len-actions__tile");
    b.type = "button";
    b.dataset.action = tile.id;
    b.setAttribute("aria-label", tile.label.join(" "));
    b.append(iconSvg(tile.icon));
    const label = el("span", "len-actions__label");
    for (const line of tile.label) label.append(el("span", "", line));
    b.append(label);
    b.addEventListener("click", () => {
      if (b.disabled) return;
      deps.actions.onRailAction(tile.id);
      closeActions();
    });
    panelButtons.set(tile.id, b);
    grid.append(b);
  }
  const sep = el("div", "len-actions__sep");
  const panelStop = el("button", "len-actions__stop");
  panelStop.type = "button";
  panelStop.dataset.action = "stop";
  panelStop.setAttribute("aria-label", "СТОП, удержите 1,5 секунды");
  const panelStopFill = el("span", "len-actions__fill");
  const panelStopText = el("span", "len-actions__stop-text");
  panelStopText.append(el("b", "", "СТОП"), el("small", "", "удерживать 1,5 с"));
  panelStop.append(
    panelStopFill,
    iconSvg('<path d="M12 3.5v8"/><path d="M7.2 6.8a7.2 7.2 0 1 0 9.6 0"/>'),
    panelStopText,
  );
  wireHold(
    panelStop,
    panelStopFill,
    createHoldGate(HOLD_MS),
    now,
    () => {
      deps.actions.onStop();
      closeActions();
    },
    setIntervalImpl,
    clearIntervalImpl,
  );
  plate.append(head, grid, sep, panelStop);
  panel.append(plate);

  layer.append(sb, cloud, rail, panel);
  deps.root.append(layer);

  /** Current view state that gates the panel (hidden under L2/pending, expired stamp, panic, stopped). */
  let panelAllowed = false;
  let actionsOpen = false;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  // Anchor smoothing state (F-08).
  let anchor: { x: number; y: number; t: number } | null = null;
  let written: { left: number; top: number } | null = null;

  // Overlap dimming state (F-06).
  let dimmed = false;
  let clearSince: number | null = null;
  let lastDimCheck = 0;

  // Status bubble visibility (D24 / AC-116): hidden in idle unless a tap peeked it, or while a
  // terminal state still owes its minimum on-screen time before the bubble may leave.
  let peekUntil: number | null = null;
  let prevState: LenState | null = null;
  let prevStatus: LenStatusFrame | null = null;
  let stateEnteredAt = 0;
  let minHold: { status: LenStatusFrame; until: number } | null = null;
  let wakeTimer: unknown = null;

  const statusPeekMs = (): number => {
    const raw = deps.statusPeekMs?.() ?? STATUS_PEEK_DEFAULT_MS;
    return Number.isFinite(raw) && raw >= STATUS_PEEK_MIN_MS && raw <= STATUS_PEEK_MAX_MS
      ? raw
      : STATUS_PEEK_DEFAULT_MS;
  };

  function clearWakeTimer(): void {
    if (wakeTimer !== null) {
      clearTimeoutImpl(wakeTimer);
      wakeTimer = null;
    }
  }

  /** Bubble source for the current snapshot: the state to draw, or null while it should stay hidden. */
  function bubbleSource(n: number): LenStatusFrame | null {
    const st = snap?.status;
    if (!st || !snap) return null;
    const view = viewOf(snap);
    if (!view) return null;
    if (st.state !== "idle" || view.panic || view.pendingCount > 0) return st;
    if (minHold) {
      if (n < minHold.until) return minHold.status;
      minHold = null;
    }
    if (peekUntil !== null) {
      if (n < peekUntil) return st;
      peekUntil = null;
    }
    return null;
  }

  /** One wake-up at the exact peek / minimum-hold deadline (the 250 ms tick alone would be late). */
  function scheduleBubbleWake(n: number): void {
    clearWakeTimer();
    const st = snap?.status;
    if (!st || st.state !== "idle") return;
    const deadline = minHold ? minHold.until : peekUntil;
    if (deadline === null || deadline === undefined) return;
    wakeTimer = setTimeoutImpl(
      () => {
        wakeTimer = null;
        tick();
      },
      Math.max(0, deadline - n),
    );
  }

  function setBubbleVisible(visible: boolean): void {
    if (sb.classList.contains("is-visible") === visible) return;
    sb.classList.toggle("is-visible", visible);
    sb.setAttribute("aria-hidden", visible ? "false" : "true");
  }

  /** Records state arrivals so a leaving success/error keeps its bubble for the minimum time. */
  function trackState(s: LenSnapshot): void {
    const st = s.status;
    if (!st) return;
    if (st.state === prevState) {
      prevStatus = st;
      return;
    }
    const at = now();
    if (st.state === "idle" && prevState !== null && prevStatus) {
      const min = MIN_SHOW_MS[prevState] ?? 0;
      const until = stateEnteredAt + min;
      minHold = min > 0 && at < until ? { status: prevStatus, until } : null;
    } else if (st.state !== "idle") {
      minHold = null;
    }
    prevState = st.state;
    prevStatus = st;
    stateEnteredAt = at;
  }

  function peekStatus(): boolean {
    if (!snap || !snap.status) return false;
    peekUntil = now() + statusPeekMs();
    tick();
    // A hidden layer or a hidden document does not show the bubble: report what the user saw.
    return sb.classList.contains("is-visible");
  }

  function openActions(): boolean {
    if (!panelAllowed) return false;
    if (actionsOpen) return true;
    actionsOpen = true;
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
    panel.classList.remove("is-closing");
    panel.hidden = false;
    anchor = null; // snap straight to the target on open (no flight, F-08)
    written = null;
    clearSince = null;
    relayoutPanel(true);
    // Focus the first enabled tile so keyboard users land inside the panel.
    const first = [...panelButtons.values()].find((b) => !b.disabled) ?? closeBtn;
    try {
      first.focus({ preventScroll: true });
    } catch {
      first.focus();
    }
    deps.onActionsOpenChange?.(true);
    return true;
  }

  function closeActions(opts: { immediate?: boolean } = {}): void {
    if (!actionsOpen) return;
    actionsOpen = false;
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
    const finish = (): void => {
      panel.hidden = true;
      panel.classList.remove("is-closing");
      if (dimmed) setDim(false);
      const active = document.activeElement as HTMLElement | null;
      if (active && panel.contains(active)) active.blur();
    };
    if (opts.immediate) {
      finish();
    } else {
      panel.classList.add("is-closing");
      closeTimer = setTimeout(finish, CLOSE_ANIM_MS);
    }
    deps.onActionsOpenChange?.(false);
  }

  function toggleActions(): void {
    if (actionsOpen) closeActions();
    else openActions();
  }

  function setDim(on: boolean): void {
    dimmed = on;
    panel.classList.toggle("is-dim", on);
  }

  function panelRect(): Box {
    const left = written?.left ?? 0;
    const top = written?.top ?? 0;
    return { left, top, right: left + PANEL_W, bottom: top + PANEL_H };
  }

  /** Dim to 0.25 while the panel overlaps a thought cloud / status bubble / speech bubble (F-06). */
  function checkOverlap(at: number): void {
    if (!actionsOpen || panel.hidden) return;
    if (at - lastDimCheck < DIM_CHECK_MS) return;
    lastDimCheck = at;
    const rect = panelRect();
    const inflated = (by: number): Box => ({
      left: rect.left - by,
      top: rect.top - by,
      right: rect.right + by,
      bottom: rect.bottom + by,
    });
    const bubbles = visibleBubbleRects(document);
    const near = bubbles.some((b) => intersects(inflated(DIM_INFLATE), b));
    const hold = bubbles.some((b) => intersects(inflated(DIM_INFLATE + DIM_GAP), b));
    if (!dimmed) {
      if (near) {
        setDim(true);
        clearSince = null;
      }
      return;
    }
    // Exit only when the boxes are apart by ≥ 8 px for at least 120 ms (no flicker at the edge).
    if (hold) {
      clearSince = null;
      return;
    }
    if (clearSince === null) clearSince = at;
    else if (at - clearSince >= DIM_CLEAR_MS) {
      setDim(false);
      clearSince = null;
    }
  }

  function windowBox(): Box {
    const vw = layer.clientWidth || globalThis.innerWidth || 0;
    const vh = layer.clientHeight || globalThis.innerHeight || 0;
    return { left: 0, top: 0, right: vw, bottom: vh };
  }

  /** Smooth + place the panel. Step is called ≤ 30 Hz while the panel is open. */
  function relayoutPanel(force = false): void {
    if (!actionsOpen || panel.hidden) return;
    const g = deps.geometry?.();
    if (!g) return;
    const win = windowBox();
    if (!(win.right > 0) || !(win.bottom > 0)) return;
    const wa = g.workArea ?? win;
    const target = panelTargetPosition(g, win, wa);
    if (!target) return;
    const at = now();
    let pos: { left: number; top: number };
    if (!anchor || force) {
      anchor = { x: target.left, y: target.top, t: at };
      pos = target;
    } else {
      const dt = Math.max(0, at - anchor.t);
      const dx = target.left - anchor.x;
      const dy = target.top - anchor.y;
      const dist = Math.hypot(dx, dy);
      if (dist > ANCHOR_SNAP_PX || dt > ANCHOR_SNAP_GAP_MS) {
        // Teleport / window move / long pause: jump straight to the target (no flight).
        anchor = { x: target.left, y: target.top, t: at };
        pos = target;
      } else if (dist < ANCHOR_DEADBAND_PX) {
        anchor.t = at; // inside the deadband the position holds (no 1–2 px jitter)
        pos = { left: anchor.x, top: anchor.y };
      } else {
        const alpha = dt > 0 ? 1 - Math.exp(-dt / ANCHOR_TAU_MS) : 0;
        anchor.x += dx * alpha;
        anchor.y += dy * alpha;
        anchor.t = at;
        pos = { left: anchor.x, top: anchor.y };
      }
    }
    const left = Math.round(pos.left);
    const top = Math.round(pos.top);
    if (!written || written.left !== left || written.top !== top) {
      written = { left, top };
      panel.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    }
    checkOverlap(at);
  }

  function syncPanelButtons(): void {
    const v = snap ? viewOf(snap) : null;
    const patOff = deps.isPatDisabled?.() ?? false;
    for (const [id, b] of panelButtons) {
      const offlineDisabled = id !== "stop_turn" && !!v?.offline;
      const patDisabled = id === "pat" && patOff;
      const disabled = offlineDisabled || patDisabled || (id === "stop_turn" && !v?.turnActive);
      if (b.disabled !== disabled) b.disabled = disabled;
      const title = offlineDisabled
        ? "Лен недоступен"
        : patDisabled
          ? t("masculine.pat_disabled")
          : id === "stop_turn" && disabled
            ? "Нет активного хода"
            : "";
      if (b.title !== title) b.title = title;
    }
    if (panelStop.disabled) panelStop.disabled = false;
  }

  function render(s: LenSnapshot): void {
    snap = s;
    trackState(s);
    const v = viewOf(s);
    setHidden(layer, v === null);
    syncTimer();
    if (!v || !s.status) {
      panelAllowed = false;
      closeActions({ immediate: true });
      peekUntil = null;
      minHold = null;
      clearWakeTimer();
      setBubbleVisible(false);
      return;
    }
    const pending = s.pending;
    // While the L2 card or its expired stamp is up (in the overlay window) the rail and panel hide too.
    const showExpired = !v.panic && pending.length === 0 && s.expired !== null;
    panelAllowed = v.railVisible && !showExpired;
    setHidden(rail, !(deps.showRail ?? false) || !v.railVisible || showExpired);
    const patOff = deps.isPatDisabled?.() ?? false;
    for (const [id, b] of railButtons) {
      const patDisabled = id === "pat" && patOff;
      const disabled = !v.railEnabled || patDisabled || (id === "stop_turn" && !v.turnActive);
      if (b.disabled !== disabled) b.disabled = disabled;
      const title = patDisabled ? t("masculine.pat_disabled") : "";
      if (b.title !== title) b.title = title;
    }
    stop.disabled = false; // STOP stays pressable even offline
    setHidden(cloud, !v.cloudVisible);
    if (!panelAllowed) closeActions({ immediate: true });
    syncPanelButtons();
    tick();
  }

  // Only touch a style property when its value changed: relayout runs while the avatar moves.
  const setStyle = (node: HTMLElement, prop: "left" | "top" | "transform", value: string): void => {
    if (node.style[prop] !== value) node.style[prop] = value;
  };

  function relayout(): void {
    if (layer.hidden) return;
    const g = deps.geometry?.();
    if (!g) return;
    let wa = g.workArea;
    if (!wa) {
      const vw = layer.clientWidth || globalThis.innerWidth;
      const vh = layer.clientHeight || globalThis.innerHeight;
      if (!(vw > 0) || !(vh > 0)) return;
      wa = { left: 0, top: 0, right: vw, bottom: vh };
    }
    if (!rail.hidden && g.silhouette) {
      const railH = rail.offsetHeight || RAIL_FALLBACK_QTY;
      const pos = railPosition(g.silhouette, railH, wa);
      if (pos) {
        // The inline left/top replace the CSS gutter fallback and its translateY(-50%).
        setStyle(rail, "transform", "none");
        setStyle(rail, "left", `${Math.round(pos.left)}px`);
        setStyle(rail, "top", `${Math.round(pos.top)}px`);
      }
    }
    relayoutPanel();
    // The cloud follows the head on its own: it must land even while the bubble is hidden.
    const cloudH = cloud.offsetHeight || CLOUD_FALLBACK_H;
    const cloudPos = cloudPosition(g, cloud.offsetWidth, cloudH, wa);
    if (cloudPos) {
      setStyle(cloud, "left", `${Math.round(cloudPos.left)}px`);
      setStyle(cloud, "top", `${Math.round(cloudPos.top)}px`);
    }
    const sbH = sb.offsetHeight || BUBBLE_FALLBACK_H;
    const pos = bubblePosition(g, sb.offsetWidth, sbH, wa);
    if (!pos) return;
    sb.classList.add("len-sb--anchored");
    setStyle(sb, "transform", "none");
    setStyle(sb, "left", `${Math.round(pos.left)}px`);
    setStyle(sb, "top", `${Math.round(pos.top)}px`);
    const tailTop = pos.tail === "top";
    if (sb.classList.contains("len-sb--tail-top") !== tailTop) {
      sb.classList.toggle("len-sb--tail-top", tailTop);
    }
    setStyle(sbTail, "left", `${Math.round(pos.tailX)}px`);
  }

  function tick(): void {
    if (!snap || !snap.status) return;
    if (layer.hidden) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const n = now();
    const shown = bubbleSource(n);
    setBubbleVisible(shown !== null);
    const source = shown ?? snap.status;
    const lines = bubbleLines(source, n);
    const nextTone = tone(source.state);
    if (sb.dataset.tone !== nextTone) sb.dataset.tone = nextTone;
    setText(sbL1, lines.line1);
    setText(sbL2, lines.line2 ?? "");
    setHidden(sbL2, lines.line2 === null);
    const nextTitle = lines.title ?? "";
    if (sbL2.title !== nextTitle) sbL2.title = nextTitle;
    setHidden(sbDots, !lines.dots);
    const sec = counterSeconds(source, n);
    setText(sbCount, sec === null ? "" : `${sec} с`);
    const view = viewOf(snap);
    const th = view?.cloudVisible ? deps.thoughts.current(n) : null;
    setHidden(cloud, th === null);
    if (th) {
      setText(cloudText, th.text);
      const cloudTitle = th.full ?? "";
      if (cloud.title !== cloudTitle) cloud.title = cloudTitle;
      setText(cloudMore, th.more > 0 ? `+${th.more} ещё` : "");
      setHidden(cloudMore, th.more === 0);
    }
    syncPanelButtons();
    relayout();
    scheduleBubbleWake(n);
  }

  // Esc closes; a press outside the panel closes it and is swallowed so no body reaction fires;
  // a right-click closes it and lets the native menu open as usual (F-02/F-03).
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!actionsOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeActions();
    }
  };
  const onPointerDownCapture = (e: Event): void => {
    if (!actionsOpen) return;
    const target = e.target as Node | null;
    if (target && panel.contains(target)) return;
    e.preventDefault();
    e.stopPropagation();
    closeActions();
  };
  const onContextMenu = (): void => {
    if (actionsOpen) closeActions();
  };
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("pointerdown", onPointerDownCapture, true);
  document.addEventListener("contextmenu", onContextMenu, true);

  return {
    render,
    tick,
    relayout,
    openActions,
    closeActions,
    toggleActions,
    isActionsOpen: () => actionsOpen,
    peekStatus,
    el: layer,
    dispose() {
      if (timer !== null) clearIntervalImpl(timer);
      timer = null;
      clearWakeTimer();
      if (closeTimer !== null) clearTimeout(closeTimer);
      closeTimer = null;
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDownCapture, true);
      document.removeEventListener("contextmenu", onContextMenu, true);
      layer.remove();
    },
  };
}
