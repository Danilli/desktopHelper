# Dances

The Dances window plays the built-in dance clips and your own `.vrma` dances, with optional matching music.

## Open the window

Open it from the Character menu (**Танцы**), from the **Танцы** tile in the actions panel, or with `Ctrl+Alt+Shift+D`. Opening it again brings the existing window to the front.

The window is 440 × 620 with a minimum of 380 × 520. It follows the app theme.

## Where dances come from

The window scans two places.

Built-in dances are the thirteen `dance_NN.vrma` clips under the app's `motions` resource folder. Each has a Russian name:

| File | Name |
| --- | --- |
| `dance_01.vrma` | «Танец 01 — Оборот» |
| `dance_02.vrma` | «Танец 02 — Частый» |
| `dance_03.vrma` | «Танец 03 — Мягкий» |
| `dance_04.vrma` | «Танец 04 — Резкий» |
| `dance_05.vrma` | «Танец 05 — Низкий» |
| `dance_06.vrma` | «Танец 06 — Высокий» |
| `dance_07.vrma` | «Танец 07 — Боковой» |
| `dance_08.vrma` | «Танец 08 — Пружина» |
| `dance_09.vrma` | «Танец 09 — Быстрый поворот» |
| `dance_10.vrma` | «Танец 10 — Двойной оборот» |
| `dance_11.vrma` | «Танец 11 — Долгий переход» |
| `dance_12.vrma` | «Танец 12 — Быстрый» |
| `dance_13.vrma` | «Танец 13 — Долгий с оборотом» |

Your own dances live in the `dances` folder of the app data directory (`%APPDATA%\com.yui.desktop\dances` on Windows). Put a `.vrma` file there. A `.mp3` or `.ogg` with the same name in the same folder is its music; `.mp3` wins when both exist. The name shown is the file stem with `-` and `_` turned into spaces.

The **⌁** button opens that folder. **↻** rescans; the window also rescans when it gains focus.

A `.vrma` file is checked before it appears: a GLB version 2 file with one animation that has samplers and channels. A broken file is skipped, logged as `dance_skipped`, and named in the scan's skipped list.

## Library tab

The **Библиотека** tab lists every dance, with a duration.

| Control | What it does |
| --- | --- |
| Search | Filters by name and file stem |
| ♥ | Shows only favorites |
| ♥ on a row | Adds or removes the dance from favorites |
| **+** on a row | Adds the dance to the queue; shows ✓ once queued |
| **＋ В очередь видимое (N)** | Adds every dance in the current list and search to the queue |

A ♪ marks a row that has music. Clicking a row selects it; clicking it while something is playing starts it.

## Queue tab

The **Очередь** tab holds up to 200 dances. Its header shows «N танцев · M проигрываний».

Each row has a play count stepper from 1 to 9, ↑ and ↓ to reorder, and ✕ to remove. **▶ Играть очередь** starts the first dance in the queue. **Очистить** asks for a second click within three seconds.

## Player

The player bar shows the current dance, a progress line, and the elapsed and total time. Its buttons are:

| Button | What it does |
| --- | --- |
| ↻ | Cycles the repeat mode: `off`, `all`, `one` |
| ⏮ / ⏭ | Moves to the previous or next dance in the visible list |
| ▶ Старт / ⏸ Пауза / ▶ Продолжить | Starts the selected dance, or stops the one playing |
| ■ | Stops and resets the dance |

The **Громкость** slider runs from 0 to 1 and is disabled when the selected dance has no music. The **Скорость** slider runs from 0.5× to 1.5× in steps of 0.05 and applies to both the clip and the audio.

In the window, `Space` starts or stops the selected dance, `Enter` starts it, and `Esc` hides the window while the dance keeps playing. Only `■` and `Space` stop the dance. Keys are ignored while a text field has focus.

## Behaviour

Before a dance starts, she leaves a window seat or side peek. The dance waits up to 3 seconds for her to step down, then starts anyway.

A dance plays as a clip override on her `idle` motion with a 400 ms fade. It is not added to `configs/motions.json` or the motion catalog. While she dances, taps and pats change only her face, with no motion or bubble line. A STOP or panic stops the dance motion.

If the music file cannot play, the dance keeps playing without sound. When a track ends, playback stops.

## Saved settings

The window keeps its state in browser storage under `yui.dances-settings`.

| Key | Range | Default |
| --- | --- | --- |
| `volume` | 0 to 1 | `1` |
| `speed` | 0.5 to 1.5 | `1` |
| `repeat` | `off`, `all`, `one` | `off` |
| `shuffle` | boolean | `false` |
| `favorites` | up to 500 dance ids | `[]` |
| `queue` | `{ "id", "plays" }`, up to 200 entries, `plays` 1 to 9 | `[]` |

## Next

- [Helper UX](helper-ux.md)
- [Motions](motions.md)
- [Controls](controls.md)
