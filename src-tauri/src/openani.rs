//! OpenANI-1 producer host: lifecycle, NDJSON stdio, timeouts, pose validation (spec §3.4/§3.7).

use crate::process::tree::Tree;
use process_wrap::tokio::CommandWrap;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, Notify};

/// Protocol line cap (spec §3.7).
pub const MAX_LINE_BYTES: usize = 16 * 1024;
pub const MAX_ROTATIONS: usize = 55;
pub const MAX_FACE_CHANNELS: usize = 64;
pub const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
pub const SAMPLE_TIMEOUT: Duration = Duration::from_secs(2);
pub const STALE_FALLBACK: Duration = Duration::from_millis(1500);
pub const STOP_GRACE: Duration = Duration::from_millis(350);
pub const MAX_INVALID_STREAK: u32 = 5;
pub const STDERR_TAIL_LINES: usize = 20;
/// Rolling window of `openani_sample` Rust call durations exposed in `openani_status` (PERF-04).
pub const SAMPLE_LATENCY_RING: usize = 120;
/// Minimum spacing of the `openani_sample_stats` WARN snapshot behind `YUI_QADEBUG=1`.
pub const SAMPLE_STATS_WARN_INTERVAL: Duration = Duration::from_secs(60);

/// Humanoid joints the producer may send (VRM 1.0 names from three-vrm).
pub const SUPPORTED_BONES: &[&str] = &[
    "hips",
    "spine",
    "chest",
    "upperChest",
    "neck",
    "head",
    "leftEye",
    "rightEye",
    "jaw",
    "leftShoulder",
    "leftUpperArm",
    "leftLowerArm",
    "leftHand",
    "rightShoulder",
    "rightUpperArm",
    "rightLowerArm",
    "rightHand",
    "leftUpperLeg",
    "leftLowerLeg",
    "leftFoot",
    "leftToes",
    "rightUpperLeg",
    "rightLowerLeg",
    "rightFoot",
    "rightToes",
    "leftThumbMetacarpal",
    "leftThumbProximal",
    "leftThumbIntermediate",
    "leftThumbDistal",
    "leftIndexProximal",
    "leftIndexIntermediate",
    "leftIndexDistal",
    "leftMiddleProximal",
    "leftMiddleIntermediate",
    "leftMiddleDistal",
    "leftRingProximal",
    "leftRingIntermediate",
    "leftRingDistal",
    "leftLittleProximal",
    "leftLittleIntermediate",
    "leftLittleDistal",
    "rightThumbMetacarpal",
    "rightThumbProximal",
    "rightThumbIntermediate",
    "rightThumbDistal",
    "rightIndexProximal",
    "rightIndexIntermediate",
    "rightIndexDistal",
    "rightMiddleProximal",
    "rightMiddleIntermediate",
    "rightMiddleDistal",
    "rightRingProximal",
    "rightRingIntermediate",
    "rightRingDistal",
    "rightLittleProximal",
    "rightLittleIntermediate",
    "rightLittleDistal",
];

/// Environment variables a producer child keeps (spec §3.3).
pub const ENV_ALLOWLIST: &[&str] = &[
    "PATH",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "LANG",
    "LC_ALL",
    "VIRTUAL_ENV",
    "HF_TOKEN",
    "OPENANI_HF_REPO",
    "HF_ENDPOINT",
    "CUDA_VISIBLE_DEVICES",
];

pub fn supported() -> &'static [&'static str] {
    SUPPORTED_BONES
}

pub fn is_supported_bone(name: &str) -> bool {
    SUPPORTED_BONES.contains(&name)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct PoseFrame {
    pub time_ms: u64,
    pub rotations: HashMap<String, [f64; 4]>,
    pub face: HashMap<String, f64>,
    pub support: f64,
    pub hem_contact: bool,
    pub received_at_ms: u64,
}

/// Validates one producer `pose` line against the expected sample time (spec §3.4).
/// Returns the frame with normalized quaternions and clamped face weights.
pub fn decode_pose_line(
    line: &str,
    expected_time_ms: u64,
    received_at_ms: u64,
) -> Result<PoseFrame, String> {
    if line.len() > MAX_LINE_BYTES {
        return Err("line too long".into());
    }
    let value: serde_json::Value =
        serde_json::from_str(line).map_err(|_| "invalid json".to_string())?;
    let obj = value
        .as_object()
        .ok_or_else(|| "not an object".to_string())?;
    if obj.get("type").and_then(|v| v.as_str()) != Some("pose") {
        return Err("not a pose".into());
    }
    let time_ms = obj
        .get("time_ms")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "missing time_ms".to_string())?;
    if time_ms != expected_time_ms {
        return Err("time_ms mismatch".into());
    }

    let rotations_obj = obj
        .get("rotations")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "missing rotations".to_string())?;
    if rotations_obj.len() > MAX_ROTATIONS {
        return Err("too many rotations".into());
    }
    let mut rotations = HashMap::with_capacity(rotations_obj.len());
    for (name, raw) in rotations_obj {
        if !is_supported_bone(name) {
            return Err(format!("unsupported bone {name}"));
        }
        let arr = raw
            .as_array()
            .ok_or_else(|| "rotation not array".to_string())?;
        if arr.len() != 4 {
            return Err("rotation length".into());
        }
        let mut q = [0.0f64; 4];
        for (i, item) in arr.iter().enumerate() {
            let n = item
                .as_f64()
                .ok_or_else(|| "rotation not finite".to_string())?;
            if !n.is_finite() {
                return Err("rotation not finite".into());
            }
            q[i] = n;
        }
        let norm = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
        if !(0.99..=1.01).contains(&norm) || !norm.is_finite() {
            return Err("quaternion norm out of range".into());
        }
        for c in &mut q {
            *c /= norm;
        }
        rotations.insert(name.clone(), q);
    }

    let mut face = HashMap::new();
    if let Some(face_val) = obj.get("face") {
        let face_obj = face_val
            .as_object()
            .ok_or_else(|| "face not object".to_string())?;
        if face_obj.len() > MAX_FACE_CHANNELS {
            return Err("too many face channels".into());
        }
        for (channel, raw) in face_obj {
            let w = raw
                .as_f64()
                .ok_or_else(|| "face weight not a number".to_string())?;
            if !w.is_finite() {
                return Err("face weight not finite".into());
            }
            face.insert(channel.clone(), w.clamp(0.0, 1.0));
        }
    }

    let support = match obj.get("support") {
        Some(v) => {
            let s = v
                .as_f64()
                .ok_or_else(|| "support not a number".to_string())?;
            if !s.is_finite() || !(-1.0..=1.0).contains(&s) {
                return Err("support out of range".into());
            }
            s
        }
        None => 0.0,
    };
    let hem_contact = match obj.get("hem_contact") {
        Some(v) => v
            .as_bool()
            .ok_or_else(|| "hem_contact not bool".to_string())?,
        None => false,
    };

    Ok(PoseFrame {
        time_ms,
        rotations,
        face,
        support,
        hem_contact,
        received_at_ms,
    })
}

#[derive(Clone, Debug, Serialize)]
pub struct ReadyInfo {
    pub face: bool,
    pub gestures: Vec<String>,
}

/// Parses a `ready` message; `Err` means the producer reported a malformed ready or error.
pub fn decode_ready_line(line: &str) -> Result<ReadyInfo, String> {
    if line.len() > MAX_LINE_BYTES {
        return Err("line too long".into());
    }
    let value: serde_json::Value =
        serde_json::from_str(line).map_err(|_| "invalid json".to_string())?;
    let obj = value
        .as_object()
        .ok_or_else(|| "not an object".to_string())?;
    match obj.get("type").and_then(|v| v.as_str()) {
        Some("ready") => {
            if obj.get("version").and_then(|v| v.as_u64()) != Some(1) {
                return Err("unsupported protocol version".into());
            }
            let gestures = obj
                .get("gestures")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|g| g.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            Ok(ReadyInfo {
                face: obj.get("face").and_then(|v| v.as_bool()).unwrap_or(false),
                gestures,
            })
        }
        Some("error") => {
            let reason = obj
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("producer error");
            Err(reason.to_string())
        }
        _ => Err("not a ready message".into()),
    }
}

/// Expands `{avatar}` in an argument list; other text is untouched.
pub fn expand_args(args: &[String], avatar: &Path) -> Vec<String> {
    let avatar_text = avatar.to_string_lossy();
    args.iter()
        .map(|a| a.replace("{avatar}", &avatar_text))
        .collect()
}

/// Resolves a logical `/vrms/<name>` path to the user app-data folder, then bundled resources.
pub fn resolve_avatar_path(
    avatar: &str,
    app_data_vrms: Option<&Path>,
    resource_vrms: Option<&Path>,
) -> Result<PathBuf, String> {
    if avatar.is_empty() {
        return Err("avatar path is empty".into());
    }
    let logical = avatar.strip_prefix('/').unwrap_or(avatar);
    if let Some(name) = logical
        .strip_prefix("vrms/")
        .or_else(|| logical.strip_prefix("vrms\\"))
    {
        if let Some(dir) = app_data_vrms {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
        if let Some(dir) = resource_vrms {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
        return Err("avatar file not found".into());
    }
    let path = PathBuf::from(avatar);
    if !path.is_file() {
        return Err("avatar file not found".into());
    }
    Ok(path)
}

/// Builds the child command without a shell, with the allowlisted environment only.
pub fn build_command(
    program: &str,
    args: &[String],
    env: &HashMap<String, String>,
) -> Result<CommandWrap, String> {
    if program.trim().is_empty() {
        return Err("program is not set".into());
    }
    let program_path = Path::new(program);
    if program_path.components().count() > 1 && !program_path.is_file() {
        return Err("program not found".into());
    }
    Ok(CommandWrap::with_new(program, move |c| {
        c.args(args)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for key in ENV_ALLOWLIST {
            if let Some(value) = env.get(*key).cloned().or_else(|| std::env::var(key).ok()) {
                c.env(key, value);
            }
        }
    }))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HostStateKind {
    Off,
    Starting,
    Ready,
    Degraded,
    Error,
}

impl HostStateKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            HostStateKind::Off => "off",
            HostStateKind::Starting => "starting",
            HostStateKind::Ready => "ready",
            HostStateKind::Degraded => "degraded",
            HostStateKind::Error => "error",
        }
    }
}

struct HostState {
    state: HostStateKind,
    session_id: Option<String>,
    reason: Option<String>,
    stderr_tail: VecDeque<String>,
    ready_ms: Option<u64>,
    bones_accepted: Option<usize>,
    gestures: Vec<String>,
    face: bool,
    last_pose: Option<PoseFrame>,
    last_pose_at: Option<Instant>,
    sample_state: serde_json::Value,
    pending_time: Option<u64>,
    pending_since: Option<Instant>,
    queued_time: Option<u64>,
    invalid_streak: u32,
    tx: Option<mpsc::UnboundedSender<String>>,
    tree: Option<Tree>,
    stopping: Option<Arc<AtomicBool>>,
    exit_notify: Option<Arc<Notify>>,
    started_at: Option<Instant>,
    /// Durations (ms) of the last `SAMPLE_LATENCY_RING` Rust `openani_sample` calls (PERF-04).
    sample_latency: VecDeque<f64>,
    sample_latency_warned_at: Option<Instant>,
}

/// Summary of the `openani_sample` Rust time ring, same shape as the renderer `TimingSummary`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct SampleLatencySummary {
    n: usize,
    avg_ms: f64,
    p50_ms: f64,
    p95_ms: f64,
    max_ms: f64,
}

impl HostState {
    fn new() -> Self {
        Self {
            state: HostStateKind::Off,
            session_id: None,
            reason: None,
            stderr_tail: VecDeque::new(),
            ready_ms: None,
            bones_accepted: None,
            gestures: Vec::new(),
            face: false,
            last_pose: None,
            last_pose_at: None,
            sample_state: serde_json::json!({
                "pose": "Front", "activity": "Idle", "reaction": "Neutral", "contact": null
            }),
            pending_time: None,
            pending_since: None,
            queued_time: None,
            invalid_streak: 0,
            tx: None,
            tree: None,
            stopping: None,
            exit_notify: None,
            started_at: None,
            sample_latency: VecDeque::with_capacity(SAMPLE_LATENCY_RING),
            sample_latency_warned_at: None,
        }
    }

    fn clear_session(&mut self) {
        self.tx = None;
        self.tree = None;
        self.stopping = None;
        self.exit_notify = None;
        self.session_id = None;
        self.pending_time = None;
        self.pending_since = None;
        self.queued_time = None;
        self.last_pose = None;
        self.last_pose_at = None;
    }

    /// Body of `openani_sample` (called with the host lock held): updates the producer state and
    /// returns the cached last pose without waiting for the producer.
    fn sample_locked(&mut self, time_ms: u64, state: serde_json::Value) -> SampleResponse {
        self.sample_state = state;
        if !matches!(
            self.state,
            HostStateKind::Ready | HostStateKind::Degraded | HostStateKind::Starting
        ) {
            return SampleResponse {
                pose: None,
                age_ms: 0,
            };
        }
        if self.state == HostStateKind::Starting {
            return SampleResponse {
                pose: None,
                age_ms: 0,
            };
        }
        if self.pending_time.is_some() {
            self.queued_time = Some(time_ms);
        } else {
            // Try to send immediately.
            if let Some(tx) = &self.tx {
                let line = sample_line(time_ms, &self.sample_state);
                if tx.send(line).is_ok() {
                    self.pending_time = Some(time_ms);
                    self.pending_since = Some(Instant::now());
                }
            }
        }
        match (&self.last_pose, self.last_pose_at) {
            (Some(pose), Some(at)) => SampleResponse {
                pose: Some(pose.clone()),
                age_ms: at.elapsed().as_millis() as u64,
            },
            _ => SampleResponse {
                pose: None,
                age_ms: 0,
            },
        }
    }

    /// Records one Rust `openani_sample` call duration; returns a snapshot when the 60 s WARN
    /// interval has elapsed so the caller can log it after unlocking.
    fn record_sample_latency(&mut self, ms: f64) -> Option<SampleLatencySummary> {
        if ms.is_finite() {
            if self.sample_latency.len() >= SAMPLE_LATENCY_RING {
                self.sample_latency.pop_front();
            }
            self.sample_latency.push_back(ms);
        }
        let due = self
            .sample_latency_warned_at
            .map_or(true, |at| at.elapsed() >= SAMPLE_STATS_WARN_INTERVAL);
        if !due || self.sample_latency.is_empty() {
            return None;
        }
        self.sample_latency_warned_at = Some(Instant::now());
        Some(summarize_latency(&self.sample_latency))
    }
}

fn round3(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

/// Nearest-rank percentile over a sorted slice (same definition as `src/renderer/qa-stats.ts`).
fn percentile_ms(sorted: &[f64], p: f64) -> f64 {
    let rank = ((p * sorted.len() as f64).ceil() as usize).saturating_sub(1);
    round3(sorted[rank.min(sorted.len() - 1)])
}

fn summarize_latency(samples: &VecDeque<f64>) -> SampleLatencySummary {
    let mut values: Vec<f64> = samples.iter().copied().filter(|v| v.is_finite()).collect();
    if values.is_empty() {
        return SampleLatencySummary {
            n: 0,
            avg_ms: 0.0,
            p50_ms: 0.0,
            p95_ms: 0.0,
            max_ms: 0.0,
        };
    }
    values.sort_by(|a, b| a.total_cmp(b));
    let n = values.len();
    let avg = values.iter().sum::<f64>() / n as f64;
    SampleLatencySummary {
        n,
        avg_ms: round3(avg),
        p50_ms: percentile_ms(&values, 0.5),
        p95_ms: percentile_ms(&values, 0.95),
        max_ms: round3(*values.last().unwrap_or(&0.0)),
    }
}

/// The parameters of the most recent `start` attempt, kept so `openani_retry` can replay them.
#[derive(Clone)]
struct StoredStart {
    avatar_path: String,
    bones: Vec<String>,
    program: String,
    args: Vec<String>,
    env: HashMap<String, String>,
}

#[derive(Clone)]
pub struct OpenaniHost {
    inner: Arc<Mutex<HostState>>,
    counter: Arc<AtomicU64>,
    last_start: Arc<Mutex<Option<StoredStart>>>,
}

static HOST: OnceLock<Arc<OpenaniHost>> = OnceLock::new();

pub fn host() -> Arc<OpenaniHost> {
    HOST.get_or_init(|| {
        Arc::new(OpenaniHost {
            inner: Arc::new(Mutex::new(HostState::new())),
            counter: Arc::new(AtomicU64::new(1)),
            last_start: Arc::new(Mutex::new(None)),
        })
    })
    .clone()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sample_line(time_ms: u64, state: &serde_json::Value) -> String {
    serde_json::json!({ "type": "sample", "time_ms": time_ms, "state": state }).to_string()
}

impl OpenaniHost {
    /// Starts a new producer session; an existing session is stopped first.
    pub async fn start(
        &self,
        avatar_path: &str,
        bones: &[String],
        program: &str,
        args: &[String],
        env: &HashMap<String, String>,
        app_data_vrms: Option<&Path>,
        resource_vrms: Option<&Path>,
    ) -> Result<(String, HostStateKind), String> {
        // Remember the last start parameters so a retry can replay them verbatim.
        {
            let mut last = self.last_start.lock().unwrap();
            *last = Some(StoredStart {
                avatar_path: avatar_path.to_string(),
                bones: bones.to_vec(),
                program: program.to_string(),
                args: args.to_vec(),
                env: env.clone(),
            });
        }
        let resolved_avatar = match resolve_avatar_path(avatar_path, app_data_vrms, resource_vrms) {
            Ok(p) => p,
            Err(e) => {
                let mut st = self.inner.lock().unwrap();
                st.state = HostStateKind::Error;
                st.reason = Some(e.clone());
                return Err(e);
            }
        };
        self.stop_current(None).await;

        let expanded = expand_args(args, &resolved_avatar);
        let wrapped = match build_command(program, &expanded, env) {
            Ok(cmd) => cmd,
            Err(e) => {
                let mut st = self.inner.lock().unwrap();
                st.state = HostStateKind::Error;
                st.reason = Some(e.clone());
                return Err(e);
            }
        };
        let (mut child, tree) = match Tree::start(wrapped) {
            Ok(v) => v,
            Err(e) => {
                let reason = format!("spawn failed: {e}");
                let mut st = self.inner.lock().unwrap();
                st.state = HostStateKind::Error;
                st.reason = Some(reason.clone());
                return Err(reason);
            }
        };

        let stdin = child.stdin().take();
        let stdout = child.stdout().take();
        let stderr = child.stderr().take();
        let filtered: Vec<String> = bones
            .iter()
            .filter(|b| is_supported_bone(b))
            .cloned()
            .collect();
        let count = filtered.len();
        let seq = self.counter.fetch_add(1, Ordering::SeqCst);
        let session_id = format!("openani-{}-{}", now_ms(), seq);
        let (tx, rx) = mpsc::unbounded_channel::<String>();
        let stopping = Arc::new(AtomicBool::new(false));
        let exit_notify = Arc::new(Notify::new());
        {
            let mut st = self.inner.lock().unwrap();
            st.clear_session();
            st.state = HostStateKind::Starting;
            st.reason = None;
            st.stderr_tail.clear();
            st.ready_ms = None;
            st.gestures.clear();
            st.face = false;
            st.invalid_streak = 0;
            st.bones_accepted = Some(count);
            st.session_id = Some(session_id.clone());
            st.tx = Some(tx.clone());
            st.tree = Some(tree.clone());
            st.stopping = Some(stopping.clone());
            st.exit_notify = Some(exit_notify.clone());
            st.started_at = Some(Instant::now());
        }

        // stdin writer
        if let Some(stdin) = stdin {
            let rx = rx;
            tokio::spawn(async move {
                let mut stdin = stdin;
                let mut rx = rx;
                while let Some(line) = rx.recv().await {
                    if stdin.write_all(line.as_bytes()).await.is_err()
                        || stdin.write_all(b"\n").await.is_err()
                        || stdin.flush().await.is_err()
                    {
                        break;
                    }
                }
            });
        }
        let _ = tx.send(
            serde_json::json!({ "type": "init", "version": 1, "bones": filtered }).to_string(),
        );

        let host = self.clone();
        if let Some(stderr) = stderr {
            let host = host.clone();
            let id = session_id.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let text = line.trim_end_matches(['\r', '\n']).to_string();
                            if text.len() > 2000 {
                                // keep the tail of a single long stderr line
                                let mut cut = text.len().saturating_sub(2000);
                                while !text.is_char_boundary(cut) {
                                    cut += 1;
                                }
                                host.push_stderr(&id, text[cut..].to_string());
                            } else {
                                host.push_stderr(&id, text);
                            }
                        }
                    }
                }
            });
        }
        if let Some(stdout) = stdout {
            let host = host.clone();
            let id = session_id.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match reader.read_until(b'\n', &mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let line = String::from_utf8_lossy(&buf)
                                .trim_end_matches(['\r', '\n'])
                                .to_string();
                            host.on_stdout_line(&id, &line);
                        }
                    }
                }
                host.on_reader_closed(&id);
            });
        }

        // process exit watcher
        {
            let host = host.clone();
            let id = session_id.clone();
            let stopping = stopping.clone();
            let notify = exit_notify.clone();
            tauri::async_runtime::spawn(async move {
                let reason = match child.inner_mut().wait().await {
                    Ok(status) => status
                        .code()
                        .map_or_else(|| status.to_string(), |c| format!("exit code {c}")),
                    Err(e) => e.to_string(),
                };
                if !stopping.load(Ordering::SeqCst) {
                    host.on_process_exit(&id, reason);
                }
                notify.notify_waiters();
            });
        }

        // startup timeout (60 s)
        {
            let host = host.clone();
            let id = session_id.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(STARTUP_TIMEOUT).await;
                let expired = {
                    let st = host.inner.lock().unwrap();
                    st.session_id.as_deref() == Some(id.as_str())
                        && st.state == HostStateKind::Starting
                };
                if expired {
                    host.fail_session(&id, "startup timeout").await;
                }
            });
        }

        // sample timeout / stale watchdog
        {
            let host = host.clone();
            let id = session_id.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    if !host.watchdog_check(&id) {
                        break;
                    }
                }
            });
        }
        Ok((session_id, HostStateKind::Starting))
    }

    /// Replays the most recent `start` call with its original parameters.
    pub async fn retry(
        &self,
        app_data_vrms: Option<&Path>,
        resource_vrms: Option<&Path>,
    ) -> Result<(String, HostStateKind), String> {
        let stored = self
            .last_start
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "no previous start to retry".to_string())?;
        self.start(
            &stored.avatar_path,
            &stored.bones,
            &stored.program,
            &stored.args,
            &stored.env,
            app_data_vrms,
            resource_vrms,
        )
        .await
    }

    fn push_stderr(&self, id: &str, line: String) {
        let mut st = self.inner.lock().unwrap();
        if st.session_id.as_deref() != Some(id) {
            return;
        }
        if st.stderr_tail.len() >= STDERR_TAIL_LINES {
            st.stderr_tail.pop_front();
        }
        st.stderr_tail.push_back(line);
    }

    fn on_stdout_line(&self, id: &str, line: &str) {
        if line.trim().is_empty() {
            return;
        }
        let mut notify_ready = false;
        {
            let mut st = self.inner.lock().unwrap();
            if st.session_id.as_deref() != Some(id) {
                return;
            }
            if line.len() > MAX_LINE_BYTES {
                let looks_like_json = line.trim_start().starts_with('{');
                self.note_invalid_locked(&mut st);
                if looks_like_json {
                    self.release_pending_after_invalid(&mut st);
                }
                return;
            }
            let value: serde_json::Value = match serde_json::from_str(line) {
                Ok(v) => v,
                Err(_) => {
                    let looks_like_json = line.trim_start().starts_with('{');
                    self.note_invalid_locked(&mut st);
                    if looks_like_json {
                        self.release_pending_after_invalid(&mut st);
                    }
                    return;
                }
            };
            match value.get("type").and_then(|v| v.as_str()) {
                Some("ready") => match decode_ready_line(line) {
                    Ok(ready) => {
                        st.state = HostStateKind::Ready;
                        st.reason = None;
                        st.face = ready.face;
                        st.gestures = ready.gestures;
                        st.ready_ms = st.started_at.map(|t| t.elapsed().as_millis() as u64);
                        st.invalid_streak = 0;
                        notify_ready = true;
                    }
                    Err(e) => {
                        st.state = HostStateKind::Error;
                        st.reason = Some(e);
                    }
                },
                Some("pose") => {
                    let expected = st.pending_time;
                    let received = now_ms();
                    match expected {
                        None => {
                            self.note_invalid_locked(&mut st);
                        }
                        Some(expected_ms) => match decode_pose_line(line, expected_ms, received) {
                            Ok(frame) => {
                                st.invalid_streak = 0;
                                st.last_pose = Some(frame);
                                st.last_pose_at = Some(Instant::now());
                                st.pending_time = None;
                                st.pending_since = None;
                                if st.state == HostStateKind::Degraded {
                                    st.state = HostStateKind::Ready;
                                    st.reason = None;
                                }
                                self.pump_sample_locked(&mut st);
                            }
                            Err(e) => {
                                self.note_invalid_locked(&mut st);
                                if st.invalid_streak >= MAX_INVALID_STREAK {
                                    st.state = HostStateKind::Error;
                                    st.reason = Some(format!("invalid frames: {e}"));
                                } else {
                                    self.release_pending_after_invalid(&mut st);
                                }
                            }
                        },
                    }
                }
                Some(_) => {}
                None => {
                    self.note_invalid_locked(&mut st);
                    self.release_pending_after_invalid(&mut st);
                }
            }
        }
        if notify_ready {
            // Nothing else to do: the renderer polls status/sample.
        }
    }

    fn note_invalid_locked(&self, st: &mut HostState) {
        st.invalid_streak += 1;
        if st.invalid_streak >= MAX_INVALID_STREAK && st.state != HostStateKind::Error {
            st.state = HostStateKind::Error;
            st.reason = Some("too many invalid frames".into());
            if let Some(flag) = &st.stopping {
                flag.store(true, Ordering::SeqCst);
            }
            if let Some(tx) = &st.tx {
                let _ = tx.send("{\"type\":\"stop\"}".to_string());
            }
            if let Some(tree) = &st.tree {
                tree.kill();
            }
        }
    }

    /// Frees the in-flight sample after an invalid frame that was the producer's reply to it.
    /// The producer answers one line per request, so an invalid pose still consumed the request;
    /// without this the next sample stayed queued forever and the 5-invalid breaker could never
    /// trip (INT-06/INT-19: malformed poses wedged the session in `degraded` until Retry).
    fn release_pending_after_invalid(&self, st: &mut HostState) {
        if st.state == HostStateKind::Error || st.pending_time.is_none() {
            return;
        }
        st.pending_time = None;
        st.pending_since = None;
        self.pump_sample_locked(st);
    }

    fn on_reader_closed(&self, id: &str) {
        let mut st = self.inner.lock().unwrap();
        if st.session_id.as_deref() == Some(id)
            && matches!(st.state, HostStateKind::Ready | HostStateKind::Degraded)
        {
            st.state = HostStateKind::Error;
            st.reason = Some("producer closed stdout".into());
        }
    }

    fn on_process_exit(&self, id: &str, reason: String) {
        let mut st = self.inner.lock().unwrap();
        if st.session_id.as_deref() != Some(id) {
            return;
        }
        st.state = HostStateKind::Error;
        st.reason = Some(reason);
        st.tx = None;
        st.tree = None;
        st.pending_time = None;
        st.pending_since = None;
        st.queued_time = None;
    }

    /// Synchronous watchdog tick: degrades Ready on a sample timeout or stale pose.
    /// Returns false when the session id no longer matches (the loop should exit).
    fn watchdog_check(&self, id: &str) -> bool {
        let mut st = self.inner.lock().unwrap();
        if st.session_id.as_deref() != Some(id) {
            return false;
        }
        if let Some(since) = st.pending_since {
            if since.elapsed() >= SAMPLE_TIMEOUT && st.state == HostStateKind::Ready {
                // Keep pending_time: the producer answers samples strictly in order, so the late
                // pose still carries the pending time_ms. Clearing it let the next sample cross
                // the late one in flight and every following pose mismatched its time_ms,
                // cascading into "invalid frames: time_ms mismatch" (producer killed).
                st.state = HostStateKind::Degraded;
                st.reason = Some("sample timeout".into());
            }
        }
        if let Some(at) = st.last_pose_at {
            if at.elapsed() >= STALE_FALLBACK && st.state == HostStateKind::Ready {
                st.state = HostStateKind::Degraded;
                st.reason = Some("stale pose".into());
            }
        }
        self.pump_sample_locked(&mut st);
        true
    }

    /// Sends the latest queued sample when nothing is in flight.
    fn pump_sample_locked(&self, st: &mut HostState) {
        if !matches!(st.state, HostStateKind::Ready | HostStateKind::Degraded) {
            return;
        }
        if st.pending_time.is_some() {
            return;
        }
        let Some(time_ms) = st.queued_time.take() else {
            return;
        };
        let Some(tx) = &st.tx else { return };
        let line = sample_line(time_ms, &st.sample_state);
        if tx.send(line).is_ok() {
            st.pending_time = Some(time_ms);
            st.pending_since = Some(Instant::now());
        }
    }

    /// Stops the active session: `stop` message → close stdin → 350 ms grace → kill tree.
    pub async fn stop_current(&self, final_reason: Option<String>) {
        let (tx, tree, notify, stopping) = {
            let mut st = self.inner.lock().unwrap();
            if let Some(flag) = &st.stopping {
                flag.store(true, Ordering::SeqCst);
            }
            let tx = st.tx.take();
            let tree = st.tree.take();
            let notify = st.exit_notify.take();
            let stopping = st.stopping.take();
            st.pending_time = None;
            st.pending_since = None;
            st.queued_time = None;
            st.last_pose = None;
            st.last_pose_at = None;
            st.session_id = None;
            st.state = if final_reason.is_some() {
                HostStateKind::Error
            } else {
                HostStateKind::Off
            };
            st.reason = final_reason;
            (tx, tree, notify, stopping)
        };
        if let Some(tx) = tx {
            let _ = tx.send("{\"type\":\"stop\"}".to_string());
            // dropping tx closes the writer channel, which closes stdin
        }
        if let Some(notify) = notify {
            let _ = tokio::time::timeout(STOP_GRACE, notify.notified()).await;
        }
        if let Some(tree) = tree {
            tree.kill();
        }
        if let Some(flag) = stopping {
            flag.store(true, Ordering::SeqCst);
        }
    }

    async fn fail_session(&self, id: &str, reason: &str) {
        let matches = {
            let mut st = self.inner.lock().unwrap();
            if st.session_id.as_deref() == Some(id) {
                st.state = HostStateKind::Error;
                st.reason = Some(reason.to_string());
                true
            } else {
                false
            }
        };
        if matches {
            self.stop_current(Some(reason.to_string())).await;
        }
    }

    pub fn status(&self) -> StatusResponse {
        let st = self.inner.lock().unwrap();
        let latency = if st.sample_latency.is_empty() {
            None
        } else {
            Some(summarize_latency(&st.sample_latency))
        };
        StatusResponse {
            state: st.state.as_str().to_string(),
            session_id: st.session_id.clone(),
            reason: st.reason.clone(),
            stderr_tail: if st.stderr_tail.is_empty() {
                None
            } else {
                Some(st.stderr_tail.iter().cloned().collect())
            },
            ready_ms: st.ready_ms,
            bones_accepted: st.bones_accepted,
            gestures: if st.gestures.is_empty() {
                None
            } else {
                Some(st.gestures.clone())
            },
            face: Some(st.face),
            last_pose_age_ms: st.last_pose_at.map(|at| at.elapsed().as_millis() as u64),
            sample_p50_ms: latency.map(|s| s.p50_ms),
            sample_p95_ms: latency.map(|s| s.p95_ms),
        }
    }

    /// Non-blocking pull: returns the last valid pose and its age.
    pub fn sample(&self, time_ms: u64, state: serde_json::Value) -> SampleResponse {
        let started = Instant::now();
        let mut st = self.inner.lock().unwrap();
        let response = st.sample_locked(time_ms, state);
        // Rust-side command time (lock wait + state update + cached pose clone), PERF-04.
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        let warn_summary = st.record_sample_latency(elapsed_ms);
        drop(st);
        if let Some(s) = warn_summary {
            if qa_flag_from(std::env::var("YUI_QADEBUG").ok().as_deref()) {
                log::warn!(
                    "openani_sample_stats n={} avg_ms={:.3} p50_ms={:.3} p95_ms={:.3} max_ms={:.3}",
                    s.n,
                    s.avg_ms,
                    s.p50_ms,
                    s.p95_ms,
                    s.max_ms
                );
            }
        }
        response
    }

    pub fn send_line(&self, session_id: &str, line: String) -> bool {
        let st = self.inner.lock().unwrap();
        if st.session_id.as_deref() != Some(session_id) {
            return false;
        }
        if !matches!(st.state, HostStateKind::Ready | HostStateKind::Degraded) {
            return false;
        }
        let Some(tx) = &st.tx else { return false };
        tx.send(line).is_ok()
    }

    /// Blocking shutdown for the app exit hook.
    pub fn shutdown_blocking(&self) {
        tauri::async_runtime::block_on(self.stop_current(None));
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct StartResponse {
    pub session_id: String,
    pub state: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct StatusResponse {
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stderr_tail: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ready_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bones_accepted: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gestures: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub face: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_pose_age_ms: Option<u64>,
    /// p50 / p95 of the last 120 Rust `openani_sample` calls in ms (PERF-04, AC-P8).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_p50_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_p95_ms: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SampleResponse {
    pub pose: Option<PoseFrame>,
    pub age_ms: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct AcceptedResponse {
    pub accepted: bool,
}

#[tauri::command]
pub async fn openani_start(
    app: tauri::AppHandle,
    avatar_path: String,
    bones: Vec<String>,
    program: String,
    args: Vec<String>,
    env: Option<HashMap<String, String>>,
) -> Result<StartResponse, String> {
    use tauri::Manager;
    let app_data_vrms = app.path().app_data_dir().ok().map(|d| d.join("vrms"));
    let resource_vrms = app.path().resource_dir().ok().map(|d| d.join("vrms"));
    let host = host();
    let (session_id, state) = host
        .start(
            &avatar_path,
            &bones,
            &program,
            &args,
            &env.unwrap_or_default(),
            app_data_vrms.as_deref(),
            resource_vrms.as_deref(),
        )
        .await?;
    Ok(StartResponse {
        session_id,
        state: state.as_str().to_string(),
    })
}

#[tauri::command]
pub async fn openani_retry(app: tauri::AppHandle) -> Result<StartResponse, String> {
    use tauri::Manager;
    let app_data_vrms = app.path().app_data_dir().ok().map(|d| d.join("vrms"));
    let resource_vrms = app.path().resource_dir().ok().map(|d| d.join("vrms"));
    let host = host();
    let (session_id, state) = host
        .retry(app_data_vrms.as_deref(), resource_vrms.as_deref())
        .await?;
    Ok(StartResponse {
        session_id,
        state: state.as_str().to_string(),
    })
}

#[tauri::command]
pub async fn openani_stop(session_id: String) -> Result<serde_json::Value, String> {
    let host = host();
    let matches = {
        let st = host.inner.lock().unwrap();
        st.session_id.as_deref() == Some(session_id.as_str())
    };
    if matches {
        host.stop_current(None).await;
    }
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
pub fn openani_status() -> StatusResponse {
    host().status()
}

/// QA flag for the RDP stand: `YUI_QADEBUG=1` (set in the environment before YUI starts) makes
/// the webview write an `openani_qastat` warn line every 3 s; unset keeps normal builds quiet.
#[tauri::command]
pub fn openani_qa_enabled() -> bool {
    qa_flag_from(std::env::var("YUI_QADEBUG").ok().as_deref())
}

/// Parses the QA flag value: 1/true/yes/on (case-insensitive, trimmed) enables it.
pub fn qa_flag_from(value: Option<&str>) -> bool {
    matches!(
        value.map(|v| v.trim().to_ascii_lowercase()).as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

#[tauri::command]
pub fn openani_sample(time_ms: u64, state: serde_json::Value) -> SampleResponse {
    host().sample(time_ms, state)
}

#[tauri::command]
pub fn openani_gesture(
    session_id: String,
    name: String,
    start_ms: u64,
    duration_sec: f64,
) -> AcceptedResponse {
    if name.trim().is_empty() || !duration_sec.is_finite() {
        return AcceptedResponse { accepted: false };
    }
    let line = serde_json::json!({
        "type": "gesture",
        "name": name,
        "start_ms": start_ms,
        "duration_sec": duration_sec,
    })
    .to_string();
    AcceptedResponse {
        accepted: host().send_line(&session_id, line),
    }
}

#[tauri::command]
pub fn openani_speech(
    session_id: String,
    wav_path: String,
    start_ms: u64,
    wav_base64: Option<String>,
) -> AcceptedResponse {
    use base64::Engine as _;
    let resolved_path = if let Some(encoded) = wav_base64.filter(|s| !s.trim().is_empty()) {
        // TTS audio arrives as bytes in the webview: write it to a temp `openani-speech-*.wav`
        // (the name pattern the producer deletes after reading) and forward that path.
        let payload = encoded.rsplit(',').next().unwrap_or(&encoded).trim();
        let bytes = match base64::engine::general_purpose::STANDARD.decode(payload) {
            Ok(b) => b,
            Err(_) => return AcceptedResponse { accepted: false },
        };
        let file = std::env::temp_dir().join(format!(
            "openani-speech-{}-{}.wav",
            std::process::id(),
            now_ms()
        ));
        if std::fs::write(&file, bytes).is_err() {
            return AcceptedResponse { accepted: false };
        }
        file.to_string_lossy().to_string()
    } else {
        if wav_path.trim().is_empty() {
            return AcceptedResponse { accepted: false };
        }
        wav_path
    };
    let line = serde_json::json!({
        "type": "speech",
        "wav_path": resolved_path,
        "start_ms": start_ms,
    })
    .to_string();
    AcceptedResponse {
        accepted: host().send_line(&session_id, line),
    }
}

#[tauri::command]
pub fn openani_clear_speech(session_id: String) -> AcceptedResponse {
    let line = serde_json::json!({ "type": "speech_clear" }).to_string();
    AcceptedResponse {
        accepted: host().send_line(&session_id, line),
    }
}

/// Stops the producer before the app exits (spec §3.8).
pub fn on_run_event(_app: &tauri::AppHandle, event: &tauri::RunEvent) {
    if !matches!(event, tauri::RunEvent::Exit) {
        return;
    }
    if HOST.get().is_some() {
        host().shutdown_blocking();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pose_json(over: serde_json::Value) -> String {
        let mut base = serde_json::json!({
            "type": "pose",
            "time_ms": 250u64,
            "rotations": { "spine": [0.0, 0.0, 0.0, 1.0] },
            "face": { "eyeBlinkLeft": 0.02 },
            "support": 0.0,
            "hem_contact": false
        });
        if let serde_json::Value::Object(extra) = over {
            for (k, v) in extra {
                base[k] = v;
            }
        }
        base.to_string()
    }

    #[test]
    fn valid_pose_is_parsed_and_normalized() {
        let frame = decode_pose_line(&pose_json(serde_json::json!({})), 250, 42).unwrap();
        assert_eq!(frame.time_ms, 250);
        assert_eq!(frame.received_at_ms, 42);
        assert_eq!(frame.rotations.get("spine"), Some(&[0.0, 0.0, 0.0, 1.0]));
        assert_eq!(frame.face.get("eyeBlinkLeft"), Some(&0.02));
        assert!(!frame.hem_contact);
    }

    #[test]
    fn wrong_type_and_bad_json_are_rejected_without_panicking() {
        assert!(decode_pose_line("{\"type\":\"ready\",\"version\":1}", 250, 1).is_err());
        assert!(decode_pose_line("", 250, 1).is_err());
        assert!(decode_pose_line("not json", 250, 1).is_err());
    }

    #[test]
    fn time_ms_must_match_exactly() {
        assert!(decode_pose_line(&pose_json(serde_json::json!({"time_ms": 251})), 250, 1).is_err());
        assert!(decode_pose_line(&pose_json(serde_json::json!({"time_ms": 0})), 250, 1).is_err());
        assert!(decode_pose_line(&pose_json(serde_json::json!({"time_ms": 250})), 250, 1).is_ok());
    }

    #[test]
    fn at_most_55_rotations() {
        let mut rotations = serde_json::Map::new();
        for name in SUPPORTED_BONES.iter().take(55) {
            rotations.insert((*name).to_string(), serde_json::json!([0.0, 0.0, 0.0, 1.0]));
        }
        assert!(decode_pose_line(
            &pose_json(serde_json::json!({"rotations": rotations})),
            250,
            1
        )
        .is_ok());
        let mut too_many = rotations.clone();
        let extra = SUPPORTED_BONES.get(55).copied().unwrap_or("spine");
        too_many.insert(extra.to_string(), serde_json::json!([0.0, 0.0, 0.0, 1.0]));
        // If a duplicate key replaced an entry, pad to 56 distinct ones when available.
        assert!(
            decode_pose_line(
                &pose_json(serde_json::json!({"rotations": too_many})),
                250,
                1
            )
            .is_err()
                || SUPPORTED_BONES.len() < 56
        );
    }

    #[test]
    fn unknown_bones_are_rejected_and_known_fingers_accepted() {
        for name in ["leftThumbMetacarpal", "upperChest", "leftLittleDistal"] {
            let mut rotations = serde_json::Map::new();
            rotations.insert(name.to_string(), serde_json::json!([0.0, 0.0, 0.0, 1.0]));
            assert!(decode_pose_line(
                &pose_json(serde_json::json!({"rotations": rotations})),
                250,
                1
            )
            .is_ok());
        }
        for name in ["tail", "foo"] {
            let mut rotations = serde_json::Map::new();
            rotations.insert(name.to_string(), serde_json::json!([0.0, 0.0, 0.0, 1.0]));
            assert!(decode_pose_line(
                &pose_json(serde_json::json!({"rotations": rotations})),
                250,
                1
            )
            .is_err());
        }
    }

    #[test]
    fn quaternion_norm_bounds() {
        let mut q = [0.0, 0.0, 0.0, 0.98];
        assert!(decode_pose_line(
            &pose_json(serde_json::json!({"rotations": {"spine": q}})),
            250,
            1
        )
        .is_err());
        q[3] = 1.02;
        assert!(decode_pose_line(
            &pose_json(serde_json::json!({"rotations": {"spine": q}})),
            250,
            1
        )
        .is_err());
        q[3] = 0.99;
        assert!(decode_pose_line(
            &pose_json(serde_json::json!({"rotations": {"spine": q}})),
            250,
            1
        )
        .is_ok());
        q[3] = 1.01;
        assert!(decode_pose_line(
            &pose_json(serde_json::json!({"rotations": {"spine": q}})),
            250,
            1
        )
        .is_ok());
    }

    #[test]
    fn support_bounds() {
        for ok in [-1.0, 0.0, 1.0] {
            assert!(
                decode_pose_line(&pose_json(serde_json::json!({"support": ok})), 250, 1).is_ok()
            );
        }
        for bad in [-1.01, 1.01] {
            assert!(
                decode_pose_line(&pose_json(serde_json::json!({"support": bad})), 250, 1).is_err()
            );
        }
    }

    #[test]
    fn face_channel_count_and_clamp() {
        let mut face = serde_json::Map::new();
        for i in 0..64 {
            face.insert(format!("c{i}"), serde_json::json!(0.5));
        }
        assert!(decode_pose_line(&pose_json(serde_json::json!({"face": face})), 250, 1).is_ok());
        face.insert("c64".to_string(), serde_json::json!(0.5));
        assert!(decode_pose_line(&pose_json(serde_json::json!({"face": face})), 250, 1).is_err());

        let frame = decode_pose_line(
            &pose_json(serde_json::json!({"face": {"jawOpen": 1.4, "other": -0.2}})),
            250,
            1,
        )
        .unwrap();
        assert_eq!(frame.face.get("jawOpen"), Some(&1.0));
        assert_eq!(frame.face.get("other"), Some(&0.0));
        assert!(decode_pose_line(
            &pose_json(serde_json::json!({"face": {"jawOpen": "x"}})),
            250,
            1
        )
        .is_err());
    }

    #[test]
    fn line_longer_than_16k_is_rejected() {
        let mut s = pose_json(serde_json::json!({}));
        while s.len() <= MAX_LINE_BYTES {
            s.push(' ');
        }
        assert!(decode_pose_line(&s, 250, 1).is_err());
    }

    #[test]
    fn ready_parsing() {
        let line = r#"{"type":"ready","version":1,"garment_profile":false,"motion_context":true,"speech_audio":true,"face":true,"gestures":["heart","wave","hem"]}"#;
        let ready = decode_ready_line(line).unwrap();
        assert!(ready.face);
        assert_eq!(ready.gestures, vec!["heart", "wave", "hem"]);
        assert!(decode_ready_line(r#"{"type":"ready","version":2}"#).is_err());
        assert!(decode_ready_line(r#"{"type":"error","message":"weights missing"}"#).is_err());
    }

    #[test]
    fn args_avatar_expansion() {
        let out = expand_args(
            &[
                "producer.py".to_string(),
                "--avatar".to_string(),
                "{avatar}".to_string(),
            ],
            Path::new("/tmp/len.vrm"),
        );
        assert_eq!(out[2], "/tmp/len.vrm");
    }

    #[test]
    fn env_allowlist_has_expected_keys_only() {
        assert!(ENV_ALLOWLIST.contains(&"PATH"));
        assert!(ENV_ALLOWLIST.contains(&"HF_TOKEN"));
        assert!(!ENV_ALLOWLIST.contains(&"RANDOM_SECRET"));
    }

    fn test_host() -> OpenaniHost {
        OpenaniHost {
            inner: Arc::new(Mutex::new(HostState::new())),
            counter: Arc::new(AtomicU64::new(1)),
            last_start: Arc::new(Mutex::new(None)),
        }
    }

    /// Builds a host whose producer already reported `ready`, exposing its stdin tx for observation.
    fn ready_host_with_tx() -> (OpenaniHost, tokio::sync::mpsc::UnboundedReceiver<String>) {
        let host = test_host();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        {
            let mut st = host.inner.lock().unwrap();
            st.session_id = Some("s1".to_string());
            st.state = HostStateKind::Starting;
            st.started_at = Some(Instant::now());
            st.tx = Some(tx);
        }
        host.on_stdout_line(
            "s1",
            r#"{"type":"ready","version":1,"face":true,"gestures":["wave"]}"#,
        );
        (host, rx)
    }

    #[test]
    fn ready_message_transitions_to_ready() {
        let (host, _rx) = ready_host_with_tx();
        let st = host.inner.lock().unwrap();
        assert_eq!(st.state, HostStateKind::Ready);
        assert!(st.face);
        assert_eq!(st.gestures, vec!["wave".to_string()]);
        assert!(st.reason.is_none());
    }

    #[test]
    fn sample_latency_ring_and_status_fields() {
        // Nearest-rank percentiles over fixed values match src/renderer/qa-stats.ts.
        let mut ring = VecDeque::new();
        for v in [1.0, 2.0, 3.0, 4.0, 5.0] {
            ring.push_back(v);
        }
        let summary = summarize_latency(&ring);
        assert_eq!(summary.n, 5);
        assert_eq!(summary.avg_ms, 3.0);
        assert_eq!(summary.p50_ms, 3.0);
        assert_eq!(summary.p95_ms, 5.0);
        assert_eq!(summary.max_ms, 5.0);

        // The ring keeps only the newest SAMPLE_LATENCY_RING samples; WARN snapshot is throttled.
        let mut st = HostState::new();
        assert!(st.record_sample_latency(0.0).is_some());
        assert!(st.record_sample_latency(1.0).is_none());
        for i in 2..150 {
            st.record_sample_latency(f64::from(i));
        }
        assert_eq!(st.sample_latency.len(), SAMPLE_LATENCY_RING);
        assert_eq!(st.sample_latency.front().copied(), Some(30.0));
        assert!(st.sample_latency_warned_at.is_some());

        // openani_status exposes the Rust-side p50/p95 once samples were taken.
        let (host, mut rx) = ready_host_with_tx();
        assert!(host.status().sample_p50_ms.is_none());
        assert!(host.status().sample_p95_ms.is_none());
        host.sample(250, serde_json::json!({ "pose": "Front" }));
        let _ = rx.try_recv();
        host.sample(600, serde_json::json!({ "pose": "Front" }));
        let status = host.status();
        let p50 = status.sample_p50_ms.unwrap();
        let p95 = status.sample_p95_ms.unwrap();
        assert!((0.0..=p95).contains(&p50), "p50 {p50} p95 {p95}");
        assert!(
            host.inner.lock().unwrap().sample_latency.len() == 2,
            "both sample calls were recorded"
        );
    }

    #[test]
    fn sample_sets_pending_and_returns_null_before_pose() {
        let (host, mut rx) = ready_host_with_tx();
        let resp = host.sample(250, serde_json::json!({ "pose": "Front" }));
        assert!(resp.pose.is_none());
        assert_eq!(resp.age_ms, 0);
        {
            let st = host.inner.lock().unwrap();
            assert_eq!(st.pending_time, Some(250));
            assert!(st.pending_since.is_some());
        }
        // The sample line reached the producer; a second sample is queued, still no pose yet.
        assert!(rx.try_recv().is_ok());
        let resp2 = host.sample(600, serde_json::json!({ "pose": "Front" }));
        assert!(resp2.pose.is_none());
        {
            let st = host.inner.lock().unwrap();
            assert_eq!(st.queued_time, Some(600));
        }
    }

    #[test]
    fn matching_pose_is_accepted_and_clears_pending() {
        let (host, mut rx) = ready_host_with_tx();
        host.sample(250, serde_json::json!({ "pose": "Front" }));
        let _ = rx.try_recv(); // discard the queued sample line
        host.on_stdout_line("s1", &pose_json(serde_json::json!({})));
        let st = host.inner.lock().unwrap();
        assert!(st.last_pose.is_some());
        assert_eq!(st.last_pose.as_ref().unwrap().time_ms, 250);
        assert_eq!(st.pending_time, None);
        assert_eq!(st.pending_since, None);
        assert_eq!(st.invalid_streak, 0);
        assert_eq!(st.state, HostStateKind::Ready);
    }

    #[test]
    fn five_invalid_poses_in_a_row_error_and_stop() {
        let (host, mut rx) = ready_host_with_tx();
        host.sample(250, serde_json::json!({ "pose": "Front" }));
        let _ = rx.try_recv(); // discard the queued sample line
        let mut face65 = serde_json::Map::new();
        for i in 0..=64 {
            face65.insert(format!("c{i}"), serde_json::json!(0.5));
        }
        let bad: [String; 5] = [
            // time_ms mismatch
            pose_json(serde_json::json!({ "time_ms": 251 })),
            // non-numeric (NaN-like) rotation element
            serde_json::json!({ "type": "pose", "time_ms": 250, "rotations": { "spine": [0.0, 0.0, "x", 1.0] } }).to_string(),
            // quaternion norm 0.5
            serde_json::json!({ "type": "pose", "time_ms": 250, "rotations": { "spine": [0.5, 0.0, 0.0, 0.0] } }).to_string(),
            // unsupported bone
            serde_json::json!({ "type": "pose", "time_ms": 250, "rotations": { "tail": [0.0, 0.0, 0.0, 1.0] } }).to_string(),
            // >64 face channels
            pose_json(serde_json::json!({ "face": face65 })),
        ];
        for (i, line) in bad.iter().enumerate() {
            host.on_stdout_line("s1", line);
            let st = host.inner.lock().unwrap();
            assert_eq!(st.invalid_streak, (i + 1) as u32);
            drop(st);
        }
        let st = host.inner.lock().unwrap();
        assert_eq!(st.state, HostStateKind::Error);
        assert!(st
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("invalid frames"));
        drop(st);
        // A stop message was pushed onto the producer stdin channel.
        assert_eq!(rx.try_recv().unwrap(), r#"{"type":"stop"}"#);
    }

    #[test]
    fn overlong_line_is_rejected_at_state_level() {
        let (host, _rx) = ready_host_with_tx();
        let mut long = pose_json(serde_json::json!({}));
        while long.len() <= MAX_LINE_BYTES {
            long.push(' ');
        }
        host.on_stdout_line("s1", &long);
        let st = host.inner.lock().unwrap();
        assert_eq!(st.invalid_streak, 1);
    }

    #[test]
    fn pending_sample_timeout_degrades() {
        let (host, mut rx) = ready_host_with_tx();
        host.sample(250, serde_json::json!({ "pose": "Front" }));
        let _ = rx.try_recv();
        {
            let mut st = host.inner.lock().unwrap();
            st.pending_since = Some(Instant::now() - SAMPLE_TIMEOUT - Duration::from_millis(1));
        }
        host.watchdog_check("s1");
        let st = host.inner.lock().unwrap();
        assert_eq!(st.state, HostStateKind::Degraded);
        assert_eq!(st.reason.as_deref(), Some("sample timeout"));
        // The request stays outstanding: a second sample must queue, not cross it in flight.
        assert_eq!(st.pending_time, Some(250));
        assert!(st.pending_since.is_some());
        drop(st);
        host.sample(600, serde_json::json!({ "pose": "Front" }));
        assert!(
            rx.try_recv().is_err(),
            "no second sample line while one is pending"
        );
        let st = host.inner.lock().unwrap();
        assert_eq!(st.queued_time, Some(600));
        drop(st);

        // The late pose carries the still-pending time: accepted, no invalid streak, back to ready,
        // and the queued sample goes out next.
        host.on_stdout_line("s1", &pose_json(serde_json::json!({})));
        let st = host.inner.lock().unwrap();
        assert_eq!(st.invalid_streak, 0);
        assert_eq!(st.state, HostStateKind::Ready);
        assert!(st.reason.is_none());
        assert_eq!(st.pending_time, Some(600), "the queued sample was pumped");
        assert!(st.queued_time.is_none());
    }

    #[test]
    fn stale_pose_degrades() {
        let (host, _rx) = ready_host_with_tx();
        let frame = decode_pose_line(&pose_json(serde_json::json!({})), 250, 1).unwrap();
        {
            let mut st = host.inner.lock().unwrap();
            st.last_pose = Some(frame);
            st.last_pose_at = Some(Instant::now() - STALE_FALLBACK - Duration::from_millis(1));
        }
        host.watchdog_check("s1");
        let st = host.inner.lock().unwrap();
        assert_eq!(st.state, HostStateKind::Degraded);
        assert_eq!(st.reason.as_deref(), Some("stale pose"));
    }

    #[test]
    fn process_exit_sets_error_with_reason() {
        let (host, _rx) = ready_host_with_tx();
        host.on_process_exit("s1", "exit code 42".to_string());
        let st = host.inner.lock().unwrap();
        assert_eq!(st.state, HostStateKind::Error);
        assert_eq!(st.reason.as_deref(), Some("exit code 42"));
        assert!(st.tx.is_none());
        assert_eq!(st.pending_time, None);
    }

    #[test]
    fn status_reports_stderr_gestures_and_face() {
        let (host, _rx) = ready_host_with_tx();
        host.push_stderr("s1", "err one".to_string());
        host.push_stderr("s1", "err two".to_string());
        {
            let mut st = host.inner.lock().unwrap();
            st.bones_accepted = Some(43);
            st.ready_ms = Some(1234);
        }
        let status = host.status();
        assert_eq!(status.state.as_str(), "ready");
        assert_eq!(status.face, Some(true));
        assert_eq!(status.gestures, Some(vec!["wave".to_string()]));
        assert_eq!(
            status.stderr_tail,
            Some(vec!["err one".to_string(), "err two".to_string()])
        );
        // Every StatusResponse field is populated and mirrors the session state.
        assert_eq!(status.session_id.as_deref(), Some("s1"));
        assert!(status.reason.is_none());
        assert_eq!(status.ready_ms, Some(1234));
        assert_eq!(status.bones_accepted, Some(43));
        assert!(status.last_pose_age_ms.is_none());
        assert!(status.sample_p50_ms.is_none());
        assert!(status.sample_p95_ms.is_none());
    }

    #[test]
    fn send_line_only_in_ready_or_degraded() {
        let (host, mut rx) = ready_host_with_tx();
        assert!(host.send_line("s1", "{\"type\":\"gesture\",\"name\":\"wave\"}".to_string()));
        let _ = rx.try_recv();
        // Wrong session id is rejected.
        assert!(!host.send_line("s2", "{\"type\":\"x\"}".to_string()));
        // After an error the session is no longer ready.
        host.on_process_exit("s1", "boom".to_string());
        assert!(!host.send_line("s1", "{\"type\":\"x\"}".to_string()));
    }

    #[test]
    fn thumb_intermediate_aliases_are_supported() {
        assert!(SUPPORTED_BONES.contains(&"leftThumbIntermediate"));
        assert!(SUPPORTED_BONES.contains(&"rightThumbIntermediate"));
        assert!(is_supported_bone("leftThumbIntermediate"));
        assert!(is_supported_bone("rightThumbIntermediate"));
        let mut rotations = serde_json::Map::new();
        rotations.insert(
            "leftThumbIntermediate".to_string(),
            serde_json::json!([0.0, 0.0, 0.0, 1.0]),
        );
        rotations.insert(
            "rightThumbIntermediate".to_string(),
            serde_json::json!([0.0, 0.0, 0.0, 1.0]),
        );
        assert!(decode_pose_line(
            &pose_json(serde_json::json!({ "rotations": rotations })),
            250,
            1
        )
        .is_ok());
    }

    #[test]
    fn nan_and_inf_literals_are_rejected() {
        // JSON has no NaN/Infinity: serde_json rejects the literal before any field is read.
        for bad in [
            r#"{"type":"pose","time_ms":250,"rotations":{"spine":[0.0,0.0,0.0,1.0]},"support":NaN}"#,
            r#"{"type":"pose","time_ms":250,"rotations":{"spine":[0.0,0.0,0.0,1.0]},"support":Infinity}"#,
            r#"{"type":"pose","time_ms":250,"rotations":{"spine":[NaN,0.0,0.0,1.0]}}"#,
            r#"{"type":"pose","time_ms":250,"rotations":{"spine":[0.0,0.0,0.0,1.0]},"face":{"jawOpen":-Infinity}}"#,
        ] {
            assert!(decode_pose_line(bad, 250, 1).is_err(), "must reject {bad}");
        }
    }

    #[test]
    fn spawn_rejects_missing_program_and_avatar() {
        // build_command: empty program and a path that does not exist are refused before spawn.
        assert_eq!(
            build_command("", &[], &HashMap::new()).err().as_deref(),
            Some("program is not set")
        );
        assert_eq!(
            build_command("/nonexistent/openani-producer", &[], &HashMap::new())
                .err()
                .as_deref(),
            Some("program not found")
        );
        // resolve_avatar_path: empty and missing files are refused (AC-1.7).
        assert_eq!(
            resolve_avatar_path("", None, None).unwrap_err(),
            "avatar path is empty"
        );
        assert_eq!(
            resolve_avatar_path("/nonexistent/model.vrm", None, None).unwrap_err(),
            "avatar file not found"
        );
        assert_eq!(
            resolve_avatar_path("/vrms/missing.vrm", None, None).unwrap_err(),
            "avatar file not found"
        );
    }

    #[test]
    fn sample_is_inert_when_not_running() {
        let host = test_host();
        // off
        let resp = host.sample(100, serde_json::json!({ "pose": "Front" }));
        assert!(resp.pose.is_none());
        assert_eq!(resp.age_ms, 0);
        // starting: no sample line is sent while the producer has not reported ready.
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        {
            let mut st = host.inner.lock().unwrap();
            st.state = HostStateKind::Starting;
            st.session_id = Some("s1".to_string());
            st.tx = Some(tx);
        }
        let resp = host.sample(200, serde_json::json!({ "pose": "Front" }));
        assert!(resp.pose.is_none());
        assert_eq!(resp.age_ms, 0);
        assert!(rx.try_recv().is_err());
        let st = host.inner.lock().unwrap();
        assert_eq!(st.pending_time, None);
    }

    #[test]
    fn stop_sends_stop_and_clears_the_session() {
        let (host, mut rx) = ready_host_with_tx();
        host.sample(250, serde_json::json!({ "pose": "Front" }));
        let _ = rx.try_recv();
        tauri::async_runtime::block_on(host.stop_current(None));
        assert_eq!(rx.try_recv().unwrap(), "{\"type\":\"stop\"}");
        let st = host.inner.lock().unwrap();
        assert_eq!(st.state, HostStateKind::Off);
        assert!(st.session_id.is_none());
        assert!(st.reason.is_none());
        assert_eq!(st.pending_time, None);
        assert!(st.last_pose.is_none());
    }

    #[test]
    fn valid_pose_after_invalid_reply_recovers() {
        let (host, mut rx) = ready_host_with_tx();
        host.sample(100, serde_json::json!({ "pose": "Front" }));
        let _ = rx.try_recv();
        // The producer answers the request with a wrong time_ms: frame rejected, slot released.
        host.on_stdout_line("s1", &pose_json(serde_json::json!({ "time_ms": 101 })));
        {
            let st = host.inner.lock().unwrap();
            assert_eq!(st.invalid_streak, 1);
            assert_eq!(st.pending_time, None);
            assert_eq!(st.state, HostStateKind::Ready);
            assert!(st.last_pose.is_none());
        }
        // The next sample goes out immediately and its matching pose resets the streak.
        host.sample(200, serde_json::json!({ "pose": "Front" }));
        assert!(
            rx.try_recv().is_ok(),
            "next sample must be sent after an invalid reply"
        );
        host.on_stdout_line("s1", &pose_json(serde_json::json!({ "time_ms": 200 })));
        let st = host.inner.lock().unwrap();
        assert_eq!(st.invalid_streak, 0);
        assert_eq!(st.last_pose.as_ref().map(|p| p.time_ms), Some(200));
        assert_eq!(st.state, HostStateKind::Ready);
    }

    #[test]
    fn five_invalid_pose_replies_error_and_stop() {
        let (host, mut rx) = ready_host_with_tx();
        for i in 0..u64::from(MAX_INVALID_STREAK) {
            let time_ms = 100 + i;
            host.sample(time_ms, serde_json::json!({ "pose": "Front" }));
            let sent = rx.try_recv().expect("sample line goes out for every try");
            assert!(
                sent.contains(&format!("\"time_ms\":{time_ms}")),
                "sent {sent}"
            );
            // A pose with a mismatched time_ms: rejected, in-flight slot released for the next try.
            host.on_stdout_line(
                "s1",
                &pose_json(serde_json::json!({ "time_ms": time_ms + 1 })),
            );
        }
        let st = host.inner.lock().unwrap();
        assert_eq!(st.invalid_streak, MAX_INVALID_STREAK);
        assert_eq!(st.state, HostStateKind::Error);
        assert!(st
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("invalid frames"));
        drop(st);
        assert_eq!(rx.try_recv().unwrap(), "{\"type\":\"stop\"}");
    }

    #[test]
    fn qa_flag_parsing() {
        assert!(!qa_flag_from(None));
        assert!(!qa_flag_from(Some("")));
        assert!(!qa_flag_from(Some("0")));
        assert!(!qa_flag_from(Some("off")));
        for on in ["1", "true", "TRUE", " yes ", "on"] {
            assert!(qa_flag_from(Some(on)), "{on} must enable the QA log");
        }
    }
}
