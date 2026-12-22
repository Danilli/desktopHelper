import { describe, expect, it, vi } from "vitest";
import type { BridgeTransport } from "../../../io/bridge/core/bridge-core";
import { type CharacterMenu, createSettingsBridge } from "../../../io/bridge/settings-bridge";
import { createPetCharacterMenuRelay, openCharacterMenuWindow } from "./open-menu-window";

const STATE = {
  talk: false,
  rest: null,
  clickThrough: false,
  listen: false,
  unified: false,
  bodies: [{ id: "yui", label: "Yui" }],
  body: "yui",
  voices: [],
  voice: "",
  pace: "normal",
  waiting: 0,
  attitude: null,
  resistibleActions: [],
};

const KNOBS = {
  hysteresis_margin_px: 12,
  poll_interval_ms: 50,
  debounce_samples: 2,
  alpha_threshold: 0.1,
};

const openMessage = (id: string): CharacterMenu => ({
  type: "open",
  id,
  kind: "main",
  name: "Len",
  state: STATE as never,
  frame: { x: 0, y: 0, width: 476, height: 712 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  head: 200,
  nameTop: 100,
  chest: { x: 0, y: 0 },
  hitTest: KNOBS as never,
});

/** In-memory cross-window bus: every emit reaches every listener, including the sender's own. */
function loopbackTransport(): BridgeTransport {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  return {
    emit(name, payload) {
      for (const cb of [...(listeners.get(name) ?? [])]) cb(payload);
    },
    listen(name, cb) {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(cb);
      return () => set.delete(cb);
    },
  };
}

describe("open-menu-window — lazy Character menu window", () => {
  it("creates the window from the pet window's own open (the bridge drops its own emits)", () => {
    // Regression BUG-PA-01: the opener listened on the same bridge it emits through, whose
    // self-filter dropped the pet's `open`, so the menu window was never created.
    const transport = loopbackTransport();
    const pet = createSettingsBridge(transport, { windowKind: "pet" });
    const relay = createPetCharacterMenuRelay(pet);
    let readyCb: (() => void) | null = null;
    const create = vi.fn(async () => {});
    const dispose = openCharacterMenuWindow({
      bound: false,
      bridge: relay.bridge,
      onOpen: relay.onOpen,
      onReady: (cb) => {
        readyCb = cb;
        return () => {};
      },
      create,
      onError: vi.fn(),
    });

    relay.bridge.emitCharacterMenu(openMessage("main#1"));
    expect(create).toHaveBeenCalledTimes(1);
    // The window does not exist yet, so no listener is up: the open is held back.
    let menu: ReturnType<typeof createSettingsBridge> | null = null;
    const received: CharacterMenu[] = [];
    menu = createSettingsBridge(transport, { windowKind: "character-menu" });
    menu.onCharacterMenu((message) => received.push(message));
    expect(received).toEqual([]);

    readyCb!();
    expect(received).toEqual([openMessage("main#1")]);
    // Once ready, later opens reach the window's own listener directly.
    relay.bridge.emitCharacterMenu(openMessage("main#2"));
    expect(received).toHaveLength(2);
    expect(create).toHaveBeenCalledTimes(1);

    dispose();
    pet.dispose();
    menu.dispose();
  });

  it("creates nothing for a bound window", () => {
    const create = vi.fn(async () => {});
    const dispose = openCharacterMenuWindow({
      bound: true,
      bridge: { emitCharacterMenu: () => {} },
      onOpen: () => () => {},
      onReady: () => () => {},
      create,
      onError: vi.fn(),
    });
    expect(create).not.toHaveBeenCalled();
    dispose();
  });

  it("reports a create failure and retries on the next open", async () => {
    let fail = true;
    let openCb: ((m: CharacterMenu) => void) | null = null;
    const onError = vi.fn();
    const dispose = openCharacterMenuWindow({
      bound: false,
      bridge: { emitCharacterMenu: () => {} },
      onOpen: (cb) => {
        openCb = cb;
        return () => {};
      },
      onReady: () => () => {},
      create: async () => {
        if (fail) {
          fail = false;
          throw new Error("boom");
        }
      },
      onError,
    });
    openCb!(openMessage("main#1"));
    await Promise.resolve();
    await Promise.resolve();
    expect(onError).toHaveBeenCalledTimes(1);
    openCb!(openMessage("main#2"));
    expect(onError).toHaveBeenCalledTimes(1);
    dispose();
  });
});
