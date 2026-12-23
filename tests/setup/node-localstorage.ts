/**
 * node-localstorage — deterministic in-memory Web Storage for the unit tests.
 *
 * Node 26 has no usable global localStorage without --localstorage-file, and with that flag the
 * backing file is shared across test files/tests (state leaks). jsdom files in this project also
 * start without a usable localStorage. Give every non-DOM file (and any DOM file that has no
 * usable native Storage) a fresh in-memory Storage-like proxy, cleared before each test. A DOM
 * environment that already exposes a working native Storage keeps it untouched.
 *
 * The proxy mimics the Storage named-property behaviour: `Object.keys(localStorage)` lists the
 * stored keys (some suites assert on that), `localStorage.foo` reads/writes entries.
 */
import { beforeEach } from "vitest";

function createMemoryStorage(): Storage & { __reset(): void } {
  const data = new Map<string, string>();
  const base = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      const value = data.get(String(key));
      return value === undefined ? null : value;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(String(key));
    },
    setItem(key: string, value: string) {
      data.set(String(key), String(value));
    },
    __reset() {
      data.clear();
    },
  };
  return new Proxy(base, {
    get(target, prop) {
      if (typeof prop === "string" && !(prop in target)) return data.get(prop);
      return Reflect.get(target, prop, target);
    },
    set(target, prop, value) {
      if (typeof prop === "string" && !(prop in target)) {
        data.set(prop, String(value));
        return true;
      }
      return Reflect.set(target, prop, value, target);
    },
    has(target, prop) {
      return (typeof prop === "string" && data.has(prop)) || prop in target;
    },
    deleteProperty(_target, prop) {
      if (typeof prop === "string") data.delete(prop);
      return true;
    },
    ownKeys() {
      return [...data.keys()];
    },
    getOwnPropertyDescriptor(_target: unknown, prop: string | symbol) {
      if (typeof prop === "string" && data.has(prop)) {
        return { value: data.get(prop), enumerable: true, configurable: true, writable: true };
      }
      return undefined;
    },
  }) as Storage & { __reset(): void };
}

function domEnvironment(): boolean {
  if (typeof window !== "undefined" || typeof document !== "undefined") return true;
  return /jsdom/i.test(globalThis.navigator?.userAgent ?? "");
}

function hasNativeStorage(): boolean {
  try {
    const value = (globalThis as { localStorage?: Storage }).localStorage;
    return !!value && typeof value.getItem === "function" && typeof value.setItem === "function";
  } catch {
    return false;
  }
}

const storage = createMemoryStorage();

if (!domEnvironment() || !hasNativeStorage()) {
  // In node, replace Node's file-backed global too (when --localstorage-file is given): one
  // clean store per test file, never persisted across files.
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  // When a DOM file kept its native Storage this clears only the unused shim.
  storage.clear();
});
