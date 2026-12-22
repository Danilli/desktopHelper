#!/bin/sh
# devbox_steps.sh — команды внутри контейнера dev-box (для scripts/devbox_build.sh; GR-P0-2, AC-ARCH-23).
# Монтируется в /scripts, репо — в /work, node_modules — volume /work/node_modules,
# pnpm-store — /pnpm-store, CARGO_TARGET_DIR — /cargo-target.
set -e
TASK="${1:-}"; [ $# -gt 0 ] && shift
export CI=1
STORE=/pnpm-store
[ -d "$STORE" ] && export PNPM_STORE_DIR="$STORE"
need_nm() {
  if [ ! -d /work/node_modules/typescript ]; then
    echo "[devbox] pnpm install --frozen-lockfile (store $STORE)"
    pnpm install --frozen-lockfile --store-dir "$STORE"
  fi
}
case "$TASK" in
  tsc)
    need_nm
    pnpm exec tsc --noEmit "$@"
    ;;
  cargo)
    cargo check --manifest-path src-tauri/Cargo.toml "$@"
    ;;
  test)
    need_nm
    pnpm exec vitest run --project unit "$@"
    ;;
  install)
    pnpm install --frozen-lockfile --store-dir "$STORE"
    ;;
  build)
    need_nm
    pnpm build
    ;;
  ver)
    node -v; pnpm -v; rustc --version; cargo --version; python3 --version; git --version
    ;;
  *)
    echo "devbox_steps: unknown task '$TASK'" >&2
    exit 64
    ;;
esac
