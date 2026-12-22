/** The reasoning-effort row in a section of its own. On WebSocket the row is not rendered. */

import { useSyncExternalStore } from "react";
import type { Logger } from "../../../../../logger";
import {
  type createAgentSettings,
  REASONING_EFFORTS,
  type ReasoningEffort,
} from "../../../../../settings/backend/agent-settings";
import { Row } from "../../../../../ui/controls/row/row";
import { Segment } from "../../../../../ui/controls/segment";
import { t } from "../../../../../ui/i18n";
import { SEG_LABEL_KEYS } from "../../constants";

export function EffortRow({
  agentSettings,
  webSocket,
  log,
}: {
  agentSettings: Pick<
    ReturnType<typeof createAgentSettings>,
    "current" | "subscribe" | "setReasoningEffort"
  >;
  /** WebSocket chat is the effective mode: the row is hidden (83 D24/AC-121). */
  webSocket: boolean;
  log: Logger;
}) {
  const effort = useSyncExternalStore(
    agentSettings.subscribe,
    () => agentSettings.current().reasoning_effort,
  );
  // On WebSocket the request carries no reasoning_effort (backend-caller WS branch), so the row is
  // hidden whole — no row, no gap. The stored value is untouched for an HTTP switch back.
  if (webSocket) return null;
  return (
    <div className="yui-sec">
      <div className="yui-group">
        <Row label={t("reasoning.label")} sub={t("reasoning.sub")}>
          <Segment<ReasoningEffort>
            className="yui-effort-seg"
            label={t("reasoning.label")}
            options={REASONING_EFFORTS.map((e) => ({ value: e, label: t(SEG_LABEL_KEYS[e]) }))}
            value={effort}
            onValueChange={(next) => {
              agentSettings.setReasoningEffort(next);
              log.info("reasoning_effort_change", { effort: next });
            }}
          />
        </Row>
      </div>
    </div>
  );
}
