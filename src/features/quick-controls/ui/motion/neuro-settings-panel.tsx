/** Settings → Motion: OpenANI-1 path/args, live host status with Retry, preset and fidelity fields. */

import { useEffect, useState, useSyncExternalStore } from "react";
import type { NeuroMotionConfig, NeuroMotionPreset } from "../../../../config/user-config";
import type { Logger } from "../../../../logger";
import { t } from "../../../../ui/i18n";
import type { NeuroMotionPort } from "./motion-ports";
import type { OpenaniUiPort } from "./openani-ui-port";

const PRESETS: readonly NeuroMotionPreset[] = ["calm", "lively", "weight-shift"];
const FIDELITY_KEYS = ["face", "gestures", "speech"] as const;
const STATE_KEYS: Record<string, string> = {
  off: "neuro_motion.state_off",
  starting: "neuro_motion.state_starting",
  ready: "neuro_motion.state_ready",
  degraded: "neuro_motion.state_degraded",
  error: "neuro_motion.state_error",
};

interface NeuroSettingsPanelProps {
  openani: OpenaniUiPort;
  neuro?: NeuroMotionPort;
  log: Logger;
}

export function NeuroSettingsPanel({ openani, neuro, log }: NeuroSettingsPanelProps) {
  const [draft, setDraft] = useState<NeuroMotionConfig | null>(null);
  const [argsText, setArgsText] = useState("");
  const [notice, setNotice] = useState<"saved" | "error" | null>(null);
  const [saving, setSaving] = useState(false);
  const status = useSyncExternalStore(openani.status.subscribe, openani.status.get);
  const stored = neuro?.current?.();

  useEffect(() => {
    let alive = true;
    openani
      .loadConfig()
      .then((cfg) => {
        if (!alive) return;
        setDraft(cfg);
        setArgsText(cfg.args.join("\n"));
      })
      .catch((err) => {
        if (!alive) return;
        log.warn("neuro_config_load_failed", { error: String(err) });
        setNotice("error");
      });
    return () => {
      alive = false;
    };
  }, [openani, log]);

  const preset = stored?.motion_preset ?? draft?.motion_preset ?? "calm";
  const fidelity = {
    face: stored?.face ?? draft?.fidelity.face ?? true,
    gestures: stored?.gestures ?? draft?.fidelity.gestures ?? true,
    speech: stored?.speech ?? draft?.fidelity.speech ?? true,
  };

  function patchDraft(patch: Partial<NeuroMotionConfig>): void {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setNotice(null);
  }

  async function save(): Promise<void> {
    if (!draft || saving) return;
    const args = argsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const next: NeuroMotionConfig = {
      ...draft,
      program: draft.program.trim(),
      args,
      motion_preset: preset,
      fidelity,
    };
    setSaving(true);
    try {
      await openani.saveConfig(next);
      neuro?.setPreset?.(preset);
      setDraft(next);
      setNotice("saved");
      log.info("neuro_config_saved", { preset, args: args.length });
    } catch (err) {
      setNotice("error");
      log.warn("neuro_config_save_failed", { error: String(err) });
    } finally {
      setSaving(false);
    }
  }

  // N-01: ignore a stale tail from the previous run once the host reports off.
  const stderrTail = status.state === "off" ? [] : (status.stderr_tail ?? []);
  return (
    <div className="yui-neuro-panel">
      <div className="yui-neuro-panel__status" role="status" aria-live="polite">
        <div className="yui-neuro-panel__row">
          <span className="yui-neuro-panel__label">{t("neuro_motion.status_label")}</span>
          <span
            className={`yui-neuro-panel__state yui-neuro-panel__state--${status.state}`}
            data-state={status.state}
          >
            {t(STATE_KEYS[status.state] ?? "neuro_motion.state_off")}
          </span>
          <button
            type="button"
            // A text button at rest in the accent ink, muted only while disabled (T4-03): the panel
            // is inside the switches group where the settings panel styles actions as links.
            className="yui-link-btn yui-help-btn yui-neuro-panel__retry"
            onClick={() => {
              openani.retry();
              log.info("neuro_motion_retry");
            }}
            // Off means the toggle is down and no producer should exist: Retry has nothing to
            // restart and would only launch a producer behind a disabled switch (N-02).
            // While the toggle is on (starting/ready/degraded/error) the button stays active.
            disabled={status.state === "off"}
          >
            {t("neuro_motion.retry")}
          </button>
        </div>
        {status.state === "off" ? (
          // N-01: an off producer has no live stderr/reason — show a dash, not the last tail.
          <p className="yui-neuro-panel__reason">—</p>
        ) : (
          <>
            {status.reason ? <p className="yui-neuro-panel__reason">{status.reason}</p> : null}
            {stderrTail.length > 0 ? (
              <pre className="yui-neuro-panel__stderr">{stderrTail.slice(-6).join("\n")}</pre>
            ) : null}
          </>
        )}
      </div>

      <div className="yui-neuro-panel__fields">
        <label className="yui-neuro-panel__field" htmlFor="yui-neuro-program">
          <span>{t("neuro_motion.program_label")}</span>
          <input
            id="yui-neuro-program"
            className="yui-neuro-panel__input"
            type="text"
            spellCheck={false}
            autoComplete="off"
            value={draft?.program ?? ""}
            disabled={!draft}
            onChange={(e) => patchDraft({ program: e.currentTarget.value })}
          />
        </label>
        <label className="yui-neuro-panel__field" htmlFor="yui-neuro-args">
          <span>{t("neuro_motion.args_label")}</span>
          <textarea
            id="yui-neuro-args"
            className="yui-neuro-panel__textarea"
            rows={4}
            spellCheck={false}
            value={argsText}
            disabled={!draft}
            onChange={(e) => {
              setArgsText(e.currentTarget.value);
              setNotice(null);
            }}
          />
        </label>
        <div className="yui-neuro-panel__field">
          <label htmlFor="yui-neuro-preset">{t("neuro_motion.preset_label")}</label>
          <select
            id="yui-neuro-preset"
            className="yui-neuro-panel__select"
            value={preset}
            disabled={!draft}
            onChange={(e) => {
              const next = e.currentTarget.value as NeuroMotionPreset;
              patchDraft({ motion_preset: next });
              neuro?.setPreset?.(next);
            }}
          >
            {PRESETS.map((p) => (
              <option key={p} value={p}>
                {t(`neuro_motion.preset_${p.replace("-", "_")}`)}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="yui-neuro-panel__fidelity">
          <legend>{t("neuro_motion.fidelity_label")}</legend>
          {FIDELITY_KEYS.map((key) => (
            <label key={key} className="yui-neuro-panel__check">
              <input
                type="checkbox"
                checked={fidelity[key]}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  patchDraft({ fidelity: { ...fidelity, [key]: on } });
                  neuro?.setFidelity?.(key, on);
                }}
              />
              <span>{t(`neuro_motion.fidelity_${key}`)}</span>
            </label>
          ))}
        </fieldset>
        <div className="yui-neuro-panel__actions">
          <button
            type="button"
            className="yui-neuro-panel__save"
            onClick={() => {
              void save();
            }}
            disabled={!draft || saving}
          >
            {t("neuro_motion.save")}
          </button>
          {notice === "saved" ? (
            <span className="yui-neuro-panel__notice">{t("neuro_motion.saved")}</span>
          ) : null}
          {notice === "error" ? (
            <span className="yui-neuro-panel__notice yui-neuro-panel__notice--error">
              {t("neuro_motion.save_error")}
            </span>
          ) : null}
        </div>
        <p className="yui-neuro-panel__license">{t("neuro_motion.notice")}</p>
        {/* DOC-04: the running build, so a stand screenshot names its commit and UTC build date. */}
        <p className="yui-neuro-panel__license" data-build-id={__YUI_BUILD_ID__}>
          {t("neuro_motion.build", { version: __APP_VERSION__, build: __YUI_BUILD_ID__ })}
        </p>
      </div>
    </div>
  );
}
