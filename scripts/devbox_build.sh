#!/usr/bin/env bash
# devbox_build.sh — тяжёлые сборки/проверки YUI на dev-box (Docker Desktop на компьютере), а не на VPS.
# GR-P0-2 (AC-ARCH-23). Правило: VPS (2 vCPU) — только лёгкое; tsc/vite/cargo/rustc/тесты — здесь.
#
#   scripts/devbox_build.sh sync                 — скопировать репо (текущий каталог) на компьютер D:\hermes\yui-devbox
#   scripts/devbox_build.sh tsc [аргументы tsc]  — pnpm exec tsc --noEmit в контейнере (по умолчанию --noEmit)
#   scripts/devbox_build.sh cargo [аргументы]    — cargo check --manifest-path src-tauri/Cargo.toml
#   scripts/devbox_build.sh test [файлы/фильтры] — vitest run --project unit
#   scripts/devbox_build.sh install              — pnpm install --frozen-lockfile
#   scripts/devbox_build.sh build                — pnpm build (tsc + vite build)
#   scripts/devbox_build.sh ver                  — версии тулчейна в контейнере
#
# Env (адрес/ключ по согласованию с Даней, в репо не хранятся):
#   DEVBOX_HOST=hermes@127.0.0.1  DEVBOX_PORT=2222  DEVBOX_KEY=/root/.ssh/windows_access
#   DEVBOX_IMAGE=dev-box:node26-rust  DEVBOX_WIN_DIR=D:\hermes\yui-devbox
#   DEVBOX_WIN_SCRIPTS=D:\hermes\toolchain\devbox
set -euo pipefail

DEVBOX_HOST="${DEVBOX_HOST:-hermes@127.0.0.1}"
DEVBOX_PORT="${DEVBOX_PORT:-2222}"
DEVBOX_KEY="${DEVBOX_KEY:-/root/.ssh/windows_access}"
DEVBOX_IMAGE="${DEVBOX_IMAGE:-dev-box:node26-rust}"
DEVBOX_WIN_DIR="${DEVBOX_WIN_DIR:-D:\\hermes\\yui-devbox}"
DEVBOX_WIN_SCRIPTS="${DEVBOX_WIN_SCRIPTS:-D:\\hermes\\toolchain\\devbox}"
SSH="ssh -p $DEVBOX_PORT -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 -i $DEVBOX_KEY $DEVBOX_HOST"

TASK="${1:-}"; [ $# -gt 0 ] && shift || true
if [ -z "$TASK" ]; then sed -n '2,16p' "$0"; exit 64; fi

case "$TASK" in
  sync)
    SRC="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
    echo "[devbox] sync $SRC -> $DEVBOX_WIN_DIR"
    $SSH "if not exist $DEVBOX_WIN_DIR mkdir $DEVBOX_WIN_DIR" || true
    tar -C "$SRC" \
      --exclude=./.git --exclude=./node_modules --exclude=./dist --exclude=./coverage \
      --exclude=./src-tauri/target --exclude=./.vite --exclude=./docs/.vitepress/cache \
      -czf - . | $SSH "tar -xzf - -C $DEVBOX_WIN_DIR"
    echo "[devbox] sync ok"
    ;;
  *)
    # скрипт шагов контейнера всегда берём локальный (рядом с этим файлом) — синхронизируем перед запуском
    HERE="$(cd "$(dirname "$0")" && pwd)"
    if [ -f "$HERE/devbox_steps.sh" ]; then
      timeout 60 scp -P "$DEVBOX_PORT" -o BatchMode=yes -i "$DEVBOX_KEY" "$HERE/devbox_steps.sh" \
        "$DEVBOX_HOST:$DEVBOX_WIN_SCRIPTS/devbox_steps.sh" >/dev/null
    fi
    EXTRA="-v ${DEVBOX_WIN_SCRIPTS}:/scripts"
    if [ "$TASK" != "ver" ]; then
      EXTRA="$EXTRA -v ${DEVBOX_WIN_DIR}:/work -v yui_devbox_nm:/work/node_modules -v yui_devbox_pnpm:/pnpm-store -v yui_devbox_cargo:/cargo-target -e CARGO_TARGET_DIR=/cargo-target -w /work"
    fi
    ARGS="$TASK"
    for a in "$@"; do ARGS="$ARGS $a"; done
    START=$(date +%s)
    echo "[devbox] $DEVBOX_IMAGE: $ARGS (start $(date -u +%H:%M:%SZ))"
    set +e
    $SSH "docker run --rm $EXTRA $DEVBOX_IMAGE sh /scripts/devbox_steps.sh $ARGS"
    RC=$?
    set -e
    echo "[devbox] rc=$RC elapsed=$(( $(date +%s) - START ))s"
    exit $RC
    ;;
esac
