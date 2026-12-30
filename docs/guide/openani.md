# OpenANI-1 neuro-motion and SpringBone physics

OpenANI-1 adds a local neural motion source for her body while idle, plus optional ARKit-mapped facial motion. SpringBone physics improves the cloak and hair on the Kagamine Len model.

## Setup

The producer is a separate Python program and is not bundled with the app.

1. Create a Python 3.12 virtual environment at `D:\hermes\openani-venv` with CPU PyTorch, numpy, scipy and safetensors.
2. Place the OpenANImates `models/openani-1` folder beside it at `D:\hermes\openanimates\models\openani-1`.
3. Download the weights from Hugging Face `howdeploy/OpenANI-1` with `python scripts/openani/download_weights.py --dir <path>`. The producer also downloads missing weights itself on first enable. Weights are never stored in this repository.

| Item | License | Credit |
| --- | --- | --- |
| OpenANI-1 weights and inference | Apache-2.0 | OpenANI-1 authors |
| OpenANImates producer code | MIT | OpenANImates authors |

Full Apache-2.0 text and the OpenANI-1 NOTICE are in `third_party/openani-1/`.

## Settings

Settings live in `configs/user.json` under `neuro_motion` and `springbone`. Both toggles default to off. The Motion page panel applies every field as it changes — there is no Save button: the preset and fidelity toggles go through the shared neuro store, and the program and arguments text fields are written after a typing pause or when you leave the field.

| Field | Meaning |
| --- | --- |
| `neuro_motion.enabled` | Starts the producer on boot; off by default |
| `neuro_motion.program` | Path to the Python executable |
| `neuro_motion.args` | Arguments; `{avatar}` is replaced by the active VRM path |
| `neuro_motion.motion_preset` | `calm`, `lively` or `weight-shift` |
| `neuro_motion.fidelity` | `face`, `gestures`, `speech` sub-switches |
| `neuro_motion.timing` | Startup 60 s, sample 2 s, hold 500 ms, fallback 1500 ms |
| `springbone.preset` | `coat_hair` (cloak and hair) |
| `springbone.use_authored` | Restores the VRM's own physics values |
| `springbone.hair_tune` | Optional long-chain hair tweak, off by default |

## Turning it off

Use the two switches in Settings → Motion: "Neural motion (OpenANI-1)" and "Physics: authored VRM settings". With the first off no producer process starts and motion matches 0.8.1; with the second on the cloak and hair use the model's authored SpringBone values.

## Reading the status

The status command returns `state` (`off`, `starting`, `ready`, `degraded`, `error`), a reason on failure, the last stderr lines, startup `ready_ms`, accepted bone count, producer gestures, face availability and the age of the last pose.

It also returns `sample_p50_ms` / `sample_p95_ms`: the p50/p95 of the Rust `openani_sample` command over its last 120 calls (PERF-04, AC-P8). There is no automatic restart after an error; use Retry.

## QA hooks and logs

The neuro layer logs one `openani_layer` info line per weight transition with `phase`, `w`, `reason` and `t_ms`. `phase` is `rise_start`, `rise_end`, `fall_start` or `fall_end`; `reason` is `idle`, `tap`, `dance`, `gesture` or `retry`. This measures the 200/300 ms blends of AC-N2, AC-N3 and AC-N4.

Release builds keep only warn and error lines. Set the `YUI_LOG_LEVEL=info` environment variable (read at app startup, no rebuild needed) or build the QA binary with `VITE_YUI_LOG_LEVEL=info` to see these lines in the YUI log.

### Snapshot for the RDP stand (face, fps, sample latency, legs)

`window.__yuiOpenaniDebug()` returns a live snapshot of the renderer and the producer session:

| Field | Meaning |
| --- | --- |
| `state`, `reason`, `w`, `t_ms`, `session_id`, `ready`, `face_ready` | Producer state and the neuro layer weight/reason (AC-N2/N3/N4, RDP-02/03/05) |
| `age_ms`, `last_pose_age_ms` | Age of the pose the neuro layer holds in ms (same value under both names); `null` before the first pose. Use it for AC-C4: while no new pose arrives the age grows even though `t_ms` keeps advancing |
| `pose_time_ms` | `time_ms` of the held producer pose: the producer clock, so a pause in new poses freezes it (AC-C4) |
| `springbone` | Live SpringBone preset dump: `applied`, `reason`, `preset`, `use_authored`, `hair_tune`, cloak/hair joint counts, collider-group counts and parameter ranges (AC-S1/S2/S3/S3a/S7/S8). The per-chain `hair_groups` list is in the separate `springbone_qastat` line |
| `face` | `{active, weights, arkit}`: the face layer lease, the VRM preset weights it wrote (`blinkLeft`, `blinkRight`, `aa`, `ou`, `happy`, `sad`, `angry`) and the ARKit channels behind them (RDP-11, F-01..F-10) |
| `bones` | `{<bone>: {before, after, diff_deg}}` for `hips`, `*UpperLeg`, `*LowerLeg`, `*Foot`, `*Toes` sampled just before and after the layer each frame — `diff_deg` must stay 0 (AC-N8, UT-T-17). Empty while `w = 0` |
| `frame` | `{n, avg_ms, p50_ms, p95_ms, max_ms, fps, frame_ms}` over the last 120 renderer frames (PERF-01/02, AC-C1/C2). `frame_ms` lists the intervals themselves |
| `sample` | `{n, avg_ms, p50_ms, p95_ms, max_ms}` for the last 120 `openani_sample` **IPC roundtrips** from the webview (invoke start → promise resolved; includes WebView2 IPC and pose JSON). Informational end-to-end latency, not the AC-P8 metric |
| `sample_rust` | `{p50_ms, p95_ms}` of the last 120 Rust `openani_sample` calls, copied from `openani_status` (PERF-04, AC-P8 metric: p95 ≤ 5 ms) |
| `errors` | Consecutive neuro-layer exceptions (3 → degraded, `w = 0`) |

The pet WebView on the Windows stand has no remote-debugging port, so the same snapshot is also written to the YUI log as a WARN line `openani_qastat {...}` every 3 s when the QA flag is on.

Turn it on without rebuilding: `setx YUI_QADEBUG 1`, then restart YUI (the flag is read from the app process environment). Read the lines from `%LOCALAPPDATA%\com.yui.desktop\logs\YUI_<date>.log` with PowerShell `Select-String openani_qastat`.

`setx YUI_QADEBUG ""` and a restart switch it off; normal builds never write it. In `openani_qastat` the `frame.frame_ms` list is trimmed to the last 20 entries to keep the line short.

### SpringBone dump for the QA stand

The same 3 s tick writes a second WARN line, `springbone_qastat`, with the per-chain dump. Its `hair_groups[]` lists every hair chain: `name`, `joints`, collider-group range `cg`, parameter ranges and the flags `settings_authored` / `cg_authored`. Use it to confirm AC-S3a (hair parameters stay authored) and AC-S7 (after the toggle every flag is true).

In `openani_qastat` the `springbone` field carries the same dump without `hair_groups`.

| Field | Meaning |
| --- | --- |
| `applied`, `reason` | Whether the preset is on this model; `reason` is `no_cloak_group` (no cloak bones, AC-S8), `use_authored` or `no_vrm` |
| `preset`, `use_authored`, `hair_tune` | Config in force (the live toggle is reflected in the next 3 s line, AC-S16) |
| `authored_collider_groups`, `new_collider_groups` | The 10 authored groups and the 5 added leg capsules with `radius` and `length_m` (AC-S2) |
| `cloak` | `joints`, `cg` min-max (10 + 5 = 15, AC-S1), preset parameter ranges and `gravity_dir` (AC-S3), plus `settings_authored` / `cg_authored` joint counts |
| `hair` | Same shape for all hair joints: `joints`, chain count `groups`, `cg`, parameter ranges and `settings_authored` / `cg_authored` counts |
| `hair_groups[]` | Per chain: `name`, `joints`, `cg`, `stiffness` / `drag` / `gravity` / `hit_radius` {min, max}, `gravity_dir`, `settings_authored`, `cg_authored` |

Numbers are rounded to 6 decimals; a uniform parameter shows as `min == max`.

### What "non-blocking" means for `openani_sample` (PERF-04, AC-P8)

`openani_sample` does not wait for the producer's inference. The host keeps at most one sample in
flight, sends the next sample line to the producer over stdin (`tx.send`), and immediately returns
the cached last pose and its age. The producer runs in its own process, so a slow frame cannot
stall the renderer through this command.

AC-P8 (`openani_sample` does not block: p95 ≤ 5 ms) is measured on the **Rust command itself**, from entry to return. The interval covers mutex wait, state update, stdin enqueue and cloning the cached pose.

The host keeps a ring of the last 120 durations and exposes its p50/p95 as `sample_p50_ms` / `sample_p95_ms` in `openani_status`. With `YUI_QADEBUG=1` the same summary is written once per 60 s to the YUI log as a WARN line:

```
openani_sample_stats n=120 avg_ms=0.003 p50_ms=0.002 p95_ms=0.004 max_ms=0.021
```

The `sample` field of `window.__yuiOpenaniDebug()` (and `openani_qastat`) is a different number: the full roundtrip from the webview through Tauri IPC, JSON serialization of the ~2 KB pose response and promise resolution.

That path costs tens of ms on Windows WebView2 and is not the blocking metric of AC-P8. The renderer pulls it on a 30 fps throttle and never awaits it in the frame loop, so frame p50 stays 16.7 ms.

To re-check AC-P8 on the stand, grep the YUI log for `openani_sample_stats` (or read `sample_p50_ms` / `sample_p95_ms` from `openani_status`) in idle and dance runs.

## Mock producer

`scripts/openani/mock_producer.py` speaks the same NDJSON protocol without the model. Set it as the program and pass `--fault garbage` (or `silent`, `slow`, `bad-time`, `bad-norm`, `bad-bone`, `oversize`, `exit-on-sample`, `stderr-noise`, `ready-delay`) in the arguments to reproduce INT-01..10 and INT-19.

`scripts/openani/int_harness.py` drives the stub (or a real producer) through the integration row set of the test plan: `python3 scripts/openani/int_harness.py --all --json out.json`.

It speaks the host side of the protocol — `init`/`ready` 60 s, one in-flight `sample` with the 2 s timeout, the 16 KiB line cap, pose frame validation and the five-invalid-frames stop — and records pass/fail per INT id.

## Build id

The build carries `__YUI_BUILD_ID__`: the short git sha and the UTC build date (`<sha>-<YYYY-MM-DD>`). Set `YUI_BUILD_ID=<id> pnpm build` to override it. A payload build runs from a source archive without `.git`, so `payload_build.ps1` sets `YUI_BUILD_ID=<first 7 hex of the dev_sync.tgz sha256>-<UTC date>`; with no override and no git the id reads `local-<UTC YYYYMMDD-HHmm>`.

To see the running build, open Settings → Motion: the neural motion panel ends with a `YUI 0.8.1 · build …` line. The same id is on `window.__yuiBuildId` in the WebView console and in the `app_build` log line at startup (`version`, `build_id`).

## Speech-to-mouth latency and the local producer patch (PERF-05)

### The producer floor

`speech` makes the producer regenerate its lookahead: `rewind_future_locked()` drops pre-generated frames from `max(actual_start - 14, last_sample + 9)`. The prefetch thread rebuilds the window covering the speech onset. `sample` answers only once that window exists.

On Honor (CPU) one 12-frame (0.4 s) speech window costs 0.20-0.30 s of model time + ~0.09 s of pure-Python rig math and seam blend. So `openani_sample` itself is not the blocker: `openani.rs` answers from the cached pose in ~3 ms and never waits.

Two parts of the producer, not the client, set the floor.

**A discarded window.** A window already being generated when `speech` arrives is discarded (`generation` bump) and generated again — 0.1-0.2 s of wasted work that lands right on the onset.

With an app-like clock (`time_ms` = wall time, like `ctx.elapsed * 1000` in the webview), `sample` after `speech` waits 0.24-0.29 s and the first mouth frame lands 0.5-0.8 s after the message. Without that discard it is 0.05-0.1 s and 0.36-0.5 s.

**Lock contention.** `rig_rotations` + the seam blend ran inside `append_window_locked` under the producer lock. A `sample` arriving while a window is finished queued behind ~60-80 ms of Python.

### The production patch

`third_party/openani-1/patches/openani_producer_speech_latency.patch` (v4, 270 lines, two files: `models/openani-1/openani_producer.py` and `models/openani-1/openani/model.py`) is the local patch for upstream OpenANImates (MIT, producer sha256 9808869e…). What it changes:

- **cancels an invalidated window instead of finishing it.** `FlowModel.sample` takes an optional `cancel` callback polled before every network call and returns `None` when it fires. `Body.window` polls it after the audio conditioning, after the body flow, after the features decode and around the face flow, returning `(None, None)`.

- `prefetch_loop` passes `cancel=lambda: gen != generation`. A window caught mid-way by a `speech`/`gesture`/preset rewind stops within one flow step instead of burning the remaining 0.1-0.2 s, and the rebuild starts at once.

- **batches `rig_rotations` and the seam blend over the joints** (upstream loops 43 joints x 13 frames with ~7 scipy calls each; now one scipy batch per step). Bit-exact against the upstream loops (max abs diff 0.0 on random 43x13 quaternions, `C:\hermes\perf05\test_vec.py`), ~50 + 57 ms → a few ms per window.

- moves the two pure-Python steps out of the producer lock (`prepare_window`), leaving only a generation check and the list extend under it — a `sample` that arrives while a window is finished no longer queues behind them.

### Measurements

Measured on Honor (app-like clock; `run_series2.py`/`run_series3.py`, quiet = YUI stopped):

| variant | first_mouth_ms | max_lat_ms |
|---|---|---|
| upstream / v3 (quiet, 3 runs) | 485-679 (med ~650) | 100-209 |
| v4, cushion 9 (quiet, 3 runs) | 368, 402, 568 | 18-27 |
| v4, cushion 5 (quiet, 3 runs) | 336, 370, 402 | 102-134 |
| v4, cushion 9 (YUI running, 2 runs) | 394, 641 | 137-158 |
| v4, cushion 5 (YUI running, 2 runs) | 394, 658 | 252-322 |

### Choosing the cushion

Cushion 5 starts the mouth earlier in animation time but its `max_lat` goes past 0.3 s when YUI's own producer competes for the CPU. So the patch keeps the upstream cushion of 9 frames.

Rejected earlier: cushion 9 → 2 (first `sample` waits a whole window), wav decode in its own thread (neutral, races with the rewind), and moving the seat of the speech rewind without the cancel hook (the discarded window was the real cost).

### Applying the patch

Apply on the machine that hosts the producer (a `.orig` backup first; the patch touches the two files in place, then restart YUI so its producer starts from the patched code):

    cd C:\hermes\openanimates
    copy models\openani-1\openani_producer.py models\openani-1\openani_producer.py.orig
    copy models\openani-1\openani\model.py models\openani-1\openani\model.py.orig
    git apply --check C:\hermes\perf05\perf05_v4.patch     # rc=0 checked on Honor
    git apply C:\hermes\perf05\perf05_v4.patch

### The probe script

`scripts/openani/speech_latency_probe.py` measures speech → first mouth frame against a real producer at an app-like 30 fps.

`time_ms` comes from wall time. `--tick-clock` restores the old `tick * 33` clock, which drifts behind wall time and hides the discarded-window stall.

`--bones-file` takes white-space bone names. `--preset calm` sends the `motion_preset` the app sends. Without it the producer picks the `lively` style whose guidance runs three network passes per step.
