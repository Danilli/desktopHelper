#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fixture MCP server for scripts/mcp_baseline.py (GR-P0-8, R2 scenario 1).

A minimal MCP server over stdio (newline-delimited JSON-RPC 2.0), stdlib only. It exposes two
tools — `echo` (returns its arguments) and `slow(ms)` (sleeps, cancellable via
`notifications/cancelled`) — and exits on EOF. `--startup-delay-ms N` delays the `initialize`
reply, so a baseline can measure startup against a slow server.

The server answers a cancelled request with the MCP `-32800` "Request cancelled" error after it
stops, so the harness can observe the cancel round-trip deterministically.
"""

import argparse
import json
import sys
import threading
import time

CANCELLED = set()
CANCELLED_LOCK = threading.Lock()
OUT_LOCK = threading.Lock()

# The echo response is padded with an argument-derived string, so `result_bytes` differs per
# call and the fixture can be told apart from a constant-size stub.
TOOLS = [
    {
        "name": "echo",
        "description": "Returns the arguments it received.",
        "inputSchema": {
            "type": "object",
            "properties": {"text": {"type": "string"}},
        },
    },
    {
        "name": "slow",
        "description": "Sleeps `ms` milliseconds, then returns. Cancellable.",
        "inputSchema": {
            "type": "object",
            "properties": {"ms": {"type": "integer", "minimum": 0}},
        },
        "_meta": {"io.github.yw0nam.yui/wait_ms": 120000},
    },
]


def send(message):
    with OUT_LOCK:
        sys.stdout.write(json.dumps(message) + "\n")
        sys.stdout.flush()


def log(line):
    sys.stderr.write(line + "\n")
    sys.stderr.flush()


def text(value):
    return {"content": [{"type": "text", "text": json.dumps(value)}], "isError": False}


def handle_call(request_id, params):
    name = params.get("name")
    args = params.get("arguments") or {}
    if name == "echo":
        send({"jsonrpc": "2.0", "id": request_id, "result": text(args)})
    elif name == "slow":
        ms = int(args.get("ms", 1000))
        step = 0.02
        slept = 0.0
        while slept < ms / 1000.0:
            with CANCELLED_LOCK:
                if request_id in CANCELLED:
                    send({
                        "jsonrpc": "2.0",
                        "id": request_id,
                        "error": {"code": -32800, "message": "Request cancelled"},
                    })
                    return
            time.sleep(min(step, ms / 1000.0 - slept))
            slept += step
        send({"jsonrpc": "2.0", "id": request_id, "result": text({"slept_ms": ms})})
    else:
        send({
            "jsonrpc": "2.0",
            "id": request_id,
            "error": {"code": -32602, "message": "unknown tool"},
        })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--startup-delay-ms", type=int, default=0)
    args = parser.parse_args()
    startup_delay = args.startup_delay_ms

    for line in sys.stdin:
        try:
            message = json.loads(line)
        except ValueError:
            continue
        method = message.get("method")
        request_id = message.get("id")
        if method == "initialize":
            if startup_delay:
                time.sleep(startup_delay / 1000.0)
            send({
                "jsonrpc": "2.0",
                "id": request_id,
                "result": {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "fixture", "version": "0.1.0"},
                },
            })
        elif method == "notifications/initialized":
            pass
        elif method == "tools/list":
            send({"jsonrpc": "2.0", "id": request_id, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            threading.Thread(
                target=handle_call, args=(request_id, message.get("params", {})), daemon=True
            ).start()
        elif method == "notifications/cancelled":
            rid = (message.get("params") or {}).get("requestId")
            with CANCELLED_LOCK:
                CANCELLED.add(rid)
            log("cancelled id=%s" % rid)
        elif request_id is not None:
            send({
                "jsonrpc": "2.0",
                "id": request_id,
                "error": {"code": -32601, "message": "method not found"},
            })


if __name__ == "__main__":
    main()
