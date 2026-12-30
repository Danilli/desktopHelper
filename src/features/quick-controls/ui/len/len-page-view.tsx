/**
 * The «Поведение» tab view (82 §2): four segments over one draft — Фразы (local replica lines),
 * Реакции (13 action cards), Размышления (the 19 llm_triggers switches) and Аватар (60–120 %
 * slider, pose-change speeds and a live preview note). All state and validation live in
 * len-page.ts / len-model.ts; this file only draws them, and every visible string comes from t().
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
import { t } from "../../../../ui/i18n";
import { Segment } from "../../../../ui/controls/segment";
import { Select } from "../../../../ui/controls/select";
import { Slider } from "../../../../ui/controls/slider";
import type { PageView } from "../page-view";
import { SwitchRow } from "../switches/switch-row";
import type { LenCardDef, LenDraft, LenIssue, PoseRateAxis } from "./len-model";
import {
  emotionLabel,
  emotionOptions,
  llmTriggerFamilies,
  llmTriggerRowText,
  phraseGroups,
} from "./len-model";
import { createLenPageCore, type LenPage, type LenSegment } from "./len-page";
import "./len-page.css";

const SEGMENTS: ReadonlyArray<{ value: LenSegment; labelKey: string }> = [
  { value: "phrases", labelKey: "len.seg.phrases" },
  { value: "reactions", labelKey: "len.seg.reactions" },
  { value: "thoughts", labelKey: "len.seg.thoughts" },
  { value: "avatar", labelKey: "len.seg.avatar" },
];

const POSE_RATE_ROWS: ReadonlyArray<{ axis: PoseRateAxis; labelKey: string }> = [
  { axis: "idle", labelKey: "len.pose.idle" },
  { axis: "sit", labelKey: "len.pose.sit" },
];

const plural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return `${n} ${one}`;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
};

/** `plural` over the localized one/few/many forms stored under `key`_1/_2/_3. */
const pluralOf = (n: number, key: string): string =>
  plural(n, t(`${key}_1`), t(`${key}_2`), t(`${key}_3`));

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
      own.some((line) => line.toLowerCase().includes(q))
    );
  });
  const totalGroups = phraseGroups(state.cards, state.draft).length;
  return (
    <div className="len-settings__pane">
      <p className="len-settings__note">{t("len.phrases.note")}</p>
      <div className="len-settings__search">
        <input
          className="len-settings__input"
          type="search"
          placeholder={t("len.phrases.search_placeholder")}
          aria-label={t("len.phrases.search_aria")}
          value={state.search}
          onChange={(e) => page.setSearch(e.target.value)}
        />
        <span className="len-settings__count">
          {q
            ? t("len.phrases.count_of", { shown: groups.length, total: totalGroups })
            : t("len.phrases.count_groups", { total: totalGroups })}
        </span>
      </div>
      {groups.length === 0 ? (
        <div className="len-settings__empty">
          <span>{t("len.phrases.empty", { query: state.search.trim() })}</span>
          <button type="button" className="yui-link-btn" onClick={() => page.setSearch("")}>
            {t("len.phrases.clear_search")}
          </button>
        </div>
      ) : null}
      {groups.map((card) => {
        const draft = state.draft.cards[card.key];
        if (!draft) return null;
        const own = cardIssues(issues, card.key).filter((i) => i.field === "replica");
        const long = draft.replica.map((text) => text.length > REPLICA_TEXT_MAX);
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
                {pluralOf(draft.replica.length, "len.plural.phrase")}
              </span>
            </div>
            {draft.replica.length === 0 ? (
              <p className="len-settings__muted">{t("len.phrases.no_replica")}</p>
            ) : null}
            {draft.replica.map((text, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: phrases may repeat and edit in place, so the row position is its identity.
              <div className="len-settings__phrase" key={index}>
                <div className="len-settings__phrase-row">
                  <input
                    className={`len-settings__input${long[index] ? " is-invalid" : ""}`}
                    type="text"
                    value={text}
                    aria-label={t("len.phrases.phrase_aria", { index: index + 1, title: card.title })}
                    onChange={(e) => page.editPhrase(card.key, index, e.target.value)}
                  />
                  <span className={`len-settings__counter${long[index] ? " is-invalid" : ""}`}>
                    {text.length}/{REPLICA_TEXT_MAX}
                  </span>
                  <button
                    type="button"
                    className="len-settings__x"
                    aria-label={t("len.phrases.delete_aria")}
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
                  ? t("len.validation.replica_count", { max: REPLICA_MAX_COUNT })
                  : undefined
              }
              onClick={() => page.addPhrase(card.key)}
            >
              + {t("len.phrases.add")}
            </button>
          </div>
        );
      })}
      <p className="len-settings__muted">{t("len.phrases.save_note")}</p>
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
  const emotions = emotionOptions();
  const labels = emotionLabel();
  const renderCard = (card: LenCardDef) => {
    const draft = state.draft.cards[card.key];
    if (!draft) return null;
    const own = cardIssues(issues, card.key);
    const motionIssue = own.find((i) => i.field === "motion");
    const dirty = hasDraftChanges(card, state.draft, state.savedDraft);
    const motionItems = [
      ...(motionSet.has(draft.motion)
        ? []
        : [
            {
              value: draft.motion,
              label: t("len.reactions.unavailable", { motion: draft.motion }),
              disabled: false,
            },
          ]),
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
            aria-label={t("len.reactions.revert_aria", { title: card.title })}
            title={t("len.reactions.revert_title")}
            onClick={() => page.revertCard(card.key)}
          >
            ↺
          </button>
        </div>
        <div className="len-settings__grid2">
          <div className="len-settings__field">
            <span>{t("len.reactions.emotion")}</span>
            <Select
              value={draft.emotion}
              items={emotions.map((o) => ({ value: o.id as string, label: o.label }))}
              aria-label={t("len.reactions.emotion_aria", { title: card.title })}
              valueLabel={(v) => labels[v] ?? v}
              onValueChange={(v) => page.setCardEmotion(card.key, v)}
            />
          </div>
          <div className="len-settings__field">
            <span>{t("len.reactions.motion")}</span>
            <Select
              value={draft.motion}
              items={motionItems}
              aria-label={t("len.reactions.motion_aria", { title: card.title })}
              onValueChange={(v) => page.setMotion(card.key, v)}
            />
          </div>
        </div>
        {motionIssue ? <IssueLine issue={motionIssue} /> : null}
        <label className="len-settings__field">
          <span>
            {many
              ? t("len.reactions.many_replica", { count: draft.replica.length })
              : t("len.reactions.replica")}
          </span>
          <div className="len-settings__phrase-row">
            <input
              className={`len-settings__input${own.some((i) => i.field === "replica" && i.blocking) ? " is-invalid" : ""}`}
              type="text"
              placeholder={t("len.reactions.no_replica_placeholder")}
              value={firstText}
              aria-label={t("len.reactions.replica_aria", { title: card.title })}
              onChange={(e) => page.setCardReplica(card.key, e.target.value)}
            />
            {firstText.length > 0 ? (
              <button
                type="button"
                className="len-settings__x"
                aria-label={t("len.reactions.clear_replica_aria")}
                onClick={() => page.clearCardReplica(card.key)}
              >
                ×
              </button>
            ) : null}
          </div>
        </label>
        {many ? (
          <p className="len-settings__muted">
            {t("len.reactions.set", {
              list: draft.replica.map((text) => `«${text}»`).join(" · "),
            })}{" "}
            <button
              type="button"
              className="yui-link-btn"
              onClick={() => {
                page.setSearch(card.title);
                page.selectSegment("phrases");
              }}
            >
              {t("len.reactions.all_phrases")}
            </button>
            <br />
            {t("len.reactions.edit_replaces", { count: Math.max(1, draft.replica.length) })}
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
      <h2 className="len-settings__h2">{t("len.reactions.click_body")}</h2>
      {state.cards.filter((c) => c.section === "tap").map(renderCard)}
      <h2 className="len-settings__h2">{t("len.reactions.actions")}</h2>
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
      ? t("len.thoughts.status_only_chat")
      : t("len.thoughts.status_more", { count: pluralOf(enabledCount, "len.plural.reason") });
  const rows = llmTriggerRowText();
  return (
    <div className="len-settings__pane">
      <p className="len-settings__note">{t("len.thoughts.note")}</p>
      <div className="len-settings__card">
        <div className="len-settings__thoughts-head">
          <div className="len-settings__thoughts-label">
            <b>{t("len.thoughts.title")}</b>
            <span className="len-settings__muted" aria-live="polite">
              {t("len.thoughts.now", { status })}
            </span>
          </div>
          <span className="len-settings__count">
            {t("len.thoughts.on_count", { count: enabledCount, total: LLM_TRIGGER_KEYS.length })}
          </span>
        </div>
      </div>
      <div className="len-settings__card">
        <div className="len-settings__thoughts-head">
          <div className="len-settings__thoughts-label">
            <b>{t("len.thoughts.chat_title")}</b>
          </div>
          <span className="len-settings__muted">{t("len.thoughts.always_on")}</span>
        </div>
      </div>
      {llmTriggerFamilies().map((family) => (
        <div className="len-settings__group" key={family.id} data-family={family.id}>
          <div className="len-settings__group-head">
            <div className="len-settings__group-title">
              <b>{family.title}</b>
            </div>
            <span className="len-settings__muted">
              {pluralOf(family.keys.length, "len.plural.reason")}
            </span>
          </div>
          {family.keys.map((key) => {
            const row = rows[key];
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
          {t("len.thoughts.reset")}
        </button>
      </div>
      <p className="len-settings__muted">{t("len.thoughts.save_note")}</p>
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
                ? t("len.avatar.now", { value: saved })
                : t("len.avatar.now_to", {
                    saved,
                    pct,
                    delta: (delta > 0 ? "+" : "") + delta + "%",
                  })}
            </div>
          </div>
          <button
            type="button"
            className="yui-link-btn"
            disabled={pct === 100}
            onClick={() => page.setScale(100)}
          >
            {t("len.avatar.reset")}
          </button>
        </div>
        <Slider
          value={pct}
          min={AVATAR_SCALE_MIN}
          max={AVATAR_SCALE_MAX}
          step={AVATAR_SCALE_STEP}
          label={t("len.avatar.size_label")}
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
          {t("len.avatar.step_note", {
            step: AVATAR_SCALE_STEP,
            min: AVATAR_SCALE_MIN,
            max: AVATAR_SCALE_MAX,
          })}
        </p>
        {state.draft.avatarScalePct !== saved ? (
          <p className="len-settings__muted">{t("len.avatar.preview", { pct })}</p>
        ) : null}
      </div>
      <div className="len-settings__card len-settings__pose">
        <b>{t("len.avatar.pose_title")}</b>
        <p className="len-settings__muted">{t("len.avatar.pose_note")}</p>
        {POSE_RATE_ROWS.map(({ axis, labelKey }) => {
          const value = state.draft.poseRate[axis];
          const savedValue = state.savedDraft.poseRate[axis];
          const shownValue = `×${value.toFixed(1)}`;
          return (
            <div className="len-settings__pose-row" key={axis}>
              <div className="len-settings__pose-head">
                <span className="len-settings__pose-label">{t(labelKey)}</span>
                <span className="len-settings__pose-value">{shownValue}</span>
              </div>
              <Slider
                value={value}
                min={POSE_RATE_MIN}
                max={POSE_RATE_MAX}
                step={POSE_RATE_STEP}
                label={t("len.avatar.pose_slider_aria", { label: t(labelKey) })}
                valueText={shownValue}
                onValueChange={(next) => page.setPoseRate(axis, next)}
              />
              <span className="len-settings__muted">
                {value === savedValue
                  ? t("len.avatar.now_speed", { value: savedValue.toFixed(1) })
                  : t("len.avatar.now_speed_to", {
                      saved: savedValue.toFixed(1),
                      shown: shownValue,
                    })}
              </span>
            </div>
          );
        })}
        <p className="len-settings__muted">{t("len.avatar.speed_step_note")}</p>
      </div>
      <div className="len-settings__card">
        <b>{t("len.avatar.what_title")}</b>
        <ul className="len-settings__what">
          <li>{t("len.avatar.what_1", { height, pct })}</li>
          <li>{t("len.avatar.what_2", { width })}</li>
          <li>{t("len.avatar.what_3", { headDrop })}</li>
          <li>{t("len.avatar.what_4", { chestDrop })}</li>
          <li>{t("len.avatar.what_5")}</li>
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
    return <div className="len-settings len-settings__muted">{t("len.loading")}</div>;
  }

  return (
    <div className="len-settings">
      <p className="len-settings__sub">{t("len.sub")}</p>
      <Segment
        className="len-settings__seg"
        label={t("len.segments_label")}
        options={SEGMENTS.map((s) => ({
          value: s.value,
          label: (
            <span className="len-settings__seg-label">
              {t(s.labelKey)}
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
          {t("len.unsupported_version")}
        </p>
      ) : null}
      {state.savedStatus === "invalid" ? (
        <p className="len-settings__warn" role="status">
          {t("len.invalid")}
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
          ● {t("len.toast")}
        </div>
      ) : null}

      {changes > 0 || state.error || state.cancelArmed ? (
        <div className="len-settings__savebar">
          {state.cancelArmed ? (
            <>
              <span>
                {t("len.cancel_q", { count: pluralOf(changes, "len.plural.change") })}
              </span>
              <span className="len-settings__confirm-actions">
                <button type="button" className="yui-link-btn" onClick={() => page.disarmCancel()}>
                  {t("len.keep")}
                </button>
                <button
                  type="button"
                  className="yui-link-btn is-danger"
                  onClick={() => page.confirmCancel()}
                >
                  {t("len.discard")}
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
                  ? `● ${t("len.fix_before_save", { count: pluralOf(blocking.length, "len.plural.error") })}`
                  : `● ${t("len.not_saved", { count: pluralOf(changes, "len.plural.change") })}`}
              </span>
              <span className="len-settings__confirm-actions">
                <button
                  type="button"
                  className="yui-link-btn"
                  disabled={state.saving}
                  onClick={() => page.armCancel()}
                >
                  {t("len.cancel")}
                </button>
                <button
                  type="button"
                  className="len-settings__primary"
                  disabled={blocking.length > 0 || state.saving || blocked}
                  onClick={() => void page.save()}
                >
                  {state.saving ? t("len.saving") : t("len.save")}
                </button>
              </span>
            </>
          )}
        </div>
      ) : null}
      {state.error ? (
        <p className="len-settings__err" role="alert">
          {t("len.save_error", { error: state.error })}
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
