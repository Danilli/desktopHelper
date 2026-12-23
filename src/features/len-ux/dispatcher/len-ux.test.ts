import { describe, expect, it } from "vitest";
import type {
  LenPendingFrame,
  LenResultFrame,
  LenStatusFrame,
  LenThoughtFrame,
} from "../../../contract/len-events";
import { lenFrameFault } from "../../../io/chat/websocket/websocket-frames";
import { bubbleLines, counterSeconds, STALLED_AFTER_MS, tone } from "./status-text";
import {
  createLenStore,
  EXPIRED_NOTICE_MS,
  SEEN_RESULT_LIMIT,
  SEEN_RESULT_TTL_MS,
  viewOf,
} from "./store";
import {
  createThoughtQueue,
  LIFE_MS,
  MAX_QUEUE,
  MIN_SHOW_MS,
  TURN_END_FADE_MS,
} from "./thought-queue";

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
const thought = (id: string, text = id): LenThoughtFrame => ({
  type: "len.thought",
  id,
  text,
  kind: "tool",
  ts: 0,
});
const pending = (...ids: Array<[string, number]>): LenPendingFrame => ({
  type: "len.pending",
  items: ids.map(([id, expires_at]) => ({
    action_id: id,
    what: "Записать файл",
    risk: "L2",
    expires_at,
  })),
});

describe("len store", () => {
  it("drops a stale len.status (seq <= last)", () => {
    const s = createLenStore(() => 0);
    expect(s.apply(status({ seq: 5, state: "reading" }))).toBe(true);
    expect(s.apply(status({ seq: 5, state: "idle" }))).toBe(false);
    expect(s.apply(status({ seq: 4, state: "idle" }))).toBe(false);
    expect(s.get().status?.state).toBe("reading");
    expect(s.apply(status({ seq: 6, state: "idle" }))).toBe(true);
  });

  it("shows nothing until the first status", () => {
    const s = createLenStore();
    expect(viewOf(s.get())).toBeNull();
  });

  it("panic and pending hide the rail and the cloud; offline disables the rail", () => {
    const s = createLenStore(() => 0);
    s.apply(status({ seq: 1 }));
    expect(viewOf(s.get())).toMatchObject({
      railVisible: true,
      cloudVisible: true,
      railEnabled: true,
    });
    s.apply(pending(["a", 100]));
    expect(viewOf(s.get())).toMatchObject({
      railVisible: false,
      cloudVisible: false,
      pendingCount: 1,
    });
    s.apply(pending());
    s.apply(status({ seq: 2, panic: true, state: "stopped" }));
    expect(viewOf(s.get())).toMatchObject({ railVisible: false, cloudVisible: false, panic: true });
    s.apply(status({ seq: 3, state: "offline", offline_reason: "hub", hub: false }));
    expect(viewOf(s.get())).toMatchObject({
      railVisible: true,
      railEnabled: false,
      cloudVisible: false,
    });
  });

  it("keeps the gateway order of pending", () => {
    const s = createLenStore(() => 0);
    s.apply(pending(["b", 10], ["a", 20]));
    expect(s.get().pending.map((p) => p.action_id)).toEqual(["b", "a"]);
  });

  it("an item that vanished after its deadline with no local decision shows «Время вышло» for 4 s", () => {
    let t = 1000;
    const s = createLenStore(() => t);
    s.apply(pending(["a", 5000]));
    t = 5200;
    s.apply(pending());
    expect(s.get().expired?.action_id).toBe("a");
    t = 5200 + EXPIRED_NOTICE_MS - 1;
    expect(s.tick()).toBe(false);
    t = 5200 + EXPIRED_NOTICE_MS;
    expect(s.tick()).toBe(true);
    expect(s.get().expired).toBeNull();
  });

  it("a locally decided item, or one that vanished before its deadline, is not «expired»", () => {
    let t = 1000;
    const s = createLenStore(() => t);
    s.apply(pending(["a", 5000], ["b", 5000]));
    s.decided("a");
    t = 6000;
    s.apply(pending(["b", 5000]));
    expect(s.get().expired).toBeNull();
    t = 2000;
    s.apply(pending(["c", 9000]));
    s.apply(pending());
    expect(s.get().expired).toBeNull();
  });

  it("disconnect turns the state offline until the next snapshot", () => {
    const s = createLenStore(() => 7);
    s.apply(status({ seq: 4, state: "reading" }));
    s.disconnected();
    expect(s.get().status?.state).toBe("offline");
    expect(s.apply(status({ seq: 5, state: "idle" }))).toBe(true);
    expect(s.get().status?.state).toBe("idle");
  });

  it("accepts a restarted gateway's seq from 1 after reconnect (BUG-LUX-09)", () => {
    const s = createLenStore(() => 7);
    s.apply(status({ seq: 1076, state: "reading" }));
    s.disconnected();
    expect(s.get().status?.state).toBe("offline");
    s.reconnected();
    // gateway restarted: seq starts over, the snapshot must still be accepted
    expect(s.apply(status({ seq: 1, state: "idle", hub: true }))).toBe(true);
    expect(s.get().status?.state).toBe("idle");
    expect(viewOf(s.get())?.offline).toBe(false);
    // inside the new epoch the stale guard still works
    expect(s.apply(status({ seq: 1, state: "reading" }))).toBe(false);
    expect(s.apply(status({ seq: 2, state: "idle" }))).toBe(true);
  });

  const result = (over: Partial<LenResultFrame> = {}): LenResultFrame => ({
    type: "len.result",
    req_id: "r1",
    ok: true,
    ...over,
  });

  it("drops a repeated len.result by result_id and counts it (AC-ARCH-77)", () => {
    const s = createLenStore(() => 0);
    expect(s.apply(result({ result_id: "r-1", action_id: "a", status: "confirmed" }))).toBe(true);
    expect(s.apply(result({ result_id: "r-1", action_id: "a", status: "confirmed" }))).toBe(false);
    expect(s.duplicateDrops()).toBe(1);
    expect(s.get().lastResult).toMatchObject({ req_id: "r1" });
    // an old gateway sends no result_id: every result still applies
    expect(s.apply(result({ req_id: "r2" }))).toBe(true);
    expect(s.apply(result({ req_id: "r2" }))).toBe(true);
  });

  it("forgets a result_id after the 5-minute window and keeps at most 64 (R3)", () => {
    let t = 0;
    const s = createLenStore(() => t);
    s.apply(result({ result_id: "r-old" }));
    t = SEEN_RESULT_TTL_MS;
    expect(s.apply(result({ result_id: "r-old" }))).toBe(true);

    for (let i = 0; i < SEEN_RESULT_LIMIT + 2; i++) s.apply(result({ result_id: `r-${i}` }));
    const seen = s.resumeState().seen_results;
    expect(seen).toHaveLength(SEEN_RESULT_LIMIT);
    expect(seen[0]).toBe("r-2");
    expect(seen.at(-1)).toBe(`r-${SEEN_RESULT_LIMIT + 1}`);
  });

  it("resumeState carries the last status seq and the applied result ids (R3)", () => {
    const s = createLenStore(() => 0);
    s.apply(status({ seq: 42 }));
    s.apply(result({ result_id: "r-1" }));
    s.apply(result({ result_id: "r-2" }));
    expect(s.resumeState()).toEqual({ len_seq: 42, seen_results: ["r-1", "r-2"] });
  });

  it("reconciles pending with the first snapshot after reconnect (R4 / AC-ARCH-72)", () => {
    const t = 1000;
    const s = createLenStore(() => t);
    s.apply(pending(["a", 9000], ["b", 9000]));
    s.reconnected();
    expect(s.takeReconcile()).toBeNull();
    s.apply(pending(["b", 9000], ["c", 9000]));
    expect(s.get().pending.map((p) => p.action_id)).toEqual(["b", "c"]);
    expect(s.takeReconcile()).toEqual({ removed: 1, added: 1 });
    expect(s.takeReconcile()).toBeNull();
    // the next heartbeat is not a reconcile
    s.apply(pending(["b", 9000], ["c", 9000]));
    expect(s.takeReconcile()).toBeNull();
  });

  it("keeps a locally decided item across a snapshot until its result arrives (R4)", () => {
    let t = 1000;
    const s = createLenStore(() => t);
    s.apply(pending(["a", 9000]));
    s.decided("a");
    s.reconnected();
    s.apply(pending());
    // in flight: not gone, and not counted as removed in the reconcile
    expect(s.get().pending.map((p) => p.action_id)).toEqual(["a"]);
    expect(s.takeReconcile()).toEqual({ removed: 0, added: 0 });
    expect(s.apply(result({ result_id: "r-a", action_id: "a", status: "confirmed" }))).toBe(true);
    expect(s.get().pending).toEqual([]);

    // without a result it is dropped once the deadline passes
    s.apply(pending(["b", 5000]));
    s.decided("b");
    s.apply(pending(["b", 5000]));
    t = 6000;
    s.apply(pending());
    expect(s.get().pending).toEqual([]);
  });
});

describe("thought queue", () => {
  it("shows one thought; the next waits at least 1.2 s", () => {
    const q = createThoughtQueue();
    q.push(thought("a"), 0);
    expect(q.current(0)?.id).toBe("a"); // the view polls: a is shown from t = 0
    q.push(thought("b"), 100);
    expect(q.current(100)).toMatchObject({ id: "a", more: 1 });
    expect(q.current(MIN_SHOW_MS - 1)?.id).toBe("a");
    expect(q.current(MIN_SHOW_MS + 1)).toMatchObject({ id: "b", more: 0 });
  });

  it("five thoughts in 4 s: each is shown, none for less than 1.2 s (AC-4)", () => {
    const q = createThoughtQueue();
    for (let i = 0; i < 5; i++) q.push(thought(`t${i}`), i * 800);
    const seen: Array<[string, number]> = [];
    for (let now = 0; now <= 12_000; now += 100) {
      const v = q.current(now);
      if (v && seen.at(-1)?.[0] !== v.id) seen.push([v.id, now]);
    }
    expect(seen.map((s) => s[0])).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    for (let i = 1; i < seen.length; i++) {
      expect(
        (seen[i] as [string, number])[1] - (seen[i - 1] as [string, number])[1],
      ).toBeGreaterThanOrEqual(MIN_SHOW_MS);
    }
  });

  it("a long queue folds into «+N ещё» and keeps the newest", () => {
    const q = createThoughtQueue();
    q.push(thought("shown"), 0);
    q.current(0);
    for (let i = 0; i < MAX_QUEUE + 3; i++) q.push(thought(`w${i}`), 10 + i);
    const v = q.current(50);
    expect(v?.id).toBe("shown");
    expect(v?.more).toBe(MAX_QUEUE + 3);
    // The overflow at the 6th waiter folded w0..w4 and kept w5; w6 and w7 queued behind it.
    const next = q.current(MIN_SHOW_MS + 100);
    expect(next?.id).toBe(`w${MAX_QUEUE}`);
    expect(next?.more).toBe(2);
  });

  it("a thought fades after its life; the turn end clears the cloud within 1 s", () => {
    const q = createThoughtQueue();
    q.push(thought("a"), 0);
    expect(q.current(0)?.id).toBe("a");
    expect(q.current(LIFE_MS - 1)?.id).toBe("a");
    expect(q.current(LIFE_MS)).toBeNull();
    q.push(thought("b"), 20_000);
    expect(q.current(20_000)?.id).toBe("b");
    q.turnEnded(20_500);
    expect(q.current(20_500 + TURN_END_FADE_MS - 1)?.id).toBe("b");
    expect(q.current(20_500 + TURN_END_FADE_MS)).toBeNull();
  });

  it("queues are independent", () => {
    const a = createThoughtQueue();
    const b = createThoughtQueue();
    a.push(thought("x"), 0);
    expect(b.current(0)).toBeNull();
  });
});

describe("bubble text and timers", () => {
  it("line 1 from the catalog, line 2 ≤ 60 chars with the full text for the tooltip", () => {
    const long = `C:\\Users\\dan\\${"папка\\".repeat(20)}итог.xlsx`;
    const b = bubbleLines(status({ state: "reading", context: long }), 0);
    expect(b.line1).toBe("Читаю…");
    expect(b.line2 && [...b.line2].length).toBeLessThanOrEqual(60);
    expect(b.line2?.endsWith("итог.xlsx")).toBe(true);
    expect(b.title).toBe(long);
    expect(bubbleLines(status({ state: "idle" }), 0)).toMatchObject({
      line1: "Свободен",
      line2: null,
    });
    expect(bubbleLines(status({ state: "success" }), 0).line1).toBe("Готово ✓");
    expect(bubbleLines(status({ state: "stopped" }), 0).line1).toBe("СТОП: руки отключены");
    expect(bubbleLines(status({ state: "offline" }), 0).line1).toBe("Лен недоступен");
  });

  it("dots only for work states; tones follow the catalog", () => {
    expect(bubbleLines(status({ state: "thinking" }), 0).dots).toBe(true);
    expect(bubbleLines(status({ state: "waiting_confirmation" }), 0).dots).toBe(false);
    expect(tone("idle")).toBe("calm");
    expect(tone("running")).toBe("work");
    expect(tone("waiting_confirmation")).toBe("attention");
    expect(tone("error")).toBe("alarm");
    expect(tone("offline")).toBe("offline");
  });

  it("counter appears from the 5th second and resets with the state", () => {
    expect(counterSeconds(status({ state: "thinking", since: 1000 }), 5900)).toBeNull();
    expect(counterSeconds(status({ state: "thinking", since: 1000 }), 6000)).toBe(5);
    expect(counterSeconds(status({ state: "thinking", since: 1000 }), 21_500)).toBe(20);
    expect(counterSeconds(status({ state: "idle", since: 0 }), 90_000)).toBeNull();
    expect(counterSeconds(status({ state: "success", since: 0 }), 90_000)).toBeNull();
  });

  it("120 s without events shows «Ещё работаю…», the counter keeps going; 600 s is an error text", () => {
    const st = status({ state: "running", context: "открываю папку", since: 0, turn_active: true });
    expect(bubbleLines(st, STALLED_AFTER_MS - 1).line2).toBe("открываю папку");
    expect(bubbleLines(st, STALLED_AFTER_MS).line2).toBe("Ещё работаю…");
    expect(counterSeconds(st, STALLED_AFTER_MS + 10_000)).toBe(130);
    const err = status({ state: "error", context: "Нет событий 10 минут" });
    expect(bubbleLines(err, 0)).toMatchObject({
      line1: "Не получилось",
      line2: "Нет событий 10 минут",
    });
  });
});

describe("lenFrameFault", () => {
  it("accepts well-formed frames", () => {
    expect(lenFrameFault(status() as never)).toBeNull();
    expect(lenFrameFault(pending(["a", 1]) as never)).toBeNull();
    expect(lenFrameFault(thought("a") as never)).toBeNull();
    expect(lenFrameFault({ type: "len.result", req_id: "r", ok: false } as never)).toBeNull();
  });
  it.each([
    [{ type: "len.status", seq: "1" }, "seq"],
    [{ ...status(), state: 3 }, "state"],
    [{ ...status(), panic: "no" }, "panic"],
    [{ type: "len.pending", items: "x" }, "items"],
    [
      { type: "len.pending", items: [{ action_id: "", what: "w", expires_at: 1 }] },
      "items.action_id",
    ],
    [{ type: "len.pending", items: [{ action_id: "a", what: "w" }] }, "items.expires_at"],
    [{ type: "len.thought", id: "a", text: "", kind: "tool" }, "text"],
    [{ type: "len.thought", id: "a", text: "x", kind: "dream" }, "kind"],
    [{ type: "len.result", req_id: "r" }, "ok"],
  ])("rejects %j", (frame, field) => {
    expect(lenFrameFault(frame as never)).toBe(field);
  });
});
