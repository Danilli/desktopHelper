/**
 * Helper UX modal layer: the L2 confirmation card with its dim, the «Время вышло» stamp and the STOP
 * plank. It is drawn in its own always-on-top overlay window (the size of the work area), so the
 * 720 px card is never squeezed by the 400 px avatar window (spec §2.5, AC-20, AC-27).
 *
 * The overlay window is shown while `pending` > 0, while the expired stamp is up and while
 * `panic` is on; outside those it hides (see `mode`). With `panic` there is NO dim (spec §2.1,
 * analyst answer Q3): only the plank, centered on the work area.
 *
 * The copy names the character from the persona card (`setName`), never a hardcoded persona name.
 */
import type { HelperPendingItem } from "../../../contract/helper-events";
import { createHoldGate, formatCountdown, HOLD_MS } from "../dispatcher/hold";
import type { HelperSnapshot } from "../dispatcher/store";
import "./helper-layers.css";

export interface HelperModalActions {
  onConfirm(
    actionId: string,
    decision: "allow" | "allow_turn" | "deny",
  ): Promise<{ ok: boolean; error?: string }>;
  /** «Вернуть руки» held for 1.5 s (owner key). */
  onRestoreHands(): Promise<{ ok: boolean; error?: string }>;
}

export interface HelperModalDeps {
  root: HTMLElement;
  actions: HelperModalActions;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
}

/** What the overlay window shows: nothing → hide it; card/expired → modal (blocks every click);
 *  plank → only the plank takes clicks, the rest of the window passes them through. */
export type HelperModalMode = "none" | "card" | "plank";

export interface HelperModal {
  mode(snapshot: HelperSnapshot): HelperModalMode;
  render(snapshot: HelperSnapshot): void;
  /** The character's display name from the persona card; empty until the pet window sends it. */
  setName(name: string): void;
  tick(): void;
  readonly el: HTMLElement;
  dispose(): void;
}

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

// Copy that names the character: the name comes from the persona card, and neutral wording stands
// in until it arrives, so no persona name is baked into the bundle.
const kickerText = (name: string): string =>
  name ? `🛡 ${name} просит разрешение` : "🛡 Нужно разрешение";
const expiredNoteText = (name: string): string =>
  name ? `Действие не выполнено. ${name} снова в работе.` : "Действие не выполнено.";
const plankText = (name: string): string =>
  `${name || "Помощник"} не выполняет действия. Статус и чат работают. Кнопки эмоций неактивны, облачко мыслей скрыто. Плашку нельзя закрыть.`;
const cardNoteText = (riskText: string, name: string): string => {
  const who = name || "Помощник";
  return riskText === "вне рабочей папки"
    ? `Это вне рабочей папки. ${who} подождёт — решаете вы.`
    : `Риск: ${riskText}. ${who} подождёт — решаете вы.`;
};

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

export function createHelperModal(deps: HelperModalDeps): HelperModal {
  const now = deps.now ?? Date.now;
  const setIntervalImpl = deps.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearIntervalImpl = deps.clearInterval ?? ((id) => globalThis.clearInterval(id as number));
  let snap: HelperSnapshot | null = null;
  // The character's display name, sent by the pet window with the snapshot; empty until then.
  let characterName = "";
  // The 250 ms timer runs only while the modal is visible: the overlay window stays alive hidden
  // between cards, and a hidden page does not need countdown updates.
  let timer: unknown = null;
  const syncTimer = (): void => {
    const want = !layer.hidden;
    if (want && timer === null) {
      timer = setIntervalImpl(tick, 250);
    } else if (!want && timer !== null) {
      clearIntervalImpl(timer);
      timer = null;
    }
  };
  const setHidden = (node: HTMLElement, hidden: boolean): void => {
    if (node.hidden !== hidden) node.hidden = hidden;
  };

  const layer = el("div", "helper-layer helper-layer--modal");
  layer.hidden = true;

  // L2 card + dim
  const dim = el("div", "helper-dim");
  const l2 = el("div", "helper-l2");
  l2.setAttribute("role", "alertdialog");
  l2.setAttribute("aria-modal", "true");
  const l2Kicker = el("span", "helper-l2__kicker", kickerText(""));
  const l2Badge = el("span", "helper-l2__badge");
  const l2Timer = el("span", "helper-l2__timer");
  const l2Head = el("div", "helper-l2__head");
  l2Head.append(l2Kicker, l2Badge, l2Timer);
  const l2What = el("div", "helper-l2__what");
  const l2WhereRow = el("div", "helper-l2__row");
  const l2Where = el("span", "helper-l2__where");
  l2WhereRow.append(el("b", "", "Куда"), l2Where);
  const l2RiskRow = el("div", "helper-l2__row");
  const l2Risk = el("span", "helper-l2__risk");
  l2RiskRow.append(el("b", "", "Риск"), l2Risk);
  const l2Note = el("div", "helper-l2__note");
  const mkBtn = (cls: string, title: string, sub?: string): HTMLButtonElement => {
    const b = el("button", `helper-l2__btn ${cls}`, title);
    b.type = "button";
    if (sub) b.append(el("small", "", sub));
    return b;
  };
  const bOnce = mkBtn("helper-l2__btn--primary", "Разрешить один раз");
  const bTurn = mkBtn("", "На задачу", "до конца хода · ≤ 30 мин");
  const bDeny = mkBtn("helper-l2__btn--ghost", "Отменить");
  const l2Btns = el("div", "helper-l2__btns");
  l2Btns.append(bOnce, bTurn, bDeny);
  const l2Err = el("div", "helper-l2__err");
  const l2Live = el("span", "helper-l2__live", "клики включены: можно нажать");
  const l2Foot = el("div", "helper-l2__foot");
  l2Foot.append(l2Live, el("span", "", "не закроется сама"));
  const l2Expired = el("div", "helper-l2__what", "Время вышло — действие отклонено");
  const l2ExpiredNote = el("div", "helper-l2__note", expiredNoteText(""));
  l2.append(l2Head, l2What, l2WhereRow, l2RiskRow, l2Note, l2Btns, l2Err, l2Foot);
  const expiredBox = el("div", "helper-l2 helper-l2--expired");
  expiredBox.append(l2Expired, l2ExpiredNote);
  expiredBox.hidden = true;
  let busy = false;
  let currentId: string | null = null;
  const decide = (decision: "allow" | "allow_turn" | "deny"): void => {
    if (busy || currentId === null) return;
    busy = true;
    l2Err.textContent = "";
    for (const b of [bOnce, bTurn, bDeny]) b.disabled = true;
    const id = currentId;
    void deps.actions
      .onConfirm(id, decision)
      .then((r) => {
        if (!r.ok) l2Err.textContent = r.error ?? "Не удалось отправить решение.";
      })
      .catch(() => {
        l2Err.textContent = "Не удалось отправить решение.";
      })
      .finally(() => {
        busy = false;
        for (const b of [bOnce, bTurn, bDeny]) b.disabled = false;
      });
  };
  bOnce.addEventListener("click", () => decide("allow"));
  bTurn.addEventListener("click", () => decide("allow_turn"));
  bDeny.addEventListener("click", () => decide("deny"));
  // The card is modal and sticky: a click on the dim or Esc never closes it (spec 2.5).
  dim.addEventListener("click", (e) => e.stopPropagation());
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && !l2.hidden) e.preventDefault();
  };
  document.addEventListener("keydown", onKey, true);

  // STOP plank
  const plank = el("div", "helper-plank");
  plank.setAttribute("role", "alertdialog");
  const plankBody = el("p", "", plankText(""));
  plank.append(el("h2", "", "Руки отключены"), plankBody);
  const restore = el("button", "helper-hold");
  restore.type = "button";
  const restoreFill = el("span", "helper-hold__fill");
  restore.append(
    restoreFill,
    el("span", "", "Вернуть руки"),
    el("small", "", "удерживать 1,5 с · owner"),
  );
  const plankErr = el("div", "helper-plank__err");
  let restoring = false;
  wireHold(
    restore,
    restoreFill,
    createHoldGate(HOLD_MS),
    now,
    () => {
      if (restoring) return;
      restoring = true;
      restore.disabled = true;
      plankErr.textContent = "";
      void deps.actions
        .onRestoreHands()
        .then((r) => {
          if (!r.ok) plankErr.textContent = r.error ?? "Не удалось вернуть руки.";
        })
        .catch(() => {
          plankErr.textContent = "Не удалось вернуть руки.";
        })
        .finally(() => {
          restoring = false;
          restore.disabled = false;
        });
    },
    setIntervalImpl,
    clearIntervalImpl,
  );
  plank.append(
    restore,
    plankErr,
    el("div", "helper-plank__foot", "Аварийный СТОП из любой точки: Ctrl+Alt+Shift+S"),
  );

  // Only the modal parts: the overlay page has no rail, bubble or cloud.
  layer.append(dim, l2, expiredBox, plank);
  deps.root.append(layer);

  function showCard(item: HelperPendingItem, index: number, total: number): void {
    currentId = item.action_id;
    l2What.textContent = item.what;
    l2Where.textContent = (item.where ?? []).join("\n");
    l2WhereRow.hidden = !(item.where && item.where.length > 0);
    const riskText =
      item.risk_text ??
      (item.risk === "L3"
        ? "опасное"
        : item.risk === "L1"
          ? "в рабочей папке"
          : "вне рабочей папки");
    l2Risk.textContent = riskText;
    l2Note.textContent = cardNoteText(riskText, characterName);
    l2Badge.textContent = `${index} из ${total}`;
    l2Timer.textContent = formatCountdown(item.expires_at, now());
  }

  function mode(s: HelperSnapshot): HelperModalMode {
    if (!s.known || !s.status) return "none";
    if (s.status.panic) return "plank";
    if (s.pending.length > 0 || s.expired !== null) return "card";
    return "none";
  }

  function render(s: HelperSnapshot): void {
    snap = s;
    const m = mode(s);
    setHidden(layer, m === "none");
    syncTimer();
    if (m === "none" || !s.status) return;
    const pending = s.pending;
    const showCardNow = m === "card" && pending.length > 0;
    const showExpired = m === "card" && pending.length === 0 && s.expired !== null;
    const showPlank = m === "plank";
    // Dim only with the L2 card (and its expired stamp) — never with the STOP plank (AC-25).
    setHidden(dim, !(showCardNow || showExpired));
    setHidden(l2, !showCardNow);
    setHidden(expiredBox, !showExpired);
    setHidden(plank, !showPlank);
    if (showCardNow) {
      if (currentId !== (pending[0] as HelperPendingItem).action_id) {
        l2Err.textContent = "";
        busy = false;
      }
      showCard(pending[0] as HelperPendingItem, 1, pending.length);
    }
    if (!showCardNow) currentId = null;
    setHidden(l2Live, !showCardNow);
    tick();
  }

  function tick(): void {
    if (!snap || !snap.status) return;
    if (layer.hidden) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const first = snap.pending[0];
    if (first && !l2.hidden) {
      const next = formatCountdown(first.expires_at, now());
      if (l2Timer.textContent !== next) l2Timer.textContent = next;
    }
  }

  return {
    mode,
    render,
    setName(name) {
      const next = name.trim();
      if (next === characterName) return;
      characterName = next;
      l2Kicker.textContent = kickerText(characterName);
      l2ExpiredNote.textContent = expiredNoteText(characterName);
      plankBody.textContent = plankText(characterName);
      if (snap) render(snap);
    },
    tick,
    el: layer,
    dispose() {
      if (timer !== null) clearIntervalImpl(timer);
      timer = null;
      document.removeEventListener("keydown", onKey, true);
      layer.remove();
    },
  };
}
