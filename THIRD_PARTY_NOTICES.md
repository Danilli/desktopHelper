# Third-Party Notices

This repository is a derivative work of **YUI** ([github.com/yw0nam/YUI](https://github.com/yw0nam/YUI)),
Copyright © 2026 YoungWoo Nam, licensed under the
[PolyForm Noncommercial License 1.0.0](LICENSE).

YUI's own source code — and the changes made for Len in this repository — are covered by that
license: free for noncommercial use, modification and redistribution with attribution; commercial
use requires permission from the upstream author. The `Required Notice` line in [`LICENSE`](LICENSE)
is kept unchanged.

The license covers source code only. The assets listed below are **not** covered by it and each
remains subject to its original author's terms.

## Motion assets (`public/motions/*.vrma`)

Most clips in `public/motions/` were extracted from the [Mate Engine](https://github.com/shinyflvre/Mate-Engine)
project by **Shiny**, used under Mate Engine's non-commercial terms: free for personal, study, and
non-revenue use with attribution to Shiny; commercial use requires separate permission from Shiny.
The masculine pools (`hus_idle_01.vrma` … `hus_idle_09.vrma`, `hus_dance_01.vrma` … `hus_dance_04.vrma`,
from the HUSBANDO set) are © Shiny, Mate Engine, non-commercial.

The necocoya clips are from `Emote詰め合わせ(無料版)` / **EmoteSet_Free_v130** by the circle
**アンテナショップねここや** ([https://necocoya.booth.pm/](https://necocoya.booth.pm/)): `suneru.vrma`
as `sulk`, and sixteen more (`hi_01`, `hi_02`, `bow`, `excited`, `banzai`, `peace_01`, `peace_02`,
`flustered`, `startled`, `stretch`, `gaow`, `peek_in`, `orz`, `shy_01`, `shy_02`, `sleep`).
Distribution names the product, the circle and this BOOTH link. Modification, conversion and
bundling with that credit are permitted; standalone resale of the raw file is prohibited.

The locomotion clips `walk`, `jump`, `falling`, `landing` and the climb set (`climb_up`,
`climb_up_done`, `climb_down`, `climb_down_landing`) are from [Mixamo](https://www.mixamo.com/),
royalty-free under the Mixamo terms.

Other clips in the catalog were made for YUI. A per-clip source table (including the `guide` motion
from Bandai Namco Research and the `head_pat_closer` loop from 八ツ橋まろん) is kept in
[`docs/guide/motions.md`](docs/guide/motions.md).

### Locally purchased clip (not in this repository)

`thinking.vrma` is a purchased clip by **もいらんど** ([BOOTH](https://booth.pm/ja/items/5562384)).
It is not committed to the repository (see `public/purchased_motions/AGENTS.md`); when it is absent,
`thinking` falls back to `thinking_free` (`idle_04.vrma`).

## Default VRM model

The bundled default model `resources/vrms/AvatarSample_A.vrm` is **AvatarSample_A**, a sample model
of [VRoid Studio](https://vroid.com/en/studio) by pixiv Inc., distributed under pixiv's
[AvatarSample conditions of use](https://vroid.pixiv.help/hc/ja/articles/4402394424089).
It is not CC0; no credit is required. The full notice is in
[`resources/vrms/AvatarSample_A.PROVENANCE.md`](resources/vrms/AvatarSample_A.PROVENANCE.md).

The upstream demo videos and GIFs used other VRM models and voices that the project does not include.

## Voice-activity detection (`public/vad/`)

The voice-activity detection files in `public/vad/` come from:

- [@ricky0123/vad-web](https://github.com/ricky0123/vad) — ISC License
- the [Silero VAD](https://github.com/snakers4/silero-vad) model — MIT License
- [ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web) — MIT License

Their copyright lines and license texts are in [`public/vad/LICENSE-VAD.txt`](public/vad/LICENSE-VAD.txt).

## What this file does not cover

Models, voices and music files that a user loads into the app (`resources/vrms/`, the `dances`
folder under the app data directory, or a voice server) are outside this repository and follow the
terms of whoever supplied them.
