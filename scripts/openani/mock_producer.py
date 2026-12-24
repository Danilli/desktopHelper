#!/usr/bin/env python3
"""OpenANI-1 protocol stub for offline QA (INT-01..10, INT-19 of the test plan).

Speaks the same NDJSON over stdin/stdout as the real producer, so the RDP smoke can point
`neuro_motion.program` / `args` at it and reproduce host behavior without the model or weights:

    program: <python.exe>
    args:
      scripts/openani/mock_producer.py
      --fault garbage
      --ready-delay 0.5

Faults (`--fault`, repeatable or comma-separated):
  garbage        every sample is answered with a non-JSON line (INT-06)
  slow           each pose is delayed by --slow-ms (INT-02)
  silent         samples are never answered (INT-03: sample timeout -> degraded)
  oversize       pose line longer than 16 KiB (INT-06)
  bad-time       pose echoes time_ms+1 (INT-06 desync)
  bad-norm       quaternion with norm 0.5 (INT-06/19)
  nan            raw NaN literal in a rotation (invalid JSON for serde_json, INT-19)
  bad-bone       an unsupported joint name (INT-19)
  bad-face       more than 64 face channels (INT-19)
  exit-on-sample the process exits with code 1 on the first sample (INT-05)
  stderr-noise   multiline Cyrillic traceback on stderr before ready (INT-08)
  no-ready       init is never answered (INT-04; host times out after 60 s)
  bad-ready      ready carries an unsupported protocol version (INT-19)
  extra-fields   valid pose plus unknown top-level keys (INT-06: must still be accepted)
  ignore-stop    the process ignores `stop` and keeps running (INT-09: kill tree)
  grandchild     spawns a sleeping child process and logs its pid (INT-09/17 tree kill)
"""

import argparse
import json
import math
import subprocess
import sys
import time

GESTURES = [
    "wave",
    "heart",
    "heart-send",
    "wave-both",
    "wave-high",
    "heart-cheek",
    "hem",
    "nod",
]
ALL_FAULTS = {
    "garbage",
    "slow",
    "silent",
    "oversize",
    "bad-time",
    "bad-norm",
    "nan",
    "bad-bone",
    "bad-face",
    "exit-on-sample",
    "stderr-noise",
    "no-ready",
    "bad-ready",
    "extra-fields",
    "ignore-stop",
    "grandchild",
}


def log_err(message: str) -> None:
    # The host keeps the last stderr lines for the settings panel.
    print(f"mock_producer: {message}", file=sys.stderr, flush=True)


def send(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def sway(time_ms: int) -> dict:
    """A gentle idle sway: unit quaternions only, so the host validator accepts every frame."""
    angle = 0.15 * math.sin(time_ms / 500.0)
    s = math.sin(angle / 2.0)
    c = math.cos(angle / 2.0)
    blink = 0.05 + 0.05 * abs(math.sin(time_ms / 900.0))
    return {
        "type": "pose",
        "time_ms": time_ms,
        "rotations": {
            "spine": [0.0, s, 0.0, c],
            "head": [s * 0.3, 0.0, 0.0, c],
        },
        "face": {"eyeBlinkLeft": blink, "eyeBlinkRight": blink},
        "support": 0.0,
        "hem_contact": False,
    }


def answer_sample(request: dict, faults: set, slow_ms: int) -> None:
    time_ms = int(request.get("time_ms", 0))
    if "exit-on-sample" in faults:
        log_err("simulated crash on sample")
        sys.exit(1)
    if "silent" in faults:
        return
    if "slow" in faults:
        time.sleep(slow_ms / 1000.0)
    if "garbage" in faults:
        print("not json at all", flush=True)
        return
    if "oversize" in faults:
        frame = sway(time_ms)
        frame["padding"] = "x" * (17 * 1024)
        print(json.dumps(frame), flush=True)
        return
    if "bad-bone" in faults:
        frame = sway(time_ms)
        frame["rotations"]["tail"] = [0.0, 0.0, 0.0, 1.0]
        send(frame)
        return
    if "bad-norm" in faults:
        frame = sway(time_ms)
        frame["rotations"]["spine"] = [0.0, 0.0, 0.0, 0.5]
        send(frame)
        return
    if "nan" in faults:
        # JSON has no NaN literal: serde_json rejects the whole line as invalid JSON.
        frame = sway(time_ms)
        line = json.dumps(frame).replace(
            json.dumps(frame["rotations"]["spine"]), "[NaN, 0.0, 0.0, 1.0]"
        )
        print(line, flush=True)
        return
    if "bad-face" in faults:
        frame = sway(time_ms)
        frame["face"] = {f"channel{i}": 0.1 for i in range(70)}
        send(frame)
        return
    if "bad-time" in faults:
        frame = sway(time_ms)
        frame["time_ms"] = time_ms + 1
        send(frame)
        return
    frame = sway(time_ms)
    if "extra-fields" in faults:
        # Unknown top-level keys must be ignored by the host validator, not rejected (INT-06).
        frame["comment"] = "неизвестное поле"
        frame["debug"] = {"nested": [1, 2, 3]}
        frame["version"] = 1
    send(frame)


def main() -> int:
    parser = argparse.ArgumentParser(description="OpenANI-1 NDJSON stub producer")
    parser.add_argument("--avatar", default="", help="accepted for parity with the real producer")
    parser.add_argument("--device", default="cpu", help="accepted for parity")
    parser.add_argument("--fault", action="append", default=[], help="fault mode (repeatable)")
    parser.add_argument("--ready-delay", type=float, default=0.0, help="seconds before ready")
    parser.add_argument("--slow-ms", type=int, default=300, help="delay for the slow fault")
    args, unknown = parser.parse_known_args()
    faults: set = set()
    for item in args.fault:
        faults.update(part.strip() for part in item.split(",") if part.strip())
    unknown_faults = faults - ALL_FAULTS
    if unknown_faults:
        log_err(f"ignoring unknown faults: {sorted(unknown_faults)}")

    if "stderr-noise" in faults:
        log_err("Traceback (most recent call last):")
        log_err('  File "producer.py", line 1, in <module>')
        log_err("RuntimeError: тестовая ошибка продюсера — кириллица")
    log_err(f"start avatar={args.avatar!r} device={args.device} faults={sorted(faults)}")

    grandchild: subprocess.Popen | None = None
    if "grandchild" in faults:
        # A long sleeper in the same process group: the host must kill the whole tree (INT-09).
        grandchild = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(600)"])
        log_err(f"grandchild pid={grandchild.pid}")

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            log_err(f"host sent non-JSON: {line[:80]}")
            continue
        kind = message.get("type")
        if kind == "init":
            if "no-ready" in faults:
                continue
            if args.ready_delay > 0:
                time.sleep(args.ready_delay)
            if "bad-ready" in faults:
                send({"type": "ready", "version": 2, "face": True, "gestures": GESTURES})
                continue
            send(
                {
                    "type": "ready",
                    "version": 1,
                    "garment_profile": False,
                    "motion_context": True,
                    "speech_audio": True,
                    "face": True,
                    "gestures": GESTURES,
                }
            )
            log_err("ready")
        elif kind == "sample":
            answer_sample(message, faults, args.slow_ms)
        elif kind == "gesture":
            log_err(f"gesture name={message.get('name')} start_ms={message.get('start_ms')}")
        elif kind == "speech":
            log_err(f"speech wav_path={message.get('wav_path')} start_ms={message.get('start_ms')}")
        elif kind == "speech_clear":
            log_err("speech_clear")
        elif kind == "stop":
            log_err("stop")
            if "ignore-stop" in faults:
                # Keep running so the host has to kill the process tree (INT-09).
                continue
            return 0
        else:
            log_err(f"unknown host message: {line[:80]}")
    # stdin closed (the host does this right after `stop`): a hung producer must not be let off
    # by the EOF — it hangs until the host kills the tree after the 350 ms grace.
    if "ignore-stop" in faults:
        while True:
            time.sleep(1.0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
