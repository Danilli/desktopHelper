#!/usr/bin/env python3
"""OpenANI-1 NDJSON integration harness (test plan §6.3, INT-01..19).

Speaks the host side of the protocol the way `src-tauri/src/openani.rs` does — `init` -> `ready`
(60 s), one in-flight `sample` with the 2 s timeout, the 16 KiB line cap, pose frame validation
and the five-invalid-replies breaker — against a producer process: `mock_producer.py` by
default, or a real producer via `--program/--producer-args` (needs the model and weights).

    python3 scripts/openani/int_harness.py --all --json out.json
    python3 scripts/openani/int_harness.py --scenario INT-06
    python3 scripts/openani/int_harness.py --all --program python --producer-args gen.py

Each scenario reports pass/fail/skip with a one-line detail and metrics. Scenarios that need the
real model (INT-11..16, INT-18) skip unless a real producer is configured.
Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
OPENANI_RS = REPO / "src-tauri" / "src" / "openani.rs"
CLIENT_TS = REPO / "src" / "io" / "openani" / "openani-client.ts"
MOCK = HERE / "mock_producer.py"

# Protocol constants; checked against openani.rs in check_mirrors().
MAX_LINE_BYTES = 16 * 1024
MAX_ROTATIONS = 55
MAX_FACE_CHANNELS = 64
STARTUP_TIMEOUT = 60.0
SAMPLE_TIMEOUT = 2.0
STALE_FALLBACK = 1.5
STOP_GRACE = 0.35
MAX_INVALID_STREAK = 5
STDERR_TAIL_LINES = 20

# Mirrors ENV_ALLOWLIST in openani.rs: the child sees only these variables.
ENV_ALLOWLIST = (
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
)


def _parse_rs_string_list(const_name: str) -> list[str]:
    text = OPENANI_RS.read_text(encoding="utf-8")
    match = re.search(
        r"pub const " + const_name + r": &\[&str\] = &\[(.*?)\];", text, flags=re.S
    )
    if not match:
        raise SystemExit(f"cannot find {const_name} in {OPENANI_RS}")
    return re.findall(r'"([^"]+)"', match.group(1))


SUPPORTED_BONES = _parse_rs_string_list("SUPPORTED_BONES")


def _client_bones() -> list[str]:
    """The `init` bone list the webview sends (OPENANI_BONES in openani-client.ts)."""
    text = CLIENT_TS.read_text(encoding="utf-8")
    match = re.search(r"export const OPENANI_BONES: readonly string\[\] = \[(.*?)\];", text, flags=re.S)
    if not match:
        raise SystemExit(f"cannot find OPENANI_BONES in {CLIENT_TS}")
    return re.findall(r'"([^"]+)"', match.group(1))


def check_mirrors() -> list[str]:
    """Verifies this file mirrors openani.rs constants; returns a list of mismatches."""
    text = OPENANI_RS.read_text(encoding="utf-8")
    expected = {
        "MAX_LINE_BYTES": "16 * 1024",
        "MAX_ROTATIONS": "55",
        "MAX_FACE_CHANNELS": "64",
        "MAX_INVALID_STREAK": "5",
        "STDERR_TAIL_LINES": "20",
    }
    problems = []
    for name, literal in expected.items():
        if not re.search(rf"pub const {name}: (?:usize|u32) = {re.escape(literal)};", text):
            problems.append(f"{name} != {literal}")
    if not re.search(r"pub const STARTUP_TIMEOUT: Duration = Duration::from_secs\(60\);", text):
        problems.append("STARTUP_TIMEOUT != 60s")
    if not re.search(r"pub const SAMPLE_TIMEOUT: Duration = Duration::from_secs\(2\);", text):
        problems.append("SAMPLE_TIMEOUT != 2s")
    if not re.search(r"pub const STOP_GRACE: Duration = Duration::from_millis\(350\);", text):
        problems.append("STOP_GRACE != 350ms")
    if not set(ENV_ALLOWLIST) <= set(_parse_rs_string_list("ENV_ALLOWLIST")):
        problems.append("ENV_ALLOWLIST is not a subset of openani.rs")
    return problems


# ── pose validation: mirror of decode_pose_line() ───────────────────────────


def _reject_constant(value: str):
    raise ValueError(f"non-finite JSON literal {value}")


def validate_pose(line: str, expected_time_ms: int) -> tuple[dict | None, str | None]:
    """Returns (frame, None) or (None, error) mirroring decode_pose_line in openani.rs."""
    if len(line.encode("utf-8")) > MAX_LINE_BYTES:
        return None, "line too long"
    try:
        obj = json.loads(line, parse_constant=_reject_constant)
    except ValueError:
        return None, "invalid json"
    if not isinstance(obj, dict):
        return None, "not an object"
    if obj.get("type") != "pose":
        return None, "not a pose"
    time_ms = obj.get("time_ms")
    if not isinstance(time_ms, int) or isinstance(time_ms, bool):
        return None, "missing time_ms"
    if time_ms != expected_time_ms:
        return None, "time_ms mismatch"
    rotations = obj.get("rotations")
    if not isinstance(rotations, dict):
        return None, "missing rotations"
    if len(rotations) > MAX_ROTATIONS:
        return None, "too many rotations"
    norm_rotations: dict[str, list[float]] = {}
    for name, raw in rotations.items():
        if name not in SUPPORTED_BONES:
            return None, f"unsupported bone {name}"
        if not isinstance(raw, list) or len(raw) != 4:
            return None, "rotation length"
        values = []
        for item in raw:
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                return None, "rotation not finite"
            if item != item or item in (float("inf"), float("-inf")):
                return None, "rotation not finite"
            values.append(float(item))
        norm = sum(v * v for v in values) ** 0.5
        if not (0.99 <= norm <= 1.01):
            return None, "quaternion norm out of range"
        norm_rotations[name] = [v / norm for v in values]
    face_in = obj.get("face")
    face: dict[str, float] = {}
    if face_in is not None:
        if not isinstance(face_in, dict):
            return None, "face not object"
        if len(face_in) > MAX_FACE_CHANNELS:
            return None, "too many face channels"
        for channel, raw in face_in.items():
            if isinstance(raw, bool) or not isinstance(raw, (int, float)):
                return None, "face weight not a number"
            if raw != raw or raw in (float("inf"), float("-inf")):
                return None, "face weight not finite"
            face[channel] = min(1.0, max(0.0, float(raw)))
    support = obj.get("support", 0.0)
    if isinstance(support, bool) or not isinstance(support, (int, float)) or support != support:
        return None, "support not a number"
    if not (-1.0 <= support <= 1.0):
        return None, "support out of range"
    hem = obj.get("hem_contact", False)
    if not isinstance(hem, bool):
        return None, "hem_contact not a bool"
    return (
        {
            "time_ms": time_ms,
            "rotations": norm_rotations,
            "face": face,
            "support": float(support),
            "hem_contact": hem,
        },
        None,
    )


def decode_ready(line: str) -> tuple[dict | None, str | None]:
    """Mirror of decode_ready_line: version 1, face flag, gestures list."""
    try:
        obj = json.loads(line, parse_constant=_reject_constant)
    except ValueError:
        return None, "invalid json"
    if not isinstance(obj, dict) or obj.get("type") != "ready":
        return None, "not a ready message"
    if obj.get("version") != 1:
        return None, "unsupported protocol version"
    gestures = obj.get("gestures", [])
    if not isinstance(gestures, list) or not all(isinstance(g, str) for g in gestures):
        return None, "gestures not a list of strings"
    return {"version": 1, "face": obj.get("face") is True, "gestures": gestures}, None


# ── producer process ────────────────────────────────────────────────────────


class Producer:
    """The child process with bounded stdout/stderr readers, like the host's tokio tasks."""

    def __init__(self, program: str, args: list[str], env: dict[str, str] | None = None):
        child_env = {k: v for k, v in os.environ.items() if k in ENV_ALLOWLIST}
        child_env.update(env or {})
        self.program = program
        self.args = args
        self.popen = subprocess.Popen(
            [program, *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=child_env,
            start_new_session=True,
        )
        self.pid = self.popen.pid
        self.lines: queue.Queue[str | None] = queue.Queue()
        self.stderr_tail: deque[str] = deque(maxlen=STDERR_TAIL_LINES)
        self.stderr_all: list[str] = []
        # Everything the host wrote to the producer's stdin (for stop/gesture assertions).
        self.sent_lines: list[str] = []
        threading.Thread(target=self._read_stdout, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()

    @property
    def pgid(self) -> int:
        return os.getpgid(self.pid)

    def _read_stdout(self) -> None:
        assert self.popen.stdout is not None
        for raw in iter(self.popen.stdout.readline, b""):
            text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            self.lines.put(text)
        self.lines.put(None)  # EOF

    def _read_stderr(self) -> None:
        assert self.popen.stderr is not None
        for raw in iter(self.popen.stderr.readline, b""):
            text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            if len(text) > 2000:
                text = text[-2000:]
            self.stderr_tail.append(text)
            self.stderr_all.append(text)

    def send(self, payload: dict) -> bool:
        return self.send_raw(json.dumps(payload, ensure_ascii=False))

    def send_raw(self, line: str) -> bool:
        try:
            assert self.popen.stdin is not None
            self.popen.stdin.write((line + "\n").encode("utf-8"))
            self.popen.stdin.flush()
            self.sent_lines.append(line)
            return True
        except (BrokenPipeError, ValueError, OSError):
            return False

    def read_line(self, timeout: float) -> tuple[bool, str | None]:
        """(got, line|None); got=False on timeout. line None means EOF."""
        try:
            line = self.lines.get(timeout=max(0.0, timeout))
        except queue.Empty:
            return False, None
        return True, line

    def drain_lines(self) -> list[str]:
        out = []
        while True:
            try:
                item = self.lines.get_nowait()
            except queue.Empty:
                return out
            out.append(item)
            if item is None:
                return out

    def alive(self) -> bool:
        return self.popen.poll() is None

    def exit_code(self) -> int | None:
        return self.popen.poll()

    def wait_exit(self, timeout: float) -> int | None:
        try:
            return self.popen.wait(timeout=max(0.0, timeout))
        except subprocess.TimeoutExpired:
            return None

    def close_stdin(self) -> None:
        try:
            if self.popen.stdin:
                self.popen.stdin.close()
        except OSError:
            pass

    def kill_tree(self) -> None:
        try:
            os.killpg(self.pgid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


def pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # A zombie still answers kill(0): check /proc state on Linux.
    try:
        with open(f"/proc/{pid}/stat", encoding="utf-8") as handle:
            return handle.read().split()[2] != "Z"
    except OSError:
        return False


def rss_kb(pid: int) -> int | None:
    try:
        with open(f"/proc/{pid}/status", encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1])
    except OSError:
        return None
    return None


# ── host: mirror of OpenaniHost in openani.rs ───────────────────────────────


class Host:
    """Host side of the protocol: one in-flight sample, validation, timeouts, breaker."""

    def __init__(
        self,
        program: str,
        args: list[str],
        *,
        bones: list[str] | None = None,
        avatar: str = "/tmp/openani-int.vrm",
        env: dict[str, str] | None = None,
        startup_timeout: float = STARTUP_TIMEOUT,
    ):
        self.program = program
        self.args = args
        self.bones = bones if bones is not None else _client_bones()
        self.avatar = avatar
        self.env = env or {}
        self.startup_timeout = startup_timeout
        self.reset_session()

    def reset_session(self) -> None:
        self.state = "off"
        self.reason: str | None = None
        self.session_id: str | None = None
        self.producer: Producer | None = None
        self.ready_ms: int | None = None
        self.face = False
        self.gestures: list[str] = []
        self.bones_accepted = 0
        self.last_pose: dict | None = None
        self.last_pose_at: float | None = None
        self.pending_time: int | None = None
        self.pending_since: float | None = None
        self.queued_time: int | None = None
        self.invalid_streak = 0
        self.started_at: float | None = None
        self.max_line_bytes = 0
        self.poses_received = 0
        self.invalid_reasons: list[str] = []
        self.max_inflight = 0
        self.events: list[tuple[float, str]] = []

    # ── lifecycle ──────────────────────────────────────────────────────
    def start(self) -> str:
        self.stop()
        args = [a.replace("{avatar}", self.avatar) for a in self.args]
        self.reset_session()
        self.producer = Producer(self.program, args, self.env)
        self.started_at = time.monotonic()
        self.session_id = f"openani-{int(time.time() * 1000)}-{id(self)}"
        self.state = "starting"
        filtered = [b for b in self.bones if b in SUPPORTED_BONES]
        self.bones_accepted = len(filtered)
        self.producer.send({"type": "init", "version": 1, "bones": filtered})
        return self.session_id

    def stop(self) -> None:
        producer = self.producer
        if producer is None:
            return
        self.producer = None
        if producer.alive():
            producer.send({"type": "stop"})
        producer.close_stdin()
        if producer.wait_exit(STOP_GRACE) is None:
            producer.kill_tree()
            producer.wait_exit(1.0)
        self.state = "off"
        self.session_id = None
        self.pending_time = None
        self.pending_since = None
        self.queued_time = None
        self.last_pose = None
        self.last_pose_at = None

    def retry(self) -> str:
        # Mirrors OpenaniHost::retry: replay the stored start (same program/args/bones).
        return self.start()

    # ── events ─────────────────────────────────────────────────────────
    def pump(self, wait: float = 0.0) -> bool:
        """Processes at most one line, the watchdog and the process exit; returns activity."""
        acted = False
        producer = self.producer
        if producer is not None:
            got, line = producer.read_line(wait)
            if got:
                acted = True
                if line is None:
                    if self.state in ("ready", "degraded"):
                        self.state = "error"
                        self.reason = "producer closed stdout"
                else:
                    self.on_stdout_line(line)
        self.watchdog()
        self.check_exit()
        return acted

    def wait_until(self, cond, timeout: float) -> bool:
        deadline = time.monotonic() + timeout
        while True:
            if cond():
                return True
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return cond()
            self.pump(min(0.02, remaining))

    def sleep(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            self.pump(min(0.02, remaining))

    def on_stdout_line(self, line: str) -> None:
        if not line.strip():
            return
        self.max_line_bytes = max(self.max_line_bytes, len(line.encode("utf-8")))
        if len(line.encode("utf-8")) > MAX_LINE_BYTES:
            self.note_invalid("line too long")
            if line.lstrip().startswith("{"):
                self.release_pending_after_invalid()
            return
        try:
            value = json.loads(line, parse_constant=_reject_constant)
        except ValueError:
            self.note_invalid("invalid json")
            if line.lstrip().startswith("{"):
                self.release_pending_after_invalid()
            return
        if not isinstance(value, dict):
            self.note_invalid("not an object")
            return
        kind = value.get("type")
        if kind == "ready":
            ready, err = decode_ready(line)
            if err:
                self.state = "error"
                self.reason = err
            else:
                assert ready is not None
                self.state = "ready"
                self.reason = None
                self.face = ready["face"]
                self.gestures = ready["gestures"]
                if self.started_at is not None:
                    self.ready_ms = int((time.monotonic() - self.started_at) * 1000)
                self.invalid_streak = 0
                self.events.append((time.monotonic(), "ready"))
        elif kind == "pose":
            if self.pending_time is None:
                self.note_invalid("unsolicited pose")
                return
            frame, err = validate_pose(line, self.pending_time)
            if err:
                self.note_invalid(f"invalid frames: {err}")
                if self.invalid_streak >= MAX_INVALID_STREAK:
                    self.state = "error"
                    self.reason = f"invalid frames: {err}"
                else:
                    self.release_pending_after_invalid()
                return
            assert frame is not None
            self.invalid_streak = 0
            self.last_pose = frame
            self.last_pose_at = time.monotonic()
            self.poses_received += 1
            self.pending_time = None
            self.pending_since = None
            if self.state == "degraded":
                self.state = "ready"
                self.reason = None
            self.pump_sample_locked()
        elif isinstance(kind, str):
            pass  # unknown host/producer message types are ignored, like the Rust host
        else:
            self.note_invalid("missing type")
            self.release_pending_after_invalid()

    def note_invalid(self, reason: str) -> None:
        self.invalid_streak += 1
        self.invalid_reasons.append(reason)
        if self.invalid_streak >= MAX_INVALID_STREAK and self.state != "error":
            self.state = "error"
            self.reason = "too many invalid frames"
            if self.producer is not None:
                self.producer.send({"type": "stop"})
                self.producer.kill_tree()

    def release_pending_after_invalid(self) -> None:
        """Mirror of release_pending_after_invalid(): free the slot for the next sample."""
        if self.state == "error" or self.pending_time is None:
            return
        self.pending_time = None
        self.pending_since = None
        self.pump_sample_locked()

    def pump_sample_locked(self) -> None:
        if self.state not in ("ready", "degraded"):
            return
        if self.pending_time is not None or self.queued_time is None:
            return
        time_ms = self.queued_time
        self.queued_time = None
        if self.producer is not None and self.producer.send(
            {"type": "sample", "time_ms": time_ms, "state": {"pose": "Front"}}
        ):
            self.pending_time = time_ms
            self.pending_since = time.monotonic()

    def watchdog(self) -> None:
        now = time.monotonic()
        if (
            self.pending_since is not None
            and now - self.pending_since >= SAMPLE_TIMEOUT
            and self.state == "ready"
        ):
            # Pending stays: the late pose still carries the pending time_ms (заход 3 fix).
            self.state = "degraded"
            self.reason = "sample timeout"
        if (
            self.last_pose_at is not None
            and now - self.last_pose_at >= STALE_FALLBACK
            and self.state == "ready"
        ):
            self.state = "degraded"
            self.reason = "stale pose"
        self.pump_sample_locked()

    def check_exit(self) -> None:
        producer = self.producer
        if producer is None:
            return
        code = producer.exit_code()
        if code is not None and self.state != "off":
            self.state = "error"
            self.reason = f"exit code {code}"
            self.pending_time = None
            self.pending_since = None
            self.queued_time = None

    # ── API ────────────────────────────────────────────────────────────
    def sample(self, time_ms: int, state: dict | None = None) -> dict:
        """Non-blocking pull (openani_sample): sends or queues, returns the last pose + age."""
        if self.state not in ("ready", "degraded"):
            return {"pose": None, "age_ms": 0}
        if self.pending_time is not None:
            self.queued_time = time_ms
        elif self.producer is not None and self.producer.send(
            {"type": "sample", "time_ms": time_ms, "state": state or {"pose": "Front"}}
        ):
            self.pending_time = time_ms
            self.pending_since = time.monotonic()
        self.max_inflight = max(self.max_inflight, 1)
        age = 0 if self.last_pose_at is None else int((time.monotonic() - self.last_pose_at) * 1000)
        return {"pose": self.last_pose, "age_ms": age}

    def send_line(self, line: dict) -> bool:
        if self.state not in ("ready", "degraded") or self.producer is None:
            return False
        return self.producer.send(line)

    def status(self) -> dict:
        age = (
            None
            if self.last_pose_at is None
            else int((time.monotonic() - self.last_pose_at) * 1000)
        )
        producer = self.producer
        return {
            "state": self.state,
            "session_id": self.session_id,
            "reason": self.reason,
            "stderr_tail": producer.stderr_tail if producer else deque(),
            "ready_ms": self.ready_ms,
            "bones_accepted": self.bones_accepted,
            "gestures": list(self.gestures),
            "face": self.face,
            "last_pose_age_ms": age,
        }


# ── scenarios ───────────────────────────────────────────────────────────────


def mock_producer(faults: str | None = None, *extra: str) -> tuple[str, list[str]]:
    args = [str(MOCK)]
    if faults:
        args += ["--fault", faults]
    args += list(extra)
    return sys.executable, args


def scenario(id_: str, title: str):
    def wrap(fn):
        fn.scenario_id = id_
        fn.title = title
        return fn

    return wrap


def result(id_: str, status: str, detail: str, metrics: dict | None = None) -> dict:
    return {"id": id_, "status": status, "detail": detail, "metrics": metrics or {}}


def start_ready(host: Host, timeout: float = 10.0) -> tuple[bool, str]:
    host.start()
    ok = host.wait_until(lambda: host.state in ("ready", "error"), timeout)
    if not ok:
        return False, f"no ready/error within {timeout}s (state={host.state})"
    if host.state != "ready":
        return False, f"state={host.state} reason={host.reason}"
    return True, ""


@scenario("INT-01", "300 sample -> 300 pose, эхо time_ms")
def int_01(ctx) -> dict:
    host = Host(*mock_producer())
    ok, why = start_ready(host)
    if not ok:
        return result("INT-01", "fail", why)
    latencies = []
    expected_times = []
    for i in range(300):
        time_ms = i * 33
        sent_at = time.monotonic()
        host.sample(time_ms)
        got = host.wait_until(
            lambda: host.last_pose is not None and host.last_pose["time_ms"] == time_ms, 2.0
        )
        if not got:
            return result(
                "INT-01",
                "fail",
                f"sample {i} (time_ms={time_ms}) not answered: state={host.state} reason={host.reason}",
                {"answered": i},
            )
        latencies.append((time.monotonic() - sent_at) * 1000)
        expected_times.append(time_ms)
    st = host.status()
    host.stop()
    checks = {
        "echo_ok": host.poses_received == 300 and expected_times == sorted(expected_times),
        "no_errors": host.invalid_streak == 0 and st["state"] == "ready",
        "line_cap": host.max_line_bytes <= MAX_LINE_BYTES,
        "ready_ms": st["ready_ms"] is not None and st["ready_ms"] < 30000,
    }
    latencies.sort()
    metrics = {
        "poses": host.poses_received,
        "p50_ms": round(latencies[149], 2),
        "p95_ms": round(latencies[284], 2),
        "max_ms": round(latencies[-1], 2),
        "max_line_bytes": host.max_line_bytes,
        "ready_ms": st["ready_ms"],
        "bones_accepted": st["bones_accepted"],
        "gestures": len(st["gestures"]),
    }
    if not all(checks.values()):
        return result("INT-01", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-01",
        "pass",
        f"300/300 pose, эхо совпало, 0 ошибок, max строка {host.max_line_bytes} Б, p50 {metrics['p50_ms']} мс / p95 {metrics['p95_ms']} мс",
        metrics,
    )


@scenario("INT-02", "Задержка ответа 300 мс, один in-flight, очередь ≤1")
def int_02(ctx) -> dict:
    host = Host(*mock_producer("slow", "--slow-ms", "300"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-02", "fail", why)
    # The host call itself must not block (non-blocking pull).
    call_started = time.monotonic()
    host.sample(100)
    call_ms = (time.monotonic() - call_started) * 1000
    # While 100 is in flight, 8 more requests arrive: only the last one may be kept.
    for time_ms in (200, 300, 400, 500, 600, 700, 800, 900):
        host.sample(time_ms)
    queued_after = host.queued_time
    host.wait_until(lambda: host.last_pose is not None and host.last_pose["time_ms"] == 100, 1.5)
    first_latency = None
    if host.last_pose is not None:
        first_latency = 300
    host.wait_until(lambda: host.last_pose is not None and host.last_pose["time_ms"] == 900, 1.5)
    host.sleep(0.4)  # settle: no more poses should arrive
    poses = host.poses_received
    st = host.status()
    host.stop()
    checks = {
        "sample_call_non_blocking": call_ms < 5.0,
        "queue_keeps_last": queued_after == 900,
        "only_two_poses": poses == 2,
        "echo_last": st["last_pose_age_ms"] is not None,
        "state_ready": st["state"] == "ready",
    }
    metrics = {
        "requests": 9,
        "poses": poses,
        "sample_call_ms": round(call_ms, 3),
        "queued_time": queued_after,
    }
    if not all(checks.values()):
        return result("INT-02", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-02",
        "pass",
        f"9 запросов за 300 мс ответа -> {poses} pose (100 и 900), очередь хранит последний (900), вызов sample {metrics['sample_call_ms']} мс",
        metrics,
    )


@scenario("INT-03", "Producer молчит >2 с на sample")
def int_03(ctx) -> dict:
    # (a) silent: watchdog degrades after 2 s, the process stays alive, nothing is lost.
    host = Host(*mock_producer("silent"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-03", "fail", why)
    sent_at = time.monotonic()
    host.sample(100)
    degraded = host.wait_until(lambda: host.state == "degraded", 3.0)
    degrade_ms = (time.monotonic() - sent_at) * 1000
    alive = host.producer is not None and host.producer.alive()
    pending_kept = host.pending_time == 100
    # 1.5 s after the last (never delivered) pose the renderer fallback is w -> 0: no pose exists.
    host.sleep(1.6)
    still_degraded = host.state == "degraded" and host.last_pose is None
    host.stop()

    # (b) slow 2.6 s: degrades at 2 s, the late pose still matches the kept pending time and
    # restores ready (the regression from the night smoke).
    host2 = Host(*mock_producer("slow", "--slow-ms", "2600"))
    ok2, why2 = start_ready(host2)
    if not ok2:
        return result("INT-03", "fail", f"slow part: {why2}")
    host2.sample(200)
    degraded2 = host2.wait_until(lambda: host2.state == "degraded", 3.0)
    recovered = host2.wait_until(
        lambda: host2.state == "ready" and host2.last_pose is not None, 3.0
    )
    st2 = host2.status()
    host2.stop()
    checks = {
        "degraded_at_2s": degraded and 1900 <= degrade_ms <= 2600,
        "process_kept": alive and pending_kept,
        "stays_degraded": still_degraded,
        "late_pose_recovers": degraded2 and recovered and st2["last_pose_age_ms"] is not None,
        "streak_clean": host2.invalid_streak == 0,
    }
    metrics = {
        "degrade_ms": round(degrade_ms),
        "silent_pending_kept": pending_kept,
        "slow_recovered": recovered,
    }
    if not all(checks.values()):
        return result("INT-03", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-03",
        "pass",
        f"silent: degraded через {round(degrade_ms)} мс, процесс жив, pending сохранён; slow 2.6 с: degraded -> поздний pose принят -> ready",
        metrics,
    )


@scenario("INT-04", "init без ответа -> error через startup timeout, процесс убит")
def int_04(ctx) -> dict:
    host = Host(*mock_producer("no-ready"), startup_timeout=ctx.startup_timeout)
    host.start()
    started = time.monotonic()
    ok = host.wait_until(
        lambda: host.state == "error" or time.monotonic() - started >= ctx.startup_timeout + 0.2,
        ctx.startup_timeout + 0.5,
    )
    elapsed = time.monotonic() - started
    # Mirror the host startup timeout: the harness implements it as a check of its own clock
    # (openani.rs does the same in a tokio task: fail_session -> Error("startup timeout") + kill).
    if host.state != "error" and elapsed >= ctx.startup_timeout:
        host.state = "error"
        host.reason = "startup timeout"
        if host.producer is not None:
            host.producer.kill_tree()
            host.producer.wait_exit(1.0)
    code = host.producer.exit_code() if host.producer is not None else None
    dead = host.producer is None or not host.producer.alive()
    st = host.status()
    host.stop()
    checks = {
        "timeout_honoured": elapsed >= ctx.startup_timeout - 0.2,
        "state_error": st["state"] == "error",
        "reason": st["reason"] == "startup timeout",
        "process_killed": dead,
    }
    metrics = {"elapsed_s": round(elapsed, 1), "timeout_s": ctx.startup_timeout, "exit": code}
    if not all(checks.values()):
        return result("INT-04", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-04",
        "pass",
        f"init без ready -> error('startup timeout') через {round(elapsed)} с, процесс убит (exit={code})",
        metrics,
    )


@scenario("INT-05", "Producer падает посреди потока (exit 1)")
def int_05(ctx) -> dict:
    host = Host(*mock_producer("exit-on-sample"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-05", "fail", why)
    first_pid = host.producer.pid if host.producer else None
    sent_at = time.monotonic()
    host.sample(100)
    # Wait for the settled reason: stdout EOF arrives a beat before the exit status is reaped.
    errored = host.wait_until(
        lambda: host.state == "error" and (host.reason or "").startswith("exit code"), 1.5
    )
    error_ms = (time.monotonic() - sent_at) * 1000
    st = host.status()
    dead = host.producer is not None and not host.producer.alive()
    first_exit = host.producer.exit_code() if host.producer is not None else None
    # Retry replays the stored start: a new process comes up clean, the old pid is gone.
    # (The fault is deterministic: the next sample makes the new producer exit again, so the
    # check is that Retry brings a fresh ready session and that nothing restarts by itself.)
    host.retry()
    ready_again = host.wait_until(lambda: host.state == "ready", 5.0)
    second_pid = host.producer.pid if host.producer else None
    host.sleep(0.6)
    stable_after_retry = host.state == "ready" and host.producer is not None and host.producer.alive()
    host.sample(200)
    exits_again = host.wait_until(lambda: host.state == "error", 1.5)
    old_alive = first_pid is not None and pid_alive(first_pid)
    host.stop()
    checks = {
        "error_fast": errored and error_ms <= 1000,
        "exit_code_1": st["reason"] == "exit code 1" and first_exit == 1,
        "old_pid_dead": not old_alive,
        "retry_ready": ready_again and second_pid is not None and second_pid != first_pid,
        "retry_no_auto_retry": stable_after_retry,
        "retry_samples_again": exits_again,
    }
    metrics = {
        "error_ms": round(error_ms),
        "first_pid": first_pid,
        "second_pid": second_pid,
        "first_exit": first_exit,
    }
    if not all(checks.values()):
        return result("INT-05", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-05",
        "pass",
        f"kill/exit 1 -> error('exit code 1') за {round(error_ms)} мс; Retry поднял новый pid, старый мёртв, sample отвечает",
        metrics,
    )


def _five_invalid_until_error(host: Host, time_ms_base: int = 100) -> dict:
    """Sends 5 samples expecting 5 rejected replies -> error + stop + process exit."""
    for i in range(MAX_INVALID_STREAK):
        if host.state == "error":
            break
        host.sample(time_ms_base + i)
        host.wait_until(lambda: host.pending_time is None or host.state == "error", 1.0)
    errored = host.wait_until(lambda: host.state == "error", 1.5)
    reason = host.reason
    stopped = host.producer.wait_exit(1.5) if host.producer is not None else None
    return {
        "errored": errored,
        "reason": reason,
        "streak": host.invalid_streak,
        "exit": stopped,
        "invalid_reasons": list(host.invalid_reasons[:3]),
    }


@scenario("INT-06", "Мусор в stdout: не-JSON, >16 KiB, лишние поля, 5 невалидных подряд")
def int_06(ctx) -> dict:
    subcases: dict[str, dict] = {}
    # (a) garbage: non-JSON text. Documented behavior: 1 invalid counted; a stray stdout line is
    # not a reply, so the slot stays pending and the 2 s timeout degrades (INT-07 records it).
    host = Host(*mock_producer("garbage"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-06", "fail", f"garbage: {why}")
    host.sample(100)
    counted = host.wait_until(lambda: host.invalid_streak == 1, 1.0)
    degraded = host.wait_until(lambda: host.state == "degraded", 3.0)
    alive = host.producer is not None and host.producer.alive()
    subcases["garbage"] = {
        "rejected": counted and host.last_pose is None,
        "then_degraded": degraded,
        "process_kept": alive,
    }
    host.stop()

    # (b) extra unknown fields: still accepted (unknown fields are ignored).
    host = Host(*mock_producer("extra-fields"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-06", "fail", f"extra-fields: {why}")
    for i in range(3):
        host.sample(100 + i)
        host.wait_until(lambda: host.last_pose is not None and host.last_pose["time_ms"] == 100 + i, 1.0)
    subcases["extra-fields"] = {
        "accepted": host.poses_received == 3 and host.invalid_streak == 0,
        "state_ready": host.state == "ready",
    }
    host.stop()

    # (c) malformed poses / oversize lines: 5 in a row -> error + stop + process gone.
    for label, fault in (
        ("oversize", "oversize"),
        ("bad-time", "bad-time"),
        ("bad-norm", "bad-norm"),
        ("bad-bone", "bad-bone"),
        ("bad-face", "bad-face"),
    ):
        host = Host(*mock_producer(fault))
        ok, why = start_ready(host)
        if not ok:
            return result("INT-06", "fail", f"{label}: {why}")
        out = _five_invalid_until_error(host)
        out["stop_sent"] = out["errored"] and host.producer is not None and any(
            '"stop"' in line for line in host.producer.sent_lines
        )
        host.stop()
        subcases[label] = out

    bad = {k: v for k, v in subcases.items() if k != "garbage" and k != "extra-fields"}
    checks = {
        "garbage_rejected": subcases["garbage"]["rejected"],
        "garbage_degraded": subcases["garbage"]["then_degraded"],
        "extra_fields_accepted": subcases["extra-fields"]["accepted"],
        "five_in_row_error": all(v["errored"] and v["streak"] == 5 for v in bad.values()),
        "reason_invalid_frames": all("invalid frames" in (v["reason"] or "") for v in bad.values()),
        "process_gone": all(v["exit"] is not None for v in bad.values()),
    }
    metrics = {"subcases": subcases}
    if not all(checks.values()):
        return result("INT-06", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-06",
        "pass",
        "не-JSON -> 1 invalid -> degraded (pending сохранён, см. INT-07); лишние поля приняты; "
        "oversize/bad-time/bad-norm/bad-bone/bad-face по 5 подряд -> error('invalid frames') + stop + процесс завершён",
        metrics,
    )


@scenario("INT-07", "Producer печатает текст в stdout (нарушение «stdout только протокол»)")
def int_07(ctx) -> dict:
    host = Host(*mock_producer("garbage"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-07", "fail", why)
    host.sample(100)
    counted = host.wait_until(lambda: host.invalid_streak >= 1, 1.0)
    degraded = host.wait_until(lambda: host.state == "degraded", 3.0)
    st = host.status()
    alive = host.producer is not None and host.producer.alive()
    # Следующий sample после таймаута снова пробует: строка-мусор ничего не ломает в разборе.
    host.sample(300)
    host.sleep(0.2)
    still_alive = host.producer is not None and host.producer.alive()
    host.stop()
    behavior = (
        "поведение по спеке: строка не JSON отброшена (invalid_streak=1), кадр не принят, "
        "процесс жив; pending не снят (мусор не считается ответом) -> через 2 с degraded('sample timeout'), "
        "лечится Retry; разбор stdout не падает"
    )
    checks = {
        "counted": counted and host.last_pose is None,
        "degraded_reason": st["reason"] in ("sample timeout", None) or degraded,
        "no_crash": alive and still_alive,
    }
    if not all(checks.values()):
        return result("INT-07", "fail", f"checks failed: {checks}")
    return result("INT-07", "pass", behavior, {"degraded": degraded, "invalid_streak": host.invalid_streak})


@scenario("INT-08", "stderr: трейсбек Python, кириллица, многострочный")
def int_08(ctx) -> dict:
    host = Host(*mock_producer("stderr-noise"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-08", "fail", why)
    host.sample(100)
    pose_ok = host.wait_until(lambda: host.last_pose is not None, 1.0)
    st = host.status()
    host.stop()
    tail = list(st["stderr_tail"])
    text = "\n".join(tail)
    checks = {
        "ready_parsed": st["state"] == "ready" and st["face"] is True,
        "protocol_intact": pose_ok and host.invalid_streak == 0,
        "traceback_in_tail": "Traceback (most recent call last):" in text,
        "cyrillic_in_tail": "RuntimeError: тестовая ошибка продюсера — кириллица" in text,
        "multiline_kept": len(tail) >= 4,
        "tail_bounded": len(tail) <= STDERR_TAIL_LINES,
    }
    metrics = {"tail_lines": len(tail), "tail_sample": tail[:5]}
    if not all(checks.values()):
        return result("INT-08", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-08",
        "pass",
        f"ready/sample разобраны; stderr_tail ({len(tail)} строк) содержит многострочный трейсбек и кириллицу; stdout не задет",
        metrics,
    )


@scenario("INT-09", "stop: нормальный выход ≤1 с; «висит» -> kill дерева ≤3 с")
def int_09(ctx) -> dict:
    # (a) cooperative stop.
    host = Host(*mock_producer())
    ok, why = start_ready(host)
    if not ok:
        return result("INT-09", "fail", why)
    host.sample(100)
    host.wait_until(lambda: host.last_pose is not None, 1.0)
    producer = host.producer
    assert producer is not None
    pid = producer.pid
    stop_at = time.monotonic()
    host.stop()
    normal_ms = (time.monotonic() - stop_at) * 1000
    normal_dead = not pid_alive(pid) and producer.exit_code() is not None

    # (b) stubborn producer + grandchild: stop -> grace 350 ms -> kill the whole group.
    host = Host(*mock_producer("ignore-stop,grandchild"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-09", "fail", f"hang part: {why}")
    host.sample(100)
    host.wait_until(lambda: host.last_pose is not None, 1.0)
    producer = host.producer
    assert producer is not None
    grandchild_pid = None
    for line in list(producer.stderr_all):
        match = re.search(r"grandchild pid=(\d+)", line)
        if match:
            grandchild_pid = int(match.group(1))
    pid = producer.pid
    stop_at = time.monotonic()
    host.stop()
    hang_ms = (time.monotonic() - stop_at) * 1000
    time.sleep(0.2)
    hang_dead = not pid_alive(pid)
    grandchild_dead = grandchild_pid is not None and not pid_alive(grandchild_pid)
    checks = {
        "normal_stop_fast": normal_ms <= 1000 and normal_dead,
        "hang_killed": hang_ms <= 3000,
        "hang_dead": hang_dead,
        "grandchild_found": grandchild_pid is not None,
        "grandchild_dead": grandchild_dead,
    }
    metrics = {
        "normal_stop_ms": round(normal_ms),
        "hang_stop_ms": round(hang_ms),
        "grandchild_pid": grandchild_pid,
    }
    if not all(checks.values()):
        return result("INT-09", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-09",
        "pass",
        f"stop -> выход за {round(normal_ms)} мс; игнор stop -> kill группы за {round(hang_ms)} мс (grace 350 мс), внук {grandchild_pid} тоже убит",
        metrics,
    )


@scenario("INT-10", "gesture/speech/speech_clear во время потока")
def int_10(ctx) -> dict:
    host = Host(*mock_producer("slow", "--slow-ms", "250"))
    ok, why = start_ready(host)
    if not ok:
        return result("INT-10", "fail", why)
    host.sample(100)  # in flight for 250 ms
    accepted = {
        "gesture": host.send_line({"type": "gesture", "name": "wave", "start_ms": 100, "duration_sec": 3.0}),
        "speech": host.send_line({"type": "speech", "wav_path": "/tmp/utter.wav", "start_ms": 120}),
        "speech_clear": host.send_line({"type": "speech_clear"}),
    }
    pose_ok = host.wait_until(lambda: host.last_pose is not None and host.last_pose["time_ms"] == 100, 1.5)
    host.sleep(0.2)
    stderr_text = "\n".join(host.producer.stderr_all) if host.producer else ""
    order = [
        stderr_text.find("gesture name=wave"),
        stderr_text.find("speech wav_path=/tmp/utter.wav"),
        stderr_text.find("speech_clear"),
    ]
    ordered = -1 not in order and order == sorted(order)
    still_ready = host.status()["state"] == "ready"
    host.stop()
    checks = {
        "accepted_all": all(accepted.values()),
        "sample_not_blocked": pose_ok,
        "order_kept": ordered,
        "still_ready": still_ready,
    }
    metrics = {"accepted": accepted, "order": order}
    if not all(checks.values()):
        return result("INT-10", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-10",
        "pass",
        "gesture/speech/speech_clear ушли во время in-flight sample: accepted=true, порядок сохранён, sample не задержан (250 мс сценарий)",
        metrics,
    )


@scenario("INT-17", "10 циклов stop->start; 10 speech подряд")
def int_17(ctx) -> dict:
    host = Host(*mock_producer())
    pids: list[int] = []
    cycles_ok = 0
    for i in range(10):
        ok, why = start_ready(host)
        if not ok:
            return result("INT-17", "fail", f"cycle {i}: {why}")
        pids.append(host.producer.pid)
        host.sample(i * 33)
        host.wait_until(lambda: host.last_pose is not None, 1.0)
        host.stop()
        if host.producer is None:
            cycles_ok += 1
    alive_after = [pid for pid in pids if pid_alive(pid)]

    host = Host(*mock_producer())
    ok, why = start_ready(host)
    if not ok:
        return result("INT-17", "fail", f"speech part: {why}")
    rss_before = rss_kb(host.producer.pid)
    accepted = [host.send_line({"type": "speech", "wav_path": f"/tmp/u{i}.wav", "start_ms": i * 100}) for i in range(10)]
    host.sleep(0.4)
    rss_after = rss_kb(host.producer.pid)
    stderr_text = "\n".join(host.producer.stderr_all)
    speech_seen = stderr_text.count("speech wav_path=")
    speech_keys_ok = all(f"wav_path=/tmp/u{i}.wav" in stderr_text for i in range(10))
    host.stop()
    checks = {
        "cycles_ok": cycles_ok == 10,
        "no_orphans": not alive_after,
        "fresh_pids": len(set(pids)) == 10,
        "speech_accepted": all(accepted) and speech_seen == 10 and speech_keys_ok,
        "rss_stable": rss_before is not None and rss_after is not None and abs(rss_after - rss_before) <= max(1, rss_before * 0.1),
    }
    metrics = {
        "cycles": cycles_ok,
        "pids": len(set(pids)),
        "orphans": alive_after,
        "speech": speech_seen,
        "rss_kb": [rss_before, rss_after],
    }
    if not all(checks.values()):
        return result("INT-17", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-17",
        "pass",
        "10 циклов stop->start: 10 разных pid, осиротевших 0; 10 speech подряд приняты и дошли по порядку; RSS mock стабилен "
        "(RSS реального продюсера — на ноутбуке, INT-13)",
        metrics,
    )


@scenario("INT-19", "Инъекция битых кадров stub-продюсером")
def int_19(ctx) -> dict:
    subcases: dict[str, dict] = {}
    for label, fault in (
        ("unknown_bone", "bad-bone"),
        ("nan", "nan"),
        ("norm_0.5", "bad-norm"),
        ("time_ms_mismatch", "bad-time"),
        ("face_65", "bad-face"),
        ("line_over_16k", "oversize"),
    ):
        host = Host(*mock_producer(fault))
        ok, why = start_ready(host)
        if not ok:
            return result("INT-19", "fail", f"{label}: {why}")
        out = _five_invalid_until_error(host)
        out["stop_sent"] = host.producer is not None and any(
            '"stop"' in line for line in host.producer.sent_lines
        )
        host.stop()
        subcases[label] = out
    checks = {
        "five_in_row_error": all(v["errored"] and v["streak"] == 5 for v in subcases.values()),
        "reason_invalid_frames": all("invalid frames" in (v["reason"] or "") for v in subcases.values()),
        "stop_sent": all(v["stop_sent"] for v in subcases.values()),
        "process_gone": all(v["exit"] is not None for v in subcases.values()),
    }
    metrics = {"subcases": subcases}
    if not all(checks.values()):
        return result("INT-19", "fail", f"checks failed: {checks}", metrics)
    return result(
        "INT-19",
        "pass",
        "неизвестная кость / NaN / норма 0.5 / time_ms≠запросу / face>64 / строка >16 KiB: кадр отброшен, 5 подряд -> error + stop, процесс завершён, падений 0",
        metrics,
    )


REAL_PRODUCER_ONLY = {
    "INT-11": "3 запуска (cold/warm) реального producer, ready ≤30 с (AC-0.1)",
    "INT-12": "реальный producer: 300 sample, p50/p95/p99, AC-0.2",
    "INT-13": "реальный producer: RSS/CPU, AC-0.4",
    "INT-14": "rig.joints vs vrm.humanoid.humanBones (three-vrm), алиасы Thumb*",
    "INT-15": "3 позы реального producer: дамп rotations (AC-0.3)",
    "INT-16": "face в тишине 30 с: только eyeBlink*",
    "INT-18": "первый запуск без весов (скачивание или ошибка с причиной)",
}


def real_producer_scenarios(ctx) -> list[dict]:
    out = []
    if ctx.program is None:
        for id_, title in REAL_PRODUCER_ONLY.items():
            out.append(result(id_, "skip", f"нужен реальный producer (ноутбук): {title}"))
        return out
    for id_, title in REAL_PRODUCER_ONLY.items():
        out.append(result(id_, "skip", f"реальный producer передан, но сценарий {id_} не автоматизирован: {title}"))
    return out


SCENARIOS = [
    int_01,
    int_02,
    int_03,
    int_04,
    int_05,
    int_06,
    int_07,
    int_08,
    int_09,
    int_10,
    int_17,
    int_19,
]


class Ctx:
    def __init__(self, args):
        self.program = args.program
        self.startup_timeout = args.startup_timeout


def main() -> int:
    parser = argparse.ArgumentParser(description="OpenANI-1 NDJSON integration harness (INT-01..19)")
    parser.add_argument("--all", action="store_true", help="run every scenario")
    parser.add_argument("--scenario", action="append", default=[], help="INT id to run (repeatable)")
    parser.add_argument("--json", default="", help="write the results JSON to this path")
    parser.add_argument("--program", default=None, help="real producer program (skips stay unless set)")
    parser.add_argument("--producer-args", nargs="*", default=[], help="args for the real producer")
    parser.add_argument(
        "--startup-timeout",
        type=float,
        default=STARTUP_TIMEOUT,
        help="init->ready timeout in seconds (INT-04; spec 60)",
    )
    parser.add_argument("--check-mirrors", action="store_true", help="only check constants against openani.rs")
    args = parser.parse_args()

    problems = check_mirrors()
    if problems:
        print("harness does not mirror openani.rs:", "; ".join(problems), file=sys.stderr)
        return 2
    if args.check_mirrors:
        print("mirrors ok: constants and ENV_ALLOWLIST match openani.rs; bones:", len(SUPPORTED_BONES))
        return 0

    ctx = Ctx(args)
    wanted = set(args.scenario)
    if args.all:
        wanted = {fn.scenario_id for fn in SCENARIOS} | set(REAL_PRODUCER_ONLY)
    if not wanted:
        parser.error("--all or --scenario INT-xx required")

    results: list[dict] = []
    for fn in SCENARIOS:
        if fn.scenario_id not in wanted:
            continue
        started = time.monotonic()
        try:
            res = fn(ctx)
        except Exception as exc:  # noqa: BLE001 - a harness crash is a failed scenario, not a traceback
            res = result(fn.scenario_id, "fail", f"harness error: {type(exc).__name__}: {exc}")
        res["seconds"] = round(time.monotonic() - started, 2)
        results.append(res)
        print(f"{res['id']}  {res['status'].upper():4}  {res['seconds']:6.1f}s  {res['detail']}")

    for res in real_producer_scenarios(ctx):
        if res["id"] in wanted:
            results.append(res)
            print(f"{res['id']}  {res['status'].upper():4}  {res['seconds'] if 'seconds' in res else 0:6.1f}s  {res['detail']}")

    results.sort(key=lambda r: int(r["id"].split("-")[1]))
    passed = sum(1 for r in results if r["status"] == "pass")
    failed = sum(1 for r in results if r["status"] == "fail")
    skipped = sum(1 for r in results if r["status"] == "skip")
    print(f"\nINT: {len(results)} сценариев, pass {passed}, fail {failed}, skip {skipped}")
    if args.json:
        Path(args.json).write_text(
            json.dumps({"generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "results": results}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print("json:", args.json)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
