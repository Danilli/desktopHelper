// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hoverTip, shownTip } from "../../../ui/controls/tooltip/tip-test-helpers";
import { setLocale } from "../../../ui/i18n";
import { createDanceStore, type DanceEntry, type DanceStore } from "../dispatcher/dance-store";
import { DancePlayer } from "./dance-player";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entry = (id: string, clipDurationS = 60): DanceEntry => ({
  id,
  name: id,
  vrmaPath: `/motions/${id}.vrma`,
  audioPath: null,
  clipDurationS,
  durationS: null,
});

function mount(store: DanceStore, log = { info: vi.fn() }) {
  const onScan = vi.fn();
  const onOpenFolder = vi.fn();
  const utils = render(
    <DancePlayer store={store} onScan={onScan} onOpenFolder={onOpenFolder} log={log} />,
  );
  return { ...utils, onScan, onOpenFolder, log };
}

/** Real-time wait inside act, so the 100 ms clip clock's store updates are flushed. */
const waitClip = async (ms = 250) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

beforeEach(() => {
  setLocale("ru");
});

afterEach(() => {
  act(() => cleanup());
  document.body.innerHTML = "";
  setLocale("en");
});

describe("DancePlayer layout (AC-130)", () => {
  it("repeat sits in the title row right of the name, not in the transport", () => {
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    const { container } = mount(store);

    const nowrow = container.querySelector(".yui-dances__nowrow")!;
    const now = nowrow.querySelector(".yui-dances__now")!;
    const repeat = nowrow.querySelector(".yui-dances__repeat")!;
    expect(now.textContent).toContain("Не выбран");
    expect(now.nextElementSibling).toBe(repeat);
    expect(repeat.textContent).toBe("Повтор: выкл");
    expect(repeat.getAttribute("aria-label")).toBe("Повтор: выкл");
    expect(container.querySelector(".yui-dances__transport .yui-dances__repeat")).toBeNull();

    // repeat cycles off → all → one and back.
    act(() => fireEvent.click(repeat));
    expect(store.get().repeat).toBe("all");
    act(() => fireEvent.click(repeat));
    expect(store.get().repeat).toBe("one");
    act(() => fireEvent.click(repeat));
    expect(store.get().repeat).toBe("off");
  });

  it("transport order is prev, Start, next, then Stop with a label and aria-label", () => {
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    const { container } = mount(store);

    const transport = container.querySelector(".yui-dances__transport")!;
    const buttons = Array.from(transport.querySelectorAll("button"));
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim())).toEqual([
      "Предыдущий",
      "▶ Старт",
      "Следующий",
      "Стоп",
    ]);
    const next = buttons[2]!;
    const stop = buttons[3]!;
    expect(next.nextElementSibling).toBe(stop);
    expect(stop.textContent).toContain("Стоп");
    expect(stop.disabled).toBe(false);
  });

  it("Stop stays enabled and stops playback from the paused state", () => {
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    const { container } = mount(store);
    const play = container.querySelector(".yui-dances__play") as HTMLButtonElement;
    const stop = container.querySelector(".yui-dances__stop") as HTMLButtonElement;

    act(() => fireEvent.click(play));
    expect(store.get().status).toBe("playing");
    expect(play.textContent).toBe("⏸ Пауза");

    act(() => fireEvent.click(play));
    expect(store.get().status).toBe("paused");
    expect(play.textContent).toBe("▶ Продолжить");
    expect(stop.disabled).toBe(false);

    act(() => fireEvent.click(stop));
    expect(store.get().status).toBe("stopped");
    expect(store.get().currentTime).toBe(0);
    expect(play.textContent).toBe("▶ Старт");
  });
});

describe("DancePlayer shuffle (AC-131)", () => {
  it("has no shuffle control or .yui-dances__modes in the library tab", () => {
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    store.setQueue([{ id: "a", plays: 1 }]);
    const { container } = mount(store);

    expect(container.querySelector(".yui-dances__modes")).toBeNull();
    expect(container.querySelector(".yui-dances__shuffle")).toBeNull();
  });

  it("puts the shuffle toggle in the queue header next to the summary and keeps its state", () => {
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    store.setQueue([{ id: "a", plays: 2 }]);
    const { container } = mount(store);

    const tabs = container.querySelectorAll(".yui-dances__tabs button");
    act(() => fireEvent.click(tabs[1]!));
    const head = container.querySelector(".yui-dances__queue-head")!;
    expect(head.textContent).toContain("1 танец · 2 проигрывания");
    const toggle = head.querySelector(".yui-dances__shuffle") as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    act(() => fireEvent.click(toggle));
    expect(store.get().shuffle).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    // Leaving the tab and returning shows the persisted state.
    act(() => fireEvent.click(tabs[0]!));
    expect(container.querySelector(".yui-dances__shuffle")).toBeNull();
    act(() => fireEvent.click(tabs[1]!));
    expect(container.querySelector(".yui-dances__shuffle")!.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("library end-of-track follows the list order even when shuffle is on", async () => {
    const store = createDanceStore();
    store.setEntries([entry("a", 0.02), entry("b"), entry("c")], "/dances");
    store.setShuffle(true);
    const { container } = mount(store);

    const rows = container.querySelectorAll(".yui-dances__row-main");
    act(() => fireEvent.click(rows[0]!));
    act(() => fireEvent.click(container.querySelector(".yui-dances__play")!));
    expect(store.get().status).toBe("playing");
    await waitClip();
    expect(store.get().shuffle).toBe(true);
    expect(store.get().selected).toBe("b");
    expect(store.get().status).toBe("playing");
  });
});

describe("DancePlayer end of track on the active order (AC-133)", () => {
  it("queue of one at repeat=off plays once, then stops without starting a library dance", async () => {
    const store = createDanceStore();
    store.setEntries([entry("lib"), entry("only", 0.02)], "/dances");
    store.setQueue([{ id: "only", plays: 1 }]);
    store.setPlaySource("queue");
    store.select("only");
    const { container } = mount(store);

    act(() => fireEvent.click(container.querySelector(".yui-dances__play")!));
    expect(store.get().status).toBe("playing");
    await waitClip();
    expect(store.get().status).toBe("stopped");
    expect(store.get().selected).toBe("only");
  });

  it("queue of two moves to the next queue item, not to the next library item", async () => {
    const store = createDanceStore();
    // Library order puts "lib" between the two queue items; the queue order is qa → qb.
    store.setEntries([entry("qa", 0.02), entry("lib"), entry("qb")], "/dances");
    store.setQueue([
      { id: "qa", plays: 1 },
      { id: "qb", plays: 1 },
    ]);
    const { container } = mount(store);

    const tabs = container.querySelectorAll(".yui-dances__tabs button");
    act(() => fireEvent.click(tabs[1]!));
    const playQueue = container.querySelector(".yui-dances__actbar button") as HTMLButtonElement;
    act(() => fireEvent.click(playQueue));
    expect(store.get().playSource).toBe("queue");
    expect(store.get().selected).toBe("qa");
    expect(store.get().status).toBe("playing");

    await waitClip();
    expect(store.get().selected).toBe("qb");
    expect(store.get().status).toBe("playing");
  });

  it("a library narrowed to one visible entry plays once and stops at repeat=off", async () => {
    const store = createDanceStore();
    store.setEntries([entry("a", 0.02), entry("b")], "/dances");
    store.setSearch("a");
    store.select("a");
    const { container } = mount(store);

    act(() => fireEvent.click(container.querySelector(".yui-dances__play")!));
    expect(store.get().status).toBe("playing");
    await waitClip();
    expect(store.get().status).toBe("stopped");
    expect(store.get().selected).toBe("a");
  });
});

describe("DancePlayer header (AC-132)", () => {
  it("folder and refresh are icon buttons with aria-labels and keep their actions", () => {
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    const { container, onScan, onOpenFolder } = mount(store);

    const folder = container.querySelector(
      'button[aria-label="Открыть папку"]',
    ) as HTMLButtonElement;
    const refresh = container.querySelector(
      'button[aria-label="Обновить список"]',
    ) as HTMLButtonElement;
    expect(folder.querySelector("svg")).not.toBeNull();
    expect(refresh.querySelector("svg")).not.toBeNull();
    expect(folder.textContent).toBe("");
    expect(refresh.textContent).toBe("");

    act(() => fireEvent.click(folder));
    expect(onOpenFolder).toHaveBeenCalledOnce();
    act(() => fireEvent.click(refresh));
    expect(onScan).toHaveBeenCalledOnce();
  });

  it("shows the tooltip on hover after the 300 ms header delay (AC-132)", () => {
    vi.useFakeTimers();
    try {
      const store = createDanceStore();
      store.setEntries([entry("a")], "/dances");
      const { container } = mount(store);
      const folder = container.querySelector('button[aria-label="Открыть папку"]')!;
      hoverTip(folder);
      act(() => vi.advanceTimersByTime(299));
      expect(shownTip()).toBeUndefined();
      act(() => vi.advanceTimersByTime(1));
      expect(shownTip()).toBe("Открыть папку");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("DancePlayer localization", () => {
  it.each([
    [1, "1 танец"],
    [2, "2 танца"],
    [5, "5 танцев"],
  ])("declines %i dances in Russian as %s", (count, expected) => {
    const store = createDanceStore();
    store.setEntries(
      Array.from({ length: count }, (_, i) => entry(`d${i}`)),
      "/dances",
    );
    const { container } = mount(store);
    expect(container.querySelector(".yui-dances__listbar span")!.textContent).toBe(expected);
  });

  it.each([
    {
      locale: "en" as const,
      header: "Dances",
      tabs: ["Library", "Queue · 1"],
      play: "▶ Start",
      sliders: ["Volume", "Speed"],
      summary: "1 dance · 2 plays",
      shuffleAria: "Shuffle",
      shuffleText: "🔀 Shuffle: Off",
      playQueue: "▶ Play queue",
      clear: "Clear",
    },
    {
      locale: "ja" as const,
      header: "ダンス",
      tabs: ["ライブラリ", "キュー · 1"],
      play: "▶ 開始",
      sliders: ["音量", "速度"],
      summary: "ダンス: 1 · 2 回再生",
      shuffleAria: "シャッフル",
      shuffleText: "🔀 シャッフル: オフ",
      playQueue: "▶ キューを再生",
      clear: "クリア",
    },
    {
      locale: "ko" as const,
      header: "댄스",
      tabs: ["라이브러리", "대기열 · 1"],
      play: "▶ 시작",
      sliders: ["음량", "속도"],
      summary: "댄스 1개 · 2회 재생",
      shuffleAria: "셔플",
      shuffleText: "🔀 셔플: 꺼짐",
      playQueue: "▶ 대기열 재생",
      clear: "비우기",
    },
  ])("renders the UI without hardcoded Russian in $locale", (row) => {
    setLocale(row.locale);
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    store.setQueue([{ id: "a", plays: 2 }]);
    const { container } = mount(store);

    expect(container.querySelector(".yui-dances__hd strong")!.textContent).toBe(row.header);
    const tabs = container.querySelectorAll(".yui-dances__tabs button");
    expect([tabs[0]!.textContent, tabs[1]!.textContent]).toEqual(row.tabs);
    expect(container.querySelector(".yui-dances__play")!.textContent).toBe(row.play);
    const labels = Array.from(container.querySelectorAll(".yui-dances__player label"));
    expect(labels.map((l) => l.textContent?.split(/\d/)[0]?.trim())).toEqual(row.sliders);

    act(() => fireEvent.click(tabs[1]!));
    const head = container.querySelector(".yui-dances__queue-head")!;
    const shuffle = head.querySelector(".yui-dances__shuffle") as HTMLButtonElement;
    expect(head.querySelector("span")!.textContent?.trim()).toBe(row.summary);
    expect(shuffle.getAttribute("aria-label")).toBe(row.shuffleAria);
    expect(shuffle.textContent).toBe(row.shuffleText);
    const actButtons = container.querySelectorAll(".yui-dances__actbar button");
    expect([actButtons[0]!.textContent, actButtons[1]!.textContent]).toEqual([
      row.playQueue,
      row.clear,
    ]);
    expect(container.textContent).not.toMatch(/[А-Яа-яЁё]/);
  });
});

describe("DancePlayer log contract (AC-133/134)", () => {
  const events = (log: { info: ReturnType<typeof vi.fn> }) =>
    log.info.mock.calls.map(([name, fields]) => ({ name, fields }));

  it("repeat=off on the library logs dance_play, dance_ended {reason:next,next} and the next dance_play", async () => {
    const store = createDanceStore();
    store.setEntries([entry("a", 0.02), entry("b")], "/dances");
    const log = { info: vi.fn() };
    const { container } = mount(store, log);

    act(() => fireEvent.click(container.querySelector(".yui-dances__play")!));
    await waitClip();

    expect(events(log)).toEqual([
      { name: "dance_play", fields: expect.objectContaining({ id: "a", loop: false }) },
      {
        name: "dance_ended",
        fields: expect.objectContaining({ id: "a", reason: "next", next: "b" }),
      },
      { name: "dance_play", fields: expect.objectContaining({ id: "b", loop: false }) },
    ]);
  });

  it("one queue item at repeat=off ends with dance_ended {reason:stop,next:null} and no dance_stop", async () => {
    const store = createDanceStore();
    store.setEntries([entry("a", 0.02)], "/dances");
    store.setQueue([{ id: "a", plays: 1 }]);
    store.setPlaySource("queue");
    store.select("a");
    const log = { info: vi.fn() };
    const { container } = mount(store, log);

    act(() => fireEvent.click(container.querySelector(".yui-dances__play")!));
    await waitClip();

    expect(events(log).filter((e) => e.name === "dance_ended")).toEqual([
      {
        name: "dance_ended",
        fields: expect.objectContaining({ id: "a", reason: "stop", next: null }),
      },
    ]);
    expect(events(log).some((e) => e.name === "dance_stop")).toBe(false);
  });

  it("Stop logs dance_stop {reason:user, id}", () => {
    const store = createDanceStore();
    store.setEntries([entry("a")], "/dances");
    const log = { info: vi.fn() };
    const { container } = mount(store, log);

    act(() => fireEvent.click(container.querySelector(".yui-dances__play")!));
    act(() => fireEvent.click(container.querySelector(".yui-dances__stop")!));

    expect(events(log)).toContainEqual({
      name: "dance_stop",
      fields: expect.objectContaining({ reason: "user", id: "a" }),
    });
  });
});
