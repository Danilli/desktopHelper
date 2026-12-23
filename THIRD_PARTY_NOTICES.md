# Third-Party Notices

desktopHelper — производная работа от [YUI](https://github.com/yw0nam/YUI). Собственный код проекта и
унаследованный от YUI код распространяются по [PolyForm Noncommercial License 1.0.0](LICENSE)
(Required Notice: Copyright © 2026 YoungWoo Nam, https://github.com/yw0nam/YUI). Строка `Required Notice`
в [`LICENSE`](LICENSE) не менялась.

Лицензия покрывает только исходный код. Перечисленное ниже **не** покрыто ею и остаётся под условиями
своих авторов: анимационные ассеты, модель по умолчанию, файлы VAD и программные зависимости. Полный
каталог клипов с привязкой каждого файла к источнику — [`docs/guide/motions.md`](docs/guide/motions.md);
при расхождении верен он.

## 1. Upstream-база: YUI

| | |
| --- | --- |
| Автор | YoungWoo Nam ([github.com/yw0nam](https://github.com/yw0nam)) |
| Источник | https://github.com/yw0nam/YUI |
| Лицензия | PolyForm Noncommercial 1.0.0 ([`LICENSE`](LICENSE) перенесён из upstream без изменений) |
| Что взято | Исходный код тела YUI 0.8.1: TypeScript-клиент, Rust-хост, конфиги, документация, плагины, скиллы, интеграции; часть motion-ассетов и модель по умолчанию. Наши доработки (Len UX, танцы, панель действий, отодвигание окон) — под той же лицензией |

Условия: бесплатно для некоммерческого использования, изменения и распространения с сохранением
уведомления об авторстве; коммерческое использование требует разрешения автора YUI.

## 2. Motion-ассеты (`public/motions/*.vrma`)

### 2.1. Mate Engine — Shiny

| | |
| --- | --- |
| Автор | Shiny |
| Источник | https://github.com/shinyflvre/Mate-Engine |
| Лицензия | Некоммерческие условия Mate Engine: бесплатно для личных, учебных и некоммерческих задач с обязательной атрибуцией Shiny; коммерческое использование — только с отдельного разрешения Shiny |
| Что взято | Основной набор клипов (категории `PET_POSE`, `PET_IDLE`, `PET_MISC`, `PET_SITTING`, `PET_HIDING`, `PET_DRAGGING`, `PET_DANCING`), включая 13 танцев `dance_01.vrma` … `dance_13.vrma` и посадку `sit_01.vrma` … `sit_05.vrma`; раздел HUSBANDO (`PET_IDLE/ME_02/HUSBANDO`, `PET_DANCING/ME_02/HUSBANDO`): `hus_idle_01.vrma` … `hus_idle_09.vrma`, `hus_dance_01.vrma` … `hus_dance_04.vrma` — © Shiny, Mate Engine, non-commercial |

Клипы извлечены из Unity-проекта Mate Engine и сконвертированы в `.vrma` (30 FPS, T-pose-референс,
retarget, не зависящий от модели).

### 2.2. necocoya — EmoteSet_Free_v130

| | |
| --- | --- |
| Автор | Круг アンテナショップねここや |
| Источник | https://necocoya.booth.pm/ ; товар `Emote詰め合わせ(無料版)` / EmoteSet_Free_v130, https://booth.pm/ja/items/1065089 |
| Лицензия | Условия автора: при распространении указывать название товара, круг и ссылку на Booth; изменение, конвертация и распространение в составе продукта с такой атрибуцией разрешены; отдельная перепродажа исходного файла запрещена |
| Что взято | 17 клипов: `suneru.vrma` (движение `sulk`, также циклы `head_pat_distant`, `body_tap_distant`), `hi_01`, `hi_02`, `bow`, `excited`, `banzai`, `peace_01`, `peace_02`, `flustered`, `startled`, `stretch`, `gaow`, `peek_in`, `orz`, `shy_01`, `shy_02`, `sleep` |

### 2.3. 八ツ橋まろん — «サンプルモーションパック»

| | |
| --- | --- |
| Автор | 八ツ橋まろん |
| Источник | https://booth.pm/ja/items/1570252 |
| Лицензия | Условия автора: свободное использование, включая коммерческое, и распространение; атрибуция не требуется |
| Что взято | `idle_14.vrma` (клип `Idle` из пака; используется как `head_pat_closer` и вариант `idle`) |

### 2.4. Bandai Namco Research — Motiondataset-1

| | |
| --- | --- |
| Автор | Bandai Namco Research Inc. |
| Источник | https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset |
| Лицензия | [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) |
| Что взято | `guide_normal.vrma` — клип `guide` (normal) из `dataset-1`, обрезан до первых 1,40 с |

### 2.5. Mixamo

| | |
| --- | --- |
| Автор | Mixamo / Adobe |
| Источник | https://www.mixamo.com/ |
| Лицензия | Royalty-free по условиям Mixamo |
| Что взято | 8 клипов: `walk`, `jump`, `falling`, `landing`, `climb_up`, `climb_up_done`, `climb_down`, `climb_down_landing` |

### 2.6. もいらんど — thinking (платный, в репозиторий не входит)

| | |
| --- | --- |
| Автор | もいらんど |
| Источник | https://booth.pm/ja/items/5562384 |
| Лицензия | Купленная лицензия; файл не подлежит публикации |
| Что взято | `thinking.vrma` — в репозиторий не коммитится: файл лежит только локально в `public/purchased_motions/` (каталог в `.gitignore`). Если файла нет, клип `thinking` заменяется на `thinking_free` (`idle_04.vrma`) |

### 2.7. Клипы, сделанные для YUI

| | |
| --- | --- |
| Автор | Проект YUI (в том числе с помощью AI) |
| Лицензия | Та же, что у кода — PolyForm Noncommercial 1.0.0 |
| Что взято | `tool_pull`, `tool_tap`, `tool_push`, `tool_puzzled`, `tool_solved`, `entrance_peek`, `entrance_pop`, `quit_take`, `quit_return` |

## 3. Модель по умолчанию — AvatarSample_A

| | |
| --- | --- |
| Автор | pixiv Inc. (VRoid Project) |
| Источник | https://hub.vroid.com/en/characters/2843975675147313744/models/5644550979324015604 |
| Лицензия | [Условия использования AvatarSample](https://vroid.pixiv.help/hc/ja/articles/4402394424089): бесплатно, в том числе для коммерческого использования; атрибуция не требуется; **не CC0** |
| Что взято | `resources/vrms/AvatarSample_A.vrm` (VRM 0.x, как скачано с VRoid Hub) |

Запрещено, в частности: выставлять лицензию VRM как CC0, распространять за плату без уважительной
причины, строить сервис создания персонажей на его данных, использовать способом, подразумевающим
поддержку или рекомендацию pixiv. Полное уведомление —
[`resources/vrms/AvatarSample_A.PROVENANCE.md`](resources/vrms/AvatarSample_A.PROVENANCE.md).

## 4. Файлы VAD (`public/vad/`)

| Компонент | Файлы | Лицензия | Автор |
| --- | --- | --- | --- |
| @ricky0123/vad-web 0.0.30 | `vad.worklet.bundle.min.js` | ISC | Copyright (c) 2022-present ricky0123 (https://github.com/ricky0123/vad) |
| Silero VAD | `silero_vad_legacy.onnx` | MIT | Copyright (c) 2020-present Silero Team (https://github.com/snakers4/silero-vad) |
| ONNX Runtime Web 1.26.0 | `ort-wasm-simd-threaded.wasm`, `ort-wasm-simd-threaded.mjs` | MIT | Copyright (c) Microsoft Corporation (https://www.npmjs.com/package/onnxruntime-web) |

Полные тексты лицензий и строки об авторских правах — [`public/vad/LICENSE-VAD.txt`](public/vad/LICENSE-VAD.txt).

## 5. OpenANI-1 (neuro-motion producer)

| | |
| --- | --- |
| Компонент | OpenANI-1 weights + inference, OpenANImates producer code |
| Лицензия | Веса и инференс — Apache-2.0; код OpenANImates — MIT |
| Что взято | Внешний Python-producer `openani_producer.py` и веса `howdeploy/OpenANI-1` (в репозиторий не входят, скачиваются отдельно) |

Полные тексты лицензии Apache-2.0 и NOTICE OpenANI-1 лежат в [`third_party/openani-1/LICENSE`](third_party/openani-1/LICENSE)
и [`third_party/openani-1/NOTICE`](third_party/openani-1/NOTICE). Кредит OpenANImates (MIT) указан в
[`docs/guide/openani.md`](docs/guide/openani.md).

## 6. Программные зависимости и прочие файлы

Пакеты из `package.json` и `Cargo.toml` распространяются под своими лицензиями из их манифестов; версии
зафиксированы в `pnpm-lock.yaml` и `Cargo.lock`. Среди основных: `three`, `@pixiv/three-vrm`, `react` —
MIT; `@ricky0123/vad-web` — ISC.

## 7. Что не входит в этот файл

Модели, голоса и музыка, которые пользователь сам загружает в приложение (`resources/vrms/`, папка
`dances` в каталоге данных приложения, голосовой сервер), находятся вне репозитория и идут по условиям
того, кто их предоставил. Демо-видео и GIF из документации YUI использовали другие VRM-модели и голоса,
которых проект не содержит.
