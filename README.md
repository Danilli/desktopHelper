# desktopHelper

**Универсальный десктопный помощник: VRM-аватар поверх окон, который общается с вашим агентом и реагирует на то, что вы делаете.**

[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

desktopHelper даёт агенту тело на рабочем столе: прозрачное окно с VRM-моделью, голос, жесты и локальные «руки». Мозг — ваш агент: Hermes Agent через WebSocket-шлюз, OpenClaw или любая OpenAI-совместимая модель через Chat Completions. Личность и внешность сменные: «Лен» — лишь один из вариантов, наш пример; можно подключить любую личность (persona) и любую модель (VRM).

## Оглавление

- [Что умеет](#что-умеет)
  - [Окна и посадка](#окна-и-посадка)
  - [Реакции на прикосновения](#реакции-на-прикосновения)
  - [Len UX](#len-ux)
  - [Танцы](#танцы)
  - [Панель быстрых действий](#панель-быстрых-действий)
  - [Настройки](#настройки)
  - [Нейро-моушн и физика (OpenANI-1, SpringBone)](#нейро-моушн-и-физика-openani-1-springbone)
  - [Голос и слух](#голос-и-слух)
  - [Наблюдаемость и стенд](#наблюдаемость-и-стенд)
- [Как устроено](#как-устроено)
- [Личность и внешность](#личность-и-внешность)
- [Структура репозитория](#структура-репозитория)
- [Сборка и запуск](#сборка-и-запуск)
- [Документация](#документация)
- [Лицензия и атрибуция](#лицензия-и-атрибуция)
- [English summary](#english-summary)

## Что умеет

### Окна и посадка

- Прозрачное окно поверх всех окон (Tauri v2): модель дышит, моргает, следит за курсором, клики проходят сквозь пустые пиксели.
- Садится на верхнюю кромку чужого окна (perch), выглядывает из-за боковой кромки (peek), ходит по полу и кромкам, прыгает между окнами; отпущенная в воздухе — падает на первую поверхность ниже (когда «Оставаться где отпустил» выключено).
- **Автопосадка:** задержка над верхней кромкой окна дольше `auto_sit_ms` (по умолчанию 150 мс, `configs/avatar.json` → `window_sugar`) — садится, не дожидаясь отпускания. Окно при этом поднимается под рост сидящей фигуры, чтобы голова не упиралась в верхний край.
- **Отодвигание окон (window push-back):** на Windows, когда активное окно накрывает её место, она выглядывает и сдвигает окно на 32–96 pt, как только ввод затих на 1,2 с; не чаще 3 сдвигов за 60 с, пауза 5 с на одно окно.
- **«Оставаться где отпустил»** (включено по умолчанию, флаг `yui.drop-stay`): после перетаскивания остаётся на месте и не падает; выключите — и она падает.
- Лазание по стенам помечено в приложении как «в разработке».

### Реакции на прикосновения

- Клик по телу попадает в одну из шести зон — голова, плечи, грудь, руки, бёдра, ноги — и играет локальную реакцию из `configs/reactions.json`: эмоция, движение, короткая реплика.
- Удержание на голове — поглаживание (`head_pat`, не чаще раза в минуту); четыре быстрых клика за 3 с — скука (`tap_bored`), а не реакция.
- Пока она сидит или выглядывает, реакция играет только эмоцию и реплику, без движения; во время танца меняется только лицо.
- Движения и реакции — из [каталога](docs/guide/motions.md): 10 эмоций, базовые движения и ваши `.vrma`.

### Len UX

Слой статуса и подтверждений поверх WebSocket-бэкенда: включается, когда бэкенд присылает кадры `len.*`. Так у нас работает агент Лен; слой необязателен. Подробности — [Len UX](docs/guide/len-ux.md).

- **Бабл статуса** над головой: «Свободен», «Думаю…», «Читаю…», «Пишу…», «Делаю…», «Нужно ваше решение», «Готово ✓», «Не получилось», «СТОП: руки отключены», «Лен недоступен». Вторая строка — контекст до 60 символов; с пятой секунды идёт счётчик, после 120 с без изменений — «Ещё работаю…».
- **Облако мыслей** рядом с головой: последние `len.thought`, по одному, до 60 символов, от 1,2 до 8 с; в очереди ждут до пяти, лишние сворачиваются в «+N ещё».
- **Карточка подтверждения L2:** окно 720 px поверх монитора — «🛡 Лен просит разрешение», что / куда / риск, кнопки «Разрешить один раз», «На задачу» («до конца хода · ≤ 30 мин»), «Отменить». Не закрывается кликом по затемнению или `Esc`; если истекло — «Время вышло — действие отклонено».
- **STOP:** удержание кнопки СТОП 1,5 с или `Ctrl+Alt+Shift+S` из любого приложения, в том числе при Click-through и со скрытым окном. Плашка «Руки отключены»; снять — удержать «Вернуть руки» 1,5 с.
- Карточка и STOP ходят в локальный LenExec (`127.0.0.1:8651`) через нативный мост Rust; ключи лежат в Windows Credential Manager (`yui.lenexec`), webview их не видит. На других ОС слой показывает только статус.

### Танцы

- Окно 440×620 (минимум 380×520) открывается из меню по правому клику (**Танцы**), плиткой «Танцы» или по `Ctrl+Alt+Shift+D`.
- 13 встроенных клипов `dance_01.vrma` … `dance_13.vrma` и свои `.vrma` из папки `dances` каталога данных приложения (`%APPDATA%\com.yui.desktop\dances`); музыка — `.mp3` или `.ogg` с тем же именем (`.mp3` приоритетнее).
- Вкладка «Библиотека»: поиск, избранное ♥, длительность, пометка ♪ у танца с музыкой. Вкладка «Очередь»: до 200 танцев, число проигрываний 1–9, порядок ↑/↓, перемешивание (shuffle).
- Плеер: повтор `off` / `all` / `one`, громкость 0–1, скорость 0,5–1,5×; `Space` — старт/стоп, `Enter` — старт, `Esc` — скрыть окно, танец продолжает играть.
- Перед танцем она спрыгивает с окна (ждёт до 3 с); клип идёт поверх `idle` с затуханием 400 мс. Свои файлы проверяются на GLB v2 с одной анимацией, битые пропускаются со списком. Подробности — [Dances](docs/guide/dances.md).

### Панель быстрых действий

- Средний клик по персонажу или «Действия Лена…» в меню по правому клику открывает панель у груди.
- Шесть плиток 2×3: **Подбодрить**, **Погладить**, **Похвалить**, **Остановить ход**, **Отдохнуть**, **Танцы**; рядом **СТОП** (удержание 1,5 с).
- «Остановить ход» неактивна, когда хода нет; пока бэкенд недоступен, плитки неактивны, а СТОП остаётся активной; при включённом «Мужском стиле движений» недоступна «Погладить». Закрывается повторным средним кликом, `Esc`, крестиком, правым кликом или кликом снаружи.

### Настройки

- **Поведение** (Настройки → Поведение): **Фразы** (до 10 реплик по 80 символов), **Реакции** (14 карточек: 8 зон клика и 6 действий), **Аватар** — масштаб 60–120% с шагом 5%, по умолчанию 100%.
- **Смена поз:** скорость смены поз для «Стоя (idle)» и «Сидя (на окне)», 0,5–2,0× с шагом 0,1.
- **Движения и рабочий стол:** «Оставаться где отпустил», «Падение», «Отодвигание окон», **«Мужской стиль движений»** (включён по умолчанию): подменяет пулы `idle` (9 клипов `hus_idle_01…09`) и `dance` (4 клипа `hus_dance_01…04`), сидение не меняет и отключает поглаживание по голове.
- **Язык реплик ожидания** (Настройки → Голос → Реплики ожидания): ja, en, ko, ru; язык интерфейса — ru, en, ja, ko.
- Горячие клавиши в `configs/hotkeys.json`: `Ctrl+Alt+Shift+S` — STOP, `Ctrl+Alt+Shift+D` — Танцы, `CmdOrCtrl+Shift+Y` — окно и ввод текста из любого приложения; пустое значение отключает клавишу.
- Прочие страницы настроек: Подключение, Персона, Тело, История, Слушание и облачко, Разрешения, Плагины, Проактивность, Общие ([Settings](docs/guide/settings.md)).

### Нейро-моушн и физика (OpenANI-1, SpringBone)

- **Нейро-моушн (OpenANI-1):** локальный нейросетевой источник движения тела, пока она стоит без дела, — поза живая, руки опущены. Продюсер — отдельная Python-программа (torch CPU), хост получает от неё позу по NDJSON. Плюс ARKit-мимика (52 канала → пресеты VRM: моргание, `aa`/`ou`, эмоции) и 8 жестов поверх нейро-idle.
- **SpringBone-пресет `coat_hair`:** физика плаща (14 суставов и 5 новых коллайдеров-капсул на ноги) и волос (16 цепочек, 79 суставов).
- **Где включается:** Настройки → «Движения и рабочий стол» — тумблер **«Нейро-моушн (OpenANI-1)»** и панель под ним (статус `off`/`starting`/`ready`/`degraded`/`error` с причиной и хвостом stderr, поля `program`/`args`, `motion_preset`, `fidelity` по face/gestures/speech, кнопка **«Повторить»**; каждое поле применяется сразу по изменению, кнопки «Сохранить» нет); второй тумблер — **«Физика: авторские настройки VRM»** (`use_authored`). Оба **по умолчанию выключены**; секции `neuro_motion` и `springbone` в `configs/user.json`.
- Нейро гаснет на VRMA-жест, тап или танец (вес 0 на весь клип, возврат ~300 мс); при падении продюсера статус `error` и «Повторить»; при hotswap VRM продюсер перезапускается; при выключенном тумблере продюсер не стартует.
- **Что нужно для работы:** Python 3.12 venv с torch CPU (numpy, scipy, safetensors) и папка продюсера OpenANImates; веса Hugging Face `howdeploy/OpenANI-1` (~119 МБ body + 22 МБ face) скачиваются при первом включении или скриптом `scripts/openani/download_weights.py`. В репозитории весов нет.
- Подробности — [OpenANI-1](docs/guide/openani.md); лицензии — [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) §5 и `third_party/openani-1/`.

### Голос и слух

- Синтез речи (опционально), Настройки → Голос: Irodori, OpenAI, Fish Audio, Qwen3-TTS, Style-Bert-VITS2 — свои голоса, настройки и [направление речи эмоцией](docs/guide/tts-emotion/).
- Распознавание речи (опционально): любой OpenAI-совместимый `/audio/transcriptions` или Groq; детектор активности голоса встроен ([@ricky0123/vad-web](https://github.com/ricky0123/vad), Silero, `public/vad/`), есть push-to-talk.
- Реплики ожидания — короткие фразы, пока она ждёт ответа; губная синхронизация по амплитуде речи.

### Наблюдаемость и стенд

- **Trace:** локальный таймлайн одного хода — спаны `context.build`, `transport.*`, `llm.*`, `tool_call`, `mcp.*`, `render.*`, `tts.first_audio`, `rdp.step`, `ws.reconnect` с общим `trace_id`. Настройки — в `configs/observability.json` (`trace.enabled` по умолчанию `false`, `sample_rate` 1.0, `keep_days` 7). Файл — `<app_data>/logs/trace_YYYY-MM-DD.jsonl`; текст сообщений, пути и секреты не пишутся, только id, длительности, статусы и белый список атрибутов. Пишут и TypeScript, и Rust (`src-tauri/src/trace_log.rs`). См. [Trace Log](docs/reference/trace.md).
- **Разбор trace:** `python3 scripts/trace_report.py <YYYY-MM-DD>` — p50/p95/max по спанам и ошибки по кодам; `python3 scripts/trace_join.py` — склейка с `rdpqa_trace.jsonl` по `trace_id`. Оба на стандартной библиотеке.
- **RDP-стенд:** команды `rdpqa` и протокол замера в [docs/reference/rdp-bench-protocol.md](docs/reference/rdp-bench-protocol.md): серии «до/после» сравниваются только при одинаковых `load_class` и `host_class`, по умолчанию `--n 25`, отчёт несёт `load_before/after`, `tool_sha256` и p50/p95 по каждой команде.

## Как устроено

- **Тело:** TypeScript-клиент в WebView2 (React 19, three.js и `@pixiv/three-vrm`), собранный в окно Tauri v2. Рисует VRM, слушает ввод и решает, когда дать ход (firing), но слов не пишет: судит бэкенд.
- **Руки:** Rust-хост (`src-tauri/`): окна и трей, захват экрана (`screenshot`), `os_event_watcher` (простой, активное окно, блокировка), MCP-хост (плагины и инструменты), `local_access` (файловый доступ с подтверждением), терминал, loopback-приём сигналов (`agent_ingress`), `trace_log`, мост LenExec.
- **Мозг:** ваш бэкенд. WebSocket — Hermes Agent ([плагин](integrations/hermes/README.md)) или OpenClaw; для нашего примера — Len Gateway (внешний Python-сервис, не в этом репозитории): держит сокет, шлёт кадры `len.*` и отдаёт ход в Hermes, где живут LLM и tool-loop. Альтернатива — любая OpenAI-совместимая точка через Chat Completions.
- **Связь:** контракт — [WebSocket transport](docs/reference/websocket-transport.md); каждый ход несёт [контекст клиента](docs/reference/client-context.md); ответ — текст плюс `generate_express` (эмоция, движение, голос).
- Подробнее: [How YUI works](docs/guide/how-it-works.md), [Trace Log](docs/reference/trace.md), [Len UX](docs/guide/len-ux.md).

## Личность и внешность

- **Личность (persona).** На Chat Completions — Настройки → Персона: карточка (chara_card_v2/v3, V1, PNG из SillyTavern, пресет `.yui`), импорт, правка, экспорт; карточка по умолчанию — `configs/persona.json` (en/ja/ko/ru). На WebSocket карточку несёт агент: [skills/yui-profile-build](skills/yui-profile-build/SKILL.md) превращает карточку в профиль агента (`SOUL.md` + скилл вкусов), [integrations/hermes/persona/place.md](integrations/hermes/persona/place.md) кладёт его на Hermes. В нашем примере личность Лена живёт на стороне агента.
- **Внешность (VRM).** Модель и кадрирование — `configs/avatar.json` (`vrm_url`, `available[]`); в приложении Настройки → Тело → **Add from file…** копирует VRM 1.0 или 0.x в каталог данных и добавляет в список. Из репозитория: положить файл в `resources/vrms/`, прописать `vrm_url` и запись в `available`. По умолчанию — `AvatarSample_A.vrm`. Подробнее — [Cards](docs/guide/cards.md), [Install](docs/guide/installation.md).
- **Вместе:** до четырёх персонажей на одном рабочем столе, у каждого свой бэкенд, личность, голос, VRM и история (Настройки → Вместе).
- Масштаб, реакции и фразы — Настройки → Поведение; стиль движений — Настройки → Движения и рабочий стол.

## Структура репозитория

```
src/                # TS-клиент: contract, renderer (three.js/VRM), dispatcher, ambient,
                    # settings, ui, features/* и windows/* (по окну на HTML-вход)
src-tauri/          # Rust-хост Tauri v2: mcp_host, local_access, screenshot, os_event_watcher,
                    # trace_log, lenexec, dances, threads, agent_ingress, окна и трей
configs/            # Рантайм-конфиги: avatar.json, motions.json, reactions.json, persona.json,
                    # observability.json, hotkeys.json, filler.json, endpoints.json, …
docs/               # guide (пользовательские гайды), reference (контракты и справочники),
                    # agent-guide (структура, сборка, правила для агента)
scripts/            # Дев-лаунчеры, CI-гейты (scripts/ci), trace_report.py и trace_join.py
public/motions/     # .vrma-клипы (13 dance_NN, 13 hus_*, реакции и локомоция), public/vad/ — VAD
resources/vrms/     # AvatarSample_A.vrm и его PROVENANCE.md
plugins/            # Плагины (browser, herdr) и catalog.json
integrations/       # Адаптеры бэкендов: hermes (платформа YUI для Hermes Agent), openclaw
skills/             # Скиллы агента: thread-producer, yui-daily-briefing, yui-control, …
coding-agents/      # Плагины для кодовых агентов: yui-dev, yui-notify
tests/              # Vitest-проверки вне src (манифест Tauri-команд, CSP, CI-скрипты) и setup
```

## Сборка и запуск

Требования: Windows x64 или macOS на Apple Silicon (Intel Mac и Linux официально не поддерживаются); Node.js 22 и pnpm 11 (версия из `packageManager`), Rust 1.89+ с тулчейном [Tauri v2](https://v2.tauri.app/start/prerequisites/) — для `src-tauri/`. Len UX, отодвигание окон и LenExec работают только на Windows.

```bash
pnpm install
pnpm exec tsc --noEmit   # проверка типов
pnpm test                # vitest, проект unit
pnpm lint                # biome check
pnpm build               # tsc && vite build
cargo check              # Rust-хост (workspace, default-member src-tauri)
pnpm tauri dev           # окно-питомец в оболочке Tauri, порт 1420
```

Подробнее: [Install](docs/guide/installation.md), [`CONTRIBUTING.md`](CONTRIBUTING.md) (что нужно для PR, гейты CI), [Build, run and logs](docs/agent-guide/build-run.md), [Project structure](docs/agent-guide/project-structure.md).

**Build id.** В сборку зашит `__YUI_BUILD_ID__` — короткий git sha и дата сборки по UTC (`<sha>-<YYYY-MM-DD>`); переопределить можно `YUI_BUILD_ID=<id> pnpm build`. Payload-сборка идёт из архива без `.git`, поэтому `payload_build.ps1` сам ставит `YUI_BUILD_ID=<первые 7 символов sha256 архива dev_sync.tgz>-<дата UTC>`; если id не задан и git недоступен, пишется `local-<UTC YYYYMMDD-HHmm>`. Где посмотреть: в Настройках → «Движения и рабочий стол» панель нейро-моушна заканчивается строкой `YUI 0.8.1 · build …`; в консоли WebView — `window.__yuiBuildId`; в логе при старте — строка `app_build` (`version`, `build_id`).

## Документация

- Старт: [Install](docs/guide/installation.md) · [Connect a backend](docs/guide/connect-a-backend.md) · [Voice in and out](docs/guide/voice.md) · [Cards](docs/guide/cards.md)
- Использование: [Capabilities](docs/guide/capabilities.md) · [Features](docs/guide/features.md) · [Controls](docs/guide/controls.md) · [Settings](docs/guide/settings.md) · [Len UX](docs/guide/len-ux.md) · [Dances](docs/guide/dances.md) · [Motions](docs/guide/motions.md) · [OpenANI-1](docs/guide/openani.md) · [Plugins](docs/guide/plugins.md)
- Справочники: [Configuration](docs/reference/configuration.md) · [Reactions](docs/reference/reactions.md) · [Client context](docs/reference/client-context.md) · [Client tools](docs/reference/client-tools.md) · [WebSocket transport](docs/reference/websocket-transport.md) · [Signals ingress](docs/reference/signals-ingress.md) · [Trace Log](docs/reference/trace.md) · [RDP bench protocol](docs/reference/rdp-bench-protocol.md)
- Расширение: [Write a backend](docs/guide/write-a-backend.md) · [Write a plugin](docs/guide/write-a-plugin.md) · [Add a TTS provider](docs/guide/add-a-tts-provider.md) · [Send signals from a producer](docs/guide/signals-producer.md)
- Разработка: [`AGENTS.md`](AGENTS.md) · [`GLOSSARY.md`](GLOSSARY.md) · [Testing](docs/agent-guide/testing.md) · [What's new](docs/guide/whats-new.md)

## Лицензия и атрибуция

- **Код** распространяется по [PolyForm Noncommercial License 1.0.0](LICENSE): бесплатно для некоммерческого использования, изменения и распространения с сохранением уведомления об авторстве; коммерческое использование требует разрешения автора. Файл `LICENSE` несёт `Required Notice` и не менялся.
- **База взята у [YUI](https://github.com/yw0nam/YUI)** (© 2026 YoungWoo Nam): этот репозиторий — производная работа от YUI 0.8.1, с атрибуцией и под той же лицензией.
- **motion-ассеты** (`public/motions/*.vrma`) лицензией на код не покрыты и идут по условиям своих авторов: большинство клипов — из [Mate Engine](https://github.com/shinyflvre/Mate-Engine) by Shiny (некоммерческие, с атрибуцией; раздел HUSBANDO: `hus_idle_*`, `hus_dance_*`); набор [necocoya EmoteSet_Free_v130](https://necocoya.booth.pm/) (круг アンテナショップねここや); [Mixamo](https://www.mixamo.com/) (walk, jump, falling, landing, climb); [八ツ橋まろん](https://booth.pm/ja/items/1570252) (`idle_14`); [Bandai Namco Research](https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset) (`guide_normal`, CC BY-NC 4.0); плюс клипы, сделанные для YUI (в том числе с помощью AI). Платный клип `thinking.vrma` (もいらんど) в репозиторий не входит.
- **Модель по умолчанию** (`resources/vrms/AvatarSample_A.vrm`) — AvatarSample_A из [VRoid Studio](https://vroid.com/en/studio) (pixiv Inc.), по [условиям AvatarSample](https://vroid.pixiv.help/hc/ja/articles/4402394424089); не CC0. Полное уведомление — [`resources/vrms/AvatarSample_A.PROVENANCE.md`](resources/vrms/AvatarSample_A.PROVENANCE.md).
- **VAD** (`public/vad/`) — [@ricky0123/vad-web](https://github.com/ricky0123/vad) (ISC), модель [Silero VAD](https://github.com/snakers4/silero-vad) (MIT), [ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web) (MIT); тексты лицензий — [`public/vad/LICENSE-VAD.txt`](public/vad/LICENSE-VAD.txt).
- **OpenANI-1** (опциональный локальный нейро-моушн, выключен по умолчанию) — веса и инференс [OpenANI-1](https://huggingface.co/howdeploy/OpenANI-1) (Apache-2.0), продюсер [OpenANImates](https://github.com/howdeploy/OpenANImates) (MIT). В репозиторий не входят: скачиваются скриптом `scripts/openani/download_weights.py`, лицензии — [`third_party/openani-1/`](third_party/openani-1/). Подробности — [OpenANI-1](docs/guide/openani.md).

Полный перечень источников, авторов, лицензий и того, что именно взято, — в [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## English summary

desktopHelper is a universal desktop helper: a VRM avatar that lives above your windows, talks to the agent you already run (Hermes Agent through a WebSocket gateway, or any OpenAI-compatible model) and reacts to what you do — perching and auto-sitting on window edges, touch zones, a status bubble, L2 confirmation cards and an emergency STOP, a dance window, and a quick-actions panel.
Stack: TypeScript/React UI in WebView2, three.js with `@pixiv/three-vrm`, and a Rust host on Tauri v2.
Persona and avatar are pluggable: the example persona is Len, but any persona card (or agent profile) and any VRM model can be used.
This repository is a derivative of [YUI](https://github.com/yw0nam/YUI) by YoungWoo Nam, licensed under PolyForm Noncommercial 1.0.0: free for noncommercial use, modification and redistribution with attribution; commercial use requires the upstream author's permission.
Bundled motions come from [Mate Engine](https://github.com/shinyflvre/Mate-Engine) by Shiny, necocoya, Mixamo and other sources, and the default VRM belongs to pixiv Inc.; each keeps its own third-party terms — see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Optional OpenANI-1 neuro-motion (off by default) adds a local neural idle motion source, ARKit-mapped facial motion and eight gestures, plus a coat_hair SpringBone preset for the cloak and hair; it uses Apache-2.0 weights and the MIT OpenANImates producer, both downloaded separately, never bundled.
