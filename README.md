# Лен

**Десктопный компаньон: VRM-аватар поверх окон, который живёт на рабочем столе, говорит с агентом и реагирует на действия пользователя.**

Форк [YUI](https://github.com/yw0nam/YUI) (upstream `yw0nam/YUI`, PolyForm Noncommercial 1.0.0): тело YUI 0.8.1, доработанное под агента Лен — Len UX, танцы, панель быстрых действий, отодвигание окон. Репозиторий приватный: `github.com/Danilli/yui`.

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

## Оглавление

- [Что умеет](#что-умеет)
  - [Окна и посадка](#окна-и-посадка)
  - [Реакции на прикосновения](#реакции-на-прикосновения)
  - [Len UX](#len-ux)
  - [Танцы](#танцы)
  - [Панель быстрых действий](#панель-быстрых-действий)
  - [Настройки](#настройки)
  - [Голос и слух](#голос-и-слух)
  - [Наблюдаемость и стенд](#наблюдаемость-и-стенд)
- [Как это устроено](#как-это-устроено)
- [Структура репозитория](#структура-репозитория)
- [Сборка и запуск](#сборка-и-запуск)
- [Документация](#документация)
- [Лицензия и атрибуция](#лицензия-и-атрибуция)
- [English summary](#english-summary)

## Что умеет

### Окна и посадка

- Прозрачное окно поверх всех окон (Tauri v2), в нём VRM-модель: дышит, моргает, смотрит за курсором.
- Сидит на верхней кромке чужого окна (perch), выглядывает из-за боковой кромки (peek), ходит по полу и кромкам, прыгает между окнами; отпущенная в воздухе падает на первую поверхность ниже (когда «Оставаться где отпустил» выключено).
- **Автопосадка (auto-sit):** если задержать её над верхней кромкой окна или панели задач дольше `auto_sit_ms` (в поставляемом `configs/avatar.json` — 150 мс), она садится, не дожидаясь отпускания. При посадке окно поднимается под рост сидящей фигуры.
- **Отодвигание окон (Window push-back):** когда активное окно накрывает её место, она выглядывает и сдвигает окно в сторону, как только ввод пользователя затихает. Работает на Windows; выключатель «Отодвигание окон» в Настройках → Движения и рабочий стол.
- «Оставаться где отпустил»: после перетаскивания остаётся там, где её отпустили, и не падает; включено по умолчанию (флаг `yui.drop-stay`). Когда выключено, работает «Падение» — падает на первую поверхность ниже.
- Лазание по окнам помечено в приложении как «в разработке».

### Реакции на прикосновения

- Клик по телу попадает в одну из шести зон — голова, плечи, грудь, руки, бёдра, ноги — и играет локальную реакцию из `configs/reactions.json`: эмоция, движение, короткая реплика.
- Удержание на голове — поглаживание (`head_pat`, не чаще раза в минуту). Четыре быстрых клика за три секунды — скука (`tap_bored`), а не реакция.
- Пока она сидит или выглядывает, реакция играет только эмоцию и реплику, без движения; во время танца меняется только лицо.

### Len UX

Слой для агента Лен поверх WebSocket-бэкенда: пока с бэкенда не пришёл первый кадр `len.status`, ничего не показывается. Подробности — [Len UX](docs/guide/len-ux.md).

- **Бабл статуса** над головой: «Свободен», «Думаю…», «Читаю…», «Пишу…», «Делаю…», «Нужно ваше решение», «Готово ✓», «Не получилось», «СТОП: руки отключены», «Лен недоступен». Вторая строка — контекст, сокращённый до 60 символов; с пятой секунды идёт счётчик, после 120 секунд без изменений — «Ещё работаю…».
- **Облако мыслей** рядом с головой: последние `len.thought`, по одному, до 60 символов, от 1,2 до 8 секунд; в очереди ждут до пяти, лишние сворачиваются в «+N ещё».
- **Карточка подтверждения L2:** окно 720 px поверх монитора, «🛡 Лен просит разрешение», «что / куда / риск» и кнопки «Разрешить один раз», «На задачу» («до конца хода · ≤ 30 мин»), «Отменить». Не закрывается кликом по затемнению или `Esc`.
- **STOP:** удержание кнопки СТОП 1,5 с или `Ctrl+Alt+Shift+S` из любого приложения; работает и при Click-through, и со скрытым окном. Плашка «Руки отключены», снять — удержать «Вернуть руки» 1,5 с.
- Карточка и STOP ходят в локальный LenExec (`127.0.0.1:8651`) через нативный мост Rust; ключи лежат в Windows Credential Manager (`yui.lenexec`), webview их не видит. На других ОС слой показывает только статус.

### Танцы

- Окно 440×620 (минимум 380×520) открывается из меню по правому клику (**Танцы**), плиткой «Танцы» в панели действий или по `Ctrl+Alt+Shift+D`.
- 13 встроенных клипов `dance_01.vrma` … `dance_13.vrma` и свои `.vrma` из папки `dances` каталога данных приложения (`%APPDATA%\com.yui.desktop\dances`); музыка — `.mp3` или `.ogg` с тем же именем (`.mp3` приоритетнее).
- Вкладка «Библиотека»: поиск, избранное ♥, длительность, пометка ♪ у танца с музыкой. Вкладка «Очередь»: до 200 танцев, число проигрываний 1–9, порядок ↑/↓.
- Плеер: повтор `off` / `all` / `one`, перемешивание (shuffle), громкость 0–1, скорость 0,5–1,5×; `Space` — старт/стоп, `Enter` — старт, `Esc` — скрыть окно, танец продолжает играть.
- Перед танцем она спрыгивает с окна (ждёт до 3 с), а сам клип идёт поверх `idle` с затуханием 400 мс. Свои файлы проверяются на GLB v2 с одной анимацией; битые пропускаются со списком. Подробности — [Dances](docs/guide/dances.md).

### Панель быстрых действий

- Средний клик по персонажу или «Действия Лена…» в меню по правому клику открывает панель у груди.
- Шесть плиток 2×3: **Подбодрить**, **Погладить**, **Похвалить**, **Остановить ход**, **Отдохнуть**, **Танцы**; рядом **СТОП** (удержание 1,5 с).
- «Остановить ход» неактивна, когда хода нет; пока Лен недоступен, плитки неактивны, а СТОП остаётся активной; при включённом «Мужском стиле движений» недоступна «Погладить». Закрывается повторным средним кликом, `Esc`, крестиком, правым кликом или кликом снаружи.

### Настройки

- **Лен** (Настройки → Лен): **Фразы** (до 10 реплик по 80 символов), **Реакции** (14 карточек: 8 зон клика и 6 действий), **Аватар** — масштаб 60–120% с шагом 5%, по умолчанию 100%.
- **Смена поз:** скорость смены поз для «Стоя (idle)» и «Сидя (на окне)», 0,5–2,0× с шагом 0,1.
- **«Оставаться где отпустил»** и **«Мужской стиль движений»** (Настройки → Движения и рабочий стол, оба включены по умолчанию): мужской стиль подменяет пулы `idle` (9 клипов `hus_idle_01…09`) и `dance` (4 клипа `hus_dance_01…04`), сидение не меняет и отключает поглаживание по голове.
- **Язык реплик ожидания** (Настройки → Голос → Реплики ожидания): ja, en, ko, ru; язык интерфейса — ru, en, ja, ko.
- Горячие клавиши в `configs/hotkeys.json`: `Ctrl+Alt+Shift+S` — STOP, `Ctrl+Alt+Shift+D` — Танцы, `CmdOrCtrl+Shift+Y` — ввод текста; пустое значение отключает клавишу.
- В Len-сборке скрыты «Вместе», часть «Проактивности» (реакции и ходы Thread, смена экрана, внешние сигналы, workflows) и Developer Tools; сохранённые значения при этом остаются.

### Голос и слух

- Синтез речи (опционально) в Настройках → Голос: Irodori, OpenAI, Fish Audio, Qwen3-TTS, Style-Bert-VITS2 — со своими голосами, настройками и речью с направлением (эмоцией).
- Распознавание речи (опционально) в Настройках → Слушание и облачко: любой OpenAI-совместимый `/audio/transcriptions` или Groq; детектор активности голоса — встроенный (vad-web / Silero, `public/vad/`).
- Реплики ожидания — короткие фразы, пока она ждёт ответа.

### Наблюдаемость и стенд

- **Trace:** локальный таймлайн одного хода — спаны `context.build`, `transport.*`, `llm.*`, `tool_call`, `mcp.*`, `render.*`, `tts.first_audio`, `rdp.step`, `ws.reconnect` с общим `trace_id`. Настройки — в `configs/observability.json` (`trace.enabled` по умолчанию `false`, `sample_rate` 1.0, `keep_days` 7, `max_record_bytes` 2048, `flush_ms` 500, `flush_records` 50). Файл — `<app_data>/logs/trace_YYYY-MM-DD.jsonl`; текст сообщений, пути и секреты в него не пишутся, только id, длительности, статусы и белый список атрибутов. Спаны пишут и TypeScript, и Rust (`src-tauri/src/trace_log.rs`).
- **Разбор trace:** `python3 scripts/trace_report.py <YYYY-MM-DD>` — p50/p95/max по именам спанов и ошибки по кодам; `python3 scripts/trace_join.py` — склейка с `rdpqa_trace.jsonl` по `trace_id`. Оба на стандартной библиотеке.
- **RDP-стенд:** команды `rdpqa` (снимок экрана, `state`, `uia`, список окон, хеш) и протокол замера в [docs/reference/rdp-bench-protocol.md](docs/reference/rdp-bench-protocol.md): серии «до/после» сравниваются только при одинаковых `load_class` (`low`/`busy`) и `host_class` (`vps`/`dev-box`), по умолчанию `--n 25`, отчёт несёт `load_before/after`, `tool_sha256` и p50/p95 по каждой команде.

## Как это устроено

- **YUI — тело:** TypeScript-клиент в WebView2 (React 19, three.js и `@pixiv/three-vrm`), собранный в окно Tauri v2. Он рисует VRM, слушает ввод и решает, когда дать ход (firing), но не пишет за бэкенд ни слова.
- **Rust-хост (`src-tauri/`):** окна и трей, захват экрана (`screenshot`), `os_event_watcher` (простой, активное окно, блокировка, режим презентации), MCP-хост (плагины и инструменты), `local_access` (файловый доступ сессии), `trace_log`, мост LenExec, loopback-приём сигналов.
- **Мозг:** WebSocket-транспорт — **Len Gateway** (внешний сервис на Python, не в этом репозитории) держит сокет, шлёт кадры `len.*` и отдаёт ход в Hermes; LLM и tool-loop живут в Hermes, а не в gateway. Альтернатива — любая OpenAI-совместимая точка через Chat Completions.
- **Связь YUI ↔ бэкенд:** контракт — [WebSocket transport](docs/reference/websocket-transport.md); каждый ход несёт [контекст клиента](docs/reference/client-context.md); бэкенд решает, говорить ли вообще, и присылает текст с подсказкой эмоции, движения и голоса.
- Подробнее: [How YUI works](docs/guide/how-it-works.md), [Trace Log](docs/reference/trace.md), [Len UX](docs/guide/len-ux.md).

## Структура репозитория

```
src/                # TS-клиент: contract, renderer (three.js/VRM), dispatcher, ambient,
                    # settings, ui, features/* и windows/* (по окну на HTML-вход)
src-tauri/          # Rust-хост Tauri v2: mcp_host, local_access, screenshot, os_event_watcher,
                    # trace_log, lenexec, dances, threads, agent_ingress, окна и трей
configs/            # Рантайм-конфиги: avatar.json, motions.json, reactions.json,
                    # observability.json, hotkeys.json, filler.json, endpoints.json, …
docs/               # guide (пользовательские гайды), reference (контракты и справочники),
                    # agent-guide (структура, сборка, правила для агента)
scripts/            # Дев-лаунчеры, CI-гейты (scripts/ci), trace_report.py и trace_join.py
public/motions/     # .vrma-клипы (13 dance_NN, 13 hus_*, реакции и локомоция), public/vad/ — VAD
resources/vrms/     # AvatarSample_A.vrm и его PROVENANCE.md
plugins/            # Плагины (browser, herdr) и catalog.json
integrations/       # Адаптеры бэкендов: hermes (плагин YUI для Hermes), openclaw
skills/             # Скиллы агента: thread-producer, yui-daily-briefing, yui-control, …
coding-agents/      # Плагины для кодовых агентов: yui-dev, yui-notify
tests/              # Vitest-проверки вне src (манифест Tauri-команд, CSP, CI-скрипты) и setup
```

## Сборка и запуск

Требования: Windows x64 или macOS на Apple Silicon (Intel Mac и Linux официально не поддерживаются); Node.js 22 и pnpm 11 (версия из `packageManager`), Rust 1.89+ с тулчейном [Tauri v2](https://v2.tauri.app/start/prerequisites/) — для `src-tauri/`. Len UX, отодвигание окон и LenExec работают только на Windows.

```bash
pnpm install
pnpm exec tsc --noEmit    # проверка типов (tsconfig с noEmit)
pnpm test                 # vitest, проект unit
cargo check               # Rust-хост (workspace, default-member src-tauri)
pnpm tauri dev            # окно-питомец с Tauri-оболочкой, порт 1420
pnpm lint                 # biome check
pnpm build                # tsc && vite build
```

Подробнее: [Install](docs/guide/installation.md), [`CONTRIBUTING.md`](CONTRIBUTING.md) (что нужно для PR, гейты CI), [Build, run and logs](docs/agent-guide/build-run.md).

## Документация

- Старт: [Install](docs/guide/installation.md) · [Connect a backend](docs/guide/connect-a-backend.md) · [Voice in and out](docs/guide/voice.md)
- Использование: [Capabilities](docs/guide/capabilities.md) · [Features](docs/guide/features.md) · [Controls](docs/guide/controls.md) · [Settings](docs/guide/settings.md) · [Len UX](docs/guide/len-ux.md) · [Dances](docs/guide/dances.md) · [Motions](docs/guide/motions.md)
- Справочники: [Configuration](docs/reference/configuration.md) · [Reactions](docs/reference/reactions.md) · [Client context](docs/reference/client-context.md) · [Client tools](docs/reference/client-tools.md) · [WebSocket transport](docs/reference/websocket-transport.md) · [Trace Log](docs/reference/trace.md) · [RDP bench protocol](docs/reference/rdp-bench-protocol.md)
- Разработка: [`AGENTS.md`](AGENTS.md) · [`GLOSSARY.md`](GLOSSARY.md) · [Project structure](docs/agent-guide/project-structure.md) · [Testing](docs/agent-guide/testing.md) · [What's new](docs/guide/whats-new.md)

## Лицензия и атрибуция

Этот репозиторий — **производная работа от YUI** ([github.com/yw0nam/YUI](https://github.com/yw0nam/YUI), © 2026 YoungWoo Nam).

- **Код** распространяется по [PolyForm Noncommercial License 1.0.0](LICENSE): бесплатно для некоммерческого использования, изменения и распространения с сохранением уведомления об авторстве. Коммерческое использование требует разрешения автора YUI. Файл `LICENSE` несёт `Required Notice` и не менялся.
- **motion-ассеты** (`public/motions/*.vrma`) лицензией на код не покрыты и идут по условиям своих авторов: клипы из [Mate Engine](https://github.com/shinyflvre/Mate-Engine) by Shiny — некоммерческие, с атрибуцией (раздел HUSBANDO: `hus_idle_*`, `hus_dance_*`); набор [necocoya EmoteSet_Free_v130](https://necocoya.booth.pm/) (круг アンテナショップねここや); [Mixamo](https://www.mixamo.com/) (walk, jump, falling, landing, climb); клипы, сделанные для YUI.
- **Модель по умолчанию** (`resources/vrms/AvatarSample_A.vrm`) — AvatarSample_A из [VRoid Studio](https://vroid.com/en/studio) (pixiv Inc.), по [условиям AvatarSample](https://vroid.pixiv.help/hc/ja/articles/4402394424089); не CC0.
- **VAD** (`public/vad/`) — [@ricky0123/vad-web](https://github.com/ricky0123/vad) (ISC), модель [Silero VAD](https://github.com/snakers4/silero-vad) (MIT), [ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web) (MIT).
- Платный клип `thinking.vrma` (もいらんど) в репозиторий не входит.

Полный перечень источников, авторов и условий — в [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## English summary

Len is a desktop companion built on YUI: a VRM avatar that lives above your windows, talks to an agent (Hermes through the Len Gateway WebSocket service) and reacts to what you do — perch and auto-sit on window edges, touch zones, a status bubble and thought cloud, L2 confirmation cards with an emergency STOP, a dance window, and a 2×3 actions panel.
Stack: TypeScript/React UI in WebView2, three.js + `@pixiv/three-vrm`, Rust host on Tauri v2, Python Len Gateway and local LenExec (outside this repository).
The code is a derivative of [YUI](https://github.com/yw0nam/YUI) by YoungWoo Nam, licensed under PolyForm Noncommercial 1.0.0: noncommercial use, modification and redistribution with attribution; commercial use needs the upstream author's permission.
Bundled motions, the default VRM model and VAD files keep their own third-party terms — see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
