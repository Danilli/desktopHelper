#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Unit tests for scripts/mcp_baseline.py's parser (stdlib unittest; run with python3).

Covers the pure helpers: pct/stats_of, analyze_spans (the MCP span parser, AC-ARCH-81/85),
load_trace_dir and sha256_file. The fixture mode is exercised by `--fixture` directly.
"""

import hashlib
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mcp_baseline  # noqa: E402


def span(name, dur_ms, attrs=None):
    return {"name": name, "route": "mcp", "dur_ms": dur_ms, "attrs": attrs or {}}


class TestStats(unittest.TestCase):
    def test_pct_empty_is_none(self):
        self.assertIsNone(mcp_baseline.pct([], 0.5))

    def test_stats_of_min_max_and_percentiles(self):
        s = mcp_baseline.stats_of([1, 2, 3, 4, 5])
        self.assertEqual(s["n"], 5)
        self.assertEqual(s["min"], 1.0)
        self.assertEqual(s["max"], 5.0)
        self.assertEqual(s["p50"], 3.0)
        self.assertEqual(s["p95"], 5.0)

    def test_stats_of_empty(self):
        s = mcp_baseline.stats_of([])
        self.assertEqual(s["n"], 0)
        self.assertIsNone(s["p50"])
        self.assertIsNone(s["max"])


class TestAnalyzeSpans(unittest.TestCase):
    def setUp(self):
        self.records = [
            span("mcp.start", 100, {"plugin": "browser", "tools_n": 3}),
            span("mcp.start", 200, {"plugin": "browser", "tools_n": 5}),
            span("mcp.call", 10, {"plugin": "browser", "result_bytes": 100}),
            span("mcp.call", 20, {"plugin": "browser", "result_bytes": 200}),
            span("mcp.call", 30, {"plugin": "herdr", "result_bytes": 999}),
            span("mcp.cancel", 5, {"plugin": "browser"}),
            span("mcp.exit", 7, {"plugin": "browser"}),
            span("turn.arrive", 1, {}),  # not an MCP span
        ]

    def test_filters_by_plugin_and_splits_metrics(self):
        result = mcp_baseline.analyze_spans(self.records, "browser")
        self.assertEqual(result["mcp.start"]["dur_ms"]["n"], 2)
        self.assertEqual(result["mcp.start"]["tools_n"]["max"], 5.0)
        self.assertEqual(result["mcp.call"]["dur_ms"]["n"], 2)  # herdr filtered out
        self.assertEqual(result["mcp.call"]["result_bytes"]["min"], 100.0)
        self.assertEqual(result["mcp.call"]["result_bytes"]["max"], 200.0)
        self.assertEqual(result["mcp.cancel"]["dur_ms"]["n"], 1)
        self.assertEqual(result["mcp.exit"]["dur_ms"]["n"], 1)

    def test_without_plugin_counts_every_span(self):
        result = mcp_baseline.analyze_spans(self.records, None)
        self.assertEqual(result["mcp.call"]["dur_ms"]["n"], 3)

    def test_non_mcp_spans_are_ignored(self):
        result = mcp_baseline.analyze_spans([span("turn.arrive", 1)], None)
        for name in mcp_baseline.MCP_SPANS:
            self.assertEqual(result[name]["dur_ms"]["n"], 0)


class TestLoadAndHash(unittest.TestCase):
    def test_load_trace_dir_skips_broken_lines(self):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "trace_2026-12-23.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps(span("mcp.call", 12, {"plugin": "browser"})) + "\n")
                f.write("{broken\n")
                f.write("\n")
                f.write(json.dumps(span("mcp.exit", 3, {"plugin": "browser"})) + "\n")
            records = mcp_baseline.load_trace_dir(d)
        self.assertEqual(len(records), 2)

    def test_sha256_file(self):
        with tempfile.NamedTemporaryFile("wb", delete=False) as f:
            f.write(b"baseline")
            path = f.name
        try:
            expected = hashlib.sha256(b"baseline").hexdigest()
            self.assertEqual(mcp_baseline.sha256_file(path), expected)
        finally:
            os.unlink(path)

    def test_sha256_file_missing_is_none(self):
        self.assertIsNone(mcp_baseline.sha256_file("/no/such/file"))


if __name__ == "__main__":
    unittest.main()
