//! Dance folder scanner with conservative GLB validation.
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::PathBuf;
use tauri::{command, AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DanceScanResult {
    pub folder: String,
    pub vrma_files: Vec<String>,
    pub audio_files: Vec<String>,
    pub skipped: Vec<SkippedDance>,
    pub clip_durations: HashMap<String, f64>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedDance {
    pub file: String,
    pub reason: String,
}

fn dances_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("dances");
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}
fn collect_files(
    dir: &PathBuf,
    vrma: &mut Vec<String>,
    audio: &mut Vec<String>,
    builtin_only: bool,
) {
    let Ok(items) = std::fs::read_dir(dir) else {
        return;
    };
    for item in items.flatten() {
        let path = item.path();
        if !path.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let stem = path
            .file_stem()
            .and_then(|x| x.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "vrma" && (!builtin_only || stem.starts_with("dance_")) {
            vrma.push(path.to_string_lossy().into_owned());
        }
        if !builtin_only && (ext == "mp3" || ext == "ogg") {
            audio.push(path.to_string_lossy().into_owned());
        }
    }
}
fn validate_vrma(path: &str) -> Result<Option<f64>, String> {
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut b = Vec::new();
    f.read_to_end(&mut b).map_err(|e| e.to_string())?;
    if b.len() < 20 || &b[0..4] != b"glTF" {
        return Err("invalid glTF magic".into());
    }
    let version = u32::from_le_bytes(b[4..8].try_into().unwrap());
    let len = u32::from_le_bytes(b[12..16].try_into().unwrap()) as usize;
    if version != 2 || b.len() < 20 + len || &b[16..20] != 0x4e4f534au32.to_le_bytes().as_slice() {
        return Err("invalid GLB JSON chunk".into());
    }
    let root: Value =
        serde_json::from_slice(&b[20..20 + len]).map_err(|e| format!("invalid JSON chunk: {e}"))?;
    let animation = root
        .get("animations")
        .and_then(Value::as_array)
        .and_then(|x| x.first())
        .ok_or("missing animations")?;
    let samplers = animation
        .get("samplers")
        .and_then(Value::as_array)
        .ok_or("missing samplers")?;
    let channels = animation
        .get("channels")
        .and_then(Value::as_array)
        .ok_or("missing channels")?;
    if samplers.is_empty() || channels.is_empty() {
        return Err("empty samplers/channels".into());
    }
    let mut duration: Option<f64> = None;
    // GLB BIN chunk following the JSON chunk (needed: dance_*.vrma accessors have no max).
    let mut bin: &[u8] = &[];
    if 20 + len + 8 <= b.len() {
        let bin_len = u32::from_le_bytes(b[20 + len..20 + len + 4].try_into().unwrap()) as usize;
        if 20 + len + 8 + bin_len <= b.len() && &b[20 + len + 4..20 + len + 8] == b"BIN\0" {
            bin = &b[20 + len + 8..20 + len + 8 + bin_len];
        }
    }
    for sampler in samplers {
        let Some(input) = sampler.get("input").and_then(Value::as_u64) else {
            continue;
        };
        if let Some(max) = input_max(&root, bin, input) {
            if max.is_finite() {
                duration = Some(duration.unwrap_or(0.0).max(max));
            }
        }
    }
    Ok(duration)
}

/// Max sample time for an input accessor: `max` if present, else read float32 data from BIN.
fn input_max(root: &Value, bin: &[u8], accessor_index: u64) -> Option<f64> {
    let acc = root
        .get("accessors")?
        .as_array()?
        .get(accessor_index as usize)?;
    if let Some(max) = acc
        .get("max")
        .and_then(Value::as_array)
        .and_then(|x| x.first())
        .and_then(Value::as_f64)
    {
        if max.is_finite() {
            return Some(max);
        }
    }
    if acc.get("componentType")?.as_u64()? != 5126 || acc.get("type")?.as_str()? != "SCALAR" {
        return None;
    }
    let bv_index = acc.get("bufferView")?.as_u64()?;
    let bv = root
        .get("bufferViews")?
        .as_array()?
        .get(bv_index as usize)?;
    if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
        return None;
    }
    let stride = bv.get("byteStride").and_then(Value::as_u64).unwrap_or(4) as usize;
    let base = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize
        + acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let count = acc.get("count")?.as_u64()? as usize;
    let mut max: f64 = 0.0;
    let mut any = false;
    for i in 0..count {
        let off = base + i * stride;
        if off + 4 > bin.len() {
            break;
        }
        let v = f32::from_le_bytes(bin[off..off + 4].try_into().ok()?) as f64;
        if v.is_finite() {
            max = max.max(v);
            any = true;
        }
    }
    any.then_some(max)
}
#[command]
pub fn scan_dances(app: AppHandle) -> Result<DanceScanResult, String> {
    let dir = dances_dir(&app)?;
    let folder = dir.to_string_lossy().into_owned();
    let mut vrma = Vec::new();
    let mut audio = Vec::new();
    collect_files(&dir, &mut vrma, &mut audio, false);
    let bundled = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("motions");
    collect_files(&bundled, &mut vrma, &mut audio, true);
    let mut skipped = Vec::new();
    let mut durations = HashMap::new();
    vrma.retain(|file| match validate_vrma(file) {
        Ok(d) => {
            if let Some(v) = d {
                durations.insert(file.clone(), v);
            }
            true
        }
        Err(reason) => {
            log::warn!("dance_skipped file={} reason={}", file, reason);
            skipped.push(SkippedDance {
                file: file.clone(),
                reason,
            });
            false
        }
    });
    vrma.sort();
    audio.sort();
    Ok(DanceScanResult {
        folder,
        vrma_files: vrma,
        audio_files: audio,
        skipped,
        clip_durations: durations,
    })
}
#[command]
pub fn open_dances_folder(app: AppHandle) -> Result<(), String> {
    let dir = dances_dir(&app)?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
