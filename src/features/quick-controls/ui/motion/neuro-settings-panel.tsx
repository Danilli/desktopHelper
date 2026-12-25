/** Settings → Motion: OpenANI-1 path/args, live host status with Retry, preset and fidelity fields. */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { NeuroMotionConfig, NeuroMotionPreset } from "../../../../config/user-config";
import type { Logger } from "../../../../logger";
import type { NeuroConfigPatch } from "../../../../settings/avatar/neuro-motion-user-sync";
import { t } from "../../../../ui/i18n";
import type { NeuroMotionPort } from "./motion-ports";
import type { OpenaniUiPort } from "./openani-ui-port";

const PRESETS: readonly NeuroMotionPreset[] = ["calm", "lively", "weight-shift"];
const FIDELITY_KEYS = ["face", "gestures", "speech"] as const;
/** Text fields write user.json after a typing pause: one edit is one write instead of one per key. */
const TEXT_SAVE_DELAY_MS = 400;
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
  const [error, setError] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingText = useRef<{ program: string; args: string[] } | null>(null);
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
        setError(true);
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
    setError(false);
  }

  // Every field applies as it changes (no Save button): the preset and fidelity go through the neuro
  // store, which writes user.json, and the two text fields are written on blur or after a typing pause.
  async function persist(patch: NeuroConfigPatch): Promise<void> {
    try {
      await openani.saveConfig(patch);
      setError(false);
    } catch (err) {
      setError(true);
      log.warn("neuro_config_save_failed", { error: String(err) });
    }
  }

  function persistText(): void {
    if (saveTimer.current !== null) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const next = pendingText.current;
    pendingText.current = null;
    if (!next) return;
    log.info("neuro_config_saved", { args: next.args.length });
    void persist({ program: next.program.trim(), args: next.args });
  }

  function queueText(program: string, text: string): void {
    pendingText.current = {
      program,
      args: text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    };
    if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(persistText, TEXT_SAVE_DELAY_MS);
  }

  // A pending text edit is written when the panel closes, so typing then leaving loses nothing.
  useEffect(
    () => () => {
      if (saveTimer.current !== null) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      const next = pendingText.current;
      pendingText.current = null;
      if (next) {
        void openani.saveConfig({ program: next.program.trim(), args: next.args }).catch(() => {});
      }
    },
    [openani],
  );

  function applyPreset(next: NeuroMotionPreset): void {
    patchDraft({ motion_preset: next });
    if (neuro?.setPreset) neuro.setPreset(next);
    else void persist({ motion_preset: next });
  }

  function applyFidelity(key: (typeof FIDELITY_KEYS)[number], on: boolean): void {
    patchDraft({ fidelity: { ...fidelity, [key]: on } });
    if (neuro?.setFidelity) neuro.setFidelity(key, on);
    else void persist({ fidelity: { [key]: on } });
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
            onChange={(e) => {
              const program = e.currentTarget.value;
              patchDraft({ program });
              queueText(program, argsText);
            }}
            onBlur={persistText}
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
              const text = e.currentTarget.value;
              setArgsText(text);
              setError(false);
              queueText(draft?.program ?? "", text);
            }}
            onBlur={persistText}
          />
        </label>
        <div className="yui-neuro-panel__field">
          <label htmlFor="yui-neuro-preset">{t("neuro_motion.preset_label")}</label>
          <select
            id="yui-neuro-preset"
            className="yui-neuro-panel__select"
            value={preset}
            disabled={!draft}
            onChange={(e) => applyPreset(e.currentTarget.value as NeuroMotionPreset)}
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
                onChange={(e) => applyFidelity(key, e.currentTarget.checked)}
              />
              <span>{t(`neuro_motion.fidelity_${key}`)}</span>
            </label>
          ))}
        </fieldset>
        {error ? (
          <span className="yui-neuro-panel__notice yui-neuro-panel__notice--error" role="alert">
            {t("neuro_motion.save_error")}
          </span>
        ) : null}
        <p className="yui-neuro-panel__license">{t("neuro_motion.notice")}</p>
        {/* DOC-04: the running build, so a stand screenshot names its commit and UTC build date. */}
        <p className="yui-neuro-panel__license" data-build-id={__YUI_BUILD_ID__}>
          {t("neuro_motion.build", { version: __APP_VERSION__, build: __YUI_BUILD_ID__ })}
        </p>
      </div>
    </div>
  );
}
