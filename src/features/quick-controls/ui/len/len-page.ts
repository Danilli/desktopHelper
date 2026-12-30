/**
 * The «Поведение» settings page controller (83 §1–§5, 82 §2): loads the shipped reactions base and the
 * user's user.json, keeps one draft across the four segments (Фразы / Реакции / Размышления /
 * Аватар), and saves the diff back to user.json only on «Сохранить». The React view is a thin
 * renderer.
 */

import {
  DEFAULT_POSE_RATE,
  defaultUserConfig,
  normalizeAvatarScalePct,
  type UserConfig,
} from "../../../../config/user-config";
import { defaultLlmTriggers, type LlmTriggerKey } from "../../../../config/validators/llm-triggers";
import {
  REPLICA_MAX_COUNT,
  type ReactionsConfig,
} from "../../../../config/validators/reactions/types";
import type { PageView } from "../page-view";
import { getLocale, t } from "../../../../ui/i18n";
import {
  blockingIssues,
  buildCards,
  buildUserConfig,
  type CardDraft,
  countChanges,
  createDraft,
  type LenCardDef,
  type LenDraft,
  type LenIssue,
  resetLlmTriggers as resetDraftLlmTriggers,
  setAvatarScale,
  setLlmTrigger as setDraftLlmTrigger,
  setPoseRate as setDraftPoseRate,
  updateCard,
  validateDraft,
} from "./len-model";

export type LenSegment = "phrases" | "reactions" | "thoughts" | "avatar";
type LenUserStatus = "ok" | "missing" | "invalid" | "unsupported_version";

/**
 * Whether the Behavior tab is offered in the current locale. The tab is hidden for ja/ko (86 §B):
 * the page's localized strings exist in all four dictionaries, but the rail, deep-links and the
 * Proactive page's hint links must not reference a page that isn't there.
 */
export function isLenTabAvailable(): boolean {
  const locale = getLocale();
  return locale !== "ja" && locale !== "ko";
}

/** What the settings window gives the page (all I/O lives in the app layer). */
export interface LenSettingsPort {
  /** Shipped reactions base and the oneshot motion catalog; null until the config loaded. */
  base(): { reactions: ReactionsConfig; motions: readonly string[] } | null;
  /** Read + parse user.json fresh (missing / invalid / unsupported_version handled by the page). */
  loadUser(): Promise<{ status: LenUserStatus; config: UserConfig; reason?: string }>;
  /** Atomic write of user.json (native command; rejects with a message on failure). */
  saveUser(config: UserConfig): Promise<void>;
  /** Live preview of the avatar scale on the settings scene (pct, or null to clear). */
  previewScale(pct: number | null): void;
  log?(event: string, data?: unknown): void;
}

interface LenPageState {
  loaded: boolean;
  fatal: string | null;
  base: ReactionsConfig | null;
  cards: LenCardDef[];
  motions: string[];
  savedUser: UserConfig;
  savedStatus: LenUserStatus;
  savedReason?: string;
  savedDraft: LenDraft;
  draft: LenDraft;
  segment: LenSegment;
  search: string;
  saving: boolean;
  toast: boolean;
  error: string | null;
  cancelArmed: boolean;
}

export interface LenPage extends PageView {
  refresh(): void;
  getState(): LenPageState;
  subscribe(fn: () => void): () => void;
  issues(): LenIssue[];
  blocking(): LenIssue[];
  changes(): number;
  selectSegment(seg: LenSegment): void;
  setSearch(q: string): void;
  editPhrase(cardKey: string, index: number, text: string): void;
  addPhrase(cardKey: string): void;
  removePhrase(cardKey: string, index: number): void;
  setCardEmotion(cardKey: string, id: string): void;
  setMotion(cardKey: string, id: string): void;
  setCardReplica(cardKey: string, text: string): void;
  clearCardReplica(cardKey: string): void;
  setScale(pct: number): void;
  setPoseRate(axis: "idle" | "sit", value: number): void;
  setLlmTrigger(key: LlmTriggerKey, value: boolean): void;
  resetLlmTriggers(): void;
  revertCard(cardKey: string): void;
  armCancel(): void;
  disarmCancel(): void;
  confirmCancel(): void;
  save(): Promise<void>;
}

const EMPTY_DRAFT: LenDraft = {
  avatarScalePct: 100,
  poseRate: { idle: DEFAULT_POSE_RATE, sit: DEFAULT_POSE_RATE },
  cards: {},
  llmTriggers: defaultLlmTriggers(),
};
const EMPTY_USER: UserConfig = { ...defaultUserConfig() };

type LenPageCore = Omit<LenPage, "view">;

export function createLenPageCore(port: LenSettingsPort): LenPageCore {
  let state: LenPageState = {
    loaded: false,
    fatal: null,
    base: null,
    cards: [],
    motions: [],
    savedUser: EMPTY_USER,
    savedStatus: "missing",
    savedDraft: EMPTY_DRAFT,
    draft: EMPTY_DRAFT,
    segment: "phrases",
    search: "",
    saving: false,
    toast: false,
    error: null,
    cancelArmed: false,
  };
  const subs = new Set<() => void>();
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const emit = (): void => {
    for (const fn of subs) fn();
  };
  const set = (patch: Partial<LenPageState>): void => {
    state = { ...state, ...patch };
    emit();
  };

  const availableMotions = (motions: readonly string[]): ReadonlySet<string> => new Set(motions);
  // The view asks for these three on every render (each keystroke re-renders the tab), so each
  // result is cached by the identity of the state slices it reads: validation and the diff run
  // once per draft change, not once per render. `blocking` is derived from the cached issues.
  let issuesCache: {
    cards: readonly LenCardDef[];
    draft: LenDraft;
    motions: readonly string[];
    savedUser: UserConfig;
    issues: LenIssue[];
  } | null = null;
  const issues = (): LenIssue[] => {
    const c = issuesCache;
    if (
      c &&
      c.cards === state.cards &&
      c.draft === state.draft &&
      c.motions === state.motions &&
      c.savedUser === state.savedUser
    ) {
      return c.issues;
    }
    const next = validateDraft(
      state.cards,
      state.draft,
      availableMotions(state.motions),
      state.savedUser,
    );
    issuesCache = {
      cards: state.cards,
      draft: state.draft,
      motions: state.motions,
      savedUser: state.savedUser,
      issues: next,
    };
    return next;
  };
  let blockingCache: { issues: LenIssue[]; blocking: LenIssue[] } | null = null;
  const blocking = (): LenIssue[] => {
    const list = issues();
    if (blockingCache && blockingCache.issues === list) return blockingCache.blocking;
    const next = blockingIssues(list);
    blockingCache = { issues: list, blocking: next };
    return next;
  };
  let changesCache: {
    cards: readonly LenCardDef[];
    draft: LenDraft;
    savedDraft: LenDraft;
    changes: number;
  } | null = null;
  const changes = (): number => {
    const c = changesCache;
    if (
      c &&
      c.cards === state.cards &&
      c.draft === state.draft &&
      c.savedDraft === state.savedDraft
    ) {
      return c.changes;
    }
    const next = countChanges(state.cards, state.draft, state.savedDraft);
    changesCache = {
      cards: state.cards,
      draft: state.draft,
      savedDraft: state.savedDraft,
      changes: next,
    };
    return next;
  };

  let reloadSeq = 0;
  async function reload(): Promise<void> {
    const seq = ++reloadSeq;
    const baseInfo = port.base();
    if (!baseInfo) {
      set({
        loaded: true,
        fatal: t("len.fatal"),
      });
      return;
    }
    let user: { status: LenUserStatus; config: UserConfig; reason?: string };
    try {
      user = await port.loadUser();
    } catch (err) {
      user = { status: "invalid", config: EMPTY_USER, reason: String(err) };
    }
    if (seq !== reloadSeq) return;
    const cards = buildCards(baseInfo.reactions, user.config);
    const draft = createDraft(cards, user.config);
    if (!state.loaded) {
      set({
        loaded: true,
        fatal: null,
        base: baseInfo.reactions,
        cards,
        motions: [...baseInfo.motions],
        savedUser: user.config,
        savedStatus: user.status,
        ...(user.reason !== undefined ? { savedReason: user.reason } : {}),
        savedDraft: draft,
        draft,
      });
      return;
    }
    // Re-entering the tab: adopt the saved file unless the user has an unsaved draft.
    if (changes() === 0) {
      set({
        base: baseInfo.reactions,
        cards,
        motions: [...baseInfo.motions],
        savedUser: user.config,
        savedStatus: user.status,
        savedDraft: draft,
        draft,
      });
    } else {
      set({ motions: [...baseInfo.motions] });
    }
  }

  const withDraft = (draft: LenDraft): void => set({ draft, cancelArmed: false });

  return {
    getState: () => state,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    issues,
    blocking,
    changes,
    refresh() {
      void reload();
    },
    entered() {
      void reload();
    },
    close() {
      port.previewScale(null);
      if (toastTimer !== null) clearTimeout(toastTimer);
      toastTimer = null;
    },
    dispose() {
      port.previewScale(null);
      if (toastTimer !== null) clearTimeout(toastTimer);
      toastTimer = null;
      subs.clear();
    },
    selectSegment(segment) {
      set({ segment });
    },
    setSearch(search) {
      set({ search });
    },
    editPhrase(cardKey, index, text) {
      const card = state.draft.cards[cardKey];
      if (!card) return;
      const replica = card.replica.map((t, i) => (i === index ? text : t));
      withDraft(updateCard(state.draft, state.cards, cardKey, { replica }));
    },
    addPhrase(cardKey) {
      const card = state.draft.cards[cardKey];
      if (!card || card.replica.length >= REPLICA_MAX_COUNT) return;
      withDraft(updateCard(state.draft, state.cards, cardKey, { replica: [...card.replica, ""] }));
    },
    removePhrase(cardKey, index) {
      const card = state.draft.cards[cardKey];
      if (!card) return;
      withDraft(
        updateCard(state.draft, state.cards, cardKey, {
          replica: card.replica.filter((_, i) => i !== index),
        }),
      );
    },
    setCardEmotion(cardKey, id) {
      withDraft(updateCard(state.draft, state.cards, cardKey, { emotion: id }));
    },
    setMotion(cardKey, id) {
      withDraft(updateCard(state.draft, state.cards, cardKey, { motion: id }));
    },
    setCardReplica(cardKey, text) {
      withDraft(updateCard(state.draft, state.cards, cardKey, { replica: [text] }));
    },
    clearCardReplica(cardKey) {
      withDraft(updateCard(state.draft, state.cards, cardKey, { replica: [] }));
    },
    setScale(pct) {
      if (!Number.isFinite(pct)) return;
      const next = normalizeAvatarScalePct(pct);
      withDraft(setAvatarScale(state.draft, next));
      port.previewScale(next === state.savedDraft.avatarScalePct ? null : next);
    },
    setPoseRate(axis, value) {
      withDraft(setDraftPoseRate(state.draft, axis, value));
    },
    setLlmTrigger(key, value) {
      withDraft(setDraftLlmTrigger(state.draft, key, value));
    },
    resetLlmTriggers() {
      withDraft(resetDraftLlmTriggers(state.draft));
    },
    revertCard(cardKey) {
      const saved = state.savedDraft.cards[cardKey];
      const current = state.draft.cards[cardKey];
      if (!saved || !current) return;
      const card: CardDraft = {
        ...saved,
        dirty: { emotion: false, motion: false, replica: false },
      };
      withDraft({ ...state.draft, cards: { ...state.draft.cards, [cardKey]: card } });
    },
    armCancel() {
      set({ cancelArmed: true });
    },
    disarmCancel() {
      set({ cancelArmed: false });
    },
    confirmCancel() {
      port.previewScale(null);
      set({
        draft: state.savedDraft,
        cancelArmed: false,
        error: null,
      });
    },
    async save() {
      if (state.saving || state.savedStatus === "unsupported_version") return;
      if (blocking().length > 0) return;
      set({ saving: true, error: null });
      try {
        // Re-read user.json right before writing: the Motion panel switches write neuro_motion
        // and springbone straight into the file (no «Сохранить»), so the snapshot this tab took on
        // load can be stale. Only the «Поведение» fields come from the draft; every other section
        // (and any orphan rule override) comes from the fresh file.
        const fresh = await port.loadUser();
        if (fresh.status === "unsupported_version") {
          set({
            saving: false,
            error: t("len.save_unsupported"),
          });
          return;
        }
        const config = buildUserConfig(state.cards, state.draft, fresh.config);
        await port.saveUser(config);
        const cards = buildCards(state.base!, config);
        const savedDraft = createDraft(cards, config);
        // Keep the preview pinned at the saved scale until the window closes: the pet window's
        // user.json poll lands within ≤1.5 s, so clearing early would flash the old size.
        port.previewScale(config.avatar_scale_pct);
        if (toastTimer !== null) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
          toastTimer = null;
          if (state.toast) set({ toast: false });
        }, 2600);
        set({
          saving: false,
          toast: true,
          savedUser: config,
          savedStatus: "ok",
          cards,
          savedDraft,
          draft: savedDraft,
        });
        port.log?.("len_settings_saved", { rules: Object.keys(config.reaction_rules).length });
      } catch (err) {
        set({ saving: false, error: String(err instanceof Error ? err.message : err) });
      }
    },
  };
}
