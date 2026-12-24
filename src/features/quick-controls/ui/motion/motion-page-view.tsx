/** The Motion page: the mouth gain, the motion switch rows, then Playful reactions and excluded apps. */

import { useSyncExternalStore } from "react";
import type { Logger } from "../../../../logger";
import { t } from "../../../../ui/i18n";
import { SectionHead } from "../sections/section-head/section-head";
import { StoreSwitchRow } from "../switches/store-switch-row";
import type { GainPreview } from "./gain/gain-preview";
import { GainRow } from "./gain/gain-row";
import type { MotionPorts } from "./motion-ports";
import { NeuroSettingsPanel } from "./neuro-settings-panel";
import { ExcludedAppsGroup } from "./playful/excluded-apps-group";

interface MotionPageViewProps {
  ports: MotionPorts;
  preview: GainPreview;
  log: Logger;
  /** The presentation signal exists on Windows only. */
  windows: boolean;
  /** Moves on each open; every source is read again. */
  revision: number;
}

export function MotionPageView({ ports, preview, log, windows, revision }: MotionPageViewProps) {
  const playfulOn = useSyncExternalStore(
    ports.playfulReactions.subscribe,
    () => ports.playfulReactions.get().enabled,
  );
  return (
    <>
      <GainRow lipsync={ports.lipsync} preview={preview} log={log} />
      <div className="yui-sec yui-motion-switches">
        <div className="yui-group">
          {ports.neuroMotion || ports.openani ? (
            <>
              {ports.neuroMotion ? (
                <StoreSwitchRow
                  className="yui-neuro-motion-switch"
                  labelKey="neuro_motion.label"
                  subKey="neuro_motion.sub"
                  ariaKey="neuro_motion.aria"
                  store={ports.neuroMotion}
                  logKey="neuro_motion_toggle"
                  log={log}
                />
              ) : null}
              {/* Directly under its own switch: the panel used to sit after every motion row, below the fold. */}
              {ports.openani ? (
                <NeuroSettingsPanel openani={ports.openani} neuro={ports.neuroMotion} log={log} />
              ) : null}
            </>
          ) : null}
          {ports.springbone ? (
            <StoreSwitchRow
              className="yui-springbone-switch"
              labelKey="springbone.label"
              subKey="springbone.sub"
              ariaKey="springbone.aria"
              store={ports.springbone}
              logKey="springbone_toggle"
              log={log}
            />
          ) : null}
          {ports.gaze ? (
            <StoreSwitchRow
              className="yui-gaze-switch"
              labelKey="gaze.label"
              subKey="gaze.sub"
              ariaKey="gaze.aria"
              store={ports.gaze}
              logKey="gaze_toggle"
              log={log}
            />
          ) : null}
          {ports.toolPanels ? (
            <StoreSwitchRow
              className="yui-tool-panels-switch"
              labelKey="toolPanels.label"
              subKey="toolPanels.sub"
              ariaKey="toolPanels.aria"
              store={ports.toolPanels}
              logKey="tool_panels_toggle"
              log={log}
            />
          ) : null}
          {ports.climb ? (
            <StoreSwitchRow
              className="yui-climb-switch"
              labelKey="climb.label"
              subKey="climb.sub"
              ariaKey="climb.aria"
              store={ports.climb}
              logKey="climb_toggle"
              log={log}
            />
          ) : null}
          {ports.fall ? (
            <StoreSwitchRow
              className="yui-fall-switch"
              labelKey="fall.label"
              subKey="fall.sub"
              ariaKey="fall.aria"
              store={ports.fall}
              // Stay-where-dropped owns the drag release, so Falling only applies while it is off.
              lock={
                ports.dropStay
                  ? {
                      reasonKey: "fall.locked_reason",
                      get: () => ports.dropStay!.get().enabled,
                      subscribe: ports.dropStay.subscribe,
                    }
                  : undefined
              }
              logKey="fall_toggle"
              log={log}
            />
          ) : null}
          {ports.dropStay ? (
            <StoreSwitchRow
              className="yui-drop-stay-switch"
              labelKey="drop_stay.label"
              subKey="drop_stay.sub"
              ariaKey="drop_stay.aria"
              store={ports.dropStay}
              logKey="drop_stay_toggle"
              log={log}
            />
          ) : null}
          {ports.masculine ? (
            <StoreSwitchRow
              className="yui-masculine-switch"
              labelKey="masculine.label"
              subKey="masculine.sub"
              ariaKey="masculine.aria"
              store={ports.masculine}
              logKey="masculine_toggle"
              log={log}
            />
          ) : null}
          {ports.windowSugar ? (
            <StoreSwitchRow
              className="yui-window-sugar-switch"
              labelKey="window_sugar.label"
              subKey="window_sugar.sub"
              ariaKey="window_sugar.aria"
              store={ports.windowSugar}
              logKey="window_sugar_toggle"
              log={log}
            />
          ) : null}
          {ports.entrance ? (
            <StoreSwitchRow
              className="yui-entrance-switch"
              labelKey="entrance.label"
              subKey="entrance.sub"
              ariaKey="entrance.aria"
              store={ports.entrance}
              logKey="entrance_toggle"
              log={log}
            />
          ) : null}
          <StoreSwitchRow
            className="yui-idle-throttle-switch"
            labelKey="perf.idle_label"
            subKey="perf.idle_sub"
            ariaKey="perf.idle_aria"
            store={ports.idleThrottle}
            logKey="idle_throttle_toggle"
            log={log}
          />
          {windows ? (
            <StoreSwitchRow
              className="yui-presentation-switch"
              labelKey="presentation.label"
              subKey="presentation.sub"
              ariaKey="presentation.aria"
              store={ports.stepAsidePresentations}
              logKey="presentation_toggle"
              log={log}
            />
          ) : null}
        </div>
      </div>
      <div className="yui-sec">
        <SectionHead title={t("playful.section")} />
        <div className="yui-group">
          <StoreSwitchRow
            className="yui-playful-switch"
            labelKey="playful.label"
            subKey="playful.sub"
            ariaKey="playful.aria"
            store={ports.playfulReactions}
            logKey="playful_reactions_toggle"
            log={log}
          />
        </div>
        <ExcludedAppsGroup
          excludedApps={ports.excludedApps}
          listOpenApps={ports.listOpenApps}
          revision={revision}
          dimmed={!playfulOn}
        />
      </div>
    </>
  );
}
