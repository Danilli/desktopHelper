#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""trace_report.py — сводка по trace_<дата>.jsonl (GR-P0-1, AC-ARCH-10/18).

Использование:
  python3 trace_report.py <YYYY-MM-DD> [--trace-dir DIR] [--json]

Печатает p50/p95/max по каждому `name`, число span'ов и span'ов на турн (по trace_id),
счётчик открытых записей (нет t_end и старше 300 с) и ошибки по err_code (только коды).
Только stdlib; битые строки пропускаются.
"""
import json
import os
import sys
import time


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


def _load(path):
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


def _fmt(v):
    return "-" if v is None else ("%.1f" % v)


def build_report(recs, now_ms=None):
    """Сводка по span-записям. now_ms — опорное «сейчас» для поиска открытых span'ов."""
    if now_ms is None:
        now_ms = time.time() * 1000.0
    names = {}
    turns = {}
    open_spans = 0
    err_codes = {}
    for r in recs:
        name = r.get("name") or r.get("cmd") or "?"
        dur = _num(r.get("dur_ms"))
        names.setdefault(name, []).append(dur)
        tid = r.get("trace_id") or r.get("turn_id") or "-"
        turns[tid] = turns.get(tid, 0) + 1
        t_end = r.get("t_end")
        t_start = _num(r.get("t_start"))
        if t_end is None and t_start is not None and (now_ms - t_start) > 300000:
            open_spans += 1
        ec = r.get("err_code")
        if ec not in (None, ""):
            err_codes[ec] = err_codes.get(ec, 0) + 1
    name_stats = {}
    for name, vals in names.items():
        nums = sorted([v for v in vals if v is not None])
        name_stats[name] = {
            "count": len(vals),
            "p50": _pct(nums, 0.50) if nums else None,
            "p95": _pct(nums, 0.95) if nums else None,
            "max": max(nums) if nums else None,
        }
    spans_per_turn = sorted(turns.values())
    n_spans = len(recs)
    n_turns = len(turns)
    return {
        "spans": n_spans,
        "turns": n_turns,
        "spans_per_turn_avg": (n_spans / n_turns) if n_turns else None,
        "spans_per_turn_max": max(spans_per_turn) if spans_per_turn else None,
        "open_spans_gt_300s": open_spans,
        "names": name_stats,
        "err_codes": dict(sorted(err_codes.items())),
    }


def main(argv):
    args = list(argv)
    trace_dir = None
    want_json = False
    pos = []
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
        if a == "--json":
            want_json = True
            i += 1
            continue
        pos.append(a)
        i += 1
    if not pos:
        sys.exit("использование: trace_report.py <YYYY-MM-DD> [--trace-dir DIR] [--json]")
    date = pos[0]
    d = _resolve_trace_dir(trace_dir)
    path = os.path.join(d, "trace_%s.jsonl" % date)
    if not os.path.exists(path):
        sys.exit("файл не найден: %s (каталог: %s)" % (path, d))
    recs = _load(path)
    rep = build_report(recs)
    rep["file"] = path
    if want_json:
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        return 0
    print("trace file: %s" % path)
    print("spans: %d, turns(trace_id): %d, spans/turn avg: %s, max: %s" % (
        rep["spans"], rep["turns"],
        _fmt(rep["spans_per_turn_avg"]), _fmt(rep["spans_per_turn_max"])))
    print("open_spans_gt_300s: %d" % rep["open_spans_gt_300s"])
    print()
    print("%-22s %6s %9s %9s %9s" % ("name", "count", "p50", "p95", "max"))
    for name in sorted(rep["names"]):
        s = rep["names"][name]
        print("%-22s %6d %9s %9s %9s" % (name, s["count"], _fmt(s["p50"]),
                                          _fmt(s["p95"]), _fmt(s["max"])))
    print()
    print("%-22s %6s" % ("err_code", "count"))
    if rep["err_codes"]:
        for code, n in rep["err_codes"].items():
            print("%-22s %6d" % (code, n))
    else:
        print("(нет)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
