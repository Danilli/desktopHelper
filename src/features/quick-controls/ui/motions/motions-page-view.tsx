/**
 * The «Движения» tab view (82 §2): three segments over one draft — Фразы (local replica lines),
 * Реакции (13 action cards) and Аватар (60–120 % slider, pose-change speeds and a live preview
 * note). All state and validation live in motions-page.ts / motions-model.ts; this file only draws
 * them. Copy names the character from the persona card (`page.characterName()`).
 */
import { createElement, useSyncExternalStore } from "react";
import { POSE_RATE_MAX, POSE_RATE_MIN, POSE_RATE_STEP } from "../../../../config/user-config";
import { Segment } from "../../../../ui/controls/segment";
import { Select } from "../../../../ui/controls/select";
import { Slider } from "../../../../ui/controls/slider";
import type { PageView } from "../page-view";
import type { MotionsCardDef, MotionsIssue, PoseRateAxis } from "./motions-model";
import { EMOTION_LABEL, EMOTION_OPTIONS, phraseGroups } from "./motions-model";
import { createMotionsPageCore, type MotionsPage, type MotionsSegment } from "./motions-page";
import "./motions-page.css";

const SEGMENTS: ReadonlyArray<{ value: MotionsSegment; label: string }> = [
  { value: "phrases", label: "Фразы" },
  { value: "reactions", label: "Реакции" },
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

const hasDraftChanges = (
  card: MotionsCardDef,
  state: ReturnType<MotionsPage["getState"]>,
): boolean => {
  const a = state.draft.cards[card.key];
  const b = state.savedDraft.cards[card.key];
  if (!a || !b) return false;
  return (
    a.emotion !== b.emotion ||
    a.motion !== b.motion ||
    JSON.stringify(a.replica) !== JSON.stringify(b.replica)
  );
};

const cardIssues = (issues: MotionsIssue[], cardKey: string): MotionsIssue[] =>
  issues.filter((i) => i.cardKey === cardKey);

function IssueLine({ issue }: { issue: MotionsIssue }) {
  return (
    <span
      className={issue.blocking ? "motions-settings__err" : "motions-settings__warn"}
      role="alert"
    >
      {issue.message}
    </span>
  );
}

function PhrasesSegment({
  page,
  state,
  issues,
}: {
  page: MotionsPage;
  state: ReturnType<MotionsPage["getState"]>;
  issues: MotionsIssue[];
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
    <div className="motions-settings__pane">
      <p className="motions-settings__note">
        Приветствие — в карточке персоны. Здесь только короткие реплики, которые{" "}
        {page.characterName()} говорит в облачке.
      </p>
      <div className="motions-settings__search">
        <input
          className="motions-settings__input"
          type="search"
          placeholder="Поиск по фразам и действиям"
          aria-label="Поиск по фразам"
          value={state.search}
          onChange={(e) => page.setSearch(e.target.value)}
        />
        <span className="motions-settings__count">
          {q ? `${groups.length} из ${totalGroups}` : `${totalGroups} групп`}
        </span>
      </div>
      {groups.length === 0 ? (
        <div className="motions-settings__empty">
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
        const long = draft.replica.map((t) => t.length > 80);
        return (
          <div className="motions-settings__group" key={card.key} data-card={card.key}>
            <div className="motions-settings__group-head">
              <div className="motions-settings__group-title">
                <b>{card.title}</b>
                {card.condition ? (
                  <span className="motions-settings__chip">{card.condition}</span>
                ) : null}
              </div>
              <span className="motions-settings__muted">
                {plural(draft.replica.length, "фраза", "фразы", "фраз")}
              </span>
            </div>
            {draft.replica.length === 0 ? (
              <p className="motions-settings__muted">Без реплики. Правило просто молчит.</p>
            ) : null}
            {draft.replica.map((text, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: phrases may repeat and edit in place, so the row position is its identity.
              <div className="motions-settings__phrase" key={index}>
                <div className="motions-settings__phrase-row">
                  <input
                    className={`motions-settings__input${long[index] ? " is-invalid" : ""}`}
                    type="text"
                    value={text}
                    aria-label={`Фраза ${index + 1} — ${card.title}`}
                    onChange={(e) => page.editPhrase(card.key, index, e.target.value)}
                  />
                  <span className={`motions-settings__counter${long[index] ? " is-invalid" : ""}`}>
                    {text.length}/80
                  </span>
                  <button
                    type="button"
                    className="motions-settings__x"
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
              className="yui-link-btn motions-settings__add"
              disabled={draft.replica.length >= 10}
              title={draft.replica.length >= 10 ? "Не больше 10 фраз на действие" : undefined}
              onClick={() => page.addPhrase(card.key)}
            >
              + Добавить фразу
            </button>
          </div>
        );
      })}
      <p className="motions-settings__muted">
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
  page: MotionsPage;
  state: ReturnType<MotionsPage["getState"]>;
  issues: MotionsIssue[];
}) {
  const motionSet = new Set(state.motions);
  const renderCard = (card: MotionsCardDef) => {
    const draft = state.draft.cards[card.key];
    if (!draft) return null;
    const own = cardIssues(issues, card.key);
    const motionIssue = own.find((i) => i.field === "motion");
    const dirty = hasDraftChanges(card, state);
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
        className={`motions-settings__card${own.some((i) => i.blocking) ? " has-error" : ""}`}
        key={card.key}
        data-card={card.key}
      >
        <div className="motions-settings__card-head">
          <div>
            <b>{card.title}</b>
            <span className="motions-settings__muted"> · {card.sub}</span>
            {card.condition ? (
              <span className="motions-settings__chip">{card.condition}</span>
            ) : null}
          </div>
          <button
            type="button"
            className="motions-settings__x"
            disabled={!dirty}
            aria-label={`Вернуть карточку «${card.title}» как было`}
            title="Вернуть карточку как было (сохранённое)"
            onClick={() => page.revertCard(card.key)}
          >
            ↺
          </button>
        </div>
        <div className="motions-settings__grid2">
          <div className="motions-settings__field">
            <span>Эмоция</span>
            <Select
              value={draft.emotion}
              items={EMOTION_OPTIONS.map((o) => ({ value: o.id as string, label: o.label }))}
              aria-label={`Эмоция — ${card.title}`}
              valueLabel={(v) => EMOTION_LABEL[v] ?? v}
              onValueChange={(v) => page.setCardEmotion(card.key, v)}
            />
          </div>
          <div className="motions-settings__field">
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
        <label className="motions-settings__field">
          <span>{many ? `Реплика · ${draft.replica.length} фразы, случайно` : "Реплика"}</span>
          <div className="motions-settings__phrase-row">
            <input
              className={`motions-settings__input${own.some((i) => i.field === "replica" && i.blocking) ? " is-invalid" : ""}`}
              type="text"
              placeholder="Без реплики"
              value={firstText}
              aria-label={`Реплика — ${card.title}`}
              onChange={(e) => page.setCardReplica(card.key, e.target.value)}
            />
            {firstText.length > 0 ? (
              <button
                type="button"
                className="motions-settings__x"
                aria-label="Убрать реплику"
                onClick={() => page.clearCardReplica(card.key)}
              >
                ×
              </button>
            ) : null}
          </div>
        </label>
        {many ? (
          <p className="motions-settings__muted">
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
    <div className="motions-settings__pane">
      <h2 className="motions-settings__h2">КЛИК ПО ТЕЛУ</h2>
      {state.cards.filter((c) => c.section === "tap").map(renderCard)}
      <h2 className="motions-settings__h2">ДЕЙСТВИЯ</h2>
      {state.cards.filter((c) => c.section === "action").map(renderCard)}
    </div>
  );
}

function AvatarSegment({
  page,
  state,
}: {
  page: MotionsPage;
  state: ReturnType<MotionsPage["getState"]>;
}) {
  const pct = state.draft.avatarScalePct;
  const saved = state.savedDraft.avatarScalePct;
  const s = pct / 100;
  const height = Math.round(388 * s);
  const width = Math.round(182 * s);
  const headDrop = Math.round(388 * (1 - s));
  const chestDrop = Math.round(294 * (1 - s));
  const delta = Math.round((pct / saved - 1) * 100);
  return (
    <div className="motions-settings__pane">
      <div className="motions-settings__card">
        <div className="motions-settings__scale-head">
          <div>
            <div className="motions-settings__scale-value">{pct}%</div>
            <div className="motions-settings__muted">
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
          min={60}
          max={120}
          step={5}
          label="Размер аватара"
          valueText={`${pct}%`}
          onValueChange={(v) => page.setScale(v)}
        />
        <div className="motions-settings__marks" aria-hidden="true">
          {[60, 80, 100, 120].map((m) => (
            <span key={m} className={m === pct ? "is-current" : undefined}>
              {m}%
            </span>
          ))}
        </div>
        <p className="motions-settings__muted">
          Шаг 5% · 60–120% · по умолчанию 100%. Текст интерфейса не уменьшается.
        </p>
        {state.draft.avatarScalePct !== saved ? (
          <p className="motions-settings__muted">Предпросмотр · {pct}% (не сохранено)</p>
        ) : null}
      </div>
      <div className="motions-settings__card motions-settings__pose">
        <b>Смена поз</b>
        <p className="motions-settings__muted">
          Как часто {page.characterName()} меняет позу: меньше 1.0 — реже, больше 1.0 — чаще.
        </p>
        {POSE_RATE_ROWS.map(({ axis, label }) => {
          const value = state.draft.poseRate[axis];
          const savedValue = state.savedDraft.poseRate[axis];
          const shownValue = `×${value.toFixed(1)}`;
          return (
            <div className="motions-settings__pose-row" key={axis}>
              <div className="motions-settings__pose-head">
                <span className="motions-settings__pose-label">{label}</span>
                <span className="motions-settings__pose-value">{shownValue}</span>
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
              <span className="motions-settings__muted">
                {value === savedValue
                  ? `сейчас ×${savedValue.toFixed(1)}`
                  : `сейчас ×${savedValue.toFixed(1)} → ${shownValue} (не сохранено)`}
              </span>
            </div>
          );
        })}
        <p className="motions-settings__muted">
          Шаг 0.1 · 0.5–2.0 · по умолчанию 1.0. Клавиатура: ←/→ — на шаг, Home/End — края.
        </p>
      </div>
      <div className="motions-settings__card">
        <b>Что изменится</b>
        <ul className="motions-settings__what">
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

function MotionsPageView({ page }: { page: MotionsPage }) {
  const state = useSyncExternalStore(page.subscribe, page.getState);
  const issues = page.issues();
  const blocking = page.blocking();
  const changes = page.changes();
  const blocked = state.savedStatus === "unsupported_version";
  const phrasesChanged = state.cards.some((c) => {
    const a = state.draft.cards[c.key];
    const b = state.savedDraft.cards[c.key];
    return JSON.stringify(a?.replica ?? []) !== JSON.stringify(b?.replica ?? []);
  });
  const reactionsChanged = state.cards.some((c) => hasDraftChanges(c, state));
  const avatarChanged =
    state.draft.avatarScalePct !== state.savedDraft.avatarScalePct ||
    state.draft.poseRate.idle !== state.savedDraft.poseRate.idle ||
    state.draft.poseRate.sit !== state.savedDraft.poseRate.sit;

  if (state.fatal) {
    return (
      <div className="motions-settings">
        <p className="motions-settings__err" role="alert">
          {state.fatal}
        </p>
      </div>
    );
  }
  if (!state.loaded) {
    return <div className="motions-settings motions-settings__muted">Загрузка…</div>;
  }

  return (
    <div className="motions-settings">
      <p className="motions-settings__sub">
        Ответы на прикосновения и кнопки, базовые фразы и размер — для {page.characterName()}.
      </p>
      <Segment
        className="motions-settings__seg"
        label={`Разделы настроек: ${page.characterName()}`}
        options={SEGMENTS.map((s) => ({
          value: s.value,
          label: (
            <span className="motions-settings__seg-label">
              {s.label}
              {(s.value === "phrases" && phrasesChanged) ||
              (s.value === "reactions" && reactionsChanged) ||
              (s.value === "avatar" && avatarChanged) ? (
                <i className="motions-settings__dot" aria-hidden="true" />
              ) : null}
            </span>
          ),
        }))}
        value={state.segment}
        onValueChange={(seg) => page.selectSegment(seg)}
      />

      {state.savedStatus === "unsupported_version" ? (
        <p className="motions-settings__err" role="alert">
          Файл настроек создан более новой версией YUI. Сохранение и сброс заблокированы.
        </p>
      ) : null}
      {state.savedStatus === "invalid" ? (
        <p className="motions-settings__warn" role="status">
          Файл настроек повреждён — работает заводское поведение. При сохранении старая копия уйдёт
          в user.json.bak.
        </p>
      ) : null}

      {state.segment === "phrases" ? (
        <PhrasesSegment page={page} state={state} issues={issues} />
      ) : state.segment === "reactions" ? (
        <ReactionsSegment page={page} state={state} issues={issues} />
      ) : (
        <AvatarSegment page={page} state={state} />
      )}

      {state.toast ? (
        <div className="motions-settings__toast" role="status">
          ● Сохранено · применено
        </div>
      ) : null}

      {changes > 0 || state.error || state.cancelArmed ? (
        <div className="motions-settings__savebar">
          {state.cancelArmed ? (
            <>
              <span>
                Отменить {plural(changes, "изменение", "изменения", "изменений")} без сохранения?
              </span>
              <span className="motions-settings__confirm-actions">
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
                className={blocking.length ? "motions-settings__err" : "motions-settings__dirty"}
                role="status"
              >
                {blocking.length
                  ? `● Исправьте ${plural(blocking.length, "ошибку", "ошибки", "ошибок")} перед сохранением`
                  : `● Не сохранено: ${plural(changes, "изменение", "изменения", "изменений")}`}
              </span>
              <span className="motions-settings__confirm-actions">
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
                  className="motions-settings__primary"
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
        <p className="motions-settings__err" role="alert">
          Не удалось сохранить: {state.error}
        </p>
      ) : null}
    </div>
  );
}

/** The page as the settings panel mounts it: a PageView around the controller + the React view. */
export function createMotionsPage(port: Parameters<typeof createMotionsPageCore>[0]): MotionsPage {
  const core = createMotionsPageCore(port);
  const page: MotionsPage = {
    ...core,
    view: () => createElement(MotionsPageView, { page }),
  };
  return page;
}

export type { PageView };
