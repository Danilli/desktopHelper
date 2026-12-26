/**
 * Len settings draft model (83 §2/§3, 82 §2): cards built from the shipped reactions.json, a
 * single editable draft over (phrases, mapping, avatar scale), validation, and the diff-only
 * serialization to user.json. Pure functions — the React view and the tests share them.
 */

import {
  dominantEmotion,
  dominantMotion,
  normalizePoseRate,
  normalizePoseRateValue,
  POSE_RATE_MAX,
  POSE_RATE_MIN,
  POSE_RATE_STEP,
  type PoseRate,
  replicaFromTexts,
  replicaTexts,
  type UserConfig,
  type UserRuleOverride,
} from "../../../../config/user-config";
import {
  defaultLlmTriggers,
  LLM_TRIGGER_KEYS,
  type LlmTriggerKey,
  type LlmTriggerSettings,
  normalizeLlmTriggers,
} from "../../../../config/validators/llm-triggers";
import {
  type PickEmotion,
  type PickMotion,
  type PickReplica,
  REACTION_EMOTION_IDS,
  type ReactionEffect,
  type ReactionRule,
  type ReactionsConfig,
  type ReactionWhen,
} from "../../../../config/validators/reactions/types";
import type { EmotionId } from "../../../../contract";

export const AVATAR_SCALE_MIN = 60;
export const AVATAR_SCALE_MAX = 120;
export const AVATAR_SCALE_STEP = 5;
const REPLICA_MAX_LEN = 80;
const REPLICA_MAX_COUNT = 10;

/** Russian title + explanation per trigger (82 §3.2), in `LLM_TRIGGER_KEYS` order. */
export const LLM_TRIGGER_ROW_TEXT: Readonly<Record<LlmTriggerKey, { title: string; sub: string }>> =
  {
    touch_tap_bored: { title: "Серия кликов", sub: "4 клика по аватару за 3 секунды." },
    touch_head_pat: {
      title: "Поглаживание по голове",
      sub: "Удержание от 0,3 с, не чаще раза в минуту.",
    },
    drag_held: { title: "Удержание на весу", sub: "Драг дольше 5 секунд." },
    window_sit: { title: "Посадка на окно", sub: "Когда её посадили на окно." },
    peek: { title: "Подглядывание из-за края", sub: "Когда выглядывает из-за края окна." },
    dropped: { title: "Падение", sub: "Уронили её или сорвалась сама." },
    idle_cue: { title: "Тихие паузы", sub: "5, 10 и 30 минут без активности." },
    schedule_cue: { title: "Приветствия по расписанию", sub: "09:00, 12:00, 18:00, 23:00." },
    first_activity: { title: "Первый вход за день", sub: "Первый вход за день." },
    focus_ended: { title: "Конец фокуса", sub: "Таймер фокуса завершился." },
    screen_app_switched: { title: "Смена приложения", sub: "После 10 минут в прежнем приложении." },
    screen_long_session: {
      title: "Долгая работа в приложении",
      sub: "Больше 45 минут в одном приложении.",
    },
    signals_batch: {
      title: "Сигналы и треды",
      sub: "Накопленные сигналы по таймеру и реакции в тредах.",
    },
    signals_urgent: { title: "Срочные сигналы", sub: "Сигналы, помеченные срочными." },
    addressed: { title: "Обращение другого персонажа", sub: "Другой персонаж обратился к Лен." },
    relation_shift: { title: "Смена отношения", sub: "Отношение изменилось сильнее порога." },
    ui_resisted: {
      title: "Отказ от действия из меню",
      sub: "Действие из меню, от которого она «отбилась»: отойти, выключиться, отдых, сброс чата.",
    },
    ui_quit_cancelled: {
      title: "Возврат кнопки Quit",
      sub: "Кнопка «Quit» вернулась из её удержания.",
    },
    ui_control_changed: {
      title: "Смена настроек и «Стоп речи»",
      sub: "Звук, темп, click-through, аватар, «Стоп речи».",
    },
  };

export interface LlmTriggerFamily {
  title: string;
  keys: readonly LlmTriggerKey[];
}

/** The 8 family headers in UI order (82 §2.1), each carrying its keys in row order. */
export const LLM_TRIGGER_FAMILIES: readonly LlmTriggerFamily[] = [
  { title: "Касания", keys: ["touch_tap_bored", "touch_head_pat"] },
  { title: "Перемещения", keys: ["drag_held", "window_sit", "peek"] },
  { title: "Падения", keys: ["dropped"] },
  {
    title: "Таймеры и расписание",
    keys: ["idle_cue", "schedule_cue", "first_activity", "focus_ended"],
  },
  { title: "Экран", keys: ["screen_app_switched", "screen_long_session"] },
  { title: "Сигналы", keys: ["signals_batch", "signals_urgent"] },
  { title: "Персонажи и отношения", keys: ["addressed", "relation_shift"] },
  { title: "Кнопки и настройки", keys: ["ui_resisted", "ui_quit_cancelled", "ui_control_changed"] },
];

/** The two pose-change speed sliders (83 D30 / AC-128): standing idle and sitting on the window. */
const POSE_RATE_AXES = ["idle", "sit"] as const;
export type PoseRateAxis = (typeof POSE_RATE_AXES)[number];

/** Russian labels of the 10 emotions in slider/select order (82 §2.2). */
export const EMOTION_OPTIONS: ReadonlyArray<{ id: EmotionId; label: string }> = [
  { id: "neutral", label: "Нейтральное" },
  { id: "happy", label: "Радость" },
  { id: "angry", label: "Злость" },
  { id: "sad", label: "Грусть" },
  { id: "relaxed", label: "Спокойствие" },
  { id: "surprised", label: "Удивление" },
  { id: "thinking", label: "Задумчивость" },
  { id: "curious", label: "Любопытство" },
  { id: "sleepy", label: "Сонливость" },
  { id: "embarrassed", label: "Смущение" },
];

export const EMOTION_LABEL: Record<string, string> = Object.fromEntries(
  EMOTION_OPTIONS.map((o) => [o.id, o.label]),
);

const EMOTION_IDS = new Set<string>(REACTION_EMOTION_IDS);

/** Human card titles / taps (82 §2.2). Unknown rule ids from a newer shipped config show as-is. */
const CARD_TEXT: Record<string, { title: string; sub: string }> = {
  "tap.head": { title: "Голова", sub: "ЛКМ по голове" },
  "tap.shoulders": { title: "Плечи", sub: "ЛКМ по плечам" },
  "tap.chest": { title: "Грудь", sub: "ЛКМ по груди" },
  "tap.hips": { title: "Бёдра", sub: "ЛКМ по бёдрам" },
  "tap.hands.shy": { title: "Руки", sub: "ЛКМ по рукам" },
  "tap.legs": { title: "Ноги", sub: "ЛКМ по ногам" },
  "tap.legs.ticklish": { title: "Ноги · повторный клик", sub: "ЛКМ по ногам ещё раз" },
  "tap.late": { title: "Ночью", sub: "ЛКМ после 23:00" },
  "action.encourage": { title: "Подбодрить", sub: "кнопка «Подбодрить»" },
  "pat.default": { title: "Погладить", sub: "кнопка «Погладить» или удержание головы" },
  "pat.dance": { title: "Погладить · 3-й раз", sub: "кнопка «Погладить» на заряде" },
  "action.praise": { title: "Похвалить", sub: "кнопка «Похвалить»" },
  "action.praise.shy": { title: "Похвалить · перебор", sub: "кнопка «Похвалить» слишком часто" },
  "action.rest": { title: "Отдохнуть", sub: "кнопка «Отдохнуть»" },
};

const CONDITION_TEXT: Record<string, string> = {
  "charge >= 3": "заряд ≥ 3",
  'recent("tap.legs", 4000) >= 1': "ещё 1 клик за 4 с",
  'status == "idle"': "когда Лен в покое",
  'hour >= 23 and status == "idle"': "после 23:00 · Лен в покое",
  'count("action.praise") >= 4 and recent("action.praise", 60000) >= 3':
    "≥ 4 всего и ≥ 3 за минуту",
};

function conditionChipText(condition: string | undefined): string | null {
  if (!condition) return null;
  return CONDITION_TEXT[condition] ?? condition;
}

function triggersOf(w: ReactionWhen): string[] {
  return Array.isArray(w.trigger) ? w.trigger : [w.trigger];
}

function singleAction(w: ReactionWhen): string | null {
  if (w.action === undefined) return null;
  return Array.isArray(w.action) ? (w.action.length === 1 ? w.action[0]! : null) : w.action;
}

export interface LenCardDef {
  /** Stable draft key. */
  key: string;
  /** Rule ids the card writes (both ids for a normalized pat / action.pat pair). */
  ruleIds: string[];
  section: "tap" | "action";
  title: string;
  sub: string;
  condition: string | null;
  base: {
    emotion: PickEmotion | undefined;
    motion: PickMotion | undefined;
    replica: PickReplica | undefined;
  };
  /** The shipped rule carries a replica field (shown as a group in «Фразы» even when silenced). */
  hasBaseReplica: boolean;
}

/**
 * Build the 13 logical cards from the shipped rules (83 §3.1/§3.2): tap rules → «КЛИК ПО ТЕЛУ»,
 * action rules → «ДЕЙСТВИЯ»; a `pat.*` rule and its `action.pat.*` twin with the same condition
 * and equivalent `do` collapse into one card that writes both ids.
 */
export function buildCards(base: ReactionsConfig, user?: UserConfig): LenCardDef[] {
  const rules = base.rules;
  const isPatTwin = (a: ReactionRule, b: ReactionRule): boolean => {
    const ta = triggersOf(a.when);
    const tb = triggersOf(b.when);
    const aPat = ta.includes("pat") && a.when.zone === undefined;
    const bAct =
      tb.includes("action") && singleAction(b.when) === "pat" && b.when.zone === undefined;
    if (!aPat || !bAct) return false;
    if ((a.when.condition ?? null) !== (b.when.condition ?? null)) return false;
    // Do equivalence ignores the fields the user may override (compare effective `do`).
    const doA = effectiveDo(a, user);
    const doB = effectiveDo(b, user);
    return JSON.stringify(doA) === JSON.stringify(doB);
  };
  const paired = new Map<string, string[]>(); // first rule id → [first, twin]
  const skip = new Set<string>();
  for (const r of rules) {
    if (skip.has(r.id)) continue;
    for (const other of rules) {
      if (other.id === r.id || skip.has(other.id)) continue;
      if (isPatTwin(r, other) || isPatTwin(other, r)) {
        const first = triggersOf(r.when).includes("pat") ? r : other;
        const second = first === r ? other : r;
        if (skip.has(first.id) || skip.has(second.id)) continue;
        paired.set(first.id, [first.id, second.id]);
        skip.add(second.id);
        break;
      }
    }
  }
  const cards: LenCardDef[] = [];
  for (const rule of rules) {
    if (skip.has(rule.id)) continue;
    const pair = paired.get(rule.id);
    const ruleIds = pair ?? [rule.id];
    const isTap = triggersOf(rule.when).includes("tap");
    const text = CARD_TEXT[rule.id] ?? {
      title: rule.id,
      sub: isTap ? "ЛКМ" : "действие",
    };
    const replicaFor = (): PickReplica | undefined => {
      for (const id of ruleIds) {
        const o = user?.reaction_rules[id];
        if (o && "replica" in o) return o.replica;
      }
      return rule.do.replica;
    };
    const emotionFor = (): PickEmotion | undefined => {
      for (const id of ruleIds) {
        const o = user?.reaction_rules[id];
        if (o?.emotion) return o.emotion;
      }
      return rule.do.emotion;
    };
    const motionFor = (): PickMotion | undefined => {
      for (const id of ruleIds) {
        const o = user?.reaction_rules[id];
        if (o?.motion) return o.motion;
      }
      return rule.do.motion;
    };
    cards.push({
      key: rule.id,
      ruleIds,
      section: isTap ? "tap" : "action",
      title: text.title,
      sub: text.sub,
      condition: conditionChipText(rule.when.condition),
      base: { emotion: emotionFor(), motion: motionFor(), replica: replicaFor() },
      hasBaseReplica: rule.do.replica !== undefined,
    });
  }
  return cards;
}

function effectiveDo(rule: ReactionRule, user?: UserConfig): ReactionEffect {
  const o = user?.reaction_rules[rule.id];
  if (!o) return rule.do;
  const next: ReactionEffect = { ...rule.do };
  if (o.emotion !== undefined) next.emotion = o.emotion;
  if (o.motion !== undefined) next.motion = o.motion;
  if (o.replica !== undefined) next.replica = o.replica;
  return next;
}

export interface CardDraft {
  /** Effective single emotion id (a random pool shows its dominant member). */
  emotion: string;
  motion: string;
  replica: string[];
  dirty: { emotion: boolean; motion: boolean; replica: boolean };
}

export interface LenDraft {
  avatarScalePct: number;
  /** user.json pose_rate: how often poses swap (0.5…2.0, default 1.0). */
  poseRate: PoseRate;
  cards: Record<string, CardDraft>;
  /** The 19 flat `llm_triggers` keys (all false = «только при общении»). */
  llmTriggers: LlmTriggerSettings;
}

/** Initial draft: saved user values over the shipped base (no field dirty). */
export function createDraft(cards: readonly LenCardDef[], user: UserConfig): LenDraft {
  const cardDrafts: Record<string, CardDraft> = {};
  for (const card of cards) {
    cardDrafts[card.key] = {
      emotion: dominantEmotion(card.base.emotion) ?? "neutral",
      motion: dominantMotion(card.base.motion) ?? "",
      replica: replicaTexts(card.base.replica),
      dirty: { emotion: false, motion: false, replica: false },
    };
  }
  return {
    avatarScalePct: user.avatar_scale_pct,
    poseRate: normalizePoseRate(user.pose_rate),
    cards: cardDrafts,
    llmTriggers: normalizeLlmTriggers(user.llm_triggers),
  };
}

export function craftDraft(buildCardsResult: readonly LenCardDef[], user: UserConfig): LenDraft {
  return createDraft(buildCardsResult, user);
}

/** Saved effective values per card (what the draft is compared against for the change counter). */
export function savedDraft(cards: readonly LenCardDef[], user: UserConfig): LenDraft {
  return createDraft(cards, user);
}

export function updateCard(
  draft: LenDraft,
  cards: readonly LenCardDef[],
  key: string,
  patch: Partial<{ emotion: string; motion: string; replica: string[] }>,
): LenDraft {
  const card = draft.cards[key];
  if (!card) return draft;
  void cards;
  const clean: CardDraft = {
    emotion: patch.emotion ?? card.emotion,
    motion: patch.motion ?? card.motion,
    replica: patch.replica ?? card.replica,
    dirty: { ...card.dirty },
  };
  if (patch.emotion !== undefined) clean.dirty.emotion = true;
  if (patch.motion !== undefined) clean.dirty.motion = true;
  if (patch.replica !== undefined) clean.dirty.replica = true;
  return { ...draft, cards: { ...draft.cards, [key]: clean } };
}

export function setAvatarScale(draft: LenDraft, pct: number): LenDraft {
  return { ...draft, avatarScalePct: pct };
}

/** Flip one of the 19 `llm_triggers` keys; an unchanged value leaves the draft alone. */
export function setLlmTrigger(draft: LenDraft, key: LlmTriggerKey, value: boolean): LenDraft {
  if (draft.llmTriggers[key] === value) return draft;
  return { ...draft, llmTriggers: { ...draft.llmTriggers, [key]: value } };
}

/** All 19 keys off («только при общении»). */
export function resetLlmTriggers(draft: LenDraft): LenDraft {
  return { ...draft, llmTriggers: defaultLlmTriggers() };
}

/** Clamp a pose speed to 0.5…2.0 on the 0.1 grid; a non-number leaves the draft alone. */
export function setPoseRate(draft: LenDraft, axis: PoseRateAxis, value: number): LenDraft {
  if (!Number.isFinite(value)) return draft;
  const next = normalizePoseRateValue(value);
  if (next === draft.poseRate[axis]) return draft;
  return { ...draft, poseRate: { ...draft.poseRate, [axis]: next } };
}

export interface LenIssue {
  cardKey?: string;
  field?: "emotion" | "motion" | "replica" | "scale" | "pose";
  index?: number;
  kind: "empty" | "long" | "motion" | "emotion" | "duplicate" | "count";
  message: string;
  blocking: boolean;
}

/** Validate the draft (83 §2.4/§3.4/§3.6): empty/long phrases and unknown motions block Save. */
export function validateDraft(
  cards: readonly LenCardDef[],
  draft: LenDraft,
  availableMotionIds: ReadonlySet<string>,
  user?: UserConfig,
): LenIssue[] {
  const issues: LenIssue[] = [];
  const scale = draft.avatarScalePct;
  if (
    !Number.isFinite(scale) ||
    scale < AVATAR_SCALE_MIN ||
    scale > AVATAR_SCALE_MAX ||
    scale % AVATAR_SCALE_STEP !== 0
  ) {
    issues.push({
      field: "scale",
      kind: "count",
      message: `Размер аватара: ${AVATAR_SCALE_MIN}–${AVATAR_SCALE_MAX} %, шаг ${AVATAR_SCALE_STEP} %`,
      blocking: true,
    });
  }
  for (const axis of POSE_RATE_AXES) {
    const v = draft.poseRate[axis];
    if (
      !Number.isFinite(v) ||
      v < POSE_RATE_MIN ||
      v > POSE_RATE_MAX ||
      Math.abs(v * 10 - Math.round(v * 10)) > 1e-6
    ) {
      issues.push({
        field: "pose",
        kind: "count",
        message: `Скорость смены поз: ${POSE_RATE_MIN}–${POSE_RATE_MAX}, шаг ${POSE_RATE_STEP}`,
        blocking: true,
      });
    }
  }
  for (const card of cards) {
    const c = draft.cards[card.key];
    if (!c) continue;
    if (!EMOTION_IDS.has(c.emotion)) {
      issues.push({
        cardKey: card.key,
        field: "emotion",
        kind: "emotion",
        message: `Эмоция «${c.emotion}» недоступна — выберите из списка`,
        blocking: true,
      });
    }
    if (!availableMotionIds.has(c.motion)) {
      const fromUser =
        c.dirty.motion || card.ruleIds.some((id) => user?.reaction_rules[id]?.motion !== undefined);
      issues.push({
        cardKey: card.key,
        field: "motion",
        kind: "motion",
        message: `Движения «${c.motion}» нет в списке доступных — выберите из списка (файл не найден / нет в motions.json)`,
        blocking: fromUser,
      });
    }
    if (c.replica.length > REPLICA_MAX_COUNT) {
      issues.push({
        cardKey: card.key,
        field: "replica",
        kind: "count",
        message: `Не больше ${REPLICA_MAX_COUNT} фраз на действие`,
        blocking: true,
      });
    }
    const seen = new Set<string>();
    c.replica.forEach((raw, index) => {
      const text = raw.trim();
      if (text.length === 0) {
        issues.push({
          cardKey: card.key,
          field: "replica",
          index,
          kind: "empty",
          message: "Пустая фраза — впишите текст или удалите строку",
          blocking: true,
        });
        return;
      }
      if (raw.length > REPLICA_MAX_LEN) {
        issues.push({
          cardKey: card.key,
          field: "replica",
          index,
          kind: "long",
          message: `Слишком длинная фраза: ${raw.length} из ${REPLICA_MAX_LEN} знаков`,
          blocking: true,
        });
      }
      if (seen.has(text)) {
        issues.push({
          cardKey: card.key,
          field: "replica",
          index,
          kind: "duplicate",
          message: "Такая фраза уже есть — сработает один раз",
          blocking: false,
        });
      }
      seen.add(text);
    });
  }
  return issues;
}

export const blockingIssues = (issues: readonly LenIssue[]): LenIssue[] =>
  issues.filter((i) => i.blocking);

/** Number of changed fields across the 13 cards, the avatar scale and both pose speeds ("N изменений"). */
export function countChanges(
  cards: readonly LenCardDef[],
  draft: LenDraft,
  saved: LenDraft,
): number {
  let n = draft.avatarScalePct !== saved.avatarScalePct ? 1 : 0;
  if (draft.poseRate.idle !== saved.poseRate.idle) n += 1;
  if (draft.poseRate.sit !== saved.poseRate.sit) n += 1;
  for (const key of LLM_TRIGGER_KEYS) {
    if (draft.llmTriggers[key] !== saved.llmTriggers[key]) n += 1;
  }
  for (const card of cards) {
    const a = draft.cards[card.key];
    const b = saved.cards[card.key];
    if (!a || !b) continue;
    if (a.emotion !== b.emotion) n += 1;
    if (a.motion !== b.motion) n += 1;
    if (JSON.stringify(a.replica) !== JSON.stringify(b.replica)) n += 1;
  }
  return n;
}

/**
 * Serialize the draft to a diff-only user.json (83 §3.7): untouched fields keep the saved
 * override (including a base `random` pool with weights); a touched field writes one value;
 * orphan rule ids already in the saved file are preserved; a paired card writes both ids.
 */
export function buildUserConfig(
  cards: readonly LenCardDef[],
  draft: LenDraft,
  savedUser: UserConfig,
): UserConfig {
  const rules: Record<string, UserRuleOverride> = {};
  // Start from the saved file verbatim so orphans and unknown future keys survive a save.
  for (const [id, override] of Object.entries(savedUser.reaction_rules)) {
    rules[id] = { ...override };
  }
  for (const card of cards) {
    const c = draft.cards[card.key];
    if (!c) continue;
    const existing: UserRuleOverride = {};
    for (const id of card.ruleIds) {
      const o = rules[id];
      if (!o) continue;
      if (existing.emotion === undefined && o.emotion !== undefined) existing.emotion = o.emotion;
      if (existing.motion === undefined && o.motion !== undefined) existing.motion = o.motion;
      if (existing.replica === undefined && o.replica !== undefined) existing.replica = o.replica;
    }
    const next: UserRuleOverride = { ...existing };
    if (c.dirty.emotion) next.emotion = { id: c.emotion as EmotionId };
    if (c.dirty.motion) next.motion = { id: c.motion };
    if (c.dirty.replica) next.replica = replicaFromTexts(c.replica);
    const hasKeys = Object.keys(next).length > 0;
    for (const id of card.ruleIds) {
      if (hasKeys) rules[id] = { ...next };
      else delete rules[id];
    }
  }
  return {
    version: 1,
    avatar_scale_pct: draft.avatarScalePct,
    pose_rate: normalizePoseRate(draft.poseRate),
    reaction_rules: rules,
    llm_triggers: normalizeLlmTriggers(draft.llmTriggers),
    neuro_motion: savedUser.neuro_motion,
    springbone: savedUser.springbone,
  };
}

/** Cards that appear in the «Фразы» segment: shipped replica groups plus any newly added one. */
export function phraseGroups(cards: readonly LenCardDef[], draft: LenDraft): LenCardDef[] {
  return cards.filter((card) => {
    if (card.hasBaseReplica) return true;
    const c = draft.cards[card.key];
    return !!c && (c.dirty.replica || c.replica.length > 0);
  });
}
