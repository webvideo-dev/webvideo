---
title: Overview & Reference Player
description: Compare all five ways to play a WebVideo, explore the reference player UI controls, build deep-link playback URLs, and learn keyboard shortcuts.
---

# Overview & reference player

## Ways to play a WebVideo

- **I have a player link.** Open it in your browser. Try [Explore WebVideo](/examples/basic/) and press Play.
- **I have a public manifest URL.** Preview it locally with [`npx @webvideo/play <url>`](/cli) or [self-host a player page](/publishing#share-a-playable-page) on your own domain.
- **I have a local folder.** Use the [CLI launcher](/cli) for a manifest and assets, or [serve a standalone page](/publishing#share-a-playable-page) if you have `index.html` and `player.js`.
- **I want others to watch.** [Publish a player page](/publishing#share-a-playable-page) or [embed it in a site](/embed).
- **I need my own controls.** Load the [Player API](/player-api) from a script or [install it with npm](/player-api#install-with-npm). For a custom renderer, follow the [format specification](/spec).

## Official example player (`/play/`)

`https://webvideo.dev/play/` plays official WebVideos hosted on `https://webvideo.dev` only. For example, [open the drone show at seven seconds](/play/?url=https%3A%2F%2Fwebvideo.dev%2Fexamples%2Fdrones%2Fwebvideo.json&t=7):

```js
const playUrl = new URL('https://webvideo.dev/play/')
playUrl.searchParams.set('url', 'https://webvideo.dev/examples/drones/webvideo.json')
playUrl.searchParams.set('t', '7')
console.log(playUrl.href)
```

To play a WebVideo hosted on another domain, [self-host `@webvideo/player` on your own domain](/publishing#share-a-playable-page) (either a standalone `index.html` + `player.js` per bundle or a shared `/player/` page on your origin) or preview any public HTTPS manifest locally with `npx @webvideo/play <url>`.

## Trust model and browser permissions

Opening a WebVideo gives its publisher no more access than visiting the publisher’s site directly. Normal browser and embedding restrictions still apply.

- **Ordinary browser baseline.** HTML views (`kind: "html"`), JavaScript, interactive controls, and requests to publisher services run under standard browser policies—including the same-origin policy, CORS, Content Security Policy, iframe restrictions, native browser permission prompts, and user-gesture requirements (such as audio playback and fullscreen).
- **No WebVideo-specific gate.** Ordinary playback does not require a WebVideo confirmation dialog, publisher allowlist, or signature. Tighter viewer or host restrictions are optional rather than the default.
- **Clear resource boundaries.** A manifest cannot grant itself access to another origin’s data or to host capabilities beyond what the browser and embedding page allow:

| Party | Owns |
| --- | --- |
| **Publisher** | `webvideo.json`, localized `webvideo.<lang>.json`, media/SVG/image/font assets, `kind: "html"` views, and any publisher services those views call. |
| **Player** | The player page and runtime (`player.js`), transport and Companion UI, master clock, and local viewer preferences (theme, volume, speed, captions). |
| **Embedding application** | The host page, its DOM, cookies/storage, and any `<iframe>` or `<webvideo-player>` policies it applies. |

- **Same baseline everywhere.** This model applies across **hosted** (`/play/`), **standalone** (`index.html` + `player.js`), **embedded** (`<iframe>` and `<webvideo-player>`), **CLI** (`@webvideo/play`), **nested** (`kind: "webvideo"`), and **localized** (`locales[]`) playback. Switching languages or loading a nested video does not transfer player or host privileges to another publisher. When `@webvideo/play` proxies a remote URL, proxied HTML views run on the local preview server’s origin alongside the player without upstream CSP headers, so only proxy remote HTML you trust for local preview.

## Reference player UI

Press Play to start. Drag the timeline to seek or hover over a chapter to preview its thumbnail. Pause to select text in HTML layers that allow interaction.

- **Stage interactions** include `cta` buttons, `choice` cards, and `hotspot`s. Built-in stage interactions inherit the WebVideo and Companion theme (`dark`/`light` surface, text, border, radius, typography, and `accent` color with automatic contrasting foreground ink) by default, and clamp inside the stage bounds on compact viewports so question titles, answers, and labels stay visible without clipping. Point `hotspot`s (`point`) render a pulsing circular marker with a pointer cursor and an unclipped floating label; visual/element-attached `hotspot`s (`target: EffectTarget` and/or `visual` without `point`) render a transparent pointer-cursor hit surface with a keyboard focus ring tracking the element across motion, scale, rotation, and camera moves. Built-in interaction styling never alters CSS inside publisher-defined `kind: "html"` views. When an interaction automatically pauses the timeline (`pauseReason === "interaction"`), the control bar shows a pulsing **Paused · Interact** pill beside the time readout (collapsing to a compact dot on narrow embeds `<= 560px`) that resumes playback when clicked, and the scrubber marks interactive pause timestamps within the active cut with clickable accent dots that jump straight into each interactive pause.
- **Companion** opens with `T`. Search with `/` to filter and highlight matching words and phrases across chapters, transcripts, notes, and links, step through hits with the inline match counter (`1/N`) and `↑`/`↓` buttons (`Enter` / `Shift+Enter`, `Escape` to clear), select any transcript word to seek, or use **Follow narrator** to resume scrolling. The other tabs list **Chapters** (including `cuts[]` pills, `✦ Interactive` chapter badges, and nested jump chips for interactive pauses, hotspots, and choices), **Notes** (copyable prose `note` cards, `code` blocks, and `terminal` commands), and **Links**. Following a reference link pauses playback. Triggering a stage `reveal` action preserves playback on its own (or combines with `playback` or `seek` on `action`), opens the Companion, clears any active search filter, highlights the target `note`, `link`, or `chapter` card with a stateful **↩ Return** button back to that moment, and shows derived scene-jump chips for every interaction referencing that card. The overlaid stage transport bar uses a transparent feathered scrim and auto-hides by default immediately on play and during interaction pauses (revealing on bottom-edge hover or user pause without covering the Companion), while Stage Fullscreen (`S`) hides the transport bar completely at all times (including at `0:00` and while paused) while preserving Companion state and all Companion controls (`T`, `/`, `×`, stage `reveal` actions, and **Auto-open companion**).
- **Audio and captions** include volume, mute, a shared music mixer (`♫`) whenever any `kind: "music"` clip is present, and **CC** for captions. The language selector switches manifests while preserving relative intra-chapter progress (and active interaction pauses) and retaining discovered locales across switches. In compact layouts, look in Settings for secondary controls.
- **Share and Info** — **Share** creates a link to a chapter, time (preserving millisecond precision such as `?t=5.3` when needed) or cut. Changing chapters or cuts can clear the timestamp. Select whether the link should open the Companion (including any currently revealed note or link card) or enable captions. On desktop viewports, Share also renders a live vector SVG QR code locally (with zero network requests) for desktop-to-mobile handoff, stripping embed-only parameters so scanning opens the full interactive player and showing a hint when the link points to a local loopback host. **Info (`ⓘ`)** displays a summary card for the current video—poster thumbnail and duration, title and description, format, bundle size (when `files[].bytes` is inventoried), visual/audio/interactive composition counts, and a *Create your WebVideo* link (hidden when `branding=0`).
- **Buffering and video error feedback** show a non-blocking buffering pill (`#wv-buffering`, with `data-buffering="true"` on `#webvideo-root`) while remote video or audio buffers—pausing the master clock, Web Audio, nested videos, and active HTML views so overlays do not drift ahead—and a dismissible in-stage alert banner (`#wv-media-error`) when an individual `kind: "video"` layer fails to load while keeping navigation and remaining layers usable.
- **Settings** includes **Auto-hide controls** (checked by default for stage-scoped idle-hiding transport controls; uncheck to keep the overlaid control bar visible during playback), **Auto-open companion** (checked by default; unchecking prevents `manifest.companion.open` and `companion.cues` from automatically opening or closing the Companion panel while keeping background target sync and explicit viewer actions such as `T`, `/`, `?panel=1`, `?note=`, `?link=`, and stage `reveal` actions working), Performance HUD (off by default, showing live FPS, frame time, jank count including while paused, stage resolution, active views/effects, and audio/video stats), theme, and shortcuts. The browser remembers theme, playback, and companion preferences locally.
- **Mobile and iOS Safari** — Standalone player pages emit `viewport-fit=cover`, `<meta name="theme-color" content="#0b0f19">`, and `apple-mobile-web-app-capable` tags (include `viewport-fit=cover` on host pages embedding `<webvideo-player>` for edge-to-edge notched landscape playback). Where browsers omit element-level Fullscreen API support (such as iPhone Safari), fullscreen fills `100dvh` edge-to-edge while keeping transport controls, captions, menus, and Companion inside `env(safe-area-inset-*)` bounds, maintaining a `64px` scroll runway so a swipe or landscape rotation retracts Safari's toolbar, and showing a brief auto-fading *"Swipe up to hide address bar"* hint when fullscreen is entered with Safari's toolbar still expanded.

## Playback URL parameters

Append query parameters to any reference player page to deep-link into an exact state. For example, [`index.html?chapter=link&panel=1&tab=notes`](/examples/basic/index.html?chapter=link&panel=1&tab=notes) opens the chapter named `link` with the Companion panel open on its Notes tab.

| Parameter | Meaning |
| --- | --- |
| `url` | Manifest URL to load when using a standalone launcher page (`?url=...`). On `webvideo.dev/play/`, only same-origin `https://webvideo.dev` manifests are accepted; self-hosted player pages accept any allowed HTTPS manifest URL. |
| `chapter` | Jump to a chapter by ID (or a visual layer ID when chapters are absent). If the target timestamp matches a scheduled `interactions[].pause` point (and `autoplay` is not set), the player opens directly in that interactive pause with the hero Play overlay hidden. |
| `t` | Start timestamp: unitless seconds (e.g. `?t=14.5`) or explicit `"s"` / `"ms"` suffix (e.g. `?t=14.5s`, `?t=14500ms`). Takes precedence over `chapter`; if `t` falls in the same whole second as the selected `chapter` start, playback begins at `Math.max(chapter.start_ms, tMs)`. When `t` matches a scheduled `interactions[].pause` timestamp (without `autoplay=1`), the player opens directly in that interactive pause ready for stage input. |
| `lang` | Select a localized manifest matching `locales[].lang`. |
| `cut` | Select a named cut from `cuts[].id`. |
| `panel` | Open (`1`), close (`0`), or disable (`none`) the Companion panel (`panel=none` suppresses stage `reveal` controls). |
| `tab`, `note`, `link` | Select the initial Companion tab (`transcript`, `chapters`, `notes`, or `links`), or open directly to a specific `notes[].id` or `links[].id` card (`?chapter=<id>&panel=1&tab=chapters` also scrolls/highlights that chapter card). |
| `captions` | Enable (`1`) or hide (`0`) captions. |
| `autoplay`, `muted`, `loop` | Set to `1` to request autoplay (pair with `muted=1` for browser autoplay policies), start muted, or loop. |
| `rate`, `volume` | Initial playback speed multiplier (`0.25..4`) and master volume (`0..1`). |
| `theme`, `accent` | `dark` or `light` UI theme (for Companion, menus, and built-in stage interactions; stage matte and overlaid transport scrim stay dark unless `background=transparent`) and hex accent color (without `#` or URL-encoded). |
| `background`, `controls`, `branding` | `transparent` stage backdrop, `controls=hidden` to hide the transport bar (defaults `panel=none` unless `panel` is explicitly set), or `branding=0` (`off`) to hide the *Create your WebVideo* teaser in Info (`ⓘ`) and the `WebVideo` link in Settings. |
| `embed` | Set `embed=1` to optimize chrome layout inside embedded `<iframe>` elements. |

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / pause across player controls (hotspots, choices, transcript entries, and Companion buttons); preserves native typing in inputs, selects, editable fields, editors, and dialogs |
| `Enter` / `Shift+Enter` | Activate the focused control (hotspot, choice, button, link, tab, or transcript entry); when Companion search is focused, jump to the next / previous highlighted match |
| `←` / `→` | Seek ±5 seconds (when scrubber is focused: ±1s, or `Shift` + arrow for ±5s) |
| `Home` / `End` | Jump to start / end (when scrubber is focused) |
| `[` / `]` | Previous / next chapter |
| `M` | Mute / unmute audio |
| `C` | Toggle captions |
| `T` | Toggle Companion panel |
| `/` | Open Companion panel and focus search |
| `F` | Toggle fullscreen (stage-scoped transport bar hides on play / interaction pauses and reveals on bottom-edge hover or user pause while Companion stays orthogonally open or closed via `T`); falls back to filling the browser viewport where the Fullscreen API is unavailable |
| `S` | Toggle stage fullscreen (hides transport bar completely at all times, including at `0:00` and while paused, while preserving Companion state and full Companion controls via `T`, `/`, `×`, `reveal`, and **Auto-open companion**) |
| `?` | Open keyboard shortcuts dialog |
| `Escape` | Clear an active Companion search query when focused, close open popovers or shortcuts dialog, or exit fullscreen |
