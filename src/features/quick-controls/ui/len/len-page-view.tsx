/**
 * The «Поведение» tab view (82 §2): four segments over one draft — Фразы (local replica lines),
 * Реакции (13 action cards), Размышления (the 19 llm_triggers switches) and Аватар (60–120 %
 * slider, pose-change speeds and a live preview note). All state and validation live in
 * len-page.ts / len-model.ts; this file only draws them.
 */
import { createElement, useMemo, useSyncExternalStore } from "react";
import {
  AVATAR_SCALE_MAX,
  AVATAR_SCALE_MIN,
  AVATAR_SCALE_STEP,
  POSE_RATE_MAX,
  POSE_RATE_MIN,
  POSE_RATE_STEP,
} from "../../../../config/user-config";
import { LLM_TRIGGER_KEYS } from "../../../../config/validators/llm-triggers";
import { REPLICA_MAX_COUNT, REPLICA_TEXT_MAX } from "../../../../config/validators/reactions/types";
import { Segment } from "../../../../ui/controls/segment";
import { Select } from "../../../../ui/controls/select";
import { Slider } from "../../../../ui/controls/slider";
import type { PageView } from "../page-view";
import { SwitchRow } from "../switches/switch-row";
import type { LenCardDef, LenDraft, LenIssue, PoseRateAxis } from "./len-model";
import {
  EMOTION_LABEL,
  EMOTION_OPTIONS,
  LLM_TRIGGER_FAMILIES,
  LLM_TRIGGER_ROW_TEXT,
  phraseGroups,
} from "./len-model";
import { createLenPageCore, type LenPage, type LenSegment } from "./len-page";
import "./len-page.css";

const SEGMENTS: ReadonlyArray<{ value: LenSegment; label: string }> = [
  { value: "phrases", label: "Фразы" },
  { value: "reactions", label: "Реакции" },
  { value: "thoughts", label: "Размышления" },
  { value: "avatar", label: "Аватар" },
];

const POSE_RATE_ROWS: ReadonlyArray<{ axis: PoseRateAxis; label: string }> = [
  { axis: "idle", label: "Стоя (idle)" },
  { axis: "sit", label: "Сидя (на окне)" },
];

const plural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return `${n} ${one}`;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
};

/** Value equality of two phrase lists — cheaper than JSON.stringify on every keystroke. */
const sameReplica = (
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((text, i) => text === b[i]);
};

const hasDraftChanges = (card: LenCardDef, draft: LenDraft, saved: LenDraft): boolean => {
  const a = draft.cards[card.key];
  const b = saved.cards[card.key];
  if (!a || !b) return false;
  return a.emotion !== b.emotion || a.motion !== b.motion || !sameReplica(a.replica, b.replica);
};

const cardIssues = (issues: LenIssue[], cardKey: string): LenIssue[] =>
  issues.filter((i) => i.cardKey === cardKey);

function IssueLine({ issue }: { issue: LenIssue }) {
  return (
    <span className={issue.blocking ? "len-settings__err" : "len-settings__warn"} role="alert">
      {issue.message}
    </span>
  );
}

function PhrasesSegment({
  page,
  state,
  issues,
}: {
  page: LenPage;
  state: ReturnType<LenPage["getState"]>;
  issues: LenIssue[];
}) {
  const q = state.search.trim().toLowerCase();
  const groups = phraseGroups(state.cards, state.draft).filter((card) => {
    if (!q) return true;
    const d = state.draft.cards[card.key];
    const own = d?.replica ?? [];
    return (
      card.title.toLowerCase().includes(q) ||
      card.sub.toLowerCase().includes(q) ||
      own.some((t) => t.toLowerCase().includes(q))
    );
  });
  const totalGroups = phraseGroups(state.cards, state.draft).length;
  return (
    <div className="len-settings__pane">
      <p className="len-settings__note">
        Приветствие — в карточке персоны. Здесь только короткие реплики в бабле рядом с Лен.
      </p>
      <div className="len-settings__search">
        <input
          className="len-settings__input"
          type="search"
          placeholder="Поиск по фразам и действиям"
          aria-label="Поиск по фразам"
          value={state.search}
          onChange={(e) => page.setSearch(e.target.value)}
        />
        <span className="len-settings__count">
          {q ? `${groups.length} из ${totalGroups}` : `${totalGroups} групп`}
        </span>
      </div>
      {groups.length === 0 ? (
        <div className="len-settings__empty">
          <span>Ничего не найдено по запросу «{state.search.trim()}»</span>
          <button type="button" className="yui-link-btn" onClick={() => page.setSearch("")}>
            Очистить поиск
          </button>
        </div>
      ) : null}
      {groups.map((card) => {
        const draft = state.draft.cards[card.key];
        if (!draft) return null;
        const own = cardIssues(issues, card.key).filter((i) => i.field === "replica");
        const long = draft.replica.map((t) => t.length > REPLICA_TEXT_MAX);
        return (
          <div className="len-settings__group" key={card.key} data-card={card.key}>
            <div className="len-settings__group-head">
              <div className="len-settings__group-title">
                <b>{card.title}</b>
                {card.condition ? (
                  <span className="len-settings__chip">{card.condition}</span>
                ) : null}
              </div>
              <span className="len-settings__muted">
                {plural(draft.replica.length, "фраза", "фразы", "фраз")}
              </span>
            </div>
            {draft.replica.length === 0 ? (
              <p className="len-settings__muted">Без реплики. Правило просто молчит.</p>
            ) : null}
            {draft.replica.map((text, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: phrases may repeat and edit in place, so the row position is its identity.
              <div className="len-settings__phrase" key={index}>
                <div className="len-settings__phrase-row">
                  <input
                    className={`len-settings__input${long[index] ? " is-invalid" : ""}`}
                    type="text"
                    value={text}
                    aria-label={`Фраза ${index + 1} — ${card.title}`}
                    onChange={(e) => page.editPhrase(card.key, index, e.target.value)}
                  />
                  <span className={`len-settings__counter${long[index] ? " is-invalid" : ""}`}>
                    {text.length}/{REPLICA_TEXT_MAX}
                  </span>
                  <button
                    type="button"
                    className="len-settings__x"
                    aria-label="Удалить фразу"
                    onClick={() => page.removePhrase(card.key, index)}
                  >
                    ×
                  </button>
                </div>
                {own
                  .filter((i) => i.index === index)
                  .map((i, k) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: issues have no stable id and are rebuilt on every draft change.
                    <IssueLine key={k} issue={i} />
                  ))}
              </div>
            ))}
            <button
              type="button"
              className="yui-link-btn len-settings__add"
              disabled={draft.replica.length >= REPLICA_MAX_COUNT}
              title={
                draft.replica.length >= REPLICA_MAX_COUNT
                  ? `Не больше ${REPLICA_MAX_COUNT} фраз на действие`
                  : undefined
              }
              onClick={() => page.addPhrase(card.key)}
            >
              + Добавить фразу
            </button>
          </div>
        );
      })}
      <p className="len-settings__muted">
        Правки применяются только после «Сохранить». Приветствие редактируется на вкладке Persona.
      </p>
    </div>
  );
}

function ReactionsSegment({
  page,
  state,
  issues,
}: {
  page: LenPage;
  state: ReturnType<LenPage["getState"]>;
  issues: LenIssue[];
}) {
  const motionSet = new Set(state.motions);
  const renderCard = (card: LenCardDef) => {
    const draft = state.draft.cards[card.key];
    if (!draft) return null;
    const own = cardIssues(issues, card.key);
    const motionIssue = own.find((i) => i.field === "motion");
    const dirty = hasDraftChanges(card, state.draft, state.savedDraft);
    const motionItems = [
      ...(motionSet.has(draft.motion)
        ? []
        : [{ value: draft.motion, label: `${draft.motion} · недоступно`, disabled: false }]),
      ...state.motions.map((id) => ({ value: id, label: id })),
    ];
    const many = draft.replica.length > 1;
    const firstText = draft.replica[0] ?? "";
    return (
      <div
        className={`len-settings__card${own.some((i) => i.blocking) ? " has-error" : ""}`}
        key={card.key}
        data-card={card.key}
      >
        <div className="len-settings__card-head">
          <div>
            <b>{card.title}</b>
            <span className="len-settings__muted"> · {card.sub}</span>
            {card.condition ? <span className="len-settings__chip">{card.condition}</span> : null}
          </div>
          <button
            type="button"
            className="len-settings__x"
            disabled={!dirty}
            aria-label={`Вернуть карточку «${card.title}» как было`}
            title="Вернуть карточку как было (сохранённое)"
            onClick={() => page.revertCard(card.key)}
          >
            ↺
          </button>
        </div>
        <div className="len-settings__grid2">
          <div className="len-settings__field">
            <span>Эмоция</span>
            <Select
              value={draft.emotion}
              items={EMOTION_OPTIONS.map((o) => ({ value: o.id as string, label: o.label }))}
              aria-label={`Эмоция — ${card.title}`}
              valueLabel={(v) => EMOTION_LABEL[v] ?? v}
              onValueChange={(v) => page.setCardEmotion(card.key, v)}
            />
          </div>
          <div className="len-settings__field">
            <span>Движение</span>
            <Select
              value={draft.motion}
              items={motionItems}
              aria-label={`Движение — ${card.title}`}
              onValueChange={(v) => page.setMotion(card.key, v)}
            />
          </div>
        </div>
        {motionIssue ? <IssueLine issue={motionIssue} /> : null}
        <label className="len-settings__field">
          <span>{many ? `Реплика · ${draft.replica.length} фразы, случайно` : "Реплика"}</span>
          <div className="len-settings__phrase-row">
            <input
              className={`len-settings__input${own.some((i) => i.field === "replica" && i.blocking) ? " is-invalid" : ""}`}
              type="text"
              placeholder="Без реплики"
              value={firstText}
              aria-label={`Реплика — ${card.title}`}
              onChange={(e) => page.setCardReplica(card.key, e.target.value)}
            />
            {firstText.length > 0 ? (
              <button
                type="button"
                className="len-settings__x"
                aria-label="Убрать реплику"
                onClick={() => page.clearCardReplica(card.key)}
              >
                ×
              </button>
            ) : null}
          </div>
        </label>
        {many ? (
          <p className="len-settings__muted">
            Набор: {draft.replica.map((t) => `«${t}»`).join(" · ")}.{" "}
            <button
              type="button"
              className="yui-link-btn"
              onClick={() => {
                page.setSearch(card.title);
                page.selectSegment("phrases");
              }}
            >
              все фразы →
            </button>
            <br />
            Правка текста заменит {Math.max(1, draft.replica.length)} фразы на одну (после
            сохранения).
          </p>
        ) : null}
        {own
          .filter((i) => i.field === "replica")
          .map((i, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: issues have no stable id and are rebuilt on every draft change.
            <IssueLine key={k} issue={i} />
          ))}
      </div>
    );
  };
  return (
    <div className="len-settings__pane">
      <h2 className="len-settings__h2">КЛИК ПО ТЕЛУ</h2>
      {state.cards.filter((c) => c.section === "tap").map(renderCard)}
      <h2 className="len-settings__h2">ДЕЙСТВИЯ</h2>
      {state.cards.filter((c) => c.section === "action").map(renderCard)}
    </div>
  );
}

function ThoughtsSegment({
  page,
  state,
}: {
  page: LenPage;
  state: ReturnType<LenPage["getState"]>;
}) {
  const triggers = state.draft.llmTriggers;
  const enabledCount = LLM_TRIGGER_KEYS.filter((k) => triggers[k]).length;
  const status =
    enabledCount === 0
      ? "Только при общении"
      : `При общении и ещё ${plural(enabledCount, "повод", "повода", "поводов")}`;
  return (
    <div className="len-settings__pane">
      <p className="len-settings__note">
        Запрос к модели уходит только по включённым поводам. Общение в чате и голосом работает
        всегда. Настройка не отключает локальные реакции: эмоцию, движение и реплику на клик.
      </p>
      <div className="len-settings__card">
        <div className="len-settings__thoughts-head">
          <div className="len-settings__thoughts-label">
            <b>Размышления (LLM)</b>
            <span className="len-settings__muted" aria-live="polite">
              Сейчас: {status}
            </span>
          </div>
          <span className="len-settings__count">{enabledCount} из 19 вкл</span>
        </div>
      </div>
      <div className="len-settings__card">
        <div className="len-settings__thoughts-head">
          <div className="len-settings__thoughts-label">
            <b>Общение в чате и голосом</b>
          </div>
          <span className="len-settings__muted">всегда включено</span>
        </div>
      </div>
      {LLM_TRIGGER_FAMILIES.map((family) => (
        <div className="len-settings__group" key={family.title} data-family={family.title}>
          <div className="len-settings__group-head">
            <div className="len-settings__group-title">
              <b>{family.title}</b>
            </div>
            <span className="len-settings__muted">
              {plural(family.keys.length, "повод", "повода", "поводов")}
            </span>
          </div>
          {family.keys.map((key) => {
            const row = LLM_TRIGGER_ROW_TEXT[key];
            return (
              <SwitchRow
                key={key}
                label={row.title}
                sub={row.sub}
                ariaLabel={row.title}
                checked={triggers[key]}
                onCheckedChange={(v) => page.setLlmTrigger(key, v)}
              />
            );
          })}
        </div>
      ))}
      <div className="len-settings__thoughts-actions">
        <button
          type="button"
          className="yui-link-btn"
          disabled={enabledCount === 0}
          onClick={() => page.resetLlmTriggers()}
        >
          Сбросить все поводы
        </button>
      </div>
      <p className="len-settings__muted">Изменения переключателей применяются после «Сохранить».</p>
    </div>
  );
}

function AvatarSegment({ page, state }: { page: LenPage; state: ReturnType<LenPage["getState"]> }) {
  const pct = state.draft.avatarScalePct;
  const saved = state.savedDraft.avatarScalePct;
  const s = pct / 100;
  const height = Math.round(388 * s);
  const width = Math.round(182 * s);
  const headDrop = Math.round(388 * (1 - s));
  const chestDrop = Math.round(294 * (1 - s));
  const delta = Math.round((pct / saved - 1) * 100);
  return (
    <div className="len-settings__pane">
      <div className="len-settings__card">
        <div className="len-settings__scale-head">
          <div>
            <div className="len-settings__scale-value">{pct}%</div>
            <div className="len-settings__muted">
              {pct === saved
                ? `сейчас ${saved}%`
                : `сейчас ${saved}% → станет ${pct}% (${delta > 0 ? "+" : ""}${delta}%)`}
            </div>
          </div>
          <button
            type="button"
            className="yui-link-btn"
            disabled={pct === 100}
            onClick={() => page.setScale(100)}
          >
            Сброс
          </button>
        </div>
        <Slider
          value={pct}
          min={AVATAR_SCALE_MIN}
          max={AVATAR_SCALE_MAX}
          step={AVATAR_SCALE_STEP}
          label="Размер аватара"
          valueText={`${pct}%`}
          onValueChange={(v) => page.setScale(v)}
        />
        <div className="len-settings__marks" aria-hidden="true">
          {[AVATAR_SCALE_MIN, 80, 100, AVATAR_SCALE_MAX].map((m) => (
            <span key={m} className={m === pct ? "is-current" : undefined}>
              {m}%
            </span>
          ))}
        </div>
        <p className="len-settings__muted">
          Шаг {AVATAR_SCALE_STEP}% · {AVATAR_SCALE_MIN}–{AVATAR_SCALE_MAX}% · по умолчанию 100%.
          Текст интерфейса не уменьшается.
        </p>
        {state.draft.avatarScalePct !== saved ? (
          <p className="len-settings__muted">Предпросмотр · {pct}% (не сохранено)</p>
        ) : null}
      </div>
      <div className="len-settings__card len-settings__pose">
        <b>Смена поз</b>
        <p className="len-settings__muted">
          Как часто Лен меняет позу: меньше 1.0 — реже, больше 1.0 — чаще.
        </p>
        {POSE_RATE_ROWS.map(({ axis, label }) => {
          const value = state.draft.poseRate[axis];
          const savedValue = state.savedDraft.poseRate[axis];
          const shownValue = `×${value.toFixed(1)}`;
          return (
            <div className="len-settings__pose-row" key={axis}>
              <div className="len-settings__pose-head">
                <span className="len-settings__pose-label">{label}</span>
                <span className="len-settings__pose-value">{shownValue}</span>
              </div>
              <Slider
                value={value}
                min={POSE_RATE_MIN}
                max={POSE_RATE_MAX}
                step={POSE_RATE_STEP}
                label={`Смена поз — ${label}`}
                valueText={shownValue}
                onValueChange={(next) => page.setPoseRate(axis, next)}
              />
              <span className="len-settings__muted">
                {value === savedValue
                  ? `сейчас ×${savedValue.toFixed(1)}`
                  : `сейчас ×${savedValue.toFixed(1)} → ${shownValue} (не сохранено)`}
              </span>
            </div>
          );
        })}
        <p className="len-settings__muted">
          Шаг 0.1 · 0.5–2.0 · по умолчанию 1.0. Клавиатура: ←/→ — на шаг, Home/End — края.
        </p>
      </div>
      <div className="len-settings__card">
        <b>Что изменится</b>
        <ul className="len-settings__what">
          <li>
            Аватар — рост 388 → {height} CSS px ({pct}%), та же линия пола.
          </li>
          <li>Зоны клика сжимаются с телом; ширина силуэта ≈ {width} px.</li>
          <li>
            Пузырь статуса и облачко — опустятся на {headDrop} px за головой; текст прежнего
            размера.
          </li>
          <li>
            Панель действий и рейка — грудь на {chestDrop} px ниже; панель 176×281 не
            масштабируется.
          </li>
          <li>Карточка L2, СТОП и окно 476×712 CSS не масштабируются.</li>
        </ul>
      </div>
    </div>
  );
}

function LenPageView({ page }: { page: LenPage }) {
  const state = useSyncExternalStore(page.subscribe, page.getState);
  // Cached in the controller by draft identity; calling them on render is cheap.
  const issues = page.issues();
  const blocking = page.blocking();
  const changes = page.changes();
  const blocked = state.savedStatus === "unsupported_version";
  // The segment dots depend only on the two drafts, so they are recomputed on a draft change,
  // not on every render (search typing or a segment switch renders without touching them).
  const flags = useMemo(() => {
    const phrases = state.cards.some(
      (c) =>
        !sameReplica(
          state.draft.cards[c.key]?.replica ?? [],
          state.savedDraft.cards[c.key]?.replica ?? [],
        ),
    );
    return {
      phrases,
      reactions: state.cards.some((c) => hasDraftChanges(c, state.draft, state.savedDraft)),
      avatar:
        state.draft.avatarScalePct !== state.savedDraft.avatarScalePct ||
        state.draft.poseRate.idle !== state.savedDraft.poseRate.idle ||
        state.draft.poseRate.sit !== state.savedDraft.poseRate.sit,
      thoughts: LLM_TRIGGER_KEYS.some(
        (k) => state.draft.llmTriggers[k] !== state.savedDraft.llmTriggers[k],
      ),
    };
  }, [state.cards, state.draft, state.savedDraft]);
  const {
    phrases: phrasesChanged,
    reactions: reactionsChanged,
    avatar: avatarChanged,
    thoughts: thoughtsChanged,
  } = flags;

  if (state.fatal) {
    return (
      <div className="len-settings">
        <p className="len-settings__err" role="alert">
          {state.fatal}
        </p>
      </div>
    );
  }
  if (!state.loaded) {
    return <div className="len-settings len-settings__muted">Загрузка…</div>;
  }

  return (
    <div className="len-settings">
      <p className="len-settings__sub">
        Ответы на прикосновения и кнопки, базовые фразы и размер Лена.
      </p>
      <Segment
        className="len-settings__seg"
        label="Разделы настроек Лена"
        options={SEGMENTS.map((s) => ({
          value: s.value,
          label: (
            <span className="len-settings__seg-label">
              {s.label}
              {(s.value === "phrases" && phrasesChanged) ||
              (s.value === "reactions" && reactionsChanged) ||
              (s.value === "thoughts" && thoughtsChanged) ||
              (s.value === "avatar" && avatarChanged) ? (
                <i className="len-settings__dot" aria-hidden="true" />
              ) : null}
            </span>
          ),
        }))}
        value={state.segment}
        onValueChange={(seg) => page.selectSegment(seg)}
      />

      {state.savedStatus === "unsupported_version" ? (
        <p className="len-settings__err" role="alert">
          Файл настроек создан более новой версией YUI. Сохранение и сброс заблокированы.
        </p>
      ) : null}
      {state.savedStatus === "invalid" ? (
        <p className="len-settings__warn" role="status">
          Файл настроек повреждён — работает заводское поведение. При сохранении старая копия уйдёт
          в user.json.bak.
        </p>
      ) : null}

      {state.segment === "phrases" ? (
        <PhrasesSegment page={page} state={state} issues={issues} />
      ) : state.segment === "reactions" ? (
        <ReactionsSegment page={page} state={state} issues={issues} />
      ) : state.segment === "thoughts" ? (
        <ThoughtsSegment page={page} state={state} />
      ) : (
        <AvatarSegment page={page} state={state} />
      )}

      {state.toast ? (
        <div className="len-settings__toast" role="status">
          ● Сохранено · применено
        </div>
      ) : null}

      {changes > 0 || state.error || state.cancelArmed ? (
        <div className="len-settings__savebar">
          {state.cancelArmed ? (
            <>
              <span>
                Отменить {plural(changes, "изменение", "изменения", "изменений")} без сохранения?
              </span>
              <span className="len-settings__confirm-actions">
                <button type="button" className="yui-link-btn" onClick={() => page.disarmCancel()}>
                  Оставить
                </button>
                <button
                  type="button"
                  className="yui-link-btn is-danger"
                  onClick={() => page.confirmCancel()}
                >
                  Отменить изменения
                </button>
              </span>
            </>
          ) : (
            <>
              <span
                className={blocking.length ? "len-settings__err" : "len-settings__dirty"}
                role="status"
              >
                {blocking.length
                  ? `● Исправьте ${plural(blocking.length, "ошибку", "ошибки", "ошибок")} перед сохранением`
                  : `● Не сохранено: ${plural(changes, "изменение", "изменения", "изменений")}`}
              </span>
              <span className="len-settings__confirm-actions">
                <button
                  type="button"
                  className="yui-link-btn"
                  disabled={state.saving}
                  onClick={() => page.armCancel()}
                >
                  Отмена
                </button>
                <button
                  type="button"
                  className="len-settings__primary"
                  disabled={blocking.length > 0 || state.saving || blocked}
                  onClick={() => void page.save()}
                >
                  {state.saving ? "Сохранение…" : "Сохранить"}
                </button>
              </span>
            </>
          )}
        </div>
      ) : null}
      {state.error ? (
        <p className="len-settings__err" role="alert">
          Не удалось сохранить: {state.error}
        </p>
      ) : null}
    </div>
  );
}

/** The page as the settings panel mounts it: a PageView around the controller + the React view. */
export function createLenPage(port: Parameters<typeof createLenPageCore>[0]): LenPage {
  const core = createLenPageCore(port);
  const page: LenPage = {
    ...core,
    view: () => createElement(LenPageView, { page }),
  };
  return page;
}

export type { PageView };
