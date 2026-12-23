//! Trace-span JSONL append (GR-P0-1 R1) — the per-turn timeline sink beside `turns_*.jsonl`.
//!
//! TS builds each span line (contract in `docs/reference/trace.md`) and sends a buffered batch
//! through `append_trace_records`; `append_trace_record` is the single-line form. Both share the
//! app's dated-log directory, date rotation and a retention window of `keep_days` days
//! (default 7, configs/observability.json). One line is written in one `write_all` call so a
//! midnight rollover can never split a record across two day files.
//!
//! Fail-open like `turn_log`: a failed append surfaces only as an `Err` string, which TS
//! swallows and logs at debug; the turn keeps going.

use crate::log_rotation::DateRotatingFile;
use serde_json::{json, Map, Value};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::State;
use time::{Duration, UtcOffset};

/// Days of `trace_YYYY-MM-DD.jsonl` files kept when the caller sends no `keep_days`
/// (configs/observability.json default, GR-P0-1 R2).
pub const DEFAULT_KEEP_DAYS: u32 = 7;

/// Hard cap of one line; above it attrs are dropped and `truncated:true` is set
/// (configs/observability.json default, GR-P0-1 R3).
pub const MAX_RECORD_BYTES: usize = 2048;

/// Span names, mirrored from TS `TRACE_NAMES` (R3 enum); a contract change touches both sides.
pub const TRACE_NAMES: [&str; 18] = [
    "turn.arrive",
    "context.build",
    "capture.screen",
    "transport.send_turn",
    "transport.first_frame",
    "llm.first_token",
    "llm.done",
    "tool_call",
    "mcp.start",
    "mcp.call",
    "mcp.cancel",
    "mcp.exit",
    "ttl.wait",
    "render.start",
    "render.end",
    "tts.first_audio",
    "rdp.step",
    "ws.reconnect",
];

/// Span statuses, mirrored from TS `TRACE_STATUSES` (R3 enum).
pub const TRACE_STATUSES: [&str; 5] = ["ok", "error", "cancelled", "timeout", "skipped"];

/// The only attr keys a record may carry, mirrored from TS `TRACE_ATTR_KEYS` (R3 whitelist).
pub const TRACE_ATTR_KEYS: [&str; 12] = [
    "backend",
    "tools_n",
    "screenshot",
    "wait_ms",
    "result_bytes",
    "chars",
    "plugin",
    "tool",
    "cmd",
    "rc",
    "step",
    "delay_ms",
];

const MAX_TOKEN_CHARS: usize = 64;
const MAX_ATTR_STRING_CHARS: usize = 64;

/// One finished span built on the Rust side; `serialize_span` fills the ids and timestamps
/// the TS serializer fills in `serializeTrace`. No message text, image bytes or tool arguments
/// ever enter a span — only whitelisted scalar attrs.
#[derive(Debug, Clone)]
pub struct TraceSpan {
    pub trace_id: Option<String>,
    pub turn_id: Option<String>,
    pub op_id: Option<String>,
    pub parent_op_id: Option<String>,
    pub name: &'static str,
    pub route: &'static str,
    pub t_start: i64,
    pub t_end: i64,
    pub status: &'static str,
    pub err_code: Option<&'static str>,
    pub attrs: Vec<(&'static str, Value)>,
}

impl TraceSpan {
    pub fn new(
        name: &'static str,
        route: &'static str,
        status: &'static str,
        t_start: i64,
        t_end: i64,
    ) -> Self {
        debug_assert!(TRACE_NAMES.contains(&name), "unknown trace name: {name}");
        debug_assert!(
            TRACE_STATUSES.contains(&status),
            "unknown trace status: {status}"
        );
        Self {
            trace_id: None,
            turn_id: None,
            op_id: None,
            parent_op_id: None,
            name,
            route,
            t_start,
            t_end,
            status,
            err_code: None,
            attrs: Vec::new(),
        }
    }

    /// Sets the turn's id; `None` stays `-` (R4: a call without it records `trace_id:"-"`).
    pub fn with_trace_id(mut self, trace_id: Option<&str>) -> Self {
        self.trace_id = trace_id.map(str::to_string);
        self
    }

    pub fn with_err_code(mut self, err_code: &'static str) -> Self {
        self.err_code = Some(err_code);
        self
    }

    pub fn with_attr(mut self, key: &'static str, value: impl Into<Value>) -> Self {
        self.attrs.push((key, value.into()));
        self
    }
}

fn clamp_token(value: Option<&str>, fallback: &str) -> String {
    let Some(raw) = value else {
        return fallback.to_string();
    };
    if raw.is_empty() {
        return fallback.to_string();
    }
    let one_line: String = raw
        .chars()
        .map(|c| if c == '\n' || c == '\r' { ' ' } else { c })
        .collect();
    if one_line.is_empty() {
        return fallback.to_string();
    }
    one_line.chars().take(MAX_TOKEN_CHARS).collect()
}

/// 16 hex chars, unique within the process: epoch nanos mixed with a counter, so two spans
/// closed in the same millisecond still differ.
fn new_op_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() as u64);
    let seq = NEXT.fetch_add(1, Ordering::Relaxed);
    let mixed = nanos ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    format!("{mixed:016x}")
}

/// Keeps only whitelisted keys with finite-number/bool/64-char-string values; drops the rest.
fn sanitize_attrs(attrs: &[(&'static str, Value)]) -> Value {
    let mut out = Map::new();
    for (key, value) in attrs {
        if !TRACE_ATTR_KEYS.contains(key) {
            continue;
        }
        let kept = match value {
            Value::Number(n) => n
                .as_f64()
                .filter(|f| f.is_finite())
                .map(|_| Value::Number(n.clone())),
            Value::Bool(b) => Some(Value::Bool(*b)),
            Value::String(s) => Some(Value::String(
                s.chars().take(MAX_ATTR_STRING_CHARS).collect(),
            )),
            _ => None,
        };
        if let Some(kept) = kept {
            out.insert((*key).to_string(), kept);
        }
    }
    Value::Object(out)
}

/// Serializes one span to the JSON line the trace file stores (same contract as TS `serializeTrace`).
pub fn serialize_span(span: &TraceSpan) -> String {
    serialize_span_with_cap(span, MAX_RECORD_BYTES)
}

/// The cap is a parameter so a test can force the `truncated:true` branch without a huge line.
pub fn serialize_span_with_cap(span: &TraceSpan, max_record_bytes: usize) -> String {
    // t_start/t_end are whole ms, so dur_ms is a whole number too (one decimal max).
    let dur_ms = (span.t_end - span.t_start).max(0);
    let op_id = span
        .op_id
        .as_deref()
        .map_or_else(new_op_id, |id| clamp_token(Some(id), "-"));
    let parent_op_id = match span.parent_op_id.as_deref() {
        Some(id) => json!(clamp_token(Some(id), "-")),
        None => Value::Null,
    };
    let err_code = match span.err_code {
        Some(code) => json!(clamp_token(Some(code), "-")),
        None => Value::Null,
    };
    let mut record = json!({
        "ts": span.t_end,
        "trace_id": clamp_token(span.trace_id.as_deref(), "-"),
        "turn_id": clamp_token(span.turn_id.as_deref(), "-"),
        "op_id": op_id,
        "parent_op_id": parent_op_id,
        "name": span.name,
        "route": span.route,
        "t_start": span.t_start,
        "t_end": span.t_end,
        "dur_ms": dur_ms,
        "status": span.status,
        "err_code": err_code,
        "attrs": sanitize_attrs(&span.attrs),
    });
    let line = record.to_string();
    if line.len() <= max_record_bytes {
        return line;
    }
    // Too long: drop attrs and mark the record, as the TS serializer does (R3).
    if let Value::Object(map) = &mut record {
        map.insert("attrs".to_string(), json!({}));
        map.insert("truncated".to_string(), json!(true));
    }
    record.to_string()
}

/// The `trace_YYYY-MM-DD.jsonl` directory, its date offset and retention, the live target, and
/// the config master switch mirrored from TS `configureTrace`.
pub struct TraceLog {
    inner: Mutex<DateRotatingFile>,
    /// Starts false so a disabled trace creates no file even from Rust-only spans (R2).
    enabled: AtomicBool,
}

impl TraceLog {
    /// The app-wide sink with the shipped retention (7 days).
    pub fn new(dir: PathBuf, offset: UtcOffset) -> Self {
        Self::with_keep_days(dir, offset, DEFAULT_KEEP_DAYS)
    }

    /// A sink keeping `keep_days` days of dated trace files (plus today's).
    pub fn with_keep_days(dir: PathBuf, offset: UtcOffset, keep_days: u32) -> Self {
        Self {
            inner: Mutex::new(DateRotatingFile::with_retention(
                dir,
                "trace".into(),
                "jsonl",
                offset,
                retention(keep_days),
            )),
            enabled: AtomicBool::new(false),
        }
    }

    /// Mirrors `trace.enabled` from configs/observability.json (TS `configureTrace`).
    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    /// Appends one finished span, fail-open: a disabled log or a write error only logs at debug
    /// and never disturbs the capture / MCP call that produced the span.
    pub fn record_span(&self, span: TraceSpan) {
        if !self.enabled() {
            return;
        }
        let line = serialize_span(&span);
        if let Err(e) = self.append_lines(&[line], None) {
            log::debug!("trace_append_failed error={e}");
        }
    }

    fn append_lines(&self, lines: &[String], keep_days: Option<u32>) -> std::io::Result<()> {
        let mut file = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        // A hot-reloaded keep_days applies on the next append, before the rotation sweep.
        if let Some(days) = keep_days {
            file.set_retention(retention(days));
        }
        for line in lines {
            // Single write_all per line: writeln! issues two writes (body, then newline), and a
            // midnight rollover between them would split the record across two day files.
            file.write_all(format!("{line}\n").as_bytes())?;
        }
        Ok(())
    }
}

fn retention(keep_days: u32) -> Duration {
    Duration::days(i64::from(keep_days))
}

/// `TraceLog` is managed as `Arc<TraceLog>` so the MCP host can record its own spans too.
#[tauri::command]
pub fn append_trace_record(
    state: State<'_, Arc<TraceLog>>,
    line: String,
    keep_days: Option<u32>,
) -> Result<(), String> {
    state
        .append_lines(&[line], keep_days)
        .map_err(|e| e.to_string())
}

/// Appends one buffered batch of trace lines; the batch shares a single lock acquisition.
#[tauri::command]
pub fn append_trace_records(
    state: State<'_, Arc<TraceLog>>,
    lines: Vec<String>,
    keep_days: Option<u32>,
) -> Result<(), String> {
    state
        .append_lines(&lines, keep_days)
        .map_err(|e| e.to_string())
}

/// Pushes the config master switch to Rust, so `capture.screen`, `mcp.start` and `mcp.call`
/// create no file while `trace.enabled` is false (R2).
#[tauri::command]
pub fn set_trace_enabled(state: State<'_, Arc<TraceLog>>, enabled: bool) {
    state.set_enabled(enabled);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};
    use time::{Date, Month, OffsetDateTime};

    fn scratch(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("yui_tracelog_{}_{}", std::process::id(), tag));
        let _ = std::fs::remove_dir_all(&p);
        p
    }

    fn day(y: i32, m: u8, d: u8) -> Date {
        Date::from_calendar_date(y, Month::try_from(m).unwrap(), d).unwrap()
    }

    fn dated_path(dir: &Path, date: Date) -> PathBuf {
        dir.join(format!(
            "trace_{:04}-{:02}-{:02}.jsonl",
            date.year(),
            u8::from(date.month()),
            date.day()
        ))
    }

    fn todays_path(dir: &Path) -> PathBuf {
        dated_path(dir, OffsetDateTime::now_utc().date())
    }

    #[test]
    fn append_trace_record_creates_the_dated_trace_file() {
        let dir = scratch("creates");
        let log = TraceLog::new(dir.clone(), UtcOffset::UTC);
        log.append_lines(&[r#"{"name":"turn.arrive"}"#.to_string()], None)
            .unwrap();

        let content = std::fs::read_to_string(todays_path(&dir)).unwrap();
        assert_eq!(content, "{\"name\":\"turn.arrive\"}\n");
    }

    #[test]
    fn append_trace_records_writes_one_line_per_record_in_order() {
        let dir = scratch("batch");
        let log = TraceLog::new(dir.clone(), UtcOffset::UTC);
        log.append_lines(&[r#"{"a":1}"#.to_string(), r#"{"a":2}"#.to_string()], None)
            .unwrap();

        let content = std::fs::read_to_string(todays_path(&dir)).unwrap();
        assert_eq!(content, "{\"a\":1}\n{\"a\":2}\n");
    }

    #[test]
    fn append_trace_record_creates_exactly_one_file_in_the_dir() {
        let dir = scratch("isolated");
        let log = TraceLog::new(dir.clone(), UtcOffset::UTC);
        log.append_lines(&[r#"{"a":1}"#.to_string()], None).unwrap();
        log.append_lines(&[r#"{"a":2}"#.to_string()], None).unwrap();

        let entries: Vec<_> = std::fs::read_dir(&dir).unwrap().collect();
        assert_eq!(entries.len(), 1, "expected exactly one file in {dir:?}");
        assert_eq!(entries[0].as_ref().unwrap().path(), todays_path(&dir));
    }

    #[test]
    fn keep_days_removes_trace_files_older_than_the_window() {
        let dir = scratch("retention");
        std::fs::create_dir_all(&dir).unwrap();
        let today = OffsetDateTime::now_utc().date();
        let stale = dated_path(&dir, today - Duration::days(8));
        let recent = dated_path(&dir, today - Duration::days(6));
        std::fs::write(&stale, b"old\n").unwrap();
        std::fs::write(&recent, b"recent\n").unwrap();

        // keep_days=7: anything strictly before today - 7 days goes; 6 days old stays.
        let log = TraceLog::with_keep_days(dir.clone(), UtcOffset::UTC, 7);
        log.append_lines(&[r#"{"a":1}"#.to_string()], None).unwrap();

        assert!(!stale.exists(), "file 8 days old must be pruned");
        assert!(recent.exists(), "file 6 days old must be kept");
        assert!(todays_path(&dir).exists());
    }

    #[test]
    fn an_append_supplied_keep_days_changes_the_retention_window() {
        let dir = scratch("retention_update");
        std::fs::create_dir_all(&dir).unwrap();
        let today = OffsetDateTime::now_utc().date();
        let four_days_old = dated_path(&dir, today - Duration::days(4));
        std::fs::write(&four_days_old, b"keep\n").unwrap();

        let log = TraceLog::new(dir.clone(), UtcOffset::UTC);
        // Changed from the default 7 to 3: the 4-day-old file is now stale.
        log.append_lines(&[r#"{"a":1}"#.to_string()], Some(3))
            .unwrap();

        assert!(
            !four_days_old.exists(),
            "file past keep_days=3 must be pruned"
        );
        assert!(todays_path(&dir).exists());
    }

    #[test]
    fn a_date_offset_moves_the_rollover_day() {
        let dir = scratch("offset");
        let plus_nine = UtcOffset::from_hms(9, 0, 0).unwrap();
        let log = TraceLog::new(dir.clone(), plus_nine);
        log.append_lines(&[r#"{"a":1}"#.to_string()], None).unwrap();

        let local_today = OffsetDateTime::now_utc().to_offset(plus_nine).date();
        assert!(dated_path(&dir, local_today).exists());
    }

    // ── Rust-side span serializer / emitters (GR-P0-1 R4) ────────────────────

    #[test]
    fn serialize_span_keeps_only_whitelisted_attrs_and_the_contract_fields() {
        let span = TraceSpan::new("mcp.call", "mcp", "ok", 1000, 1012)
            .with_trace_id(Some("9c1f0a7b32e4d518"))
            .with_attr("tool", "echo")
            .with_attr("wait_ms", 1500u64)
            .with_attr("content", "CANARY-7f3a")
            .with_attr("chars", "x".repeat(100));
        let line = serialize_span(&span);
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();

        assert_eq!(v["trace_id"], "9c1f0a7b32e4d518");
        assert_eq!(v["turn_id"], "-");
        assert_eq!(v["name"], "mcp.call");
        assert_eq!(v["route"], "mcp");
        assert_eq!(v["status"], "ok");
        assert_eq!(v["t_start"], 1000);
        assert_eq!(v["t_end"], 1012);
        assert_eq!(v["ts"], 1012);
        assert_eq!(v["dur_ms"], 12);
        assert!(v["err_code"].is_null());
        assert!(v["parent_op_id"].is_null());
        assert!(v["truncated"].is_null());
        let op_id = v["op_id"].as_str().unwrap();
        assert_eq!(op_id.len(), 16);
        assert!(op_id.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(v["attrs"]["tool"], "echo");
        assert_eq!(v["attrs"]["wait_ms"], 1500);
        assert!(v["attrs"].get("content").is_none(), "{line}");
        assert!(!line.contains("CANARY-7f3a"));
        assert_eq!(v["attrs"]["chars"].as_str().unwrap().chars().count(), 64);
        assert!(TRACE_NAMES.contains(&"mcp.call"));
        assert!(TRACE_STATUSES.contains(&"ok"));
    }

    #[test]
    fn a_missing_trace_id_is_written_as_dash() {
        let span = TraceSpan::new("capture.screen", "local", "error", 10, 20)
            .with_err_code("capture_error")
            .with_attr("screenshot", "omitted:capture_error");
        let v: serde_json::Value = serde_json::from_str(&serialize_span(&span)).unwrap();

        assert_eq!(v["trace_id"], "-");
        assert_eq!(v["turn_id"], "-");
        assert_eq!(v["err_code"], "capture_error");
        assert_eq!(v["attrs"]["screenshot"], "omitted:capture_error");
    }

    #[test]
    fn a_record_over_the_cap_drops_attrs_and_marks_itself_truncated() {
        let span = TraceSpan::new("capture.screen", "local", "ok", 10, 20)
            .with_attr("screenshot", "attached");
        let v: serde_json::Value =
            serde_json::from_str(&serialize_span_with_cap(&span, 64)).unwrap();

        assert_eq!(v["truncated"], true);
        assert_eq!(v["attrs"], serde_json::json!({}));
        assert_eq!(v["name"], "capture.screen");
    }

    #[test]
    fn record_span_writes_no_file_while_disabled_and_one_line_once_enabled() {
        let dir = scratch("span_switch");
        let log = TraceLog::new(dir.clone(), UtcOffset::UTC);
        let span = || {
            TraceSpan::new("capture.screen", "local", "ok", 10, 25)
                .with_attr("screenshot", "attached")
        };
        log.record_span(span());
        assert!(
            !todays_path(&dir).exists(),
            "a disabled trace creates no file"
        );

        log.set_enabled(true);
        log.record_span(span());
        let content = std::fs::read_to_string(todays_path(&dir)).unwrap();
        assert_eq!(content.lines().count(), 1);
        let v: serde_json::Value = serde_json::from_str(content.trim()).unwrap();
        assert_eq!(v["name"], "capture.screen");
        assert_eq!(v["dur_ms"], 15);
    }

    #[test]
    fn mcp_cancel_exit_and_result_bytes_are_in_the_contract() {
        assert!(TRACE_NAMES.contains(&"mcp.cancel"));
        assert!(TRACE_NAMES.contains(&"mcp.exit"));
        assert!(TRACE_ATTR_KEYS.contains(&"result_bytes"));

        let span = TraceSpan::new("mcp.exit", "mcp", "ok", 500, 515)
            .with_attr("plugin", "browser");
        let v: serde_json::Value = serde_json::from_str(&serialize_span(&span)).unwrap();
        assert_eq!(v["name"], "mcp.exit");
        assert_eq!(v["route"], "mcp");
        assert_eq!(v["dur_ms"], 15);
        assert_eq!(v["attrs"]["plugin"], "browser");
    }
}
