//! Step aside: the manual and presentation holds that hide every character window.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Listener, Manager, Runtime, WebviewWindow};

/// Sent app-wide after every state change.
const EVENT: &str = "step_aside";
/// The leave fade (`--yui-dur-fast`) that plays before her windows go.
const LEAVE_MS: u64 = 140;
/// The manual-leave hint (D27 / AC-119) when `configs/avatar.json` omits or breaks `step_aside_hint_ms`.
const DEFAULT_HINT_MS: u64 = 1500;
const MAX_HINT_MS: u64 = 5000;

/// The two reasons she is away: a manual Step aside, and the presentation hold.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
pub struct StepAsideState {
    pub manual: bool,
    pub presentation: bool,
}

/// The in-memory holds, with the generation that retires an outlived delayed hide.
pub struct StepAsideHold {
    state: Mutex<StepAsideState>,
    generation: AtomicU64,
}

impl Default for StepAsideHold {
    fn default() -> Self {
        Self {
            state: Mutex::new(StepAsideState::default()),
            generation: AtomicU64::new(0),
        }
    }
}

/// Whether either hold is on.
pub fn hidden(state: StepAsideState) -> bool {
    state.manual || state.presentation
}

/// Whether a hide scheduled under one generation still belongs to the state now in force.
fn should_hide(scheduled: u64, current: u64, state: StepAsideState) -> bool {
    scheduled == current && hidden(state)
}

/// Hides a pet window created while she is away, as soon as its label exists.
pub fn watch_created_windows(app: &AppHandle) {
    let handle = app.clone();
    app.listen_any("tauri://window-created", move |event| {
        let Ok(created) = serde_json::from_str::<CreatedWindow>(event.payload()) else {
            return;
        };
        if !created.label.starts_with("pet-") || !is_hidden(&handle) {
            return;
        }
        if let Some(window) = handle.get_webview_window(&created.label) {
            if let Err(error) = window.hide() {
                log::warn!(
                    "step_aside_hide_created_failed window={} error={error}",
                    created.label
                );
            }
        }
    });
}

#[derive(Deserialize)]
struct CreatedWindow {
    label: String,
}

pub(crate) fn read<R: Runtime>(app: &AppHandle<R>) -> StepAsideState {
    app.try_state::<StepAsideHold>()
        .map(|hold| {
            *hold
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
        })
        .unwrap_or_default()
}

pub(crate) fn is_hidden<R: Runtime>(app: &AppHandle<R>) -> bool {
    hidden(read(app))
}

/// The tray's first item: Step aside while she is shown, Resume while she is away.
pub(crate) fn toggle_from_tray(app: &AppHandle) {
    let result = if is_hidden(app) {
        change(app, |state| {
            state.manual = false;
            state.presentation = false;
        })
    } else {
        change(app, |state| state.manual = true)
    };
    if let Err(error) = result {
        log::warn!("step_aside_tray_failed error={error}");
    }
}

#[tauri::command]
pub fn step_aside(app: AppHandle) -> Result<StepAsideState, String> {
    change(&app, |state| state.manual = true)
}

#[tauri::command]
pub fn step_aside_resume(app: AppHandle) -> Result<StepAsideState, String> {
    change(&app, |state| {
        state.manual = false;
        state.presentation = false;
    })
}

#[tauri::command]
pub fn step_aside_presentation(
    window: WebviewWindow,
    app: AppHandle,
    on: bool,
) -> Result<StepAsideState, String> {
    if window.label() != "main" {
        return Err("only main sets the presentation hold".into());
    }
    change(&app, |state| state.presentation = on)
}

#[tauri::command]
pub fn step_aside_state(app: AppHandle) -> StepAsideState {
    read(&app)
}

/// The manual-leave hint knobs: hold time before the hide, and the resume accelerator to name.
#[derive(Clone, Debug, PartialEq, Eq)]
struct StepAsideHint {
    hint_ms: u64,
    accelerator: String,
}

/// `avatar.json → len_ux.step_aside_hint_ms`: integer 0…5000; anything else (missing, wrong type,
/// out of range) falls back to the 1500 ms default. 0 stays 0 (hint off, hide right away).
fn parse_hint_ms(avatar: Option<&Value>) -> u64 {
    avatar
        .and_then(|v| v.get("len_ux"))
        .and_then(|v| v.get("step_aside_hint_ms"))
        .and_then(Value::as_u64)
        .filter(|ms| *ms <= MAX_HINT_MS)
        .unwrap_or(DEFAULT_HINT_MS)
}

/// `hotkeys.json → len_step_aside_resume`: a string accelerator; missing/non-string/empty = off.
fn parse_resume_accelerator(hotkeys: Option<&Value>) -> String {
    hotkeys
        .and_then(|v| v.get("len_step_aside_resume"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

/// Where `configs/*.json` may sit: the bundled resource dir, then the repo checkout for dev runs
/// (the manifest path survives a different working directory).
fn config_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(resource) = app.path().resource_dir() {
        dirs.push(resource.join("configs"));
    }
    dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../configs"));
    dirs.push(PathBuf::from("configs"));
    dirs.push(PathBuf::from("../configs"));
    dirs
}

fn read_config(app: &AppHandle, file: &str) -> Option<Value> {
    for dir in config_dirs(app) {
        let path = dir.join(file);
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            return Some(value);
        }
    }
    None
}

fn hint_settings(app: &AppHandle) -> StepAsideHint {
    let avatar = read_config(app, "avatar.json");
    let hotkeys = read_config(app, "hotkeys.json");
    StepAsideHint {
        hint_ms: parse_hint_ms(avatar.as_ref()),
        accelerator: parse_resume_accelerator(hotkeys.as_ref()),
    }
}

fn change(
    app: &AppHandle,
    apply: impl FnOnce(&mut StepAsideState),
) -> Result<StepAsideState, String> {
    let hold = app
        .try_state::<StepAsideHold>()
        .ok_or_else(|| "step aside is not set up".to_string())?;
    let (before, after) = {
        let mut state = hold
            .state
            .lock()
            .map_err(|_| "the step aside state is poisoned".to_string())?;
        let before = *state;
        apply(&mut state);
        (before, *state)
    };
    if before == after {
        return Ok(after);
    }
    let before_hidden = hidden(before);
    let after_hidden = hidden(after);
    // A manual leave shows the hint first (D27): the webview draws it on the step_aside event,
    // the hide waits hint_ms (when > 0) plus the usual 140 ms fade.
    let hint_ms = if !before_hidden && after_hidden && after.manual {
        let hint = hint_settings(app);
        log::info!("step_aside_hint accelerator={}", hint.accelerator);
        hint.hint_ms
    } else {
        0
    };
    log::info!(
        "step_aside_changed manual={} presentation={}",
        after.manual,
        after.presentation
    );
    if before_hidden == after_hidden {
        emit(app, after);
        return Ok(after);
    }
    // Only a hidden edge touches the generation, so a hold added while she is already away
    // cannot retire the hide this edge scheduled.
    let generation = hold.generation.fetch_add(1, Ordering::SeqCst) + 1;
    if after_hidden {
        emit(app, after);
        crate::tray::apply_stepped_aside(app, true);
        let delay = if hint_ms > 0 {
            hint_ms + LEAVE_MS
        } else {
            LEAVE_MS
        };
        schedule_hide(app, generation, delay);
    } else {
        show_pet_windows(app);
        crate::tray::apply_stepped_aside(app, false);
        emit(app, after);
    }
    Ok(after)
}

fn emit(app: &AppHandle, state: StepAsideState) {
    if let Err(error) = app.emit(EVENT, state) {
        log::warn!("step_aside_emit_failed error={error}");
    }
}

fn schedule_hide(app: &AppHandle, generation: u64, delay_ms: u64) {
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(delay_ms));
        let on_main = handle.clone();
        // The check and every hide run in one main-thread step, so no Resume can interleave.
        if let Err(error) = handle.run_on_main_thread(move || {
            let Some(hold) = on_main.try_state::<StepAsideHold>() else {
                return;
            };
            let current = hold.generation.load(Ordering::SeqCst);
            let state = *hold
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if should_hide(generation, current, state) {
                hide_character_windows(&on_main);
            }
        }) {
            log::warn!("step_aside_hide_run_failed error={error}");
        }
    });
}

/// Hides her windows in place: dock unlinked first, as a child window would show again otherwise.
fn hide_character_windows(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if is_pet(&label) {
            crate::window_dock::unlink_for_hide(&window);
        } else if !is_companion(&label) {
            continue;
        }
        if let Err(error) = window.hide() {
            log::warn!("step_aside_hide_failed window={label} error={error}");
        }
    }
}

fn show_pet_windows(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if !is_pet(&label) {
            continue;
        }
        if let Err(error) = window.show() {
            log::warn!("step_aside_show_failed window={label} error={error}");
            continue;
        }
        crate::window_dock::relink_after_show(&window);
    }
}

fn is_pet(label: &str) -> bool {
    label == "main" || label.strip_prefix("pet-").is_some_and(|id| !id.is_empty())
}

fn is_companion(label: &str) -> bool {
    label == "message"
        || label.starts_with("message-")
        || label == "ask"
        || label.starts_with("ask-")
        || label == "character-menu"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn she_is_hidden_while_either_hold_is_on() {
        let state = |manual, presentation| StepAsideState {
            manual,
            presentation,
        };
        assert!(!hidden(state(false, false)));
        assert!(hidden(state(true, false)));
        assert!(hidden(state(false, true)));
        assert!(hidden(state(true, true)));
    }

    #[test]
    fn the_pet_window_matcher_takes_main_and_a_named_pet_window() {
        for label in ["main", "pet-x"] {
            assert!(is_pet(label), "{label} is her window");
        }
        for label in [
            "message",
            "message-a",
            "ask",
            "ask-a",
            "character-menu",
            "settings",
            "settings-a",
            "threads",
            "unified",
            "devtools",
            "petal",
            "pet-",
        ] {
            assert!(!is_pet(label), "{label} is not her window");
        }
    }

    #[test]
    fn the_companion_matcher_takes_only_her_floating_windows() {
        for label in ["message", "message-a", "ask", "ask-a", "character-menu"] {
            assert!(is_companion(label), "{label} is her companion");
        }
        for label in [
            "main",
            "pet-x",
            "settings",
            "settings-a",
            "threads",
            "unified",
            "devtools",
            "petal",
            "pet-",
        ] {
            assert!(!is_companion(label), "{label} is not her companion");
        }
    }

    #[test]
    fn a_delayed_hide_runs_only_for_the_state_it_was_scheduled_for() {
        let hidden = StepAsideState {
            manual: true,
            presentation: false,
        };
        let shown = StepAsideState::default();
        assert!(should_hide(3, 3, hidden));
        assert!(!should_hide(3, 4, hidden));
        assert!(!should_hide(3, 3, shown));
        assert!(!should_hide(3, 4, shown));
    }

    #[test]
    fn the_hint_duration_defaults_when_missing_or_out_of_range() {
        let avatar = |v: Value| parse_hint_ms(Some(&v));
        assert_eq!(parse_hint_ms(None), DEFAULT_HINT_MS);
        assert_eq!(avatar(serde_json::json!({})), DEFAULT_HINT_MS);
        assert_eq!(
            avatar(serde_json::json!({ "len_ux": { "step_aside_hint_ms": 1500 } })),
            1500
        );
        assert_eq!(
            avatar(serde_json::json!({ "len_ux": { "step_aside_hint_ms": 0 } })),
            0
        );
        assert_eq!(
            avatar(serde_json::json!({ "len_ux": { "step_aside_hint_ms": 5000 } })),
            5000
        );
        assert_eq!(
            avatar(serde_json::json!({ "len_ux": { "step_aside_hint_ms": -1 } })),
            DEFAULT_HINT_MS
        );
        assert_eq!(
            avatar(serde_json::json!({ "len_ux": { "step_aside_hint_ms": 5001 } })),
            DEFAULT_HINT_MS
        );
        assert_eq!(
            avatar(serde_json::json!({ "len_ux": { "step_aside_hint_ms": 1500.5 } })),
            DEFAULT_HINT_MS
        );
        assert_eq!(
            avatar(serde_json::json!({ "len_ux": { "step_aside_hint_ms": "1500" } })),
            DEFAULT_HINT_MS
        );
    }

    #[test]
    fn the_resume_accelerator_is_read_only_when_it_is_a_string() {
        assert_eq!(parse_resume_accelerator(None), "");
        assert_eq!(
            parse_resume_accelerator(Some(&serde_json::json!({}))),
            ""
        );
        assert_eq!(
            parse_resume_accelerator(Some(
                &serde_json::json!({ "len_step_aside_resume": "Ctrl+Alt+Shift+R" })
            )),
            "Ctrl+Alt+Shift+R"
        );
        assert_eq!(
            parse_resume_accelerator(Some(&serde_json::json!({ "len_step_aside_resume": "" }))),
            ""
        );
        assert_eq!(
            parse_resume_accelerator(Some(&serde_json::json!({ "len_step_aside_resume": 42 }))),
            ""
        );
    }
}
