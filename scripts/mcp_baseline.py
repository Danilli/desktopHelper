#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""mcp_baseline.py — MCP host baseline harness (GR-P0-8, AC-ARCH-80..85).

Two modes, stdlib only:

  * parser (default) — reads `trace_*.jsonl` and reports p50/p95/min/max per MCP span
    (`mcp.start`, `mcp.call`, `mcp.cancel`, `mcp.exit`) over `dur_ms`, plus `tools_n` for
    `mcp.start` and `result_bytes` for `mcp.call`:

        python3 scripts/mcp_baseline.py --plugin browser --calls 10 --label before \\
            --trace-dir /path/to/logs [--json out.json] [--md out.md]

  * `--fixture` — launches `scripts/mcp_baseline/fixture_server.py` directly (no YUI) and
    measures startup (spawn + initialize + tools/list), N `echo` calls, one `slow` cancel and
    exit detection, plus the server's peak RSS and CPU time via /proc (or `ps`):

        python3 scripts/mcp_baseline.py --fixture --calls 10 --label demo \\
            [--json out.json] [--md out.md]

The report carries the UTC date, the 1-minute load average and a sha256 of the binary/file, so
two runs in one load class are comparable (AC-ARCH-83).
"""

import argparse
import datetime
import hashlib
import json
import os
import queue
import subprocess
import sys
import threading
import time

MCP_SPANS = ("mcp.start", "mcp.call", "mcp.cancel", "mcp.exit")

FIXTURE_SERVER = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "mcp_baseline", "fixture_server.py"
)


# ─────────────────────────────────────────────────────────────────────────────
# pure helpers (unit-tested by scripts/mcp_baseline_test.py)
# ─────────────────────────────────────────────────────────────────────────────

def load_avg():
    """1-minute load average, or None where /proc is unavailable (e.g. Windows)."""
    try:
        return float(os.getloadavg()[0])
    except (AttributeError, OSError):
        return None


def pct(sorted_values, q):
    """Nearest-rank percentile over a sorted list; None when empty."""
    n = len(sorted_values)
    if n == 0:
        return None
    return sorted_values[min(n - 1, int(round(q * (n - 1))))]


def stats_of(values):
    """p50/p95/min/max of numeric values; non-numeric entries are dropped but counted."""
    nums = sorted([float(v) for v in values if v is not None])
    return {
        "n": len(values),
        "p50": pct(nums, 0.50),
        "p95": pct(nums, 0.95),
        "min": nums[0] if nums else None,
        "max": nums[-1] if nums else None,
    }


def sha256_file(path):
    """sha256 of a file, or None when the path is missing (the stand may not have it)."""
    if not path or not os.path.isfile(path):
        return None
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_trace_dir(trace_dir):
    """Every dict record of `trace_*.jsonl` in `trace_dir`; broken lines are skipped."""
    records = []
    if not os.path.isdir(trace_dir):
        sys.exit("trace dir not found: %s" % trace_dir)
    for name in sorted(os.listdir(trace_dir)):
        if not (name.startswith("trace_") and name.endswith(".jsonl")):
            continue
        with open(os.path.join(trace_dir, name), "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except ValueError:
                    continue
                if isinstance(obj, dict):
                    records.append(obj)
    return records


def _as_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def analyze_spans(records, plugin=None):
    """Per-span stats over the four MCP spans. `plugin` filters by `attrs.plugin` when given."""
    buckets = {name: {"dur_ms": [], "tools_n": [], "result_bytes": []} for name in MCP_SPANS}
    for r in records:
        name = r.get("name")
        if name not in buckets:
            continue
        attrs = r.get("attrs") or {}
        if plugin is not None and attrs.get("plugin") != plugin:
            continue
        dur = _as_float(r.get("dur_ms"))
        if dur is not None:
            buckets[name]["dur_ms"].append(dur)
        if name == "mcp.start":
            tools_n = _as_float(attrs.get("tools_n"))
            if tools_n is not None:
                buckets[name]["tools_n"].append(tools_n)
        if name == "mcp.call":
            result_bytes = _as_float(attrs.get("result_bytes"))
            if result_bytes is not None:
                buckets[name]["result_bytes"].append(result_bytes)
    out = {}
    for name in MCP_SPANS:
        entry = {"dur_ms": stats_of(buckets[name]["dur_ms"])}
        if name == "mcp.start":
            entry["tools_n"] = stats_of(buckets[name]["tools_n"])
        if name == "mcp.call":
            entry["result_bytes"] = stats_of(buckets[name]["result_bytes"])
        out[name] = entry
    return out


def _proc_stats(pid):
    """(rss_kb, cpu_ticks) of a live process from /proc, or None when unavailable."""
    try:
        with open("/proc/%d/status" % pid, "r", encoding="utf-8") as f:
            status = f.read()
        rss = None
        for line in status.splitlines():
            if line.startswith("VmRSS:"):
                rss = int(line.split()[1])
                break
        with open("/proc/%d/stat" % pid, "r", encoding="utf-8") as f:
            stat = f.read()
        fields = stat[stat.rfind(")") + 2:].split()
        return rss, int(fields[11]) + int(fields[12])
    except (OSError, ValueError, IndexError):
        return None


def _clk_tck():
    try:
        return os.sysconf("SC_CLK_TCK")
    except (AttributeError, ValueError, OSError):
        return 100


# ─────────────────────────────────────────────────────────────────────────────
# fixture mode: drive fixture_server.py over stdio
# ─────────────────────────────────────────────────────────────────────────────

class McpServer:
    """A tiny stdio JSON-RPC client: one line per request, response matched by id."""

    def __init__(self, argv):
        self.proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        )
        self.out = queue.Queue()
        self._drain_stdout = threading.Thread(
            target=self._drain, args=(self.proc.stdout, self.out), daemon=True
        )
        self._drain_stdout.start()
        self._drain_stderr = threading.Thread(
            target=self._drain, args=(self.proc.stderr, queue.Queue()), daemon=True
        )
        self._drain_stderr.start()
        self.next_id = 0

    @staticmethod
    def _drain(stream, sink):
        for line in stream:
            sink.put(line)

    def send(self, obj):
        line = json.dumps(obj) + "\n"
        self.proc.stdin.write(line.encode("utf-8"))
        self.proc.stdin.flush()

    def request(self, method, params=None, timeout=15.0):
        self.next_id += 1
        rid = self.next_id
        msg = {"jsonrpc": "2.0", "id": rid, "method": method}
        if params is not None:
            msg["params"] = params
        self.send(msg)
        return self._read_id(rid, timeout)

    def notify(self, method, params=None):
        msg = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            msg["params"] = params
        self.send(msg)

    def call_raw(self, request_id, method, params):
        """Sends `tools/call` under an explicit id and returns the id (no wait)."""
        self.send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
        return request_id

    def _read_id(self, rid, timeout):
        deadline = time.time() + timeout
        while True:
            remaining = deadline - time.time()
            if remaining <= 0:
                raise TimeoutError("no response for id %d within %.1fs" % (rid, timeout))
            try:
                line = self.out.get(timeout=remaining)
            except queue.Empty:
                raise TimeoutError("no response for id %d within %.1fs" % (rid, timeout))
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if obj.get("id") == rid:
                return obj

    def wait_for_id(self, rid, timeout=10.0):
        """Blocks until the response for `rid` arrives; returns elapsed seconds."""
        t0 = time.perf_counter()
        self._read_id(rid, timeout)
        return time.perf_counter() - t0

    def pid(self):
        return self.proc.pid

    def close_and_wait(self, timeout=10.0):
        """Closes stdin (EOF) and measures how long the process takes to exit."""
        self.proc.stdin.close()
        t0 = time.perf_counter()
        try:
            self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        return (time.perf_counter() - t0) * 1000.0


def fixture_measure(calls, startup_delay_ms=0, script=None):
    script = script or FIXTURE_SERVER
    if not os.path.isfile(script):
        sys.exit("fixture server not found: %s" % script)
    argv = [sys.executable, script]
    if startup_delay_ms:
        argv += ["--startup-delay-ms", str(startup_delay_ms)]

    t0 = time.perf_counter()
    server = McpServer(argv)
    init_timeout = max(15.0, startup_delay_ms / 1000.0 + 5.0)
    server.request(
        "initialize",
        {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": "mcp-baseline", "version": "0.1.0"},
        },
        timeout=init_timeout,
    )
    t_initialized = time.perf_counter()
    server.notify("notifications/initialized")
    listed = server.request("tools/list", timeout=15.0)
    t_listed = time.perf_counter()
    tools_n = len((listed.get("result") or {}).get("tools") or [])

    before = _proc_stats(server.pid())
    peak_rss_kb = before[0] if before else None

    call_durs = []
    for i in range(calls):
        t = time.perf_counter()
        server.request(
            "tools/call",
            {"name": "echo", "arguments": {"text": "baseline-%d" % i}},
            timeout=15.0,
        )
        call_durs.append((time.perf_counter() - t) * 1000.0)
        sample = _proc_stats(server.pid())
        if sample and sample[0] and (peak_rss_kb is None or sample[0] > peak_rss_kb):
            peak_rss_kb = sample[0]

    after = _proc_stats(server.pid())

    # cancel: one slow call, cancelled after a short flight, measured to the -32800 reply.
    server.next_id += 1
    slow_id = server.next_id
    server.call_raw(slow_id, "tools/call", {"name": "slow", "arguments": {"ms": 5000}})
    time.sleep(0.15)
    t_cancel = time.perf_counter()
    server.notify("notifications/cancelled", {"requestId": slow_id, "reason": "baseline cancel"})
    try:
        server._read_id(slow_id, timeout=10.0)
    except TimeoutError:
        pass
    cancel_ms = (time.perf_counter() - t_cancel) * 1000.0

    exit_ms = server.close_and_wait(timeout=10.0)

    cpu_seconds = None
    if before and after:
        ticks = after[1] - before[1]
        cpu_seconds = ticks / float(_clk_tck())

    return {
        "startup": {
            "n": 1,
            "total_ms": (t_listed - t0) * 1000.0,
            "initialize_ms": (t_initialized - t0) * 1000.0,
            "tools_list_ms": (t_listed - t_initialized) * 1000.0,
        },
        "call": {"dur_ms": stats_of(call_durs)},
        "cancel": {"dur_ms": stats_of([cancel_ms])},
        "exit_detect": {"dur_ms": stats_of([exit_ms])},
        "server": {
            "tools_n": tools_n,
            "peak_rss_kb": peak_rss_kb,
            "cpu_seconds": cpu_seconds,
        },
    }


# ─────────────────────────────────────────────────────────────────────────────
# report assembly and rendering
# ─────────────────────────────────────────────────────────────────────────────

def build_report(args):
    common = {
        "label": args.label,
        "utc_date": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "load_avg_1m": load_avg(),
        "calls_requested": args.calls,
    }
    if args.fixture:
        measured = fixture_measure(args.calls, args.startup_delay_ms)
        common.update(
            {
                "mode": "fixture",
                "plugin": "fixture",
                "sha256": sha256_file(FIXTURE_SERVER),
                **measured,
            }
        )
    else:
        records = load_trace_dir(args.trace_dir)
        common.update(
            {
                "mode": "parser",
                "plugin": args.plugin,
                "trace_dir": args.trace_dir,
                "sha256": sha256_file(args.binary),
                "spans": analyze_spans(records, args.plugin),
            }
        )
    return common


def _stat_row(label, stats):
    return "| %-16s | %5s | %9s | %9s | %9s | %9s |" % (
        label,
        stats["n"],
        fmt(stats["p50"]),
        fmt(stats["p95"]),
        fmt(stats["min"]),
        fmt(stats["max"]),
    )


def fmt(v):
    return "-" if v is None else ("%.1f" % v)


def render_markdown(rep):
    lines = ["# MCP host baseline — %s" % rep["label"], ""]
    lines.append("- mode: `%s`, plugin: `%s`" % (rep["mode"], rep["plugin"]))
    lines.append("- utc date: %s" % rep["utc_date"])
    lines.append("- load average (1m): %s" % fmt(rep.get("load_avg_1m")))
    lines.append("- sha256: `%s`" % (rep.get("sha256") or "-"))
    lines.append("")

    if rep["mode"] == "fixture":
        lines.append("## Startup")
        lines.append("")
        s = rep["startup"]
        lines.append("| metric | n | value (ms) |")
        lines.append("|---|---|---|")
        lines.append("| spawn+initialize | %d | %s |" % (s["n"], fmt(s["initialize_ms"])))
        lines.append("| tools/list | %d | %s |" % (s["n"], fmt(s["tools_list_ms"])))
        lines.append("| total | %d | %s |" % (s["n"], fmt(s["total_ms"])))
        lines.append("")
        lines.append("| metric | n | p50 | p95 | min | max |")
        lines.append("|---|---|---|---|---|---|")
        lines.append(_stat_row("call (echo)", rep["call"]["dur_ms"]))
        lines.append(_stat_row("cancel", rep["cancel"]["dur_ms"]))
        lines.append(_stat_row("exit detect", rep["exit_detect"]["dur_ms"]))
        lines.append("")
        lines.append("## Server process")
        lines.append("")
        srv = rep["server"]
        lines.append("- tools listed: %s" % (srv["tools_n"] if srv["tools_n"] is not None else "-"))
        lines.append("- peak RSS: %s KB" % fmt(srv["peak_rss_kb"]))
        lines.append("- CPU time (child): %s s" % fmt(srv["cpu_seconds"]))
        lines.append("")
        lines.append("> Fixture baseline: `echo`/`slow` against the bundled stdio server, no YUI in the")
        lines.append("> loop. A live `browser`/`herdr` run on the stand is a separate measurement.")
    else:
        lines.append("## Spans (%s)" % rep["trace_dir"])
        lines.append("")
        lines.append("| span | metric | n | p50 | p95 | min | max |")
        lines.append("|---|---|---|---|---|---|---|")
        for span in MCP_SPANS:
            entry = rep["spans"][span]
            lines.append("| %s | dur_ms | %s |" % (span, _stat_cells(entry["dur_ms"])))
            if span == "mcp.start":
                lines.append("| %s | tools_n | %s |" % (span, _stat_cells(entry["tools_n"])))
            if span == "mcp.call":
                lines.append("| %s | result_bytes | %s |" % (span, _stat_cells(entry["result_bytes"])))
        lines.append("")
    return "\n".join(lines)


def _stat_cells(stats):
    return "%5s | %9s | %9s | %9s | %9s" % (
        stats["n"],
        fmt(stats["p50"]),
        fmt(stats["p95"]),
        fmt(stats["min"]),
        fmt(stats["max"]),
    )


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plugin", default=None, help="plugin id whose spans to count (parser)")
    parser.add_argument("--calls", type=int, default=10, help="number of calls (fixture) / requested (parser)")
    parser.add_argument("--label", default="before", help="run label, e.g. before/after")
    parser.add_argument("--trace-dir", default=None, help="directory of trace_*.jsonl (parser)")
    parser.add_argument("--binary", default=None, help="plugin binary/file to hash (parser, optional)")
    parser.add_argument("--fixture", action="store_true", help="drive the fixture server directly")
    parser.add_argument("--startup-delay-ms", type=int, default=0, help="fixture: initialize delay")
    parser.add_argument("--json", default=None, help="write JSON here (else stdout)")
    parser.add_argument("--md", default=None, help="write markdown here (else stdout)")
    args = parser.parse_args(argv)

    if not args.fixture and not args.trace_dir:
        parser.error("--trace-dir is required without --fixture")

    rep = build_report(args)
    report_json = json.dumps(rep, ensure_ascii=False, indent=2, default=float)
    report_md = render_markdown(rep)

    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            f.write(report_json + "\n")
    if args.md:
        with open(args.md, "w", encoding="utf-8") as f:
            f.write(report_md + "\n")
    if not args.json and not args.md:
        print(report_json)
        print(report_md)
    elif args.json and not args.md:
        print(report_md)
    elif args.md and not args.json:
        print(report_json)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
