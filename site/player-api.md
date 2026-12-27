---
title: Player API
description: Load embed.js or install the player with npm to control interactive WebVideo playback via the webvideo-player Custom Element attributes, methods, and events.
---

# Player API (`<webvideo-player>`)

`@webvideo/player` packages the zero-dependency WebVideo reference runtime and the `<webvideo-player>` Custom Element for any browser framework or static page.

## Installation & package exports

Load [embed.js](/player/v1/embed.js) once on the host page. This example uses a video with its own `index.html`. For a manifest without a player page, [set `player-src`](/embed#use-a-shared-player).

```html
<script type="module" src="https://webvideo.dev/player/v1/embed.js"></script>

<webvideo-player
  src="https://webvideo.dev/examples/drones/webvideo.json"
  title="2,400 Drone Show"
  aspect-ratio="16 / 9"
  panel="closed">
</webvideo-player>
```

### Install with npm

Install the player from your application root.

```sh
npm install @webvideo/player
```

Import the package once in your browser entry point in place of the script tag.

```js
import '@webvideo/player'
```

### Package contents (`@webvideo/player`)

| Export / File | Purpose |
| --- | --- |
| `@webvideo/player` (`embed.js`) | Registers the `<webvideo-player>` Custom Element (`WebVideoPlayerElement`). |
| `@webvideo/player/player.js` | Standalone full-document player runtime mounting `#webvideo-root`. |
| `@webvideo/player/index.html` | Minimal dark/light/transparent-aware HTML shell loading `./player.js` against `./webvideo.json` (or `?url=`). |
| `@webvideo/player/schema.json` | Bundled WebVideo 1.0 JSON Schema (`schemas/webvideo.v1.json`). |
| `@webvideo/player/contracts` | TypeScript interfaces and `isWebVideoManifest` / `validateWebVideoManifest` runtime guards. |
| `@webvideo/player/urls` | Playback URL helpers (`webVideoUrls`, `parsePlaybackQuery`, `isWebVideoManifestFilename`, `normalizeHexColor`). |
| `@webvideo/player/html` | `buildWebVideoPlayerHtml(title, viewport, options)` helper generating standalone `index.html` shells with `description`, `canonicalUrl`, and `posterUrl` Open Graph meta tags. |

`<webvideo-player>` frames playback inside a sandboxed `<iframe>` (`allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox`) and enforces source, origin, shape, and session checks on all bridge messages.

## Attributes

| Attribute | Purpose |
| --- | --- |
| `src` | Video directory, `index.html`, `webvideo.json`, or localized `webvideo.<lang>.json` (default `./webvideo.json`). |
| `player-src` | Trusted player HTML page for manifests hosted without a sibling `index.html` (passes the manifest URL via `?url=`). |
| `title`, `aspect-ratio` | Accessible frame title and initial width-to-height CSS ratio (default `16 / 9`). |
| `chapter`, `start`, `start-ms` | Initial chapter ID and start time (`start` accepts unitless seconds or explicit `"s"` / `"ms"` suffixes such as `"7"`, `"7s"`, or `"7000ms"`; `start-ms` takes milliseconds directly for parity with `seek(ms)`). See [Playback URL parameters](/player#playback-url-parameters). |
| `lang`, `cut` | Initial locale BCP-47 tag (`locales[].lang`) and named cut ID (`cuts[].id`). |
| `autoplay`, `muted`, `loop` | Boolean attributes (pair `autoplay` with `muted` where browsers restrict unmuted autoplay). |
| `rate`, `volume` | Playback speed multiplier (`0.25..4`) and volume (`0..1`). |
| `captions` | `on` or `off`. |
| `panel`, `tab`, `note`, `link`, `transcript` | Companion surface mode (`open`, `closed`, or `none` to disable Companion and stage `reveal` actions), initial Companion tab (`transcript`, `chapters`, `notes`, `links`), or initial revealed `note` / `link` card ID. `transcript="open"` is a shorthand that opens the Companion panel. |
| `theme`, `accent` | `dark` or `light` UI theme and hex accent color (updates live via `postMessage` without reloading). |
| `background`, `controls`, `branding` | `transparent` frame background, `controls="hidden"` to hide the transport bar (which also defaults `panel` to `none` unless `panel="open"` or `panel="closed"` is explicitly set), or `branding="off"` (`0`) to hide the *Create your WebVideo* teaser in Info (`ⓘ`) and Settings attribution. |

Customize the outer frame's corner radius from host CSS with `--wv-radius` (default `12px`).

## Methods & live state

Commands called before `webvideo:ready` are automatically queued and flushed once the player reaches `ready` (unless changing a frame-reloading attribute resets the iframe); listen for `webvideo:ready` when reading initial `player.state`. Note that `seek(ms)` and `start-ms` take **milliseconds** on the master clock, while `start` accepts unitless seconds or explicit `"s"` / `"ms"` suffixes:

```js
const player = document.querySelector('webvideo-player')

player.addEventListener('webvideo:ready', () => {
  player.seek(7000)
  player.setRate(1.25)
})

player.addEventListener('webvideo:interaction', event => {
  console.log('Viewer activated:', event.detail.id, event.detail.choiceId ?? event.detail.choice?.label)
})
```

| Method / Property | Description |
| --- | --- |
| `play()`, `pause()`, `restart()` | Start, pause, or restart playback from the beginning of the active cut. |
| `seek(ms)` | Seek deterministically to `ms` (milliseconds). |
| `setRate(rate)` | Change playback speed multiplier (`0.25..4`). |
| `setMuted(boolean)`, `setVolume(0..1)` | Mute/unmute or adjust master volume. |
| `setChapter(id)` | Jump to a chapter by `chapters[].id`. |
| `setCut(id)` | Switch to a named cut (`cuts[].id`, or `""` for full timeline). |
| `setLang(lang)` | Switch to a localized manifest (`locales[].lang`) while preserving relative intra-chapter progress (and active interaction pauses) and retaining discovered locales across switches. |
| `setPanel(open)` | Open (`true`) or close (`false`) the Companion panel when available on the surface (`panel !== "none"`). |
| `reveal(target)` | Open the Companion panel and jump directly to `{ note }`, `{ link }`, `{ chapter }`, or `{ tab }` (`"transcript" \| "chapters" \| "notes" \| "links"`). |
| `player.state` | Latest state snapshot: `{ status, pauseReason?, elapsedMs, durationMs, chapterId, cutId, lang, rate, muted, panelOpen?, autoOpenCompanion? }`. |

When mounting `player.js` directly on `#webvideo-root` (for example in standalone pages or native `WebView` wrappers), `window.__webvideoReady` resolves to `WebVideoPlayerController` (`getState()`, `getPauseReason()`, `getShareUrl(options?)`, `setPanel(open)`, `setAutoOpenCompanion(enabled)`, `reveal(target, { open?, userInitiated? })`, and transport controls), and `#webvideo-root` dispatches the same `webvideo:*` `CustomEvent`s directly (with `webvideo:link` cancelable via `event.preventDefault()`).

## Events

`<webvideo-player>` (and direct-mounted `#webvideo-root`) dispatches bubbling, composed `CustomEvent` objects (read payloads from `event.detail`):

| Event | When it fires & `event.detail` fields |
| --- | --- |
| `webvideo:ready` | First playable state and manifest metadata are ready. |
| `webvideo:state` | Playback status (`"ready"`, `"playing"`, `"buffering"`, `"paused"` with `pauseReason: "user" \| "interaction" \| "ended"`), rate, mute, locale, cut, `panelOpen`, or `autoOpenCompanion` changed. |
| `webvideo:chapter` | Active chapter changed (`chapterId`, `index`, `title`, `startMs`). |
| `webvideo:copy` | Viewer copied a Companion note, code, or terminal card (`chapterId`, `kind`, `label`, `language`). |
| `webvideo:link` | Viewer activated a Companion reference link or stage `url` action (`source: "companion" \| "stage"`, `label`, `url`, plus `chapterId` or `interactionId`). |
| `webvideo:interaction` | Viewer activated a stage `cta`, `hotspot`, or `choice` (`id`, `kind`, `label`, `action`, plus `choice` and optional `choiceId` when `choices[].id` is set). |
| `webvideo:fullscreen` | The player entered or left its viewport-filling fallback (`active`) because the browser has no usable Fullscreen API, for example Brave or other WebKit views on iPadOS/iOS. `<webvideo-player>` grows itself to the viewport while `active` is `true`. |
| `webvideo:ended` | Playback reached the end of the timeline or active cut (`elapsedMs`). |
| `webvideo:error` | Manifest or locale load failed (`message`), or an individual `kind: "video"` layer failed to load/decode (`message`, `visualId`, `src` with query strings and credentials stripped) as a non-fatal notice while playback continues. Check browser requests separately for missing images, SVGs, audio, or captions. |

## Host ↔ player bridge guarantees

`<webvideo-player>` and `player.js` communicate over a narrow `postMessage` bridge specified in [SPEC.md](/spec#host-player-embed-bridge-protocol-postmessage) and following [MDN’s messaging security guidance](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage#security_concerns):

- **Host → Player (`webvideo:cmd`)**: Only accepted when the player is embedded (`window.parent !== window`), `event.source === window.parent`, and `event.origin` matches the embedding parent origin when available (accounting for opaque `'null'` sandbox origins). Commands are limited to `play`, `pause`, `restart`, `seek` (`ms >= 0`), `setRate` (`0.25..4`), `setMuted` (boolean), `setVolume` (`0..1`), `setChapter`, `setCut`, `setLang`, `setPanel` (boolean), `reveal` (exactly one of `tab`, `chapter`, `note`, or `link`), and `setAppearance` (`theme` / `accent`). Unknown commands and out-of-range payloads are ignored.
- **Player → Host (forwarded events)**: `<webvideo-player>` accepts only the nine documented `webvideo:*` event types from `event.source === iframe.contentWindow` matching the expected player origin (allowing opaque `'null'` sandbox origins). Non-`ready`/`error` events arriving before the current frame reaches `webvideo:ready` are ignored, and `player.state` merges only validated state fields.
- **Separation from HTML views**: `kind: "html"` views inside the stage cannot send `webvideo:cmd` to the player or emit host events directly; they are restricted to the [HTML view bridge](/html-views#bridge-security-scoping-guarantees).
