# RDP Bench Protocol

The RDP bench measures how long the `rdpqa` CLI commands take against the laptop stand. Two series are comparable only when the load class, the method, and the tool hashes match.

## When to run

Run a bench before and after a change that touches `rdpqa`, `wmcp_client.py`, or anything that runs inside an RDP step.

Do not run a bench while a build or a check runs on the same host. Heavy work (`tsc`, `vite build`, `cargo`, `rustc`, `hermes-worker`, YUI tests) belongs on the dev-box, not on the VPS.

## Load class

`low` means the 1-minute load average is 2.0 or less at the start, at every group boundary, and at the end, and no heavy process is alive. `busy` means anything else.

| Class | Condition | Use |
|---|---|---|
| `low` | load1 ≤ 2.0 at start, mid-run and end; no `tsc`, `vite`, `cargo`, `rustc`, `hermes-worker` | baseline and after series |
| `busy` | load1 > 2.0 or a heavy process at any check | manual runs only |

A `busy` series never enters a before/after comparison. On 22.12 the same `rdpqa` took 385 ms for `shot` at load ~1 and 1082 ms at load 7.1 because a `tsc --noEmit` ran on the VPS.

## Host class

`BENCH_HOST_CLASS` names the machine: `vps` (default) or `dev-box`. Every report carries `host_class`, so series from different machines never merge by accident.

## Method

The bench times the full CLI call: `time.perf_counter()` around a `subprocess` of `python3 rdpqa ...`, with `DISPLAY=:99` and a 60 s timeout.

Each command runs `--n 25` times by default. Use `--n 50` for a final series; below 50 runs the report marks p95 as an estimate.

| Group | Command |
|---|---|
| `shot` | `rdpqa shot <png>` |
| `state_no_cdp` | `rdpqa state --no-cdp` |
| `state_default` | `rdpqa state` |
| `uia_state` | `rdpqa uia state` |
| `uia_find_fresh` | `rdpqa uia find --name YUI --window YUI --fresh` |
| `uia_find` | `rdpqa uia find --name YUI --window YUI` |
| `windows` | `rdpqa windows` |
| `hash` | `rdpqa hash <png>` |

`--with-click` adds the `click_desktop` group (`rdpqa click 4 4`); it sends real input and never belongs in a baseline.

## Guard

Before the first measurement the bench reads `/proc/loadavg` and scans `/proc/*/cmdline` for heavy processes. It excludes itself.

With `--strict-load` it exits with code 2 and takes no measurement when load1 exceeds `--max-load` (2.0) or a heavy process is found. Without the flag it warns on stderr and marks the report `busy`.

## Run

```bash
/root/.hermes/scripts/rdpqa_bench_clean.sh before-clean --strict --n 25 \
  --out arch24/rdp_bench_before_clean.json
```

The wrapper prints `uptime`, the sha256 of `rdpqa`, `wmcp_client.py` and `rdpqa_bench.py`, the report, then load after. Its exit code is the bench exit code: 0 report written, 2 guard refused.

`BENCH_HOST_CLASS=dev-box` produces a dev-box report. On a host without `rdpqa`, add `--meta-only` for a report with hashes, load and host class only.

## Required report fields

A timing report is accepted only when it carries these fields.

| Field | Meaning |
|---|---|
| `load_before`, `load_after` | 1/5/15-minute load average before and after |
| `load_samples` | load1 after each group; the class uses the worst value |
| `load_class` | `low` or `busy` |
| `host_class` | `vps` or `dev-box` |
| `tool_sha256` | sha256 of `rdpqa`, `wmcp_client.py`, `rdpqa_bench.py` |
| `n` | runs per command |
| `groups.<cmd>` | `p50_ms`, `p95_ms`, `min_ms`, `max_ms`, `errors` |

## Compare before and after

1. Both series must have `load_class=low` and the same `host_class`.
2. Compare `p50_ms` per command; a difference under 20 % is noise.
3. Record the new `tool_sha256` of every changed tool; a new hash explains part of a gain.
4. Two independent runs within an hour agree within 20 % on `shot`, `state --no-cdp`, and `uia state`.

## Reports

| Series | Path |
|---|---|
| Baseline before GR-P0-2 | `arch24/rdp_bench_before_clean.json` |
| After a GR wave | `arch24/rdp_bench_after_<GR>.json` |

The series files and the task reports live in `/root/.hermes/team-data/tasks/2026-12-22-len-feedback/` next to `24_metrics_before.md`.
