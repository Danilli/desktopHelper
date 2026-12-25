# What she can do

What you can do together with YUI on your desktop.

## She lives on your screen

She stands over your other windows as a transparent character who breathes, blinks, and follows your cursor. She can sit on a window's top edge or peek out from behind it.

When an active window covers her seat, she peeks out first. Once your input pauses, she can nudge that window aside and sit back down. The rescue works on Windows, and the **Window push-back** switch on the Motion page turns it off.

She reacts to clicks in six body zones — head, shoulders, chest, hands, hips, and legs — with a local emotion, motion, and short line. A held head pat is still a separate cue, and four quick taps are boredom.

## Talk to her

Type or speak to her, and attach images by paste, drag, or the clip button. You can stop a reply, or cut her off by speaking.

She answers in a speech bubble or the message window. With two or more characters on the desktop, **Unified chat** gives you one window for all of them.

## How she feels about you

Each character keeps a Relation toward you and toward every other character. Her backend moves it with the `rate_relation` tool, and you can also set it by hand on the Body page. With **Relations** off, no one is rated.

Her backend can also give her a lasting Mood with the `set_mood` tool. It fades by itself, shows under her name on the Settings stage, and colours her resting face. The **Mood** switch on the Together page turns it off.

## Her voice and expressions

She speaks her replies aloud in a voice you choose or import, and her mouth, face, and body follow her words. Her agent can rewrite the short lines she says while a reply is pending — and her timeout, connection-lost, Threads, and Ask lines — in her own words.

## She speaks first

She can:

- greet you at set times
- check in after idle time
- welcome your first activity of the day
- stay silent

If you turn on screen watching, she can also comment when you switch apps or when you stay in one app for a long time.

## Len on your desktop

With a Len backend connected, a status bubble above her head shows what Len is doing, and a thought cloud shows his latest notes. An L2 action opens a confirmation card with **Разрешить один раз**, **На задачу**, and **Отменить**.

Middle-click opens a small actions panel with six tiles: encourage, pat, praise, stop the turn, rest, dances, and an emergency STOP. Hold СТОП for 1.5 seconds, or press `Ctrl+Alt+Shift+S` from any app, to cut Len's hands off; hold **Вернуть руки** to resume.

The phrases, reactions, and her avatar scale are on Settings › **Поведение** ([Len UX](len-ux.md)). The **Танцы** entry opens a window that plays the built-in dance clips and your own `.vrma` files with matching music ([Dances](dances.md)).

## Your coding agents

With External signals on and the yui-notify plugin installed on the machine where the agent runs, Claude Code and Codex conversations post view-only Threads you follow in the Threads window; you answer the agent at its own terminal. A Thread starts a turn for her only when Thread turns is on; it is off by default.

## On the web

With the official `browser` plugin installed and turned on, she can search and read web pages in [ego lite](https://github.com/yw0nam/YUI/blob/main/plugins/browser/README.md), the only browser this works with.

While it is on, a script runs with your rights. It can read your files, run programs, and reach every site signed in on ego lite's YUI profile.

## Everyday routines and local help

Her backend agent runs the routine; she is the face of it. Ask her to start a 25- or 50-minute **Focus** with you, and she asks for your Allow in her Ask window before the countdown starts. When it ends, the main character greets you and leaves it there.

A reminder can reach you as a spoken turn at its time, or wait quietly while you are in **Rest** or **Focus** and arrive when you are back. An item that needs a decision, such as a schedule conflict, becomes a **Thread** you open from the chip.

Ask her to look at your screen, or to read a page you are signed in to in [ego lite](https://github.com/yw0nam/YUI/blob/main/plugins/browser/README.md). On Permissions › **Screen to send**, **Авто (экран с аватаром)** attaches the display her window is on and follows her to another display when you move her; picking a display fixes the screen instead.

The skill tells her to ask you before she sends, submits, or pays anything; YUI itself does not gate each page action. When a job needs a local app, she proposes a plugin for it and you decide.

The skills behind these routines are in the [skills folder](https://github.com/yw0nam/YUI/blob/main/skills/README.md).

## Delegated work

When her backend runs work in the background for you, a chip near her lists that work, and you can tap it to see the list.

When her backend needs an answer from you, her Ask window opens beside her with the question and its choices until you answer. A timed one shows the time left.

For a Settings or Plugin request she points to the window as it opens, unless she is doing anything but standing or strolling, such as sitting on a window, peeking or climbing.

If you are dragging her, she waits until she comes to rest; on the floor she points from there, and the window opens beside her. She says a short line from her filler phrases.

She can also use a Terminal on this device. Her first read or write on a terminal asks you for Allow, and it lasts until you press **Take back**.

## Conversation history

The History tab keeps your past conversations and every Signal on your device, and you can start fresh at any time.

## Choose her mind

She uses whichever backend you connect, from a plain chat model to a full agent. The card you write, or the agent itself, decides who she is.

## Languages

The app speaks Russian, English, Japanese, and Korean, following the OS language on first launch. The Len surfaces and the Dances window keep Russian labels in every language.

For the full list of every feature, see [Features](features.md).
