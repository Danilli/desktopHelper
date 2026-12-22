/** Main creates the one Character menu window lazily at the first menu open; a bound window creates none. */

import type { CharacterMenu, SettingsBridge } from "../../../io/bridge/settings-bridge";
import { createCharacterMenuWindow } from "../../../io/window/openers/character-menu-window";

export interface CharacterMenuWindowOpenerDeps {
  bound: boolean;
  bridge: Pick<SettingsBridge, "emitCharacterMenu">;
  /**
   * This window's own menu opens. The bridge drops a window's own emits (it never handles its own
   * messages twice), so the opener cannot hear itself on `bridge.onCharacterMenu`.
   */
  onOpen: (cb: (message: CharacterMenu) => void) => () => void;
  /** Calls back once the fresh menu window's listeners are in place. */
  onReady: (cb: () => void) => () => void;
  /** Injected in tests; defaults to the real hidden-window creation. */
  create?: () => Promise<void>;
  onError: (error: unknown) => void;
}

/**
 * The pet window's Character menu bridge: forwards every message to the cross-window bus, and
 * reports its own `open` requests to the lazy-window opener that cannot see them on the bus.
 */
export function createPetCharacterMenuRelay(
  bridge: Pick<SettingsBridge, "emitCharacterMenu" | "onCharacterMenu">,
): {
  bridge: Pick<SettingsBridge, "emitCharacterMenu" | "onCharacterMenu">;
  onOpen: (cb: (message: CharacterMenu) => void) => () => void;
} {
  const opens = new Set<(message: CharacterMenu) => void>();
  return {
    bridge: {
      onCharacterMenu: bridge.onCharacterMenu,
      emitCharacterMenu: (message) => {
        if (message.type === "open") for (const cb of opens) cb(message);
        return bridge.emitCharacterMenu(message);
      },
    },
    onOpen: (cb) => {
      opens.add(cb);
      return () => opens.delete(cb);
    },
  };
}

/**
 * Opens the Character menu window on the first menu open instead of keeping a hidden WebView2 at
 * boot. The open that created the window was emitted before its page listened, so it is replayed
 * once the window reports ready. Returns the teardown.
 */
export function openCharacterMenuWindow(deps: CharacterMenuWindowOpenerDeps): () => void {
  if (deps.bound) return () => {};
  const create = deps.create ?? createCharacterMenuWindow;
  let created: Promise<void> | null = null;
  let ready = false;
  let pending: CharacterMenu[] = [];
  const offMenu = deps.onOpen((message) => {
    if (message.type !== "open") return;
    if (ready) return; // the menu window's own listener takes it from here
    pending.push(message);
    if (created === null) {
      created = create().catch((error) => {
        created = null;
        pending = [];
        deps.onError(error);
      });
    }
  });
  const offReady = deps.onReady(() => {
    ready = true;
    for (const message of pending) deps.bridge.emitCharacterMenu(message);
    pending = [];
  });
  return () => {
    offMenu();
    offReady();
  };
}
