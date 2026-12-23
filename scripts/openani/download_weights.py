#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""download_weights.py — скачать веса OpenANI-1 с Hugging Face.

Использование:
  python scripts/openani/download_weights.py [--dir DIR] [--repo REPO] [--endpoint URL]
                                             [--force] [--retries N]

Скачивает openani-1-body.safetensors (~119 MB) и openani-1-face.safetensors (~22 MB)
из Hugging Face-репозитория `howdeploy/OpenANI-1` (URL
`https://huggingface.co/<repo>/resolve/main/<file>`). Существующие непустые файлы
пропускаются; иначе вес качается во временный `<file>.part` и атомарно
переименовывается. Только stdlib.

Переменные окружения:
  OPENANI_HF_REPO — репозиторий (по умолчанию howdeploy/OpenANI-1)
  HF_ENDPOINT    — базовый URL (например https://hf-mirror.com, для зеркала)
"""
import argparse
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_REPO = "howdeploy/OpenANI-1"
DEFAULT_ENDPOINT = "https://huggingface.co"
FILES = (
    ("openani-1-body.safetensors", 119 * 1024 * 1024),
    ("openani-1-face.safetensors", 22 * 1024 * 1024),
)
CHUNK = 256 * 1024
DEFAULT_RETRIES = 5
BACKOFF_BASE = 2.0
USER_AGENT = "desktopHelper/openani-1-downloader"


def human_size(n: int) -> str:
    size = float(n)
    for unit in ("B", "KiB", "MiB", "GiB"):
        if size < 1024 or unit == "GiB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024
    return f"{size:.1f} GiB"


def build_url(endpoint: str, repo: str, name: str) -> str:
    return f"{endpoint.rstrip('/')}/{repo}/resolve/main/{name}"


def _progress(done: int, total: int | None, name: str) -> None:
    if total:
        pct = 100.0 * done / total
        bar = f"{done}/{total} ({pct:5.1f}%)"
    else:
        bar = f"{done} bytes"
    sys.stdout.write(f"\r  {name}: {bar}")
    sys.stdout.flush()


def _fetch(url: str, part: Path, dest: Path, name: str) -> int:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.headers.get("Content-Length")
        total = int(raw) if raw and raw.isdigit() else None
        done = 0
        with open(part, "wb") as fh:
            while True:
                chunk = resp.read(CHUNK)
                if not chunk:
                    break
                fh.write(chunk)
                done += len(chunk)
                _progress(done, total, name)
    if total is not None and done != total:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"size mismatch for {name}: got {done} bytes, expected {total}")
    if done == 0:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"empty body for {name}")
    os.replace(part, dest)
    sys.stdout.write("\n")
    print(f"  saved {dest} ({human_size(done)})")
    return done


def download_one(url: str, dest: Path, name: str, force: bool, retries: int) -> str:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not force and dest.exists() and dest.stat().st_size > 0:
        print(f"skip {name}: already present ({human_size(dest.stat().st_size)})")
        return "skip"
    part = dest.with_name(dest.name + ".part")
    attempt = 0
    while True:
        try:
            _fetch(url, part, dest, name)
            return "done"
        except (urllib.error.URLError, urllib.error.HTTPError, ConnectionError,
                TimeoutError, OSError) as exc:
            attempt += 1
            if attempt >= retries:
                raise RuntimeError(
                    f"download of {name} failed after {retries} attempts: {exc}"
                ) from exc
            delay = BACKOFF_BASE ** attempt
            print(f"\n  retry {attempt}/{retries} in {delay:.1f}s: {exc}")
            time.sleep(delay)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dir",
        default=os.environ.get("OPENANI_WEIGHTS_DIR", "models/openani-1"),
        help="каталог для весов (по умолчанию models/openani-1)",
    )
    parser.add_argument(
        "--repo",
        default=os.environ.get("OPENANI_HF_REPO", DEFAULT_REPO),
        help=f"Hugging Face-репозиторий (по умолчанию {DEFAULT_REPO})",
    )
    parser.add_argument(
        "--endpoint",
        default=os.environ.get("HF_ENDPOINT", DEFAULT_ENDPOINT),
        help=f"базовый URL (по умолчанию {DEFAULT_ENDPOINT}; env HF_ENDPOINT)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="перекачать существующие файлы заново",
    )
    parser.add_argument(
        "--retries",
        type=int,
        default=DEFAULT_RETRIES,
        help=f"число попыток на файл (по умолчанию {DEFAULT_RETRIES})",
    )
    args = parser.parse_args(argv)

    dest_dir = Path(args.dir)
    results = []
    for name, expected in FILES:
        url = build_url(args.endpoint, args.repo, name)
        print(f"-> {url}")
        dest = dest_dir / name
        try:
            status = download_one(url, dest, name, args.force, args.retries)
        except RuntimeError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            status = "failed"
        results.append((name, status, dest.stat().st_size if dest.exists() else 0))

    print("\nSummary:")
    for name, status, size in results:
        print(f"  {name}: {status} ({human_size(size)})")

    failed = [n for n, s, _ in results if s == "failed"]
    if failed:
        print(
            f"\nERROR: could not fetch: {', '.join(failed)}. "
            "Проверьте сеть, репозиторий (--repo / OPENANI_HF_REPO) и endpoint "
            "(--endpoint / HF_ENDPOINT).",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
