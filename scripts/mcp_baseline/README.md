# MCP host baseline harness

`scripts/mcp_baseline.py` + `scripts/mcp_baseline/fixture_server.py` are the repeatable baseline
instrument for the MCP host (GR-P0-8, AC-ARCH-80..85). Stdlib only — runs wherever `python3` is
available, no pip.

## Usage

Parse a YUI trace (spans `mcp.start` / `mcp.call` / `mcp.cancel` / `mcp.exit`):

```bash
python3 scripts/mcp_baseline.py --plugin browser --calls 10 --label before \
    --trace-dir /path/to/logs [--binary /path/to/browser.exe] \
    [--json before.json] [--md before.md]
```

Drive the fixture server directly (no YUI in the loop) and measure startup, call, cancel, exit
detect and the server's RSS/CPU:

```bash
python3 scripts/mcp_baseline.py --fixture --calls 10 --label demo \
    [--json demo.json] [--md demo.md]
```

The report carries the UTC date, the 1-minute load average and a sha256, so two runs in one load
class are comparable. Parser unit tests: `python3 scripts/mcp_baseline_test.py`.

## What each mode reports

| Metric | Parser (`trace_*.jsonl`) | Fixture |
|---|---|---|
| startup | `mcp.start.dur_ms`, `mcp.start.tools_n` | spawn+initialize, tools/list, total |
| call | `mcp.call.dur_ms`, `mcp.call.result_bytes` | `echo` wall time |
| cancel | `mcp.cancel.dur_ms` | cancel → `-32800` reply |
| exit detect | `mcp.exit.dur_ms` | stdin EOF → process exit |
| memory / CPU | — | peak RSS (`/proc/<pid>/status`), child CPU ticks |

## Sample fixture run

`python3 scripts/mcp_baseline.py --fixture --calls 10 --label demo` on the Honor dev box
(2026-12-23T15:19:57Z, load 1m ≈ 2.3 — above the ≤2.0 "low" class, so this is a harness check,
not a SLO input):

```json
{
  "label": "demo",
  "utc_date": "2026-12-23T15:19:57+00:00",
  "load_avg_1m": 2.27,
  "mode": "fixture",
  "plugin": "fixture",
  "sha256": "a41629d70578c32066baaf951b6ef512e93760fbc105e769558da1e62dc62f37",
  "startup": {"total_ms": 81.8, "initialize_ms": 81.0, "tools_list_ms": 0.9},
  "call": {"dur_ms": {"n": 10, "p50": 1.0, "p95": 1.2, "min": 0.9, "max": 1.2}},
  "cancel": {"dur_ms": {"n": 1, "p50": 12.1}},
  "exit_detect": {"dur_ms": {"n": 1, "p50": 32.0}},
  "server": {"tools_n": 2, "peak_rss_kb": 17672, "cpu_seconds": 0.0}
}
```

> **Honest note.** This is a **fixture baseline** of the bundled stdio server, not the live
> baseline the AC asks for. A live `browser` 0.1.1 / `herdr` 0.3.0 run on the Windows stand (a
> separate YUI profile, read-only tools, ≥3 startup / ≥10 call / ≥3 cancel / ≥3 exit) has **not**
> been taken here — the stand is not reachable from the Honor dev box. AC-ARCH-80/81/82/83/84
> remain partially open until that run exists; AC-ARCH-85 (strict `wait_ms`) is closed by unit
> tests in `src-tauri/src/mcp_host/calls.rs`.
