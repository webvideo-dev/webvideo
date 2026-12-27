# `@webvideo/player` — Reference Player Implementation

`@webvideo/player` is the reference browser runtime and `<webvideo-player>` Web Component implementation for the [WebVideo 1.0 specification](../../SPEC.md).

## Package Contents

| File | Purpose |
| --- | --- |
| `embed.js` | Registers the `<webvideo-player>` Custom Element (`import '@webvideo/player'`). |
| `player.js` | Standalone browser runtime that mounts a WebVideo inside a player document (`#webvideo-root`). |
| `index.html` | Minimal dark/light-aware HTML shell that loads `./player.js` against `./webvideo.json` (or `?url=`). |
| `schema.json` | Bundled copy of [`schemas/webvideo.v1.json`](../../schemas/webvideo.v1.json). |
| `lib/*` | TypeScript declarations and helpers (`@webvideo/player/contracts`, `@webvideo/player/urls`, `@webvideo/player/html`). |

## Embedding with `<webvideo-player>`

```sh
npm install @webvideo/player
```

Import the package once in your browser entry point.

```js
import '@webvideo/player';
```

For a static page, load `embed.js` directly as an ES module.

```html
<script type="module" src="https://webvideo.dev/player/v1/embed.js"></script>

<webvideo-player
  src="https://webvideo.dev/examples/dive/webvideo.json"
  title="Beneath the Surface"
  aspect-ratio="16 / 9"
  chapter="layers"
  panel="open"
  theme="dark"
></webvideo-player>
```

`<webvideo-player>` frames playback inside a sandboxed `<iframe>` (`allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox`) and verifies `event.source`, expected `event.origin` (accounting for opaque `'null'` sandbox origins), message shape, payload bounds, and active session on all `postMessage` traffic (see [MDN’s `postMessage` security guidance](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage#security_concerns)). Host → Player commands (`webvideo:cmd`) are accepted only from the embedding `window.parent` with validated arguments; Player → Host events accept only the nine documented `webvideo:*` event types after the active frame reaches `webvideo:ready`; HTML view messages are scoped to their own iframe, expected origin, and active `webvideo:measure` request (retiring pending requests on frame reuse, navigation, and teardown). See [MDN’s `iframe` sandbox guidance](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox): `allow-scripts` with `allow-same-origin` preserves normal publisher functionality (storage, forms, and same-origin API requests) for cross-origin content, while origin separation—not the `sandbox` attribute alone—prevents a same-origin document from escaping its frame.

### Attributes

| Attribute | Purpose |
| --- | --- |
| `src` | Video directory, `index.html`, `webvideo.json`, or localized `webvideo.<lang>.json` (default `./webvideo.json`). |
| `player-src` | Player HTML page to host manifests that do not have a sibling `index.html` (passes manifest as `?url=`). |
| `title`, `aspect-ratio` | Accessible iframe title and CSS aspect ratio (default `16 / 9`). |
| `chapter`, `start`, `start-ms` | Initial chapter ID and start timestamp (`start` accepts unitless seconds or explicit `"s"` / `"ms"` suffixes such as `"7"`, `"7s"`, or `"7000ms"`; `start-ms` takes milliseconds directly for parity with `seek(ms)`). |
| `lang`, `cut` | Initial locale tag (`locales[].lang`) and named cut ID (`cuts[].id`). |
| `autoplay`, `muted`, `loop` | Boolean playback flags (`autoplay` typically requires `muted` under browser policies). |
| `rate`, `volume` | Initial playback speed multiplier (`0.25..4`) and master volume (`0..1`). |
| `captions` | `on` (`1`) or `off` (`0`). Defaults to `off`. |
| `panel`, `tab`, `note`, `link`, `transcript` | Companion surface mode (`open`, `closed`, or `none` to disable Companion and stage `reveal` controls), initial Companion tab (`transcript`, `chapters`, `notes`, `links`), or initial revealed `note` / `link` card ID. `transcript="open"` is a shorthand that opens the Companion panel. |
| `theme`, `accent` | `dark` or `light` theme for Companion, menus, and built-in stage interactions (`cta`, `choice`, `hotspot`), plus hex accent color (updates live via `postMessage` without reloading). The video stage matte and overlaid transport scrim remain dark (`#0b0f19`) across both themes unless `background="transparent"` is set, and publisher-defined `kind: "html"` views keep their own isolated CSS. |
| `background`, `controls`, `branding` | `transparent` frame background, `controls="hidden"` to hide the transport footer (which also defaults `panel` to `none` unless `panel="open"` or `panel="closed"` is explicitly set), or `branding="off"` (`0`) to hide the *Create your WebVideo* teaser in the Info (`ⓘ`) popover and the `WebVideo` footer in Settings. |

Style `<webvideo-player>`'s corner radius from host CSS with `--wv-radius` (default `12px`).

### Methods & State

Commands called before `webvideo:ready` are queued automatically and flushed once the player reaches `ready` (unless changing a frame-reloading attribute resets the frame); listen for `webvideo:ready` when you want to read initial `player.state` first. Note that `seek(ms)` takes **milliseconds**:

```js
const player = document.querySelector('webvideo-player');

player.addEventListener('webvideo:ready', () => {
  player.seek(3000);
  player.setRate(1.25);
});

player.addEventListener('webvideo:chapter', event => {
  console.log(event.detail.chapterId, event.detail.title);
});
```

Available methods: `play()`, `pause()`, `restart()`, `seek(ms)`, `setRate(rate)`, `setMuted(boolean)`, `setVolume(0..1)`, `setChapter(id)`, `setCut(id)`, `setLang(lang)` (switches localized manifests while preserving relative intra-chapter progress, active interaction pauses, and discovered locales across switches), `setPanel(open)`, and `reveal({ note } | { link } | { chapter } | { tab })`. Read `player.state` for the latest snapshot (`status`, optional `pauseReason` when paused, `elapsedMs`, `durationMs`, `chapterId`, `cutId`, `lang`, `rate`, `muted`, `panelOpen`, `autoOpenCompanion`).

### Events

Bubbling, composed `CustomEvent`s dispatched on `<webvideo-player>` (and directly on `#webvideo-root` when mounting `player.js` directly in standalone pages or native `WebView` shells; payload in `event.detail`):

- `webvideo:ready` — First playable frame and manifest state are ready.
- `webvideo:state` — Playback state changed (`playing`, `buffering`, `paused` with `pauseReason: "user" | "interaction" | "ended"`, rate, mute, locale, cut, Companion `panelOpen`, or `autoOpenCompanion`).
- `webvideo:chapter` — Active chapter changed (`chapterId`, `index`, `title`, `startMs`).
- `webvideo:copy` / `webvideo:link` — Viewer copied a Companion note or activated a Companion or stage reference link (`source: "companion" | "stage"`, `url`, `label`, plus `chapterId` or `interactionId`; cancelable via `event.preventDefault()` on direct-mounted `#webvideo-root`).
- `webvideo:interaction` — Viewer activated a stage `cta`, `hotspot`, or `choice` (`id`, `kind`, `label`, `action`, plus `choice` and optional `choiceId`).
- `webvideo:fullscreen` — The player entered or left its viewport-filling fallback (`active`), used where the browser has no usable Fullscreen API (for example Brave or other WebKit views on iPadOS/iOS). `<webvideo-player>` grows itself to the viewport while `active` is `true`.
- `webvideo:ended` / `webvideo:error` — Playback reached the end, failed to load a manifest/locale (`message`), or encountered a non-fatal `<video>` load/network/decode error (`message`, `visualId`, `src` with query parameters stripped) while remaining layers stay usable.

## Self-Hosting the Standalone Player

Place `player.js` and `index.html` beside `webvideo.json` and serve the folder over HTTP/HTTPS:

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>My WebVideo</title>
<link rel="icon" href="data:,">
<div id="webvideo-root" data-aspect="16 / 9"></div>
<script type="module" src="./player.js"></script>
</html>
```

When a shared player page reads manifests from a different origin (`player-src="/player/index.html"`), enable CORS (`Access-Control-Allow-Origin`) on the manifest and all referenced media/SVG/font files. Direct-mounted standalone pages and native `WebView` hosts can also await `window.__webvideoReady` (or `mountWebVideoPlayer(root)`) for the `WebVideoPlayerController` (`play`, `pause`, `restart`, `seek`, `setRate`, `setMuted`, `setVolume`, `setChapter`, `setCut`, `setLang`, `setPanel`, `setAutoOpenCompanion`, `reveal(target, { open?, userInitiated? })`, `getState()`, `getPauseReason()`, `getShareUrl(options?)`) and listen for `webvideo:*` `CustomEvent`s directly on `#webvideo-root`. You can also generate a complete standalone HTML shell programmatically (including `description`, `canonicalUrl`, and `posterUrl` Open Graph tags) with `buildWebVideoPlayerHtml(title, viewport, options)` from `@webvideo/player/html`.

### Restricting a self-hosted player to your own origin

To ensure your hosted player page only plays WebVideos from your own origin (and never acts as an open player for external URLs), add `data-same-origin="true"`—and optionally `data-lock-bundle="true"` on single-video pages—to `#webvideo-root`:

```html
<div
  id="webvideo-root"
  data-aspect="16 / 9"
  data-same-origin="true"
  data-bundle="./webvideo.json"
  data-lock-bundle="true"
></div>
<script type="module" src="./player.js"></script>
```

- **`data-same-origin="true"`** — restricts initial manifests, `?url=` parameters, localized manifests (`locales[]`), nested `kind: "webvideo"` layers, HTML views, posters, thumbnails, media, audio, and VTT captions to `location.origin`, and rejects HTTP redirects (`redirect: 'manual'`) on fetched manifests, captions, and Web Audio buffers. User-activated outbound links (`chapters[].links[]` and `action.url`) still open normally.
- **`data-lock-bundle="true"`** — binds the page strictly to `data-bundle` and rejects any `?url=` query override before fetching.
- **`data-share-url="false"`** — omits `shareUrl` from outbound `webvideo:context` bridge messages sent to `kind: "html"` views (useful for private deployments or offline export).
- Pair with a matching Content Security Policy (`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'`) for defense-in-depth enforcement across HTML views and media tags. `style-src 'self' 'unsafe-inline'` is required for the player’s injected stylesheet and dynamic layer transforms, and `script-src 'self' 'unsafe-inline'` covers the packaged `index.html` theme bootstrap script and inline scripts in same-origin HTML views (replace `'unsafe-inline'` in `script-src` with nonces or hashes if you serve a custom shell without inline scripts).

## Playback Defaults & Trust Model

`@webvideo/player` uses normal browser permissions as its default playback baseline—opening a WebVideo gives its publisher no more access than visiting the publisher’s site directly:

- `kind: "html"` views, JavaScript, interactive controls, and requests to publisher services run under ordinary browser policies, preserving native permission prompts and user-gesture requirements.
- Ordinary playback requires no WebVideo-specific confirmation dialog, publisher allowlist, or signature.
- The publisher owns the manifest, assets, and HTML views; the player owns the runtime and local UI preferences; the embedding application owns the host page. A manifest cannot grant itself access to another origin’s data or host capabilities.
- These defaults apply across hosted (`?url=`), standalone, embedded (`<webvideo-player>`), nested (`kind: "webvideo"`), and localized (`locales[]`) playback. See [`README.md`](../../README.md#security--trust-model) and [`SPEC.md`](../../SPEC.md#security-and-browser-permissions) for the full trust model.
- **Media loading vs. HTML execution**: Passive media and data (`video`, `image`, `svg`, `audio`, `captions`) load without script execution and may reference external HTTP(S) media URLs (subject to CORS where required). Active `kind: "html"` views must stay on the declaring manifest’s own HTTP(S) origin and run in a sandboxed iframe without transferring host or player permissions whenever cross-origin to the player.
- **Nested & localized origin boundaries**: Nested `kind: "webvideo"` layers and localized `locales[]` manifests are evaluated in their own origin context—switching languages or chapters preserves embedding restrictions and never transfers host permissions to a different publisher. If a nested child manifest cannot load, ordinary parent audio, captions, seeking, and remaining layers continue working normally.
- **Third-party uploads vs. publisher-hosted bundles**: When a shared player loads a remote manifest from the publisher’s own origin, `kind: "html"` iframes load directly from that publisher origin from the first load (including preload and frame reuse), so the browser’s same-origin policy isolates them from the player and host origins. If your application hosts third-party WebVideo uploads itself, serve those uploads from a separate, unprivileged origin (no app session cookies or privileged APIs) rather than from your main application origin. If stricter iframe sandboxing or host headers prevent an HTML view from loading or using same-origin APIs, explain the limitation to viewers instead of relaxing host isolation.

## Playback URL Parameters

Append query parameters to any reference player page (for example `index.html?chapter=link&panel=1&tab=notes`):

| Parameter | Meaning |
| --- | --- |
| `url` | Manifest URL to load when using a standalone launcher page (`/play/?url=...`). |
| `chapter` | Jump to a chapter by ID (or a visual layer ID when chapters are absent). |
| `t` | Start timestamp: unitless seconds (e.g. `?t=14.5`) or explicit `"s"` / `"ms"` suffix (e.g. `?t=14.5s`, `?t=14500ms`). Takes precedence over `chapter`; if `t` falls in the same whole second as the selected chapter start, playback begins at `Math.max(chapter.start_ms, tMs)`. |
| `lang`, `cut` | Select a localized manifest (`locales[].lang`) or named cut (`cuts[].id`). |
| `panel`, `tab`, `note`, `link` | Open (`1`), close (`0`), or disable (`none`) the Companion panel, pick `transcript`, `chapters`, `notes`, or `links`, or open directly to a specific `note` or `link` card ID (`?chapter=<id>&panel=1&tab=chapters` also scrolls/highlights that chapter card). |
| `captions` | Show (`1`) or hide (`0`) captions. |
| `autoplay`, `muted`, `loop` | Set to `1` to request autoplay, start muted, or loop. |
| `rate`, `volume` | Initial playback speed (`0.25..4`) and volume (`0..1`). |
| `theme`, `accent` | `dark` or `light` theme and 6-digit hex accent color. |
| `background`, `controls`, `branding`, `embed` | `transparent` stage backdrop, `controls=hidden` (defaults `panel=none` unless `panel` is explicitly set), `branding=0` (`off`) to hide the `WebVideo` attribution links in Info (`ⓘ`) and Settings, or `embed=1` for embedded frame chrome. |

## Reference Player UI & Controls

The reference player (`player.js`) implements a complete interactive viewing interface around the WebVideo 1.0 timeline:

- **Stage, Poster & Hero Overlay** — Preserves the manifest `viewport` aspect ratio, renders `manifest.poster` (when present and not deep-linked via `?t=`, `?chapter=`, or `?autoplay=1`) plus the video title and capability summary before first playback (automatically hiding the hero Play overlay and entering `pauseReason === "interaction"` when `?t=` or `?chapter=` lands directly on a scheduled `interactions[].pause` point without `autoplay=1`), toggles play/pause on stage or letterbox/pillarbox border click (while passing pointer interaction into `interactive_on_pause` HTML views when paused, and automatically forwarding player shortcuts and resuming user-paused playback on plain non-drag background clicks inside same-origin HTML views), and holds the final visual frame when playback finishes.
- **Stage Interactions (`cta`, `hotspot`, `choice`)** — Point `hotspot`s (`point: { x, y }`) render a pulsing circular marker with a pointer cursor and an unclipped floating label pill below it; visual/element-attached `hotspot`s (`target: EffectTarget` and/or `visual` without `point`) render a transparent pointer-cursor hit surface with a keyboard focus ring that tracks the visual or measured element across motion, scale, rotation, camera moves, resizing, and fullscreen. While playback is auto-paused by an interaction (`pauseReason === "interaction"`), the transport bar displays a pulsing **`Paused · Interact`** button beside the time readout (collapsing to a compact dot on viewports `<= 560px`) that resumes playback on click.
- **Segmented Chapter Scrubber** — Proportional chapter segments (and cut-projected timelines when a cut is active) with hover/drag timestamp tooltips, static chapter thumbnail previews (`chapters[].thumbnail` or automatic `image`/`svg` fallback), and clickable accent tick dots marking `interactions[].pause` timestamps within the active cut (clicking a dot jumps straight to that interactive pause).
- **Resizable Companion Panel** — Draggable and keyboard-resizable side panel (responsive portrait drawer on narrow screens) that works orthogonally across windowed, Fullscreen (`F`), and Stage Fullscreen (`S`) views without ever being overlapped by the stage transport bar. Includes four tabs:
  - **Transcript** — Word-timed follow-along highlighting with auto-scroll, manual-scroll pause + `↓ Follow narrator` button, click-any-word seeking, and cross-resource search (`/`) with live match highlighting, inline match counter (`1/N`), and `↑`/`↓` match navigation.
  - **Chapters** — Chapter list with thumbnails, live per-chapter progress bars, `✦ Interactive` badges on chapters containing interactive views or stage moments, clickable nested interactive jump chips (landing directly in scheduled interactive pauses or seeking to `hotspot`/`choice` moments), reveal highlighting + scene-jump chips, and pill selector for named `cuts[]`.
  - **Notes** — Copyable prose `note` cards (`text`), syntax `code` blocks, and `>_` `terminal` commands (supporting `copy_text`), stateful `↩ Return` controls on revealed cards, and derived scene-jump chips from referring `reveal` interactions.
  - **Links** — Sanitized external reference links with auto-pause on click, reveal highlighting, and derived scene-jump chips.
- **Audio, Captions & Locale Controls** — Master volume/mute, shared background music mixer (`♫`) whenever any `kind: "music"` clip is present, multi-track `captions[]` selector supporting inline `cues[]` (preferred when non-empty) and relative WebVTT (`src`) files with graceful fallback on load errors, and live `locales[]` language switcher that preserves relative intra-chapter progress (and active interaction pauses) while retaining discovered locales across switches. In embedded or narrow (`<=720px`) layouts, secondary dropdowns compact automatically into Settings (`⚙`).
- **Share, Info & Settings Popovers** — Deep-link builder with an explicit **Chapter** selector (`Beginning` or any chapter overlapping the active cut), **Start at `M:SS`** timestamp toggle preserving millisecond precision (`?t=5.3`) and automatically untoggled when switching to a different chapter or cut, enable-only **Open companion** (`panel=1`, preserving an active revealed `note` or `link` card) and **Enable captions** (`captions=1`) toggles pre-populated from current player state, **Cut** selector, and a live locally generated vector SVG **QR code** (zero external requests, encoding the clean playable page URL with embed-only parameters such as `embed` and `controls` stripped, hidden on compact/touch viewports, with a brief hint for loopback URLs); **Info (`ⓘ`)** media card displaying the poster thumbnail (or static chapter/visual fallback) with duration badge, video title and description, format/bundle/layer/audio/interactive composition summary, and a *Create your WebVideo* link (omitted when `branding="off"` / `branding=0`); plus the Settings menu (**Auto-hide controls** checked by default to float the transparent scrim control bar over the bottom of the stage and hide it during playback and interaction pauses, **Auto-open companion** checked by default to allow or suppress automatic Companion opening/closing from `manifest.companion.open` and `companion.cues` while keeping background cue sync and explicit viewer controls active, default-off session-only **Performance HUD** showing live FPS, frame time, jank count (including while paused), stage resolution/DPR, active views/effects, and audio/video stats, Dark/Light theme, custom Accent color picker, keyboard shortcuts modal, and `localStorage` preference persistence for visual and companion settings).
- **Mobile & iOS Safari Fullscreen** — Standalone shells generated by `buildWebVideoPlayerHtml` include `viewport-fit=cover`, `<meta name="theme-color" content="#0b0f19">`, and `apple-mobile-web-app-capable` standalone tags (host pages embedding `<webvideo-player>` should include `viewport-fit=cover` on their `<meta name="viewport">` tag for edge-to-edge notched landscape fullscreen). When native DOM fullscreen is unavailable (such as iPhone Safari tabs), the player fills `100dvh` edge-to-edge with safe-area insets applied only to interactive controls, preserves Safari's collapsed toolbar state across `<webvideo-player>` fullscreen transitions, keeps a `64px` scroll runway on top-level mobile browser tabs so a quick swipe or rotation retracts Safari's toolbar, and briefly shows an auto-dismissing *"Swipe up to hide address bar"* hint if fullscreen is entered while Safari's toolbar is still expanded.

### Keyboard Shortcuts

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
