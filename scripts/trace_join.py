#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""trace_join.py — объединить trace_*.jsonl (P0-1) и rdpqa_trace.jsonl по trace_id (GR-P0-1, AC-ARCH-15).

Использование:
  python3 trace_join.py [--trace-dir DIR] [--rdpqa-trace FILE] [--date YYYY-MM-DD] [--json]

Печатает p50/p95 по `name` (TS-span'ы, dur_ms) и по `cmd` (rdpqa, total_ms), а также
сводку «trace_id → цепочка span'ов в порядке t_start». Только stdlib; битые строки пропускаются.

Дефолты: --trace-dir = env YUI_TRACE_DIR или каталог logs приложения (см. _candidate_dirs);
--rdpqa-trace = env RDPQA_TRACE или /root/.hermes/cache/scratch/rdpqa_trace.jsonl.
"""
import json
import os
import re
import sys
from datetime import datetime, timezone

RDPQA_TRACE_DEFAULT = "/root/.hermes/cache/scratch/rdpqa_trace.jsonl"


def _candidate_dirs():
    dirs = []
    appdata = os.environ.get("APPDATA")
    if appdata:
        dirs.append(os.path.join(appdata, "com.yui.desktop", "logs"))
    home = os.path.expanduser("~")
    dirs.append(os.path.join(home, ".local", "share", "com.yui.desktop", "logs"))
    dirs.append(os.path.join(home, ".local", "share", "yui", "logs"))
    dirs.append(os.path.join(home, ".config", "com.yui.desktop", "logs"))
    return dirs


def _resolve_trace_dir(opt_dir):
    if opt_dir:
        if os.path.isdir(opt_dir):
            return opt_dir
        sys.exit("--trace-dir не найден: %s" % opt_dir)
    env = os.environ.get("YUI_TRACE_DIR")
    if env and os.path.isdir(env):
        return env
    for d in _candidate_dirs():
        if os.path.isdir(d):
            return d
    sys.exit("Каталог trace не найден: задайте --trace-dir или YUI_TRACE_DIR "
             "(искали: %s)" % ", ".join(_candidate_dirs()))


def _pct(sorted_vals, q):
    n = len(sorted_vals)
    if n == 0:
        return None
    return sorted_vals[min(n - 1, int(round(q * (n - 1))))]


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _load_jsonl(path):
    recs = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                continue
            if isinstance(obj, dict):
                recs.append(obj)
    return recs


def _trace_files(trace_dir, date):
    if date:
        p = os.path.join(trace_dir, "trace_%s.jsonl" % date)
        return [p] if os.path.exists(p) else []
    if not os.path.isdir(trace_dir):
        return []
    files = sorted(f for f in os.listdir(trace_dir)
                   if re.match(r"^trace_\d{4}-\d{2}-\d{2}\.jsonl$", f))
    return [os.path.join(trace_dir, f) for f in files]


def _iso_to_epoch_ms(s):
    try:
        t = s
        if isinstance(t, str) and t.endswith("Z"):
            t = t[:-1] + "+00:00"
        return datetime.fromisoformat(t).timestamp() * 1000.0
    except Exception:
        return None


def _sort_key(r):
    # TS-span: t_start (epoch ms int); rdpqa: ts (ISO) → epoch ms.
    t = _num(r.get("t_start"))
    if t is not None:
        return t
    e = _iso_to_epoch_ms(r.get("ts"))
    return e if e is not None else 0.0


def _fmt_time(r):
    t = _num(r.get("t_start"))
    if t is not None:
        try:
            return datetime.fromtimestamp(t / 1000.0, tz=timezone.utc).strftime("%H:%M:%S.%f")[:-3]
        except Exception:
            return str(t)
    ts = r.get("ts")
    return (str(ts)[11:23] if isinstance(ts, str) and len(ts) >= 23 else str(ts))


def _stats(vals):
    nums = sorted([v for v in vals if v is not None])
    return {
        "count": len(vals),
        "p50": _pct(nums, 0.50) if nums else None,
        "p95": _pct(nums, 0.95) if nums else None,
    }


def _fmt(v):
    return "-" if v is None else ("%.1f" % v)


def build_join(ts_recs, rdpqa_recs):
    """Сводка: p50/p95 по name (dur_ms) и по cmd (total_ms) + цепочки по trace_id."""
    ts_by_name = {}
    for r in ts_recs:
        name = r.get("name") or "?"
        ts_by_name.setdefault(name, []).append(_num(r.get("dur_ms")))
    rdpqa_by_cmd = {}
    for r in rdpqa_recs:
        cmd = r.get("cmd") or "?"
        rdpqa_by_cmd.setdefault(cmd, []).append(_num(r.get("total_ms")))
    chains = {}
    for r in ts_recs:
        tid = r.get("trace_id") or r.get("turn_id") or "-"
        chains.setdefault(tid, []).append(("span", r))
    for r in rdpqa_recs:
        tid = r.get("trace_id") or "-"
        chains.setdefault(tid, []).append(("rdpqa", r))
    for tid in chains:
        chains[tid].sort(key=lambda kv: _sort_key(kv[1]))
    return {
        "ts_spans": len(ts_recs),
        "rdpqa_records": len(rdpqa_recs),
        "names": {n: _stats(v) for n, v in ts_by_name.items()},
        "cmds": {c: _stats(v) for c, v in rdpqa_by_cmd.items()},
        "chains": chains,
    }


def main(argv):
    args = list(argv)
    trace_dir = None
    rdpqa_trace = None
    date = None
    want_json = False
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--trace-dir":
            trace_dir = args[i + 1]
            i += 2
            continue
        if a.startswith("--trace-dir="):
            trace_dir = a.split("=", 1)[1]
            i += 1
            continue
        if a == "--rdpqa-trace":
            rdpqa_trace = args[i + 1]
            i += 2
            continue
        if a.startswith("--rdpqa-trace="):
            rdpqa_trace = a.split("=", 1)[1]
            i += 1
            continue
        if a == "--date":
            date = args[i + 1]
            i += 2
            continue
        if a.startswith("--date="):
            date = a.split("=", 1)[1]
            i += 1
            continue
        if a == "--json":
            want_json = True
            i += 1
            continue
        i += 1

    d = _resolve_trace_dir(trace_dir)
    files = _trace_files(d, date)
    ts_recs = []
    for fp in files:
        ts_recs.extend(_load_jsonl(fp))

    rp_path = rdpqa_trace or os.environ.get("RDPQA_TRACE", RDPQA_TRACE_DEFAULT)
    rdpqa_recs = _load_jsonl(rp_path) if os.path.exists(rp_path) else []

    rep = build_join(ts_recs, rdpqa_recs)
    rep["trace_dir"] = d
    rep["trace_files"] = files
    rep["rdpqa_trace"] = rp_path
    if want_json:
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        return 0

    print("trace_dir: %s (%d файлов)" % (d, len(files)))
    print("rdpqa_trace: %s" % rp_path)
    print("TS spans: %d, rdpqa records: %d" % (rep["ts_spans"], rep["rdpqa_records"]))
    print()
    print("== p50/p95 по name (TS-span'ы, dur_ms) ==")
    print("%-22s %6s %9s %9s" % ("name", "count", "p50", "p95"))
    for name in sorted(rep["names"]):
        s = rep["names"][name]
        print("%-22s %6d %9s %9s" % (name, s["count"], _fmt(s["p50"]), _fmt(s["p95"])))
    print()
    print("== p50/p95 по cmd (rdpqa, total_ms) ==")
    print("%-22s %6s %9s %9s" % ("cmd", "count", "p50", "p95"))
    for cmd in sorted(rep["cmds"]):
        s = rep["cmds"][cmd]
        print("%-22s %6d %9s %9s" % (cmd, s["count"], _fmt(s["p50"]), _fmt(s["p95"])))
    print()
    print("== цепочки по trace_id (в порядке t_start) ==")
    for tid in sorted(rep["chains"]):
        print("trace_id: %s" % tid)
        for kind, r in rep["chains"][tid]:
            t = _fmt_time(r)
            if kind == "span":
                print("  %s  %-20s dur=%s %s" % (t, r.get("name") or "?",
                                                  _fmt(_num(r.get("dur_ms"))),
                                                  r.get("status") or ""))
            else:
                print("  %s  [rdpqa] %-16s total=%s ok=%s" % (t, r.get("cmd") or "?",
                                                               _fmt(_num(r.get("total_ms"))),
                                                               r.get("success")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
