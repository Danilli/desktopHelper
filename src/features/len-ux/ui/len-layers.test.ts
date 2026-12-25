// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LenPendingItem, LenStatusFrame } from "../../../contract/len-events";
import { t } from "../../../ui/i18n";
import { createHoldGate, formatCountdown, HOLD_MS } from "../dispatcher/hold";
import type { LenSnapshot } from "../dispatcher/store";
import { createThoughtQueue } from "../dispatcher/thought-queue";
import { createLenLayers, type LenLayerActions, type LenLayerGeometry } from "./len-layers";

const status = (over: Partial<LenStatusFrame> = {}): LenStatusFrame => ({
  type: "len.status",
  seq: 1,
  state: "idle",
  context: null,
  since: 0,
  turn_active: false,
  pending: 0,
  panic: false,
  hub: true,
  offline_reason: null,
  ...over,
});
const snap = (
  st: LenStatusFrame,
  pending: LenPendingItem[] = [],
  expired = false,
): LenSnapshot => ({
  known: true,
  status: st,
  pending,
  expired: expired ? { action_id: "x", until: 1e12 } : null,
  lastResult: null,
});
const item = (id: string, expires_at = 600_000): LenPendingItem => ({
  action_id: id,
  what: "Записать отчёт.xlsx",
  where: ["D:\\Отчёты\\отчёт.xlsx"],
  risk: "L2",
  risk_text: "вне рабочей папки",
  expires_at,
});

describe("hold gate", () => {
  it("fires once after 1.5 s of an unbroken press; an early release resets", () => {
    const g = createHoldGate();
    g.start(0);
    expect(g.tick(1499)).toEqual({ progress: expect.closeTo(0.999, 2), fired: false });
    expect(g.tick(1500)).toEqual({ progress: 1, fired: true });
    expect(g.tick(2000).fired).toBe(false); // never twice per press
    g.cancel();
    g.start(10_000);
    g.tick(11_000);
    g.cancel();
    expect(g.tick(12_000)).toEqual({ progress: 0, fired: false });
    expect(HOLD_MS).toBe(1500);
  });

  it("formats the card timer as MM:SS and clamps at zero", () => {
    expect(formatCountdown(581_000, 0)).toBe("09:41");
    expect(formatCountdown(1000, 5000)).toBe("00:00");
    expect(formatCountdown(60_000, 0)).toBe("01:00");
  });
});

describe("len layers", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function make(actions: Partial<LenLayerActions> = {}, now = () => 10_000) {
    const root = document.createElement("div");
    document.body.append(root);
    const full: LenLayerActions = {
      onRailAction: vi.fn(),
      onStop: vi.fn(),
      onConfirm: vi.fn(async () => ({ ok: true })),
      onRestoreHands: vi.fn(async () => ({ ok: true })),
      ...actions,
    };
    const layers = createLenLayers({
      root,
      thoughts: createThoughtQueue(),
      actions: full,
      now,
      showRail: true,
      setInterval: () => 0,
      clearInterval: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    });
    return { root, layers, actions: full };
  }
  const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement;

  it("rail: six actions in order (no «Позвать»), STOP last, no charge or pill anywhere", () => {
    const { root, layers } = make();
    layers.render(snap(status()));
    const ids = [...root.querySelectorAll(".len-rail button")].map(
      (b) => (b as HTMLElement).dataset.action,
    );
    expect(ids).toEqual(["encourage", "pat", "praise", "stop_turn", "rest", "stop"]);
    expect(q(root, ".len-rail").getAttribute("hidden")).toBeNull();
    const html = root.innerHTML;
    expect(html).not.toMatch(/♥|❤|заряд|станцую|dock|len-pill|Позвать/i);
  });

  it("stop_turn is enabled only with an active turn; offline disables the actions but not STOP", () => {
    const { root, layers } = make();
    layers.render(snap(status({ turn_active: false })));
    expect((q(root, '[data-action="stop_turn"]') as HTMLButtonElement).disabled).toBe(true);
    layers.render(snap(status({ turn_active: true, state: "thinking" })));
    expect((q(root, '[data-action="stop_turn"]') as HTMLButtonElement).disabled).toBe(false);
    layers.render(snap(status({ state: "offline", offline_reason: "hub", hub: false })));
    expect((q(root, '[data-action="pat"]') as HTMLButtonElement).disabled).toBe(true);
    expect((q(root, '[data-action="stop"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it("rail buttons call the host", () => {
    const { root, layers, actions } = make();
    layers.render(snap(status()));
    (q(root, '[data-action="praise"]') as HTMLButtonElement).click();
    expect(actions.onRailAction).toHaveBeenCalledWith("praise");
  });

  it("status bubble: line 1, line 2 with title, counter from the 5th second", () => {
    let t = 1000;
    const { root, layers } = make({}, () => t);
    layers.render(snap(status({ state: "reading", context: "директива_12.docx", since: 1000 })));
    expect(q(root, ".len-sb__l1").textContent).toBe("Читаю…");
    expect(q(root, ".len-sb__l2").textContent).toBe("директива_12.docx");
    expect(q(root, ".len-sb__count").textContent).toBe("");
    t = 7000;
    layers.tick();
    expect(q(root, ".len-sb__count").textContent).toBe("6 с");
    expect(q(root, ".len-sb").dataset.tone).toBe("work");
  });

  it("status bubble is hidden in idle and peeks «Свободен» for status_peek_ms on a tap (AC-116)", () => {
    let t = 1000;
    const { root, layers } = make({}, () => t);
    layers.render(snap(status({ state: "idle" })));
    const sb = q(root, ".len-sb");
    expect(sb.classList.contains("is-visible")).toBe(false);

    layers.peekStatus();
    expect(sb.classList.contains("is-visible")).toBe(true);
    expect(q(root, ".len-sb__l1").textContent).toBe("Свободен");

    // A second tap at +2 s restarts the 4000 ms timer.
    t = 3000;
    layers.peekStatus();
    t = 6500;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(true);
    t = 7001;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(false);
  });

  it("falls back to the 4000 ms peek default when status_peek_ms is out of range", () => {
    let t = 0;
    const root = document.createElement("div");
    document.body.append(root);
    const layers = createLenLayers({
      root,
      thoughts: createThoughtQueue(),
      actions: { onRailAction() {}, onStop() {} },
      now: () => t,
      statusPeekMs: () => 99999,
      setInterval: () => 0,
      clearInterval: () => {},
      setTimeout: () => 0,
      clearTimeout: () => {},
    });
    layers.render(snap(status({ state: "idle" })));
    layers.peekStatus();
    const sb = q(root, ".len-sb");
    t = 3900;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(true);
    t = 4001;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(false);
  });

  it("shows the bubble by itself whenever the state is not idle", () => {
    const { root, layers } = make();
    layers.render(snap(status({ state: "thinking" })));
    expect(q(root, ".len-sb").classList.contains("is-visible")).toBe(true);
    layers.render(snap(status({ state: "idle" })));
    expect(q(root, ".len-sb").classList.contains("is-visible")).toBe(false);
    layers.render(snap(status({ state: "offline", offline_reason: "hub", hub: false })));
    expect(q(root, ".len-sb").classList.contains("is-visible")).toBe(true);
  });

  it("keeps success for 2 s and error for 3 s after the state returns to idle", () => {
    let t = 0;
    const { root, layers } = make({}, () => t);
    layers.render(snap(status({ state: "success", seq: 2 })));
    const sb = q(root, ".len-sb");
    expect(sb.classList.contains("is-visible")).toBe(true);
    t = 1000;
    layers.render(snap(status({ state: "idle", seq: 3 })));
    expect(sb.classList.contains("is-visible")).toBe(true);
    expect(q(root, ".len-sb__l1").textContent).toBe("Готово ✓");
    t = 1999;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(true);
    t = 2001;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(false);

    t = 10_000;
    layers.render(snap(status({ state: "error", seq: 4 })));
    t = 11_500;
    layers.render(snap(status({ state: "idle", seq: 5 })));
    expect(sb.classList.contains("is-visible")).toBe(true);
    expect(q(root, ".len-sb__l1").textContent).toBe("Не получилось");
    t = 12_999;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(true);
    t = 13_001;
    layers.tick();
    expect(sb.classList.contains("is-visible")).toBe(false);
  });

  it("the pet window has no L2 card or plank: the modal lives in the overlay window", () => {
    const { root, layers } = make();
    layers.render(snap(status({ pending: 1 }), [item("a")]));
    expect(root.querySelector(".len-l2")).toBeNull();
    expect(root.querySelector(".len-plank")).toBeNull();
    expect(root.querySelector(".len-dim")).toBeNull();
    expect(q(root, ".len-rail").hidden).toBe(true);
  });

  it("rail stays hidden while the expired stamp is up (the overlay card covers it)", () => {
    const { root, layers } = make();
    layers.render(snap(status(), [], true));
    expect(q(root, ".len-rail").hidden).toBe(true);
  });

  it("panic: rail and cloud hidden, bubble says STOP", () => {
    const { root, layers } = make();
    layers.render(
      snap(
        status({ panic: true, state: "stopped", context: "действия Лена остановлены", pending: 1 }),
        [item("a")],
      ),
    );
    expect(q(root, ".len-rail").hidden).toBe(true);
    expect(q(root, ".len-cloud").hidden).toBe(true);
    expect(q(root, ".len-sb__l1").textContent).toBe("СТОП: руки отключены");
  });

  it("thought cloud shows a queued thought with «+N ещё»", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const thoughts = createThoughtQueue();
    thoughts.push(
      { type: "len.thought", id: "1", text: "читаю a.docx", kind: "tool", ts: 0 },
      10_000,
    );
    thoughts.push(
      { type: "len.thought", id: "2", text: "ищу в интернете", kind: "tool", ts: 0 },
      10_000,
    );
    const layers = createLenLayers({
      root,
      thoughts,
      now: () => 10_100,
      actions: {
        onRailAction() {},
        onStop() {},
        onConfirm: async () => ({ ok: true }),
        onRestoreHands: async () => ({ ok: true }),
      },
      setInterval: () => 0,
      clearInterval: () => {},
    });
    layers.render(snap(status()));
    expect(q(root, ".len-cloud").hidden).toBe(false);
    expect(q(root, ".len-cloud__text").textContent).toBe("читаю a.docx");
    expect(q(root, ".len-cloud__more").textContent).toBe("+1 ещё");
  });

  it("ticks only while the layer is visible: the 250 ms timer pauses when hidden", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const setIntervalMock = vi.fn(() => 7);
    const clearIntervalMock = vi.fn();
    const layers = createLenLayers({
      root,
      thoughts: createThoughtQueue(),
      actions: {
        onRailAction() {},
        onStop() {},
        onConfirm: async () => ({ ok: true }),
        onRestoreHands: async () => ({ ok: true }),
      },
      now: () => 10_000,
      setInterval: setIntervalMock as unknown as (fn: () => void, ms: number) => unknown,
      clearInterval: clearIntervalMock as unknown as (id: unknown) => void,
    });
    expect(setIntervalMock).not.toHaveBeenCalled(); // starts hidden: no timer
    layers.render(snap(status()));
    expect(setIntervalMock).toHaveBeenCalledTimes(1);
    expect(setIntervalMock).toHaveBeenCalledWith(expect.any(Function), 250);
    layers.render(snap(status()));
    expect(setIntervalMock).toHaveBeenCalledTimes(1); // one timer while visible
    layers.render({ known: false, status: null, pending: [], expired: null, lastResult: null });
    expect(clearIntervalMock).toHaveBeenCalledWith(7);
    layers.dispose();
    expect(clearIntervalMock).toHaveBeenCalledTimes(1); // already stopped; dispose does not double-clear
  });

  it("DG-01/DG-02: rail 8 px left of the silhouette, bubble 40 px above the head with a tail; clamps at edges", () => {
    const root = document.createElement("div");
    document.body.append(root);
    let geo: LenLayerGeometry | null = {
      silhouette: { left: 192, right: 360, top: 212, bottom: 620 },
      head: { x: 276, y: 260 },
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    const layers = createLenLayers({
      root,
      thoughts: createThoughtQueue(),
      actions: { onRailAction() {}, onStop() {} },
      geometry: () => geo,
      now: () => 10_000,
      showRail: true,
      setInterval: () => 0,
      clearInterval: () => {},
    });
    const sizeOf = (node: HTMLElement, w: number, h: number): void => {
      Object.defineProperty(node, "offsetWidth", { value: w, configurable: true });
      Object.defineProperty(node, "offsetHeight", { value: h, configurable: true });
    };
    layers.render(snap(status()));
    const rail = q(root, ".len-rail");
    const sb = q(root, ".len-sb");
    const tail = q(root, ".len-sb__tail");
    sizeOf(rail, 66, 372);
    sizeOf(sb, 200, 36);
    layers.relayout();

    // rail: left = 192 - 8 - 66 = 118; centre = (212 + 620) / 2 = 416 → top = 416 - 186 = 230
    expect(rail.style.left).toBe("118px");
    expect(rail.style.top).toBe("230px");
    expect(rail.style.transform).toBe("none");
    // bubble: bottom = 212 - 40 = 172 → top = 136; centre x = 276 → left = 176; tail under the head
    expect(sb.style.left).toBe("176px");
    expect(sb.style.top).toBe("136px");
    expect(sb.classList.contains("len-sb--anchored")).toBe(true);
    expect(sb.classList.contains("len-sb--tail-top")).toBe(false);
    expect(tail.style.left).toBe("93px"); // 276 - 176 - 7

    // near the left edge the rail mirrors to the right of the silhouette
    geo = {
      silhouette: { left: 60, right: 200, top: 212, bottom: 620 },
      head: { x: 130, y: 260 },
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    layers.relayout();
    expect(rail.style.left).toBe("208px"); // 200 + 8
    expect(sb.style.left).toBe("30px");

    // top edge: the bubble clamps to the work-area margin and flips its tail up
    geo = {
      silhouette: { left: 192, right: 360, top: 20, bottom: 400 },
      head: { x: 276, y: 60 },
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    layers.relayout();
    expect(sb.style.top).toBe("4px");
    expect(sb.classList.contains("len-sb--tail-top")).toBe(true);

    // right edge: the bubble clamps inside the work area; a wide silhouette leaves no side for the rail
    geo = {
      silhouette: { left: 5, right: 470, top: 212, bottom: 620 },
      head: { x: 440, y: 260 },
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    layers.relayout();
    expect(sb.style.left).toBe("272px"); // 476 - 4 - 200
    expect(rail.style.left).toBe("4px"); // neither side fits → clamped
    layers.dispose();
  });

  it("thought cloud: beside the head, right edge 56 px left of the head bone, middle at head height", () => {
    const root = document.createElement("div");
    document.body.append(root);
    let geo: LenLayerGeometry | null = {
      silhouette: { left: 192, right: 360, top: 212, bottom: 620 },
      head: { x: 276, y: 260 },
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    const layers = createLenLayers({
      root,
      thoughts: createThoughtQueue(),
      actions: { onRailAction() {}, onStop() {} },
      geometry: () => geo,
      now: () => 10_000,
      setInterval: () => 0,
      clearInterval: () => {},
    });
    // jsdom has no layout: the cloud box comes from these metrics (one thought line, 170×34).
    const cloud = root.querySelector(".len-cloud") as HTMLElement;
    Object.defineProperty(cloud, "offsetWidth", { value: 170, configurable: true });
    Object.defineProperty(cloud, "offsetHeight", { value: 34, configurable: true });
    layers.render(snap(status({ state: "thinking" })));
    layers.relayout();
    // right edge = 276 - 56 = 220 → left = 220 - 170 = 50; middle at the head bone 260 → top 243
    expect(cloud.style.left).toBe("50px");
    expect(cloud.style.top).toBe("243px");

    // head bone missing: the silhouette centre and the measured head height (48 px) stand in
    geo = {
      silhouette: { left: 192, right: 360, top: 212, bottom: 620 },
      head: null,
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    layers.relayout();
    expect(cloud.style.left).toBe("50px");
    expect(cloud.style.top).toBe("243px");

    // wide cloud (the «+N ещё» badge): 200 px still fits left of the head
    Object.defineProperty(cloud, "offsetWidth", { value: 200, configurable: true });
    layers.relayout();
    expect(cloud.style.left).toBe("20px");

    // near the left edge the cloud clamps 4 px into the work area
    Object.defineProperty(cloud, "offsetWidth", { value: 170, configurable: true });
    geo = {
      silhouette: { left: 60, right: 200, top: 212, bottom: 620 },
      head: { x: 130, y: 260 },
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    layers.relayout();
    expect(cloud.style.left).toBe("4px");

    // near the top edge it clamps too (never leaves the window)
    geo = {
      silhouette: { left: 192, right: 360, top: 10, bottom: 400 },
      head: { x: 276, y: 20 },
      workArea: { left: 0, top: 0, right: 476, bottom: 712 },
    };
    layers.relayout();
    expect(cloud.style.top).toBe("4px");
    layers.dispose();
  });

  describe("MMB actions panel (81 F-04/F-06/F-08)", () => {
    function panelSetup(
      opts: {
        chest?: { x: number; y: number } | null;
        nowRef?: { t: number };
        patDisabled?: () => boolean;
      } = {},
    ) {
      const root = document.createElement("div");
      document.body.append(root);
      const t = opts.nowRef ?? { t: 10_000 };
      let geo: LenLayerGeometry | null = {
        silhouette: { left: 185, right: 367, top: 250, bottom: 638 },
        head: { x: 276, y: 270 },
        chest: opts.chest === undefined ? { x: 276, y: 344 } : opts.chest,
        workArea: { left: 0, top: 0, right: 476, bottom: 712 },
      };
      const actions = {
        onRailAction: vi.fn(),
        onStop: vi.fn(),
        onConfirm: vi.fn(async () => ({ ok: true })),
        onRestoreHands: vi.fn(async () => ({ ok: true })),
      };
      const opened: boolean[] = [];
      const layers = createLenLayers({
        root,
        thoughts: createThoughtQueue(),
        actions,
        geometry: () => geo,
        now: () => t.t,
        ...(opts.patDisabled ? { isPatDisabled: opts.patDisabled } : {}),
        onActionsOpenChange: (o) => opened.push(o),
        setInterval: () => 0,
        clearInterval: () => {},
      });
      // jsdom has no layout: the window box comes from these two metrics.
      Object.defineProperty(root.firstElementChild as HTMLElement, "clientWidth", {
        value: 476,
        configurable: true,
      });
      Object.defineProperty(root.firstElementChild as HTMLElement, "clientHeight", {
        value: 712,
        configurable: true,
      });
      return {
        root,
        layers,
        actions,
        opened,
        geo: (next: LenLayerGeometry | null) => (geo = next),
        t,
      };
    }

    it("the rail stays hidden by default; its actions live in the MMB panel", () => {
      const root = document.createElement("div");
      document.body.append(root);
      const layers = createLenLayers({
        root,
        thoughts: createThoughtQueue(),
        actions: { onRailAction() {}, onStop() {} },
        now: () => 10_000,
        setInterval: () => 0,
        clearInterval: () => {},
      });
      layers.render(snap(status()));
      expect((root.querySelector(".len-rail") as HTMLElement).hidden).toBe(true);
      layers.dispose();
    });

    it("opens at the chest anchor (left 30, top 195 in 476×712) with the 6 tiles in 2×3 order and STOP", () => {
      const { root, layers } = panelSetup();
      layers.render(snap(status()));
      expect(layers.openActions()).toBe(true);
      const panel = q(root, ".len-actions");
      expect(panel.hidden).toBe(false);
      expect(panel.style.transform).toBe("translate3d(30px, 196px, 0)");
      const ids = [...root.querySelectorAll(".len-actions__tile")].map(
        (b) => (b as HTMLElement).dataset.action,
      );
      expect(ids).toEqual(["encourage", "pat", "praise", "stop_turn", "rest", "dances"]);
      expect(ids).toHaveLength(6);
      expect(ids).not.toContain("call");
      expect(q(root, ".len-actions__title").textContent).toBe("ДЕЙСТВИЯ");
      expect(q(root, ".len-actions__stop").dataset.action).toBe("stop");
      expect(root.textContent).toContain("удерживать 1,5 с");
      layers.dispose();
    });

    it("disables the «Погладить» tile with a reason while the masculine style is on (AC-142)", () => {
      const { root, layers } = panelSetup({ patDisabled: () => true });
      layers.render(snap(status()));
      layers.openActions();
      const pat = q(root, '.len-actions [data-action="pat"]') as HTMLButtonElement;
      expect(pat.disabled).toBe(true);
      expect(pat.title).toBe(t("masculine.pat_disabled"));
      expect(
        (q(root, '.len-actions [data-action="encourage"]') as HTMLButtonElement).disabled,
      ).toBe(false);
      // The rail parity button carries the same reason when the opt-in rail is on.
      layers.dispose();
    });

    it("falls back to the silhouette centre when no chest bone exists (never a hand)", () => {
      const { root, layers } = panelSetup({ chest: null });
      layers.render(snap(status()));
      layers.openActions();
      // fallback: y = 250 + 0.4*(638-250) = 405.2 → top = 405.2 - 8 - 140.5 = 256.7 → 257
      expect(q(root, ".len-actions").style.transform).toBe("translate3d(30px, 257px, 0)");
      layers.dispose();
    });

    it("a tile runs the action and closes the panel (100 ms animation)", () => {
      vi.useFakeTimers();
      try {
        const { root, layers, actions, opened } = panelSetup();
        layers.render(snap(status()));
        layers.openActions();
        (q(root, '.len-actions [data-action="praise"]') as HTMLButtonElement).click();
        expect(actions.onRailAction).toHaveBeenCalledWith("praise");
        expect(layers.isActionsOpen()).toBe(false);
        expect(q(root, ".len-actions").classList.contains("is-closing")).toBe(true);
        vi.advanceTimersByTime(100);
        expect(q(root, ".len-actions").hidden).toBe(true);
        expect(opened).toEqual([true, false]);
        layers.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it("closes on Esc, on the × button and on a click outside (which is swallowed)", () => {
      const { root, layers } = panelSetup();
      layers.render(snap(status()));
      layers.openActions();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(layers.isActionsOpen()).toBe(false);
      layers.closeActions({ immediate: true });

      layers.openActions();
      (q(root, ".len-actions__close") as HTMLButtonElement).click();
      expect(layers.isActionsOpen()).toBe(false);
      layers.closeActions({ immediate: true });

      layers.openActions();
      const outside = document.createElement("div");
      document.body.append(outside);
      const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
      outside.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true); // swallowed: no body reaction on the close click
      expect(layers.isActionsOpen()).toBe(false);
      outside.remove();
      layers.dispose();
    });

    it("offline: 5 tiles disabled with a reason, STOP active; stop_turn follows turn_active", () => {
      const { root, layers } = panelSetup();
      layers.render(
        snap(status({ state: "offline", offline_reason: "hub", hub: false, turn_active: true })),
      );
      layers.openActions();
      for (const id of ["encourage", "pat", "praise", "rest"]) {
        const b = q(root, `.len-actions [data-action="${id}"]`) as HTMLButtonElement;
        expect(b.disabled).toBe(true);
        expect(b.title).toBe("Лен недоступен");
      }
      expect(
        (q(root, '.len-actions [data-action="stop_turn"]') as HTMLButtonElement).disabled,
      ).toBe(false);
      expect((q(root, ".len-actions__stop") as HTMLButtonElement).disabled).toBe(false);
      layers.render(snap(status({ turn_active: false })));
      const st = q(root, '.len-actions [data-action="stop_turn"]') as HTMLButtonElement;
      expect(st.disabled).toBe(true);
      expect(st.title).toBe("Нет активного хода");
      layers.dispose();
    });

    it("hidden and unopenable under pending (L2) and panic; closing on those states is immediate", () => {
      const { root, layers } = panelSetup();
      layers.render(snap(status()));
      layers.openActions();
      expect(layers.isActionsOpen()).toBe(true);
      layers.render(snap(status({ pending: 1 }), [item("a")]));
      expect(q(root, ".len-actions").hidden).toBe(true);
      expect(layers.isActionsOpen()).toBe(false);
      expect(layers.openActions()).toBe(false);
      layers.render(snap(status({ panic: true, state: "stopped" })));
      expect(layers.openActions()).toBe(false);
      expect(q(root, ".len-actions").hidden).toBe(true);
      layers.dispose();
    });

    it("dims to 0.25 while overlapping a bubble and returns after 120 ms apart", () => {
      const t = { t: 10_000 };
      const { root, layers } = panelSetup({ nowRef: t });
      // The status bubble sits over the panel's top edge.
      const sbBox = root.querySelector(".len-sb") as HTMLElement;
      let rect = { left: 20, top: 190, right: 180, bottom: 240, width: 160, height: 50 };
      sbBox.getBoundingClientRect = () =>
        ({ ...rect, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect;
      layers.render(snap(status({ state: "reading" })));
      layers.openActions();
      const panel = q(root, ".len-actions");
      expect(panel.classList.contains("is-dim")).toBe(true);

      // pulled away: overlap ends, hysteresis waits 120 ms
      rect = { left: 20, top: 80, right: 180, bottom: 120, width: 160, height: 40 };
      t.t = 10_060;
      layers.relayout();
      expect(panel.classList.contains("is-dim")).toBe(true); // first clean sample starts the 120 ms window
      t.t = 10_120;
      layers.relayout();
      expect(panel.classList.contains("is-dim")).toBe(true);
      t.t = 10_190;
      layers.relayout();
      expect(panel.classList.contains("is-dim")).toBe(false);
      layers.dispose();
    });

    it("anchor smoothing: opens on target, deadband holds, EMA moves ≤ snap step, snaps on 48 px jump", () => {
      const t = { t: 10_000 };
      const { root, layers, geo } = panelSetup({ nowRef: t });
      layers.render(snap(status()));
      layers.openActions();
      const panel = q(root, ".len-actions");
      expect(panel.style.transform).toBe("translate3d(30px, 196px, 0)");

      // chest moves right by 10 px → EMA over one 34 ms step moves part of the way, not the whole
      geo({
        silhouette: { left: 185, right: 367, top: 250, bottom: 638 },
        head: { x: 276, y: 270 },
        chest: { x: 286, y: 344 },
        workArea: { left: 0, top: 0, right: 476, bottom: 712 },
      });
      t.t += 34;
      layers.relayout();
      const m = /translate3d\((\d+)px, (\d+)px, 0\)/.exec(panel.style.transform);
      expect(m).not.toBeNull();
      const x1 = Number(m![1]);
      expect(x1).toBeGreaterThan(30);
      expect(x1).toBeLessThan(40);

      // after a long pause the anchor snaps straight to the target (no flight)
      t.t += 600;
      layers.relayout();
      expect(panel.style.transform).toBe("translate3d(40px, 196px, 0)");

      // a >48 px teleport snaps in one step
      geo({
        silhouette: { left: 185, right: 367, top: 250, bottom: 638 },
        head: { x: 276, y: 270 },
        chest: { x: 50, y: 344 },
        workArea: { left: 0, top: 0, right: 476, bottom: 712 },
      });
      t.t += 34;
      layers.relayout();
      // mirrored to the right: 50 + 70 = 120 (the left side would start at −196)
      expect(panel.style.transform).toBe("translate3d(120px, 196px, 0)");

      // deadband: a 1 px change does not move the written position
      geo({
        silhouette: { left: 185, right: 367, top: 250, bottom: 638 },
        head: { x: 276, y: 270 },
        chest: { x: 51, y: 344 },
        workArea: { left: 0, top: 0, right: 476, bottom: 712 },
      });
      t.t += 34;
      layers.relayout();
      expect(panel.style.transform).toBe("translate3d(120px, 196px, 0)");
      layers.dispose();
    });
  });
});
