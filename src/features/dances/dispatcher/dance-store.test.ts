import { describe, expect, it } from "vitest";
import {
  activeOrderIds,
  createDanceStore,
  type DanceEntry,
  filteredEntries,
  nextEntry,
  prevEntry,
  randomEntry,
  shuffleApplies,
} from "./dance-store";

const e = (id: string): DanceEntry => ({
  id,
  name: id,
  vrmaPath: `/motions/${id}.vrma`,
  audioPath: null,
  durationS: null,
});

describe("createDanceStore", () => {
  it("initialises with defaults", () => {
    const store = createDanceStore();
    const s = store.get();
    expect(s.entries).toEqual([]);
    expect(s.selected).toBeNull();
    expect(s.playing).toBe(false);
    expect(s.volume).toBe(1);
    expect(s.speed).toBe(1);
    expect(s.playMode).toBe("once");
  });

  it("setEntries replaces entries and clears scan error", () => {
    const store = createDanceStore();
    store.setScanError("boom");
    store.setEntries([e("a"), e("b")], "/dances");
    const s = store.get();
    expect(s.entries).toHaveLength(2);
    expect(s.scanError).toBeNull();
    expect(s.folder).toBe("/dances");
  });

  it("select resets playback", () => {
    const store = createDanceStore();
    store.setEntries([e("a")], null);
    store.select("a");
    store.setPlaying(true);
    store.setCurrentTime(42);
    store.select("a"); // re-select resets
    expect(store.get().playing).toBe(false);
    expect(store.get().currentTime).toBe(0);
  });

  it("toggleFavorite adds and removes", () => {
    const store = createDanceStore();
    store.toggleFavorite("a");
    expect(store.get().favorites).toContain("a");
    store.toggleFavorite("a");
    expect(store.get().favorites).not.toContain("a");
  });

  it("setVolume clamps to [0,1]", () => {
    const store = createDanceStore();
    store.setVolume(2);
    expect(store.get().volume).toBe(1);
    store.setVolume(-1);
    expect(store.get().volume).toBe(0);
  });

  it("subscribe fires on change", () => {
    const store = createDanceStore();
    let calls = 0;
    const off = store.subscribe(() => calls++);
    store.setScanning(true);
    expect(calls).toBe(1);
    off();
    store.setScanning(false);
    expect(calls).toBe(1); // unsubscribed
  });
});

describe("filteredEntries", () => {
  const entries = [e("Backflip"), e("Wave Dance"), e("BreakDance")];

  it("returns all when no query", () => {
    const store = createDanceStore();
    store.setEntries(entries, null);
    expect(filteredEntries(store.get())).toHaveLength(3);
  });

  it("filters case-insensitively", () => {
    const store = createDanceStore();
    store.setEntries(entries, null);
    store.setSearch("dance");
    const result = filteredEntries(store.get());
    expect(result.map((e) => e.id)).toEqual(["Wave Dance", "BreakDance"]);
  });
});

describe("nextEntry / prevEntry", () => {
  const entries = [e("a"), e("b"), e("c")];

  it("next wraps around", () => {
    expect(nextEntry(entries, "c")?.id).toBe("a");
  });
  it("prev wraps around", () => {
    expect(prevEntry(entries, "a")?.id).toBe("c");
  });
  it("null currentId returns first/last", () => {
    expect(nextEntry(entries, null)?.id).toBe("a");
    expect(prevEntry(entries, null)?.id).toBe("c");
  });
});

describe("randomEntry", () => {
  it("returns a different entry when pool has alternatives", () => {
    const entries = [e("a"), e("b"), e("c")];
    // Run many times to confirm it never returns current
    for (let i = 0; i < 50; i++) {
      expect(randomEntry(entries, "a")?.id).not.toBe("a");
    }
  });
});

describe("activeOrderIds / shuffleApplies (AC-131, AC-133)", () => {
  it("uses the visible library when playSource=library and ignores the shuffle flag", () => {
    const store = createDanceStore();
    store.setEntries([e("a"), e("b"), e("c")], null);
    store.setShuffle(true);
    store.setSearch("b");
    expect(shuffleApplies(store.get())).toBe(false);
    expect(activeOrderIds(store.get())).toEqual(["b"]);
    store.setSearch("");
    store.setShuffle(false);
    expect(activeOrderIds(store.get())).toEqual(["a", "b", "c"]);
  });

  it("uses the queue order when playSource=queue and drops ids missing from the library", () => {
    const store = createDanceStore();
    store.setEntries([e("a"), e("b"), e("c")], null);
    store.setQueue([
      { id: "c", plays: 2 },
      { id: "gone", plays: 1 },
      { id: "a", plays: 1 },
    ]);
    store.setPlaySource("queue");
    expect(activeOrderIds(store.get())).toEqual(["c", "a"]);
    expect(shuffleApplies(store.get())).toBe(false);
    store.setShuffle(true);
    expect(shuffleApplies(store.get())).toBe(true);
  });

  it("emptying the queue while it is the source falls back to the library", () => {
    const store = createDanceStore();
    store.setPlaySource("queue");
    store.setQueue([{ id: "a", plays: 1 }]);
    expect(store.get().playSource).toBe("queue");
    store.setQueue([]);
    expect(store.get().playSource).toBe("library");
    expect(shuffleApplies(store.get())).toBe(false);
  });

  it("select resets the queue play index to 1", () => {
    const store = createDanceStore();
    store.setItemPlay(3);
    expect(store.get().itemPlay).toBe(3);
    store.select("a");
    expect(store.get().itemPlay).toBe(1);
  });
});
