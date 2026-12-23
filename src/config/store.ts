/**
 * Config store — layers a reactive snapshot + hot-reload on top of loadConfig, plus the helper user
 * layer (`configs/user.json`, 83 §1): the shipped configs stay read-only and the user's overrides
 * are merged over `reactions` before validation. A broken user file never breaks the layer — the
 * shipped config keeps working and the reason is reported.
 *
 * Responsibilities:
 *  - After the first load(), holds the validated AppConfig snapshot → get().
 *  - subscribe(fn): on config change, notifies (new config, set of changed sections). Hot-swap
 *    targets like VRM/motion/proactivity are handled by subscribers (e.g. main.ts re-calls renderer.loadVRM on avatar change).
 *  - Hot-reload: start(intervalMs) → periodically re-fetch/re-validate → detect per-section changes → notify.
 *    An invalid edit (ConfigError) **keeps the current config** and only notifies via onError → an editing mistake
 *    does not break the running app.
 *
 * Sensitive-value (API key) policy: SecretProvider is re-bound on reload, but runtime swap of an
 * already-created client is not forced — the new value takes effect **from the next call**.
 *
 * File-watching approach: zero-dependency **polling** (re-fetch + per-section serialized compare). Works on both
 * dev (vite static serving) and Tauri webview without extra plugins. Swappable for Tauri fs-watch —
 * leave the subscribe/snapshot contract as is and just change the trigger.
 */

import {
  type AppConfig,
  CONFIG_FILES,
  type ConfigReader,
  type ConfigSection,
  fetchReader,
  type LoadConfigOptions,
  loadConfig,
} from "./load";
import { plainSecretProvider, type SecretProvider } from "./secrets";
import {
  createUserConfigIo,
  defaultUserConfig,
  mergeReactions,
  type ParsedUserConfig,
  parseUserConfigText,
  type UserConfig,
  type UserConfigIo,
  userConfigError,
} from "./user-config";
import { validateReactions } from "./validators/reactions/reactions";
import { ConfigError } from "./validators/shared";

/** Default polling interval (ms). Too frequent wastes fetches, too slow delays edit propagation. */
const DEFAULT_POLL_MS = 1500;

type ConfigListener = (config: AppConfig, changed: ReadonlySet<ConfigSection>) => void;
type ConfigErrorListener = (err: unknown) => void;
type UserConfigListener = (config: UserConfig) => void;

interface UserConfigReadState {
  /** missing: no file yet (defaults); invalid: not parseable; unsupported_version: written by a newer YUI. */
  status: "missing" | "ok" | "invalid" | "unsupported_version";
  /** Defaults unless status is ok. */
  config: UserConfig;
  /** Raw file text when it could be read (the settings tab re-parses it). */
  raw: string | null;
  reason?: string;
}

export interface ConfigStore {
  /** Loads once. get() becomes valid afterward. Throws on failure (handled at bootstrap). */
  load(): Promise<AppConfig>;
  /** Current snapshot (shipped config with the user reactions merged in). Throws before load(). */
  get(): AppConfig;
  /** Shipped config without the user's reactions (the settings editor edits against this base). */
  getBase(): AppConfig;
  /** Effective user config (defaults while the file is missing or broken). */
  getUserConfig(): UserConfig;
  /** Raw state of user.json: missing / ok / invalid / unsupported_version. */
  getUserConfigState(): UserConfigReadState;
  /** Notifies when user.json's parsed config changes (a save or an external edit, within ≤ poll interval). */
  subscribeUser(fn: UserConfigListener): () => void;
  /** Notifies the diff after re-fetch/re-validate. Preserves the current snapshot and returns false even on failure. */
  reload(): Promise<boolean>;
  /** Subscribe to changes. Does not notify once immediately (use get() for the current value). Returns unsubscribe. */
  subscribe(fn: ConfigListener): () => void;
  /** Start hot-reload polling (ignores duplicate calls). */
  start(intervalMs?: number): void;
  /** Start hot-reload polling of reactions.json only — cheap enough to run in a built install (LUX-113). */
  startReactionsWatch(intervalMs?: number): void;
  /** Stop polling (both the full-config and the reactions watcher). */
  stop(): void;
  /** Receives ConfigError etc. raised during reload (polling never throws). */
  onError(fn: ConfigErrorListener): () => void;
  /** Secret lookup (api_key etc.). Provider injected at load time. */
  readonly secrets: SecretProvider;
}

interface ConfigStoreOptions extends LoadConfigOptions {
  /** Secret lookup for api keys etc. — resolves nothing when unspecified. */
  secrets?: SecretProvider;
  /** user.json reader/writer (defaults to the Tauri commands, or localStorage in a dev browser). */
  user?: UserConfigIo;
  /** Motion ids of user clips (added to the built-in ones when validating merged reactions). */
  getUserMotionIds?: () => readonly string[];
}

/** Set of sections that changed between two AppConfigs. section = AppConfig's keys, so iterate keys instead of a hardcoded list (avoids drift). */
function diffSections(a: AppConfig, b: AppConfig): Set<ConfigSection> {
  const changed = new Set<ConfigSection>();
  for (const s of Object.keys(b) as ConfigSection[]) {
    if (JSON.stringify(a[s]) !== JSON.stringify(b[s])) changed.add(s);
  }
  return changed;
}

export function createConfigStore(opts: ConfigStoreOptions = {}): ConfigStore {
  const { secrets: secretsOpt, user: userOpt, getUserMotionIds, ...loadOpts } = opts;
  const secrets: SecretProvider = secretsOpt ?? plainSecretProvider();
  const userIo: UserConfigIo = userOpt ?? createUserConfigIo();

  let base: AppConfig | null = null;
  let current: AppConfig | null = null;
  const listeners = new Set<ConfigListener>();
  const errorListeners = new Set<ConfigErrorListener>();
  const userListeners = new Set<UserConfigListener>();
  let userState: UserConfigReadState = {
    status: "missing",
    config: defaultUserConfig(),
    raw: null,
  };
  let lastUserErrorKey = "";
  let lastSkipKey = "";
  let timer: ReturnType<typeof setInterval> | null = null;
  let polling = false; // guard against re-entry (previous reload not yet done)
  let reactionsTimer: ReturnType<typeof setInterval> | null = null;
  let reactionsPolling = false;
  // Last reactions.json text that passed validation. The 1.5 s watcher re-reads the file every
  // tick (that is how in-place edits are noticed); parsing + validating the same bytes again is
  // pure idle CPU. null forces a fresh validate on the first tick after load().
  let lastReactionsRaw: string | null = null;

  // Hot-reload re-fetch must bypass the cache every time (browser/webview HTTP cache).
  function bustOpts(): LoadConfigOptions {
    // Date.now() is allowed in the app runtime. With an injected reader (tests), cacheBust is ignored.
    return { ...loadOpts, cacheBust: String(Date.now()) };
  }

  // One-file reader for the reactions watcher: an injected reader (tests) wins over fetchReader,
  // the same precedence loadConfig applies.
  function liveReader(): ConfigReader {
    if (loadOpts.read) return loadOpts.read;
    return fetchReader({
      baseUrl: loadOpts.baseUrl ?? "/configs",
      cacheBust: String(Date.now()),
      resolveUrl: loadOpts.resolveUrl,
      fetch: loadOpts.fetch,
    });
  }

  /** Ids of motions a merged reactions config may reference: built-in keys + user clips. */
  function knownMotionIds(conf: AppConfig): Set<string> {
    const ids = new Set(Object.keys(conf.motions));
    for (const id of getUserMotionIds?.() ?? []) ids.add(id);
    return ids;
  }

  /**
   * Read user.json fail-soft. A broken file or an unsupported version is reported to onError once
   * per change (not on every poll tick) and leaves the shipped behavior in force.
   */
  async function readUserState(): Promise<UserConfigReadState> {
    let raw: string | null = null;
    let parsed: ParsedUserConfig;
    try {
      raw = await userIo.read();
      // Same bytes as last time → same parse result and same error state: skip parse/merge work.
      if (raw === userState.raw) return userState;
      parsed = parseUserConfigText(raw);
    } catch (err) {
      raw = raw ?? "";
      parsed = { kind: "invalid", reason: String(err) };
    }
    let next: UserConfigReadState;
    if (raw === null) {
      next = { status: "missing", config: defaultUserConfig(), raw: null };
    } else if (parsed.kind === "ok") {
      next = { status: "ok", config: parsed.config, raw };
    } else if (parsed.kind === "unsupported_version") {
      next = {
        status: "unsupported_version",
        config: defaultUserConfig(),
        raw,
        reason: `version ${parsed.version}`,
      };
    } else {
      next = { status: "invalid", config: defaultUserConfig(), raw, reason: parsed.reason };
    }
    const errKey =
      next.status === "ok" || next.status === "missing"
        ? ""
        : `${next.status}:${next.reason ?? ""}`;
    if (errKey && errKey !== lastUserErrorKey) {
      for (const fn of errorListeners) fn(userConfigError(next.reason ?? next.status));
    }
    lastUserErrorKey = errKey;
    userState = next;
    return next;
  }

  /** Merge the user's reactions over the shipped ones; an invalid merge keeps the shipped rules. */
  function withUser(conf: AppConfig, user: UserConfig): AppConfig["reactions"] {
    const known = knownMotionIds(conf);
    const merged = mergeReactions(conf.reactions, user, {
      knownMotionIds: known,
      onSkipped: (s) => {
        if (s.reason === "orphan_rule") return; // expected after a shipped-rule rename; ignored quietly
        const key = `${s.rule_id}:${s.reason}`;
        if (key === lastSkipKey) return;
        lastSkipKey = key;
        for (const fn of errorListeners) {
          fn(userConfigError(`override_skipped ${s.rule_id} ${s.reason}`));
        }
      },
    });
    try {
      return validateReactions(CONFIG_FILES.reactions, merged.config, { motionIds: known });
    } catch (err) {
      // The shipped config is validated on its own, so this can only come from an override that
      // slipped past the shape check; keep the shipped rules (fail-soft, 83 §1.4).
      for (const fn of errorListeners) fn(err);
      return conf.reactions;
    }
  }

  function notifyUser(prev: UserConfig, next: UserConfig): void {
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    for (const fn of userListeners) fn(next);
  }

  // Re-read reactions.json + user.json. The whole snapshot is validated before it replaces the
  // previous one; a broken/partial file is rejected and the previous snapshot stays in force (LUX-114).
  async function reloadReactions(): Promise<boolean> {
    const prevBase = base;
    const prevCurrent = current;
    if (prevBase === null || prevCurrent === null) return false;
    let nextBaseReactions: AppConfig["reactions"];
    const prevUserState = userState;
    let rawSame = false;
    try {
      const raw = await liveReader()(CONFIG_FILES.reactions);
      const rawText = typeof raw === "string" ? raw : null;
      rawSame = rawText !== null && rawText === lastReactionsRaw;
      if (rawSame) {
        nextBaseReactions = prevBase.reactions;
      } else {
        nextBaseReactions = validateReactions(CONFIG_FILES.reactions, raw, {
          motionIds: new Set(Object.keys(prevBase.motions)),
        });
        lastReactionsRaw = rawText;
      }
    } catch (err) {
      // Transport failures still name the file so loggers report them as reactions_config_invalid.
      const reported =
        err instanceof ConfigError ? err : new ConfigError(CONFIG_FILES.reactions, [String(err)]);
      for (const fn of errorListeners) fn(reported);
      return false;
    }
    const prevUser = prevUserState.config;
    const user = await readUserState();
    // Neither file changed since the last validated snapshot: nothing to merge or notify.
    if (rawSame && user === prevUserState) return false;
    const nextBase = { ...prevBase, reactions: nextBaseReactions };
    base = nextBase;
    const latest = current;
    if (latest === null) return false;
    const merged = withUser(nextBase, user.config);
    notifyUser(prevUser, user.config);
    if (JSON.stringify(latest.reactions) === JSON.stringify(merged)) return false;
    current = { ...latest, reactions: merged };
    for (const fn of listeners) fn(current, new Set<ConfigSection>(["reactions"]));
    return true;
  }

  // ⚠ Never rejects (errors flow to onError and false is returned). start()'s polling re-entry
  //   guard (polling flag + .finally) depends on this invariant.
  async function reload(): Promise<boolean> {
    let nextBase: AppConfig;
    try {
      nextBase = await loadConfig(current ? bustOpts() : loadOpts);
    } catch (err) {
      for (const fn of errorListeners) fn(err);
      return false;
    }
    const prevCurrent = current;
    if (prevCurrent === null) {
      current = nextBase;
      base = nextBase;
      return true;
    }
    const prevUser = userState.config;
    const user = await readUserState();
    base = nextBase;
    const next: AppConfig = { ...nextBase, reactions: withUser(nextBase, user.config) };
    notifyUser(prevUser, user.config);
    const changed = diffSections(prevCurrent, next);
    if (changed.size === 0) return false;
    current = next;
    for (const fn of listeners) fn(next, changed);
    return true;
  }

  return {
    async load() {
      const loaded = await loadConfig(loadOpts);
      base = loaded;
      const user = await readUserState();
      const reactions = withUser(loaded, user.config);
      current = { ...loaded, reactions };
      return current;
    },
    get() {
      if (current === null) {
        throw new Error("[config] store.get() before load() — await load() first");
      }
      return current;
    },
    getBase() {
      if (base === null) {
        throw new Error("[config] store.getBase() before load() — await load() first");
      }
      return base;
    },
    getUserConfig: () => userState.config,
    getUserConfigState: () => userState,
    subscribeUser(fn) {
      userListeners.add(fn);
      return () => userListeners.delete(fn);
    },
    reload,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onError(fn) {
      errorListeners.add(fn);
      return () => errorListeners.delete(fn);
    },
    start(intervalMs = DEFAULT_POLL_MS) {
      if (timer !== null) return;
      timer = setInterval(() => {
        if (polling) return;
        polling = true;
        void reload().finally(() => {
          polling = false;
        });
      }, intervalMs);
    },
    startReactionsWatch(intervalMs = DEFAULT_POLL_MS) {
      if (reactionsTimer !== null) return;
      reactionsTimer = setInterval(() => {
        if (reactionsPolling) return;
        reactionsPolling = true;
        void reloadReactions().finally(() => {
          reactionsPolling = false;
        });
      }, intervalMs);
    },
    stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (reactionsTimer !== null) {
        clearInterval(reactionsTimer);
        reactionsTimer = null;
      }
    },
    secrets,
  };
}
