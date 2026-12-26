/**
 * The «Поведение» settings page controller (83 §1–§5, 82 §2): loads the shipped reactions base and the
 * user's user.json, keeps one draft across the three segments (Фразы / Реакции / Аватар), and
 * saves the diff back to user.json only on «Сохранить». The React view is a thin renderer.
 */

import {
  DEFAULT_POSE_RATE,
  defaultUserConfig,
  type UserConfig,
} from "../../../../config/user-config";
import { defaultLlmTriggers, type LlmTriggerKey } from "../../../../config/validators/llm-triggers";
import type { ReactionsConfig } from "../../../../config/validators/reactions/types";
import type { PageView } from "../page-view";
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

  const availableMotions = (): ReadonlySet<string> => new Set(state.motions);
  const issues = (): LenIssue[] =>
    validateDraft(state.cards, state.draft, availableMotions(), state.savedUser);
  const blocking = (): LenIssue[] => blockingIssues(issues());
  const changes = (): number => countChanges(state.cards, state.draft, state.savedDraft);

  let reloadSeq = 0;
  async function reload(): Promise<void> {
    const seq = ++reloadSeq;
    const baseInfo = port.base();
    if (!baseInfo) {
      set({
        loaded: true,
        fatal: "Конфигурация ещё не загружена — откройте настройки чуть позже.",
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
      if (!card || card.replica.length >= 10) return;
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
      const next = Math.min(120, Math.max(60, Math.round(pct / 5) * 5));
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
        const config = buildUserConfig(state.cards, state.draft, state.savedUser);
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
