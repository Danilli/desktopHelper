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
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;
use time::{Duration, UtcOffset};

/// Days of `trace_YYYY-MM-DD.jsonl` files kept when the caller sends no `keep_days`
/// (configs/observability.json default, GR-P0-1 R2).
pub const DEFAULT_KEEP_DAYS: u32 = 7;

/// The `trace_YYYY-MM-DD.jsonl` directory, its date offset and retention, and the live target.
pub struct TraceLog {
    inner: Mutex<DateRotatingFile>,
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

#[tauri::command]
pub fn append_trace_record(
    state: State<TraceLog>,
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
    state: State<TraceLog>,
    lines: Vec<String>,
    keep_days: Option<u32>,
) -> Result<(), String> {
    state
        .append_lines(&lines, keep_days)
        .map_err(|e| e.to_string())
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
        log.append_lines(
            &[r#"{"a":1}"#.to_string(), r#"{"a":2}"#.to_string()],
            None,
        )
        .unwrap();

        let content = std::fs::read_to_string(todays_path(&dir)).unwrap();
        assert_eq!(content, "{\"a\":1}\n{\"a\":2}\n");
    }

    #[test]
    fn append_trace_record_creates_exactly_one_file_in_the_dir() {
        let dir = scratch("isolated");
        let log = TraceLog::new(dir.clone(), UtcOffset::UTC);
        log.append_lines(&[r#"{"a":1}"#.to_string()], None)
            .unwrap();
        log.append_lines(&[r#"{"a":2}"#.to_string()], None)
            .unwrap();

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
        log.append_lines(&[r#"{"a":1}"#.to_string()], None)
            .unwrap();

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

        assert!(!four_days_old.exists(), "file past keep_days=3 must be pruned");
        assert!(todays_path(&dir).exists());
    }

    #[test]
    fn a_date_offset_moves_the_rollover_day() {
        let dir = scratch("offset");
        let plus_nine = UtcOffset::from_hms(9, 0, 0).unwrap();
        let log = TraceLog::new(dir.clone(), plus_nine);
        log.append_lines(&[r#"{"a":1}"#.to_string()], None)
            .unwrap();

        let local_today = OffsetDateTime::now_utc().to_offset(plus_nine).date();
        assert!(dated_path(&dir, local_today).exists());
    }
}
