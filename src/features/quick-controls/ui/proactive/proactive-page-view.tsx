/** The Proactive page: how often she speaks up over her day, the sources, then Advanced. */

import { useSyncExternalStore } from "react";
import type { LlmTriggerSettings } from "../../../../config/validators/llm-triggers";
import type { RateLimitDefaults } from "../../../../settings/backend/guardrails-settings";
import type { ScreenOverrides } from "../../../../settings/capture/screen-settings";
import { t } from "../../../../ui/i18n";
import { useSnapshot } from "../../../../ui/use-snapshot/use-snapshot";
import { SectionHead } from "../sections/section-head/section-head";
import { AdvancedSection } from "./advanced/advanced-section";
import { CueListGroup } from "./cue-list/cue-list-group";
import { PaceSection } from "./pace/pace-section";
import type { ProactivePageDeps } from "./proactive-page";
import { ScreenGroup } from "./screen/screen-group";
import { SignalsGroup } from "./signals/signals-group";
import { ThreadsGroup } from "./threads/threads-group";

const MINUTES = { kind: "minutes", field: "idle_min" } as const;
const TIME = { kind: "time", field: "time" } as const;

// Fallbacks so the one hook call stays unconditional when the llm_triggers deps are absent.
const NOOP_SUBSCRIBE = () => () => {};
const NOOP_TRIGGERS = (): LlmTriggerSettings | undefined => undefined;

/** A muted hint + link to «Поведение → Размышления», shown under a cue list while its trigger is off. */
function LlmTriggerHint({ hint, onOpen }: { hint: string; onOpen?: () => void }) {
  return (
    <p className="yui-proactive__llm-hint">
      {hint}{" "}
      <button
        className="yui-link-btn yui-page-link yui-proactive__llm-link"
        type="button"
        onClick={onOpen}
      >
        {t("cue.llm_link")}
      </button>
    </p>
  );
}

export function ProactivePageView({
  basePaceSettings,
  activeHoursSettings,
  agentSettings,
  getPersona,
  scheduleSettings,
  proactiveSettings,
  openPersona,
  proactiveGapSettings,
  presenceSettings,
  rateLimitSettings,
  rateLimitDefaults,
  screenSettings,
  screenKnobSettings,
  screenDefaults,
  agentNotifySettings,
  threadTurnsSettings,
  threadReactionsSettings,
  threadReactionThresholdsSettings,
  boundId,
  workflowSettings,
  getLlmTriggers,
  subscribeLlmTriggers,
  openLlmTriggers,
  log,
  revision,
}: Omit<ProactivePageDeps, "getRateLimitDefaults" | "getScreenDefaults"> & {
  rateLimitDefaults: RateLimitDefaults | undefined;
  screenDefaults: ScreenOverrides | undefined;
  /** Bumped by a refresh, so the page re-reads the defaults, her face and name, and the clock. */
  revision: number;
}) {
  // One read per cue store, shared by everything on the page that shows its entries.
  const proactive = useSnapshot(proactiveSettings.get, proactiveSettings.subscribe);
  const schedule = useSnapshot(scheduleSettings.get, scheduleSettings.subscribe);
  const llmTriggers = useSyncExternalStore(
    subscribeLlmTriggers ?? NOOP_SUBSCRIBE,
    getLlmTriggers ?? NOOP_TRIGGERS,
  );

  return (
    <>
      {basePaceSettings ? (
        <PaceSection
          basePaceSettings={basePaceSettings}
          openPersona={openPersona}
          activeHoursSettings={activeHoursSettings}
          agentSettings={agentSettings}
          getPersona={getPersona}
          proactive={proactive}
          schedule={schedule}
          revision={revision}
        />
      ) : null}
      <div className="yui-sec">
        <SectionHead title={t("reactions.reacts_title")} />
        <CueListGroup
          snapshot={proactive}
          store={proactiveSettings}
          title={t("cue.proactive_title")}
          sub={t("cue.proactive_sub")}
          foldTitle={t("cue.proactive_fold")}
          trigger={MINUTES}
          addLabel={t("cue.proactive_add")}
        />
        {openLlmTriggers && llmTriggers?.idle_cue === false ? (
          <LlmTriggerHint hint={t("cue.proactive_llm_hint")} onOpen={openLlmTriggers} />
        ) : null}
        <CueListGroup
          snapshot={schedule}
          store={scheduleSettings}
          title={t("cue.schedule_title")}
          sub={t("cue.schedule_sub")}
          note={t("cue.schedule_note")}
          foldTitle={t("cue.schedule_fold")}
          trigger={TIME}
          addLabel={t("cue.schedule_add")}
        />
        {openLlmTriggers && llmTriggers?.schedule_cue === false ? (
          <LlmTriggerHint hint={t("cue.schedule_llm_hint")} onOpen={openLlmTriggers} />
        ) : null}
        {screenSettings && screenKnobSettings ? (
          <ScreenGroup
            settings={screenSettings}
            log={log}
            store={screenKnobSettings}
            defaults={screenDefaults}
          />
        ) : null}
        {threadReactionsSettings ? (
          <ThreadsGroup
            settings={threadReactionsSettings}
            log={log}
            store={threadReactionThresholdsSettings}
          />
        ) : null}
        {agentNotifySettings && workflowSettings ? (
          <SignalsGroup
            log={log}
            store={agentNotifySettings}
            threadTurns={threadTurnsSettings}
            boundId={boundId ?? null}
            workflowStore={workflowSettings}
          />
        ) : null}
      </div>
      {proactiveGapSettings || presenceSettings || rateLimitSettings ? (
        <AdvancedSection
          proactiveGapSettings={proactiveGapSettings}
          presenceSettings={presenceSettings}
          rateLimitSettings={rateLimitSettings}
          rateLimitDefaults={rateLimitDefaults}
        />
      ) : null}
    </>
  );
}
