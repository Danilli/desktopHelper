//! Len user config file: `<app_data_dir>/configs/user.json` (83 §1).
//!
//! The shipped `configs/*.json` live under Program Files and stay read-only; the user's overrides
//! live in the app data dir and are written atomically (tmp + rename). Before overwriting a broken
//! or newer-version file its previous content is copied to `user.json.bak`. Error strings never
//! carry paths or file contents.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use tauri::Manager;

const MAX_BYTES: usize = 64 * 1024;

fn user_config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("configs"))
        .map_err(|_| "storage unavailable".to_string())
}

fn user_config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(user_config_dir(app)?.join("user.json"))
}

/// Raw text of `user.json`, or `None` when the file does not exist yet.
#[tauri::command]
pub fn read_user_config(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = user_config_path(&app)?;
    match fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("read failed".to_string()),
    }
}

/// True when an existing file cannot be parsed or was written by an unsupported version; such a
/// file is backed up to `user.json.bak` before the new one replaces it.
fn needs_backup(text: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(value) => match value.get("version") {
            None => false,
            Some(v) => v.as_u64() != Some(1),
        },
        Err(_) => true,
    }
}

/// Validate and atomically replace `configs/user.json` (≤ 64 KB, UTF-8 JSON object).
#[tauri::command]
pub fn write_user_config(app: tauri::AppHandle, json: String) -> Result<(), String> {
    if json.len() > MAX_BYTES {
        return Err("user config too large".to_string());
    }
    match serde_json::from_str::<serde_json::Value>(&json) {
        Ok(serde_json::Value::Object(_)) => {}
        _ => return Err("user config must be a JSON object".to_string()),
    }
    let dir = user_config_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|_| "storage unavailable".to_string())?;
    let path = dir.join("user.json");
    if let Ok(existing) = fs::read_to_string(&path) {
        if needs_backup(&existing) {
            let _ = fs::write(dir.join("user.json.bak"), existing);
        }
    }
    let tmp = dir.join("user.json.tmp");
    {
        let mut file = fs::File::create(&tmp).map_err(|_| "write failed".to_string())?;
        file.write_all(json.as_bytes())
            .map_err(|_| "write failed".to_string())?;
        let _ = file.sync_all();
    }
    fs::rename(&tmp, &path).map_err(|_| "write failed".to_string())?;
    Ok(())
}
