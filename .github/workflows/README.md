# GitHub Actions — что здесь активно

Активен один workflow: `ci.yml` (форк desktopHelper, default branch `master`).

## CI (`ci.yml`)

Триггеры: `push` в `master`, `pull_request` в `master`, ручной `workflow_dispatch`.
`concurrency` отменяет устаревший прогон на том же ref.

| Job | Что делает |
| --- | --- |
| `web (build + typecheck)` | `pnpm install --frozen-lockfile` → `pnpm build` (tsc + vite) → `pnpm typecheck:test` |
| `unit (vitest)` | `vitest run --project unit`; JUnit XML в артефакт `junit-unit` и сводка в job summary |
| `checks (repo rules)` | `map:check`, `css:check`, `rules:check`, `slices:check`, `logger:check`, `commands:check`, `timers:check`, `style-attrs:check`, `docs:check` |
| `lint (biome, changed files)` | biome только по файлам, изменённым push/PR (ratchet); полный baseline — информационно (`continue-on-error`) |
| `rust (cargo check + test)` | `cargo fmt --check`, `cargo check --locked`, `cargo test --locked` в `src-tauri` (ubuntu-24.04, зависимости Tauri v2) |
| `python (pytest + ruff)` | для каждого проекта с `pyproject.toml`: `uv sync --frozen`, `pytest`, `ruff format --check`, `ruff check` |

Кэши: pnpm store (`actions/setup-node` `cache: pnpm`), cargo (`Swatinem/rust-cache`), uv (`setup-uv enable-cache`).

## Отключённые workflow (`*.yml.disabled`)

Файлы сохранены как есть (не удалены), но GitHub их не запускает: расширение `.yml.disabled`
не входит в список исполняемых. Причины:

| Файл | Почему отключён |
| --- | --- |
| `ci-upstream.yml.disabled` | исходный upstream CI: триггер на `main`, 12 job'ов под инфраструктуру YUI (VRT, Windows, plugins-rust, openclaw-channel, python-lint); заменён нашим `ci.yml` |
| `bundle.yml.disabled` | macOS-сборка upstream по push в `main` |
| `release.yml.disabled` | релиз upstream по тегу `v*` (свои ссылки, подпись Apple, npm-публикация openclaw) |
| `plugin-release.yml.disabled` | релиз плагинов upstream по тегу `plugin-*-v*` |
| `pages.yml.disabled` | деплой сайта upstream на GitHub Pages |
| `take.yml.disabled` | бот `/take` в issues upstream |
| `hermes-host.yml.disabled` | интеграция с Hermes upstream (schedule + скачивание hermes-agent) |
| `vrt-update.yml.disabled` | обновление VRT-эталонов (ручной запуск, WebKit-скриншоты) |
| `pr-title.yml.disabled` | проверка Conventional Commits для PR (upstream-процесс); включить, когда появится PR-процесс |

Вернуть любой из них: убрать суффикс `.disabled` (`git mv <file>.yml.disabled <file>.yml`).
