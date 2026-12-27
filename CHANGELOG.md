# WebVideo changelog

## 1.11.1

- fix(player): keep video stage matte and overlaid transport scrim dark in light theme (#206)

## 1.11.0

- fix(docs,examples): align README prose and studio-genie effect pixel units with 1080p baseline (#205)
- feat(player,bundle): align cuts clock & ducking, locale switching & bundling, and spec math (#199) (#204)
- feat(bridge)!: harden HTML bridge target-origin scoping, opaque sandboxes, and unit/field parity (#199) (#203)
- feat(stage)!: standardize 1080p units, stage geometry, UV crop, terminal hold, and redact z-order (#199) (#202)
- feat(player): add 64px iOS Safari scroll runway and auto-fading fullscreen swipe hint (#200)
- feat(schema)!: simplify v1 manifest schema, validators, and Companion naming (#199) (#201)

## 1.10.2

- feat(player): overlaid transparent control bar and iOS Safari edge-to-edge fullscreen (#198)
- fix(mechazilla-catch): cache-bust catch.css?v=2 so returning browsers drop stale 7-day CSS (#197)
- feat(mechazilla-catch): add R retry/replay shortcut and full shortcut list in Catch Rules note (#196)
- feat(mechazilla-catch): ergonomic two-hand layout with sequential red cutoff (O), drag crosshair, and Catch Rules action (#195)

## 1.10.1

- fix(webkit): fix iPad SVG loupe, Raptor plume compositing, Turbofan X-Ray touch, and Starship rules cue (#193)
- fix(examples): let players steer and cut engines together in Catch the Starship (#194)

## 1.10.0

- feat(player): enter interactive pause directly on deep links and chapter jumps (#192)
- fix(stage): guard audio cache retention on eviction and harden rolling window test (#191)
- Add JPEG social card posters for Catch the Starship and 13 Native Effects (#190)

## 1.9.11

- Feature Catch the Starship on examples page and polish Mach 2 Turbofan Chapter 1 & pacing (#189)
- Add Catch the Starship as a self-contained WebVideo example (#187)
- Rename Companion Code tab to Notes with prose note cards and add interactive chapter chips (#188)

## 1.9.10

- Add Mach 2 Turbofan interactive propulsion example (#185)

## 1.9.9

- Add 60s 13 Native Effects showcase example and fix arrow shaft trim (#177) (#182)
- Show "Paused · Interact" indicator and scrubber pause markers (#184)
- Add keys, dimension, and loupe effects (#181)
- Add outline, callout, and redact effects (#180)
- Extend cursor and arrow effects with DOM targets, draw-on strokes, and flow (#178)

## 1.9.8

- Polish studio-genie word-clock waveform and add iOS Coming Soon stamp (#169)
- Anchor playback clock to media time and keep timeline alive during rAF stalls (#167)

## 1.9.7

- Add direct-mount player API, anchor stage links, and refine Companion cue boundaries (#165)

## 1.9.6

- Align Companion target and Auto-open docs across spec, guides, and READMEs (#164)

## 1.9.5

- Composable actions[], unified Companion targets, Auto-open control, and non-intrusive fullscreen (#163)
- Speed up E2E test suite and enable MP4 export verification in CI (#162)
- Add Auto-open companion setting to control automatic Companion opening (#160) (#161)
- Allow opening and closing the Companion panel in stage fullscreen (#158) (#159)
- Recover from stuck initial video seeks and avoid iframe-load seek races (#156) (#157)

## 1.9.4

- Avoid buffering stalls during buffered rewinds of muted videos (#154) (#155)

## 1.9.2

- Polish studio-genie (word-clock, ch5/ch6 thumbs, ch6c audio) and add Companion search highlighting (#153)
- Eliminate subpixel pan/zoom staircase jitter by routing animated layer offsets through GPU translate3d (#152)

## 1.9.1

- Accelerate @webvideo/export with parallel browser workers, hardware H.264 encoding, and Linux ANGLE GPU (#151)
- Fix ended-video buffering stall (#148) and revert PR #145 (#149)

## 1.9.0

- Improve @webvideo/export color accuracy and video quality options (#143) (#147)
- Speed up @webvideo/export with static-frame reuse, write pipelining, and GPU auto-selection (#146)
- Reduce per-frame work for hidden controls and change-driven HTML views (#142) (#145)
- Add @webvideo/export package with deterministic MP4 video export (#140)

## 1.8.1

- Support external HTTPS media URLs with buffering sync and error surfacing (#45) (#139)
- Add live QR code to the Share menu for desktop-to-mobile handoff (#138)
- Expose read-only webvideo:context bridge message to HTML views (#136)
- Mute OS audio output during headless Chromium tests (#130) (#137)

## 1.8.0

- Recommend version-matched hosted player URL by default in bundle index.html (#133)
- Resume paused HTML scenes on background clicks and forward player shortcuts (#132)
- Add Studio in a Bottle walkthrough example, cycle leaf-cutoff self-nesting, and companion snippet/link cues (#131)

## 1.7.0

- Decode audio lazily with a rolling look-ahead window and buffer eviction (#129)
- Document format-based versioning policy in README and format guide (#128)
- Improve OpenGraph and Twitter Card metadata for examples and player HTML (#126)

## 1.6.3

- Align built-in stage interactions with Companion design system (#125)
- Eliminate 4K Canvas2D lag in Molecular Ramen bowl playground (#124)
- Require complete offline files[] inventories and fix Molecular Ramen (#123)
- Restore Open a WebVideo form and move link to sidebar (#121)
- Show live Performance HUD metrics while paused (#120)

## 1.6.2

- Start playback without waiting for full-timeline audio decode (#119)
- Document data-same-origin and data-lock-bundle for self-hosted players (#118)
- Restrict playback on webvideo.dev to same-origin content (#115) (#117)
- Add locales, stereo SFX, transcripts, and hotspot field note to Yellowstone Elk Bugle example (#114)
- Fix overlapping lower-left phrases in Molecular Ramen typography view (#113)

## 1.6.1

- Harden Safari fullscreen settle window and iOS/iPadOS playback audio session (#112)
- Add optional Performance HUD in player Settings (#111)

## 1.6.0

- Untrack generated package build outputs and build during publish (#110)
- Replace interaction target.box with point markers and visual attachment (#109)
- Preserve native fullscreen on iPadOS instead of tripping 300ms fallback (#108)

## 1.5.3

- Make boxed `hotspot` interactions clickable across their full `target.box` during playback (aligned through motion, camera moves, resizing, and fullscreen), preserve playback by default on `reveal` (with optional `playback: "pause"`), and keep plain `Space` mapped to play/pause across focused player controls while `Enter` activates the focused control.
- Reduce playback work for long cuts and nested videos by reusing chapter and speech timing data, skipping unchanged Web Audio settings and updating interactive controls only at their time boundaries.

## 1.5.2

- **Breaking spec cleanup (WebVideo 1.0):**
  - Unify `action` across `cta`, `hotspot`, and `choices[]` with mutually exclusive `kind`-discriminated branches (`resume`, `seek`, `reveal`, `link`), add optional unique `id` on `choices[]`, `snippets[]`, and `links[]`, and emit `choiceId` on `webvideo:interaction` events.
  - Add Companion `reveal` support (pausing playback, clearing search filters, scrolling/highlighting target cards, rendering stateful `↩ Return` controls and derived scene-jump chips) and suppress child `reveal` actions inside nested `kind: "webvideo"` stages.
  - Replace top-level `soundtrack` with unified `audio[]` clips supporting `kind: "music"` (optional `start_ms`/`end_ms`, `loop`, `ducking`, `continue_on_pause` with deterministic master-clock recovery and ~150 ms crossfade on resume) and rename nested `webvideo` `soundtrack` to `music`.
  - Standardize `kind` on `enter` / `exit` transitions and `action` across `webvideo.json` (keeping `type` for `postMessage` frames).
  - Make `chapters[].index` optional (derived 1-based when omitted) and add optional `meta` extension objects ignored by conforming players.
  - Replace `cuts[].chapters[]` with mutually exclusive chronological `cuts[].segments[]` (`{ chapter }` or `{ start_ms, end_ms }`), cut-projected scrubber and time readouts, sub-second `?t=` sharing, gap-seek snapping, and last-included-millisecond pause and Companion cue flushing.

## 1.5.1

- Fill the browser viewport when native fullscreen is unavailable, such as in Brave on iPad, including inside embedded `<webvideo-player>` frames.

## 1.5.0

- Add `--watch` to `@webvideo/play` for local hot reload at the current playback position with safe invalid-save recovery.
- Open the default browser automatically when `@webvideo/play` starts on interactive desktops, with `--open` and `--no-open` overrides.
- Separate immutable timeline preparation from incremental frame rendering, reuse spotlight mask canvases, skip idle effect clears, index Companion transcripts and chapters, and eliminate redundant DOM writes and frozen-frame video seeks.
- Preserve browser origin boundaries across CLI local serving, remote proxying, nested `kind: "webvideo"` compositions, and localized manifests.
- Harden host, player, and HTML view `postMessage` bridges with strict source, origin, and payload validation.
- Keep third-party HTML views isolated on their own origin and allow form submissions inside embedded `<webvideo-player>` frames.
- Defer `AudioContext` creation until playback starts while pre-fetching audio bytes during load.

## 1.4.2

- Fix runtime and specification conformance issues across suffixed effect geometry measurements, manifest validation, WebVTT cue parsing, laser point dwell timing, interaction pause clamping, crossed Companion cues, fractional layer stacking order, zero-gain speech ducking, and video segment gap holds.

## 1.4.1

- Normalize the `webvideo-play` binary path in `@webvideo/play` package manifests.

## 1.4.0

- Ship the WebVideo 1.0 specification, strict JSON Schema (`schemas/webvideo.v1.json`), reference player (`@webvideo/player`), `<webvideo-player>` custom element, and zero-config CLI launcher (`@webvideo/play`).
- Support composable `html`, `svg`, `image`, `video`, and nested `webvideo` layers on one deterministic master clock with Catmull-Rom path motion, transitions, cubic-bezier and spring easing, camera-to-camera handoffs, masks, parenting, and spatial Web Audio with soundtrack ducking.
- Add the interactive Companion panel (word-synced transcript, chapters, code snippets, links, and timed `companion.cues`), segmented chapter scrubber, named cuts, localized manifests (`locales[]`), poster frames, and stage interactions (`cta`, `hotspot`, `choice`).
- Add eight reference examples including *2,400 Drone Show*, *Beneath the Surface*, *Totality*, and *Nested Composition*.
