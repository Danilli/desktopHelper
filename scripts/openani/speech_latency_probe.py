#!/usr/bin/env python3
"""PERF-05 probe: speech -> first mouth activity, app-like 30 fps sampling.

Host side of the OpenANI-1 NDJSON protocol, one in-flight sample (same as
src-tauri/src/openani.rs). Measures how long after sending `speech` the producer's
pose frames start carrying ARKit mouth channels, and how long each `sample` reply takes.

    <python> probe3.py <producer.py> [--avatar path] [--out json] [--app-like|--gap-ms 600]
"""
import argparse, json, math, os, queue, struct, subprocess, sys, tempfile, threading, time, wave

EXTRA_BONES = ["leftThumbIntermediate", "rightThumbIntermediate"]


class Proc:
    def __init__(self, program, args, err_path):
        self.err_path = err_path
        self.errf = open(err_path, "wb")
        self.p = subprocess.Popen([program, *args], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=self.errf)
        self.q = queue.Queue()
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        for line in iter(self.p.stdout.readline, b""):
            self.q.put(line.decode("utf-8", "replace").rstrip("\r\n"))
        self.q.put(None)

    def send(self, obj):
        self.p.stdin.write((json.dumps(obj) + "\n").encode("utf-8"))
        self.p.stdin.flush()

    def recv(self, timeout=2.0):
        try:
            return self.q.get(timeout=timeout)
        except queue.Empty:
            return ""

    def stop(self):
        try:
            self.send({"type": "stop"})
        except Exception:
            pass
        try:
            self.p.stdin.close()
        except Exception:
            pass
        try:
            self.p.wait(timeout=3)
        except Exception:
            self.p.kill()
        self.errf.close()


STATE = {"pose": "Front"}


def sample_once(pr, t_ms, timeout=3.0):
    t0 = time.monotonic()
    pr.send({"type": "sample", "time_ms": t_ms, "state": STATE})
    while time.monotonic() - t0 < timeout:
        line = pr.recv(timeout)
        if line is None:
            return None, None
        if not line:
            continue
        try:
            o = json.loads(line)
        except Exception:
            continue
        if o.get("type") == "pose":
            return o, (time.monotonic() - t0) * 1000.0
    return None, None


def make_wav(path, syllables=4, syl_ms=260, f0=180.0, sr=22050):
    frames = []
    for _ in range(syllables):
        n = int(sr * syl_ms / 1000)
        for i in range(n):
            t = i / sr
            env = math.sin(math.pi * i / n) ** 1.5
            v = 0.5 * env * (math.sin(2 * math.pi * f0 * t) + 0.5 * math.sin(2 * math.pi * 2.2 * f0 * t)
                             + 0.25 * math.sin(2 * math.pi * 3.6 * f0 * t))
            frames.append(int(max(-1, min(1, v)) * 16000))
        frames.extend([0] * int(sr * 0.12))
    w = wave.open(path, "wb")
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    w.writeframes(struct.pack("<%dh" % len(frames), *frames))
    w.close()
    return len(frames) / sr


def mouth(face):
    return max(face.get("jawOpen", 0.0), face.get("mouthFunnel", 0.0), face.get("mouthPucker", 0.0))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("producer")
    ap.add_argument("--avatar", default=r"C:\Program Files\YUI\vrms\kagamine_len.vrm")
    ap.add_argument("--out", default="")
    ap.add_argument("--gap-ms", type=int, default=33, help="wall interval between samples (33 = app 30 fps)")
    ap.add_argument("--pre-roll-ms", type=int, default=2000)
    ap.add_argument("--post-roll-ms", type=int, default=2500)
    ap.add_argument("--bones-file", default="")
    ap.add_argument("--tick-clock", action="store_true", help="old clock: time_ms = tick * 33 (drifts behind wall time)")
    ap.add_argument("--preset", default="", help="motion_preset to send like the app (calm/lively/weight-shift)")
    a = ap.parse_args()
    if a.preset:
        STATE["motion_preset"] = a.preset

    bones = (open(a.bones_file, encoding="utf-8").read().split() if a.bones_file else []) + EXTRA_BONES
    if not bones or len(bones) < 5:
        sys.exit("--bones-file required (white-space separated bone names)")
    tmpdir = tempfile.mkdtemp(prefix="perf05_")
    pr = Proc(sys.executable, [a.producer, "--avatar", a.avatar, "--device", "cpu"],
              os.path.join(tmpdir, "stderr.log"))
    t0 = time.monotonic()
    pr.send({"type": "init", "version": 1, "bones": bones})
    ready = None
    while time.monotonic() - t0 < 60:
        line = pr.recv(1.0)
        if not line:
            if line is None:
                break
            continue
        try:
            o = json.loads(line)
        except Exception:
            continue
        if o.get("type") == "ready":
            ready = o
            break
    ready_ms = int((time.monotonic() - t0) * 1000)
    if not ready:
        print("no ready"); return 2
    wav = os.path.join(tmpdir, "speech.wav")
    dur = make_wav(wav)

    # app-like: one in-flight sample per tick, requested time = the app's playback clock, i.e.
    # wall time since the session started (openani.rs samples with ctx.elapsed * 1000). The old
    # `tick * 33` clock drifted behind wall time whenever a sample took longer than 0 ms, which
    # moved the speech onset to a different lookahead phase on every variant.
    tick = 0
    sent_at = None
    rows = []
    tick_t0 = time.monotonic()

    def clock_ms():
        if a.tick_clock:
            return tick * 33
        return int((time.monotonic() - tick_t0) * 1000)

    def do_tick():
        nonlocal tick
        ts = time.monotonic()
        pose, lat = sample_once(pr, clock_ms())
        tick += 1
        row = {"t_rel": None if sent_at is None else round((ts - sent_at) * 1000),
               "lat": None if lat is None else round(lat, 1),
               "mouth": round(mouth((pose or {}).get("face", {})), 3) if pose else None,
               "face_n": len((pose or {}).get("face", {})) if pose else None}
        rows.append(row)
        return ts

    start_send = time.monotonic()
    while (time.monotonic() - start_send) * 1000 < a.pre_roll_ms:
        ts = do_tick()
        nxt = ts + a.gap_ms / 1000.0
        time.sleep(max(0.0, nxt - time.monotonic()))
    sent_at = time.monotonic()
    pr.send({"type": "speech", "wav_path": wav, "start_ms": clock_ms()})
    start = time.monotonic()
    while (time.monotonic() - start) * 1000 < a.post_roll_ms:
        ts = do_tick()
        nxt = ts + a.gap_ms / 1000.0
        time.sleep(max(0.0, nxt - time.monotonic()))
    pr.stop()

    post = [r for r in rows if r["t_rel"] is not None]
    first_mouth = next((r["t_rel"] for r in post if r["mouth"] and r["mouth"] > 0.02), None)
    blocked = [r for r in post if r["lat"] is not None and r["lat"] > 150]
    out = {"ready_ms": ready_ms, "wav_dur_s": round(dur, 2), "gap_ms": a.gap_ms, "preset": a.preset or None,
           "first_mouth_ms": first_mouth,
           "max_lat_ms": max((r["lat"] or 0) for r in post),
           "blocked_gt150": len(blocked), "samples": len(post),
           "stderr_path": os.path.join(tmpdir, "stderr.log"), "rows": rows}
    if a.out:
        json.dump(out, open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("READY %d ms, wav %.2fs; first_mouth_ms=%s; max_lat_ms=%.0f; blocked>150ms=%d/%d" % (
        ready_ms, dur, first_mouth, out["max_lat_ms"], len(blocked), len(post)))
    print("head:", [(r["t_rel"], r["lat"], r["mouth"]) for r in post[:25]])
    print("tail:", [(r["t_rel"], r["lat"], r["mouth"]) for r in post[-10:]])
    return 0


if __name__ == "__main__":
    sys.exit(main())
