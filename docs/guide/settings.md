# Settings

The settings window opens from **Settings…** in the tray menu or from **Settings** in her Character menu. The preset header picks the character it edits, and the rail splits into two groups: that character's pages and every character's. The search box highlights the rows that match and dims a page with no match.

![Settings window, Connection page, Chat section with a provider and a model filled in](/shots/settings-connection.png)

| Page | What it is for |
| --- | --- |
| Connection | Her brain: the chat server for this character, with Reasoning effort, or the agent she runs on ([Connect a backend](connect-a-backend.md)) |
| Voice | How she speaks: the voice server, her voices, and her message window ([Voice in and out](voice.md)) |
| Persona | Her card ([Cards](cards.md)) |
| Body | The model that renders her, her relations, and the camera |
| History | The conversation, session by session, on this device, with the context meter and delegated tasks; a reset keeps the earlier turns |
| Together | Several characters at once, up to 4, with main always on; Relations off hides the sliders and keeps the stored values; Mood off hides her Mood and keeps the stored one |
| Listening and bubble | Her ears and speech bubble: the speech recognition server and key, voice input, the Push to talk shortcut, Bubble display (Recede, Keep until dismissed, Voice only), and the pronunciation list (case-sensitive, longest word wins) |
| Permissions | What she may see of your screen; both switches are off by default, and screen watch sends no pixels without Attach screenshot. Under Attach screenshot, **Screen to send** starts with **Авто (экран с аватаром)** — the display her window is on, following her when moved to another display — then one entry per display |
| Plugins | MCP servers and skills for every character's backend; install from the catalog, then Allow each one before it runs ([Plugins](plugins.md)) |
| Proactive | When she speaks first, and the workflows she fires on demand ([Features](features.md#proactive-and-context)) |
| Motion and desktop | How she enters on launch, moves, climbs, falls, and spends power; a motion you turn off drops out of her vocabulary. Also holds the **Window push-back** switch (`yui.window-sugar`) for a window that covers her seat |
| Поведение | Answers on touch and buttons, base phrases, what may call the model, and her size. Four segments: **Фразы**, **Реакции**, **Размышления**, and **Аватар** ([Len UX](len-ux.md)) |
| General | Language, Appearance, Text size, Your name, Developer Tools with the context inspector and the motion preview, and Help with its guides and First conversation Replay, for this device |

## Behavior

The **Поведение** page edits `user.json` overrides for touch reactions, model triggers and size; the shipped files never change ([Len user overrides](../reference/configuration.md#len-user-overrides)).

**Фразы** lists the short bubble lines per reaction, up to 10 phrases of 80 characters each. An empty list keeps the rule silent. The greeting is not here; it lives on **Persona**.

**Реакции** shows fourteen cards: eight click zones and six actions. Each card picks one of ten emotions, a oneshot motion from the catalog, and a replica line, with a ↺ button that restores the saved card.

**Аватар** sets her scale from 60% to 120% in steps of 5%, default 100%, with a live preview. Interface text and the overlay panels keep their size.

**Отмена** asks a second time. **Сохранить** is blocked while a phrase is empty or too long, a motion is unavailable, or the file has a newer version.

### Размышления

This segment chooses what may send a request to the model besides your chat and voice, which are always on and have no switch. It has 19 switches, all off by default, in eight groups: Касания, Перемещения, Падения, Таймеры и расписание, Экран, Сигналы, Персонажи и отношения, Кнопки и настройки.

Local reactions play either way. The status line reads «Сейчас: Только при общении», or «При общении и ещё N поводов» once some are on. **Сбросить все поводы** turns all of them off, and changes apply after **Сохранить**.

A switch only lets the request through: the trigger's own settings, cooldowns and hourly caps still apply. While Тихие паузы or Приветствия по расписанию is off, **Proactive** shows a hint under that block with a link here. Keys: [`llm_triggers`](../reference/configuration.md#llm-triggers).

## Hidden in the Len build

In the Len build some settings are hidden in the window, while their stored values and keys stay live.

- The **Together** tab is hidden.
- On **Proactive**, Thread reactions, Thread turns, Screen changes, External signals and Workflows are hidden.
- On **Voice** › Thinking interjections, the two Threads lines (`threads_open`, `threads_raise`) are hidden.
- On **General**, Developer Tools is hidden.
- In Developer Tools, the **Advanced** section is hidden.

## Tips

- On **Connection**, the agent choice opens when nothing is connected. An empty field in **Set it by hand** uses the bundled default.
- **Reset** clears a section's fields: Reset Chat on **Connection**, Reset TTS on **Voice**, and Reset STT on **Listening and bubble**. Reset Chat and Reset TTS also clear their keys. Reset STT keeps the shared STT key.
- The **Voice** page's message window is off outside the desktop app and while unified chat shows.
- **Plugins** appears only in the desktop app, where the plugin host runs.
- The note line under the preset header says where a change shows: in main, in that character's own window, or when it opens.
- A language change reloads the panel.

## Next

- [Connect a backend](connect-a-backend.md)
- [Cards](cards.md)
- [Plugins](plugins.md)
- [Features](features.md)
