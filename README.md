<p align="center">
  <img src="assets/logo.svg" alt="WebVideo" width="72" height="72" />
</p>

<h1 align="center">WebVideo</h1>

<p align="center">
  <strong>An open, browser-native format for interactive video.</strong><br />
  Compose native <code>html</code>, <code>svg</code>, <code>image</code>, <code>video</code>, and nested <code>webvideo</code> layers with Web Audio, captions, vector effects, chapters, cuts, and stage interactions on one JSON timeline.
</p>

<p align="center">
  <a href="https://webvideo.dev/">webvideo.dev</a> ·
  <a href="SPEC.md">Specification (v1.0)</a> ·
  <a href="schemas/webvideo.v1.json">JSON Schema</a> ·
  <a href="examples/README.md">Examples</a> ·
  <a href="packages/player/README.md">Reference Player</a> ·
  <a href="LICENSE">Apache-2.0</a>
</p>

---

## Why WebVideo?

Traditional MP4 exports flatten vector diagrams, typography, and live UI into compressed pixels. **WebVideo** defines an open JSON timeline (`webvideo.json`) that keeps original browser-native assets intact and composites them live at display resolution:

- **Sharp at any DPI** — `html` and `svg` layers render natively at the viewer's screen resolution alongside raster `image` and `video` layers.
- **Interactive rather than passive** — Viewers can pause to select text or follow links inside HTML views, click timed stage CTAs/hotspots/choices, copy code snippets, or jump by spoken word in a searchable transcript.
- **Composable on one master clock** — Overlap layers across camera-tracked (`stage`) and viewport-pinned (`frame`) coordinate spaces, animate along smooth Catmull-Rom paths, duck background music under speech, and switch named cuts or localized manifests (`webvideo.<lang>.json`).
- **Static hosting** — A WebVideo is an ordinary folder of static files (`webvideo.json` + assets) playable from any static web host, CDN, or local directory without a media streaming server.

<p align="center">
  <a href="https://webvideo.dev/examples/drones/">
    <img src="assets/preview.jpg" alt="2,400 Drone Show running in WebVideo — Three.js WebGL drone swarm forming the webvideo.dev logo and wordmark with live custom text input, branching 5-second endings, and auto-opening Companion links" width="100%" />
  </a>
</p>
<p align="center">
  <em><a href="https://webvideo.dev/examples/drones/"><strong>2,400 Drone Show</strong></a> — a live Three.js WebGL HTML view synchronized to one <code>webvideo.json</code> timeline: type up to 8 characters at <code>0:07</code> for the swarm to draw in 3D, choose your 5-second finale at <code>0:20</code>, and let <code>companion.cues</code> open the Links panel at the end.</em>
</p>

---

## What Is in This Repository

This repository houses four distinct parts: the **format specification**, **self-contained examples**, the **reference player and CLI launcher implementation**, and the **`webvideo.dev` site**.

### A. The WebVideo 1.0 Specification (`SPEC.md`, `schemas/`)

WebVideo 1.0 is tool-agnostic: any authoring tool, compiler, or hand-written script can produce a conforming bundle, and any conforming player can play it.

- **[`SPEC.md`](SPEC.md)** — Canonical, player-agnostic WebVideo 1.0 specification: directory layout, master clock (`[start_ms, end_ms)`), normalized geometry (`stage` vs. `frame` space), visual primitives (`html`, `svg`, `image`, `video`, and nested `webvideo` compositions), the framework-neutral `postMessage` HTML view bridge, unified Web Audio (`speech`, `sfx`, `music`) + ducking, vector camera & thirteen attention effects, chapters, cuts, orthogonal stage interaction `action` (`playback`, `seek`, `reveal`, `url`), Companion cues, and localization.
- **[`schemas/webvideo.v1.json`](schemas/webvideo.v1.json)** — Strict JSON Schema (`https://webvideo.dev/schemas/webvideo.v1.json`) for validating `webvideo.json` and `webvideo.<lang>.json` manifests.

A WebVideo bundle directory and minimal `webvideo.json`:

```text
my-video/
  webvideo.json           # Timeline manifest (WebVideo 1.0 schema)
  webvideo.de.json        # Optional localized manifest sharing assets/
  assets/
    intro.svg
    narration.m4a
  views/
    app/index.html        # Optional isolated HTML view
```

```json
{
  "version": 1,
  "title": "Hello WebVideo",
  "viewport": { "width": 1920, "height": 1080 },
  "duration_ms": 8000,
  "visuals": [
    {
      "id": "intro",
      "kind": "svg",
      "src": "assets/intro.svg",
      "start_ms": 0,
      "end_ms": 8000
    }
  ]
}
```

### B. Examples (`examples/`)

Each WebVideo 1.0 example lives under `examples/<slug>/` with its `webvideo.json` manifest and assets.

- **[`examples/studio-genie/`](examples/studio-genie/)** ([*Studio in a Bottle*](https://webvideo.dev/examples/studio-genie/)) — Five-minute narrated graphic-novel walkthrough combining multi-panel comic spreads, decomposed RGBA WebP layers with `parent`-bound SVG callouts, word-timed editorial typography, a deterministic word-clock and ducking-meter HTML view, score ducking across section breathers, word-locked `companion.cues`, cuts, live self-referential `kind: "webvideo"` (`src: "webvideo.json"`) previews via cycle leaf-cutoff, and a 2,400-drone WebGL finale.
- **[`examples/drones/`](examples/drones/)** ([*2,400 Drone Show*](https://webvideo.dev/examples/drones/)) — Interactive Three.js WebGL HTML view: 2,400 luminous drones pause at `0:07` so viewers can type up to 8 characters or pick the `webvideo.dev` logo to draw live in 3D, branch into two 5-second endings at `0:20`, and auto-open the Companion Links tab via `companion.cues`.
- **[`examples/dive/`](examples/dive/)** (*Beneath the Surface*) and **[`examples/totality/`](examples/totality/)** (*Totality*) — Full-featured interactive productions combining native primitives, procedural HTML/Canvas views, camera moves, vector effects, Web Audio ducking, cuts, thumbnails, and stage interactions.
- **[`examples/molecular-ramen/`](examples/molecular-ramen/)** (*Impossible Kitchen: Molecular Ramen*) — Branching, playable food film assembled live from ~20 transparent image layers, with word-timed typography and topping drops, physics baked into motion keyframes, and a live physics playground at each pause.
- **[`examples/nested/`](examples/nested/)** (*Nested Composition*) — Composes `dive`, `totality`, and `above-the-ridge` simultaneously as `kind: "webvideo"` layers on one synchronized master clock with a moving frosted-glass overlay.
- **[`examples/elk-bugle/`](examples/elk-bugle/)** (*Yellowstone Elk Bugle*) — Turn an existing MP4 into an interactive, localized video without re-encoding: motion-tracked SVG comic speech bubbles (`en`/`de`/`es` via `locales[]`), panned `sfx`, word-timed transcripts, captions, and a non-pausing hotspot field note over the original stereo recording.
- **[`examples/after-hours/`](examples/after-hours/)**, **[`examples/above-the-ridge/`](examples/above-the-ridge/)**, **[`examples/interactive-tour/`](examples/interactive-tour/)**, and **[`examples/basic/`](examples/basic/)** — Focused reference bundles covering motion posters, multi-curve Catmull-Rom paths, `frames[]` + `cursor` tours with auto-pause interactions, and minimal SVG timelines.

See **[`examples/README.md`](examples/README.md)** for the full breakdown and local playback commands, or try them live at **[webvideo.dev/examples.html](https://webvideo.dev/examples.html)**.

### C. Reference Player & Launcher Implementation (`src/`, `packages/`)

TypeScript reference implementation of the WebVideo 1.0 runtime (`src/`), packaged as three zero-dependency distributions under `packages/`:

- **[`@webvideo/player`](packages/player/README.md)** (`packages/player/`) — Standalone browser player runtime (`player.js`), `<webvideo-player>` Custom Element (`embed.js`), embeddable HTML shell, bundled JSON Schema, and TypeScript contract/URL helpers. Covers the reference UI (segmented scrubber, Companion panel, music mixer, auto-hiding overlaid controls, keyboard shortcuts), embedding API, and self-hosting.
- **[`@webvideo/play`](packages/play/README.md)** (`packages/play/`) — Zero-config Node.js CLI launcher that serves a local WebVideo folder or proxies a remote `webvideo.json` URL in the reference player.
- **[`@webvideo/export`](packages/export/README.md)** (`packages/export/`) — Zero-dependency Node.js CLI that deterministically exports a local or remote WebVideo bundle (or a named `--cut`, `--chapter`, or `--lang`) to color-accurate MP4 video (up to 4K 60fps, `yuv420p` or `yuv444p`) using parallel headless browser workers, hardware H.264 encoding (`h264_nvenc` / `h264_videotoolbox` with `libx264` fallback), static-frame reuse, sample-accurate audio, captions, and chapter markers.

The [CLI guide](https://webvideo.dev/cli.html), [export guide](https://webvideo.dev/export.html), and [player guide](https://webvideo.dev/player-api.html) cover npm and local installation. Run the checked-in launcher or exporter from the repository root with Node.js 22 or later, or embed a hosted example in a page. See the [quick start](https://webvideo.dev/start.html) to author your own video.

```sh
node packages/play/play.js ./examples/totality
node packages/play/play.js ./examples/totality --watch   # hot-reload local edits in place
node packages/export/export.js ./examples/totality --cut highlight --out highlight.mp4
```

On interactive desktops, `@webvideo/play` opens the preview in your default browser automatically (pass `--no-open` to print the URL only; see [`packages/play/README.md`](packages/play/README.md) for `--watch`, `--open`, and headless workflows).

```html
<script type="module" src="https://webvideo.dev/player/v1/embed.js"></script>
<webvideo-player src="https://webvideo.dev/examples/dive/webvideo.json" panel="open"></webvideo-player>
```

For `<webvideo-player>` attributes, methods, events, self-hosting, UI controls, and keyboard shortcuts, see **[`packages/player/README.md`](packages/player/README.md)**.

### D. `webvideo.dev` Documentation & Showcase Site (`site/`)

VitePress source and showcase generators deployed to **[webvideo.dev](https://webvideo.dev/)**, including the hosted `/player/v1/` runtime modules, `/schemas/webvideo.v1.json`, `/play/` web launcher, specification reference, embedding guides, and live reference examples (*2,400 Drone Show*, *Beneath the Surface*, *Totality*, *Impossible Kitchen: Molecular Ramen*, *After Hours*, *Above the Ridge*, *Interactive Dashboard Tour*, and *Nested Composition*).

See **[`site/README.md`](site/README.md)** for building, validating, and previewing the site locally.

---

## Security & Trust Model

Opening a WebVideo gives its publisher no more access than visiting the publisher’s site directly. Normal browser and embedding restrictions remain in force.

- **Normal browser permissions as the baseline**: HTML views (`kind: "html"`), JavaScript, interactive controls, and requests to publisher services run under ordinary browser policies (same-origin policy, CORS, CSP, iframe restrictions, native permission prompts, and user-gesture requirements).
- **No WebVideo-specific gate**: Ordinary playback requires no WebVideo confirmation dialog, publisher allowlist, or signature. Optional tighter viewer or host controls are separate from this default baseline.
- **Resource ownership**:
  - **Publisher** owns the manifest (`webvideo.json` and localized `webvideo.<lang>.json`), media, captions, fonts, `html` views, and any publisher services those views contact.
  - **Player** owns the playback runtime (`player.js`), launcher page, UI controls, master clock, and local viewer preferences (such as theme or volume).
  - **Embedding application** owns the host page, its DOM, storage, credentials, and any `<iframe>` or `<webvideo-player>` integration policies.
  - A manifest is declarative timeline data: it cannot grant itself access to another origin’s data or to player or host capabilities beyond ordinary browser rules and documented `postMessage` bridges.
- **Consistent across playback modes**: This baseline applies across hosted (`/play/`), standalone (`index.html` + `player.js`), embedded (`<iframe>` / `<webvideo-player>`), CLI (`@webvideo/play`), nested (`kind: "webvideo"`), and localized (`locales[]`) playback. Note that when `@webvideo/play` proxies a remote URL, proxied HTML views run on the local preview server’s origin alongside the player without upstream CSP headers—see [`packages/play/README.md`](packages/play/README.md#playback-defaults--trust-model).

---

## Versioning

`@webvideo/player`, `@webvideo/play`, and `@webvideo/export` are released in lockstep using `MAJOR.MINOR.PATCH` versions:

- **Major (`1.x.y`)** tracks the integer `"version"` field in `webvideo.json` (`1` → `schemas/webvideo.v1.json`). A major bump (`2.0.0`) corresponds to a new format version (`"version": 2`).
- **Minor (`1.x.0`)** covers regular feature releases and schema updates. While WebVideo 1.0 is in pre-launch refinement, minor releases may still include breaking adjustments; once 1.0 is frozen at public launch, minor releases will remain strictly backwards-compatible.
- **Patch (`1.x.y`)** covers bug fixes, performance tweaks, and small improvements.

The `"version"` field inside `webvideo.json` stays the integer `1` across all `1.x.y` package releases.

---

## Development

Requires Node.js 22+:

```sh
npm ci --ignore-scripts
npm --prefix site ci --ignore-scripts
npm run build        # Compile TypeScript (src/) and pack packages/player, packages/play & packages/export
npm test             # Run manifest, timeline, player, isolation and CLI tests
npm run site:build   # Generate showcase examples, validate manifests, and build site/
```

## License

WebVideo is open source under the [Apache License 2.0](LICENSE).
