// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LenPendingItem, LenStatusFrame } from "../../../contract/len-events";
import type { LenSnapshot } from "../dispatcher/store";
import { createLenModal, type LenModalActions } from "./len-modal";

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
const snap = (st: LenStatusFrame, pending: LenPendingItem[] = [], expired = false): LenSnapshot => ({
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

describe("len modal (overlay window)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function make(actions: Partial<LenModalActions> = {}, now = () => 10_000) {
    const root = document.createElement("div");
    document.body.append(root);
    const full: LenModalActions = {
      onConfirm: vi.fn(async () => ({ ok: true })),
      onRestoreHands: vi.fn(async () => ({ ok: true })),
      ...actions,
    };
    const modal = createLenModal({ root, actions: full, now, setInterval: () => 0, clearInterval: () => {} });
    return { root, modal, actions: full };
  }
  const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement;

  it("pending: card 720 px with dim, «1 из N», timer, three buttons; mode=card", () => {
    const { root, modal } = make();
    const s = snap(status({ pending: 2 }), [item("a", 581_000 + 10_000), item("b")]);
    expect(modal.mode(s)).toBe("card");
    modal.render(s);
    expect(q(root, ".len-l2").hidden).toBe(false);
    expect(q(root, ".len-dim").hidden).toBe(false);
    expect(q(root, ".len-plank").hidden).toBe(true);
    expect(q(root, ".len-l2__badge").textContent).toBe("1 из 2");
    expect(q(root, ".len-l2__timer").textContent).toBe("09:41");
    expect(q(root, ".len-l2__what").textContent).toBe("Записать отчёт.xlsx");
    expect(q(root, ".len-l2__risk").textContent).toBe("вне рабочей папки");
    expect([...root.querySelectorAll(".len-l2__btn")].map((b) => b.firstChild?.textContent)).toEqual([
      "Разрешить один раз",
      "На задачу",
      "Отменить",
    ]);
    // the card is styled 720 px and the plank 460 px; no `100% - 24px` clamp while the overlay is the work area
    expect(root.querySelector(".len-rail")).toBeNull();
  });

  it("card buttons send the decision; a click on the dim and Esc do not close it", async () => {
    const onConfirm = vi.fn(async () => ({ ok: false, error: "Нет прав: нужен ключ owner." }));
    const { root, modal } = make({ onConfirm });
    modal.render(snap(status({ pending: 1 }), [item("a")]));
    q(root, ".len-dim").click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(q(root, ".len-l2").hidden).toBe(false);
    (root.querySelectorAll(".len-l2__btn")[2] as HTMLButtonElement).click();
    expect(onConfirm).toHaveBeenCalledWith("a", "deny");
    await vi.waitFor(() => expect(q(root, ".len-l2__err").textContent).toContain("owner"));
    expect(q(root, ".len-l2").hidden).toBe(false); // stays on error
    expect((root.querySelectorAll(".len-l2__btn")[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it("each of the three card buttons sends its own decision (allow / allow_turn / deny)", async () => {
    const onConfirm = vi.fn(async () => ({ ok: true }));
    const { root, modal } = make({ onConfirm });
    const cases = [
      [0, "allow", "a1"],
      [1, "allow_turn", "a2"],
      [2, "deny", "a3"],
    ] as const;
    for (const [index, decision, id] of cases) {
      modal.render(snap(status({ pending: 1 }), [item(id)]));
      const btn = root.querySelectorAll(".len-l2__btn")[index] as HTMLButtonElement;
      btn.click();
      expect(onConfirm).toHaveBeenLastCalledWith(id, decision);
      await vi.waitFor(() => expect(btn.disabled).toBe(false));
    }
    expect(onConfirm).toHaveBeenCalledTimes(3);
  });

  it("buttons are locked while a request is in flight (no double confirm)", async () => {
    let resolve: (v: { ok: boolean }) => void = () => {};
    const onConfirm = vi.fn(() => new Promise<{ ok: boolean }>((r) => (resolve = r)));
    const { root, modal } = make({ onConfirm });
    modal.render(snap(status({ pending: 1 }), [item("a")]));
    const once = root.querySelectorAll(".len-l2__btn")[0] as HTMLButtonElement;
    once.click();
    once.click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(once.disabled).toBe(true);
    resolve({ ok: true });
    await vi.waitFor(() => expect(once.disabled).toBe(false));
  });

  it("expired notice: «Время вышло» with the dim, no card, mode=card", () => {
    const { root, modal } = make();
    const s = snap(status(), [], true);
    expect(modal.mode(s)).toBe("card");
    modal.render(s);
    expect(q(root, ".len-dim").hidden).toBe(false);
    expect(q(root, ".len-l2:not(.len-l2--expired)").hidden).toBe(true);
    const texts = [...root.querySelectorAll(".len-l2")].map((e) => e.textContent);
    expect(texts.join("|")).toContain("Время вышло — действие отклонено");
  });

  it("panic: plank only, NO dim (AC-25), mode=plank; «Вернуть руки» calls the owner path", async () => {
    const onRestoreHands = vi.fn(async () => ({ ok: true }));
    const { root, modal } = make({ onRestoreHands });
    const s = snap(status({ panic: true, state: "stopped", pending: 1 }), [item("a")]);
    expect(modal.mode(s)).toBe("plank");
    modal.render(s);
    expect(q(root, ".len-plank").hidden).toBe(false);
    expect(q(root, ".len-l2").hidden).toBe(true);
    expect(q(root, ".len-dim").hidden).toBe(true); // no dim behind the STOP plank
    expect(q(root, ".len-plank").textContent).toContain("Руки отключены");
    expect(q(root, ".len-plank").textContent).toContain("Ctrl+Alt+Shift+S");
  });

  it("mode is none when nothing modal is up", () => {
    const { modal } = make();
    expect(modal.mode(snap(status()))).toBe("none");
    expect(modal.mode(snap(status({ panic: true }), [item("a")]))).toBe("plank");
  });

  it("the 250 ms timer runs only while the modal is up and pauses when it hides", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const setIntervalMock = vi.fn(() => 9);
    const clearIntervalMock = vi.fn();
    const modal = createLenModal({
      root,
      actions: {
        onConfirm: async () => ({ ok: true }),
        onRestoreHands: async () => ({ ok: true }),
      },
      now: () => 10_000,
      setInterval: setIntervalMock as unknown as (fn: () => void, ms: number) => unknown,
      clearInterval: clearIntervalMock as unknown as (id: unknown) => void,
    });
    expect(setIntervalMock).not.toHaveBeenCalled(); // hidden overlay: no timer
    modal.render(snap(status(), [item("a", 600_000)]));
    expect(setIntervalMock).toHaveBeenCalledTimes(1);
    expect(setIntervalMock).toHaveBeenCalledWith(expect.any(Function), 250);
    modal.render(snap(status())); // card gone
    expect(clearIntervalMock).toHaveBeenCalledWith(9);
    modal.render(snap(status({ panic: true, state: "stopped" }), []));
    expect(setIntervalMock).toHaveBeenCalledTimes(2); // plank up again
    modal.dispose();
    expect(clearIntervalMock).toHaveBeenCalledTimes(2);
  });
});
