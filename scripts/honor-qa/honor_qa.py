#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""honor_qa.py - управление рабочим столом Honor (Windows 10 Home, RDP недоступен) через
in-session воркер hq_worker.ps1 (session 1, пользователь Danich).

Туннель (VPS -> Honor 8877):
  ssh -f -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 \
      -L 127.0.0.1:13391:127.0.0.1:8877 honor

Команды:
  honor_qa.py ping
  honor_qa.py shot [out.png] [--max-width N] [--region x,y,w,h] [--jpeg Q]
  honor_qa.py windows
  honor_qa.py click X Y [left|right|middle] [--double]
  honor_qa.py click-tsel X Y        # как rdpqa: левый клик
  honor_qa.py move X Y
  honor_qa.py drag X1 Y1 X2 Y2 [--button left]
  honor_qa.py scroll X Y up|down N
  honor_qa.py type "текст" [--clear]
  honor_qa.py key "ctrl+l" [--repeat N]
  honor_qa.py launch "C:\\path\\app.exe" [args]
"""
import base64
import json
import os
import socket
import sys

HOST = os.environ.get("HONOR_QA_HOST", "127.0.0.1")
PORT = int(os.environ.get("HONOR_QA_PORT", "13391"))
DEFAULT_OUT = "/root/.hermes/cache/scratch/honor_shot.png"


def rpc(req, timeout=120):
    s = socket.create_connection((HOST, PORT), timeout=15)
    s.settimeout(timeout)
    try:
        s.sendall((json.dumps(req, ensure_ascii=False) + "\n").encode("utf-8"))
        buf = b""
        while not buf.endswith(b"\n"):
            chunk = s.recv(65536)
            if not chunk:
                break
            buf += chunk
        if not buf:
            raise RuntimeError("empty response from Honor QA worker")
        return json.loads(buf.decode("utf-8"))
    finally:
        s.close()


def die(msg, code=1):
    sys.stderr.write(str(msg) + "\n")
    sys.exit(code)


def main(argv):
    if not argv:
        die(__doc__)
    cmd = argv[0]
    args = argv[1:]
    flags = {}
    pos = []
    i = 0
    while i < len(args):
        a = args[i]
        if a.startswith("--"):
            if i + 1 < len(args) and not args[i + 1].startswith("--"):
                flags[a[2:]] = args[i + 1]
                i += 2
            else:
                flags[a[2:]] = True
                i += 1
        else:
            pos.append(a)
            i += 1

    if cmd == "ping":
        print(json.dumps(rpc({"cmd": "ping"}), ensure_ascii=False, indent=1))
    elif cmd == "shot":
        out = flags.get("out") or (pos[0] if len(pos) > 0 else DEFAULT_OUT)
        req = {"cmd": "shot"}
        if "max-width" in flags or "max_width" in flags:
            req["max_width"] = int(flags.get("max-width") or flags.get("max_width"))
        if "region" in flags:
            req["region"] = [int(v) for v in str(flags["region"]).split(",")]
        if "jpeg" in flags:
            req["jpeg_quality"] = int(flags["jpeg"])
        r = rpc(req)
        if not r.get("ok"):
            die("shot failed: " + json.dumps(r, ensure_ascii=False))
        raw = base64.b64decode(r["b64"])
        with open(out, "wb") as f:
            f.write(raw)
        print(json.dumps({"ok": True, "path": out, "dims": r.get("dims"), "bytes": len(raw)}, ensure_ascii=False))
    elif cmd in ("windows", "window"):
        r = rpc({"cmd": "window"})
        for w in r.get("windows", []):
            print("%-8s pid=%-6s %-22s %-28s %s" % (w["hwnd"], w["pid"], w["proc"], w["rect"], (w["title"] or "")[:90]))
    elif cmd == "click":
        x, y = int(pos[0]), int(pos[1])
        btn = pos[2] if len(pos) > 2 and pos[2] in ("left", "right", "middle") else "left"
        req = {"cmd": "click", "x": x, "y": y, "button": btn}
        if "--double" in args or flags.get("double"):
            req["double"] = True
        print(json.dumps(rpc(req), ensure_ascii=False))
    elif cmd == "move":
        print(json.dumps(rpc({"cmd": "move", "x": int(pos[0]), "y": int(pos[1])}), ensure_ascii=False))
    elif cmd == "drag":
        print(json.dumps(rpc({"cmd": "drag", "x1": int(pos[0]), "y1": int(pos[1]), "x2": int(pos[2]), "y2": int(pos[3]),
                              "button": flags.get("button", "left")}), ensure_ascii=False))
    elif cmd == "scroll":
        d = 120 if pos[2] == "up" else -120
        print(json.dumps(rpc({"cmd": "scroll", "x": int(pos[0]), "y": int(pos[1]), "delta": d, "count": int(pos[3]) if len(pos) > 3 else 1}), ensure_ascii=False))
    elif cmd == "type":
        req = {"cmd": "type", "text": pos[0] if pos else ""}
        if "clear" in flags:
            req["clear"] = True
        print(json.dumps(rpc(req), ensure_ascii=False))
    elif cmd == "key":
        req = {"cmd": "key", "key": pos[0]}
        if "repeat" in flags:
            req["repeat"] = int(flags["repeat"])
        print(json.dumps(rpc(req), ensure_ascii=False))
    elif cmd == "launch":
        print(json.dumps(rpc({"cmd": "launch", "path": pos[0], "args": flags.get("args", "")}), ensure_ascii=False))
    elif cmd == "focus":
        print(json.dumps(rpc({"cmd": "focus", "hwnd": int(pos[0])}), ensure_ascii=False))
    elif cmd == "fg":
        print(json.dumps(rpc({"cmd": "foreground"}), ensure_ascii=False))
    elif cmd == "uia":
        req = {"cmd": "uia_snapshot"}
        if "hwnd" in flags:
            req["hwnd"] = int(flags["hwnd"])
        if "max-nodes" in flags:
            req["max_nodes"] = int(flags["max-nodes"])
        r = rpc(req, timeout=240)
        if not r.get("ok"):
            die(json.dumps(r, ensure_ascii=False))
        if "json" in flags:
            print(json.dumps(r, ensure_ascii=False, indent=1))
        else:
            print("hwnd=%s name=%r role=%s count=%s ms=%s truncated=%s" % (
                r.get("hwnd"), r.get("name"), r.get("role"), r.get("count"), r.get("ms"), r.get("truncated")))
            for n in r.get("nodes", []):
                b = n.get("bounds") or {}
                print("%s%-12s %-50s @ %s,%s %sx%s%s" % (
                    "  " * int(n.get("depth") or 0), n.get("role"), (n.get("name") or "")[:50],
                    b.get("x"), b.get("y"), b.get("width"), b.get("height"),
                    " [offscreen]" if n.get("offscreen") else ""))
    elif cmd == "uia-find":
        req = {"cmd": "uia_find", "text": pos[0] if pos else ""}
        if "hwnd" in flags:
            req["hwnd"] = int(flags["hwnd"])
        print(json.dumps(rpc(req, timeout=240), ensure_ascii=False, indent=1))
    else:
        die("unknown command: " + cmd)


if __name__ == "__main__":
    main(sys.argv[1:])
