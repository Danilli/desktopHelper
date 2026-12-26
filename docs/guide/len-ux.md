# Len UX

The Len build adds a status layer, a confirmation card, an emergency STOP, action buttons, and touch reactions for the Len agent.

The layer reads `len.*` frames from a WebSocket backend ([Len UX frames](../reference/websocket-transport.md#len-ux-frames)). Until the first `len.status` arrives, nothing is shown.

## Status bubble

A small bubble above her head shows what Len is doing. Its dot carries the tone: calm, work, attention, alarm, or offline.

| State | Line 1 | Tone |
| --- | --- | --- |
| `idle` | «Свободен» | calm |
| `thinking` | «Думаю…» | work |
| `reading` | «Читаю…» | work |
| `typing` | «Пишу…» | work |
| `running` | «Делаю…» | work |
| `waiting_confirmation` | «Нужно ваше решение» | attention |
| `success` | «Готово ✓» | calm |
| `error` | «Не получилось» | alarm |
| `stopped` | «СТОП: руки отключены» | alarm |
| `offline` | «Лен недоступен» | offline |

The second line is the backend's context text, shortened in the middle to 60 characters; hovering shows the full line. In a work state a seconds counter appears from the fifth second.

When a turn is active in a work state and nothing changes for 120 seconds, line 2 reads «Ещё работаю…». The `speaking` and `listening` states are reserved and fall back to `idle`.

## Thought cloud

A cloud beside her head shows the latest `len.thought` lines, one at a time, each up to 60 characters. Hovering shows the full text.

A thought stays at least 1.2 s and at most 8 s. Up to five wait; more than five, or a thought waiting over 10 s, fold into a «+N ещё» badge. A finished turn clears the cloud within a second.

The cloud hides while a confirmation card or the STOP plank is up, and while Len is offline.

## Confirmation card

An L2 action from Len opens a card 720 px wide in its own overlay window over the monitor. A dim covers the rest of the screen, and the card cannot be closed with a click on the dim or with `Esc`.

| Part | What it shows |
| --- | --- |
| Header | «🛡 Лен просит разрешение», «N из M» for queued actions, and a countdown to `expires_at` |
| Body | `what`, then «Куда» (`where`, hidden when empty) and «Риск» (`risk_text` or the risk word) |
| Buttons | «Разрешить один раз», «На задачу» («до конца хода · ≤ 30 мин»), «Отменить» |

The card answers through LenExec and sends `allow`, `allow_turn`, or `deny`. If it expires before you answer, it shows «Время вышло — действие отклонено» for a few seconds.

While a card is up, Click-through is turned off, and returns to your setting after it closes.

## STOP

Hold the СТОП button in the actions panel for 1.5 seconds, or press `Ctrl+Alt+Shift+S` from any app. The STOP works even under Click-through or with her window hidden.

With STOP on, a centered plank 460 px wide reads «Руки отключены» and cannot be closed. It has no dim, and clicks outside the plank pass through. While it is up, the action tiles are disabled and the thought cloud is hidden; status and chat keep working.

To resume, hold «Вернуть руки» for 1.5 seconds. The panel says «удерживать 1,5 с · owner» under the button.

## Actions panel

Middle-click the character, or choose «Действия Лена…» in the Character menu, to open a small panel at her chest. The panel holds six tiles in a 2×3 grid, with the СТОП button beside them.

| Tile | What it does |
| --- | --- |
| Подбодрить | Sends the `encourage` reaction |
| Погладить | Sends the `pat` reaction |
| Похвалить | Sends the `praise` reaction |
| Остановить ход | Stops Len's current turn; disabled when no turn is active |
| Отдохнуть | Starts Rest |
| Танцы | Opens the [Dances](dances.md) window |
| СТОП | Hold 1.5 s to run the emergency STOP |

The panel closes on a second middle-click, `Esc`, the × button, a right-click, a click outside it, or an action. The click outside is swallowed, so it does not trigger a body reaction.

The panel is hidden while a confirmation card or the STOP plank is up. While Len is offline, the action tiles are disabled and СТОП stays pressable.

## Touch reactions

A click on her body lands in one of six zones: head, shoulders, chest, hands, hips, and legs. Each zone plays a local reaction from `configs/reactions.json`: an emotion, a motion, and a short bubble line.

The mapping and the phrases are edited on [Settings › Поведение](settings.md#behavior). Four quick clicks in three seconds are boredom (`tap_bored`), not a reaction. A held press on the head is a head pat (`head_pat`, once a minute).

By default the model is called only when you talk to her, in chat or by voice. Everything she could otherwise answer on her own, `tap_bored` and `head_pat` included, is split into 19 triggers that you turn on one by one on [Settings › Поведение](settings.md#behavior), segment **Размышления**. Local reactions always work, whatever the switches say.

While she sits or peeks on a window, a reaction plays its emotion and replica without its motion. While she dances, only her face changes.

## Keys

| Keys | What happens |
| --- | --- |
| `Ctrl+Alt+Shift+S` | Emergency STOP, even under Click-through or with the window hidden |
| `Ctrl+Alt+Shift+D` | Opens or raises the [Dances](dances.md) window |

Both shortcuts are editable in `configs/hotkeys.json` ([Hotkeys](../reference/configuration.md#hotkeys)). An empty value turns one off.

## What Len needs

The Len layer works over the WebSocket transport. The gateway sends the `len.*` frames and declares `len` in `hello.accepts`.

The confirmation card and STOP call a local LenExec service on `127.0.0.1:8651`. Its keys live in the Windows Credential Manager entry `yui.lenexec`; the webview never holds a key. On other systems the layer shows status only.

## Next

- [Reactions reference](../reference/reactions.md)
- [Settings › Поведение](settings.md#behavior)
- [Dances](dances.md)
- [Len UX frames](../reference/websocket-transport.md#len-ux-frames)
