---
title: Bundle & webvideo.json
description: Understand the folder anatomy of a WebVideo bundle, every top-level field in webvideo.json, the deterministic master clock, and normalized stage vs. frame coordinate spaces.
---

# Bundle & `webvideo.json`

A WebVideo bundle is a folder with a JSON timeline and its assets. You can write the manifest by hand or generate it with any tool that follows the [specification](/spec). The reference player and CLI are optional. Start with the [quick start](/start) for a working bundle.

## Directory anatomy

```text
my-video/
  webvideo.json             # Primary timeline manifest (required)
  webvideo.de.json          # Optional localized manifest sharing assets/
  poster.jpg                # Optional 1920×1080 preview frame
  assets/
    backdrop.mp4
    diagram.svg
    bed.m4a
    narration-01.m4a
    captions.vtt
  views/
    console/index.html      # Optional isolated HTML view subfolder
```

### Path resolution & external HTTPS media

- Every relative path in `webvideo.json` resolves against the directory containing the active manifest and stays inside the bundle directory.
- Give each `kind: "html"` application its own subfolder under `views/` (for example `views/console/index.html`) so its relative scripts, stylesheets, and fonts remain isolated. `kind: "html"` `src` must stay on the declaring manifest’s own HTTP(S) origin.
- Passive media (`kind: "video"`, `kind: "image"`, `kind: "svg"`, `mask.src`, `audio[].src`, `captions[].src`, `poster`, and `chapters[].thumbnail`) may reference either relative bundle files or direct external `https://` media URLs:
  - External `kind: "video"` URLs must point directly to a browser-playable file (`MP4` or `WebM`) over HTTPS with HTTP `Range` (`206 Partial Content`) support so seeking, `cuts[]`, and `segments[]` stay accurate.
  - External `audio[].src` and `captions[].src` URLs are loaded via `fetch()`, so the media host must send `Access-Control-Allow-Origin` (CORS) headers.
  - `files[]` inventories local bundle files only; titles that rely on external HTTPS media URLs should declare `"meta": { "offline": false }` so offline verifiers distinguish them from self-contained bundles.
- Companion `links[]`, interaction `url` actions, localized manifests (`locales[].src`), and `kind: "webvideo"` sub-compositions may also reference sibling or cross-origin HTTP(S) URLs (with CORS enabled when fetching cross-origin manifests).

## Master clock & determinism

Every `start_ms`, `end_ms`, and `at_ms` timestamp across visuals, audio, camera moves, effects, chapters, and interactions shares **one master clock** measured in milliseconds from `0`:

- **Half-open intervals `[start_ms, end_ms)`** — A layer, clip, or effect is active when `start_ms <= t < end_ms`. At `t === duration_ms` (or the active cut's final `end_ms`), players hold the final visual frame while evaluating motion keyframes, exit transitions, and `webvideo:step.elapsedMs` at exact `t = endBoundary`.
- **Deterministic seeking** — Scrubbing or jumping to any millisecond `t` must reconstruct the exact visual, camera, effect, and audio state at `t` without depending on prior playback history. Animated [HTML views](/html-views) compute motion purely from `elapsedMs` rather than wall-clock timers.

## Normalized coordinates & spaces

WebVideo standardizes visual measurements on two unit systems:

- **Normalized coordinates (`0..1`)** — The visible viewport runs from `(0, 0)` at the top left to `(1, 1)` at the bottom right. A box can extend off screen (`x` and `y` from `-1` to `2`, positive `width` and `height` at most `2`).
- **`1080p`-reference pixels** — Corner radii (`corner_radius`), circular radii (`laser.radius`, `loupe.radius`), strokes, blurs (`filter.blur`, `backdrop_blur`, `"blur"` transitions, `redact.blur`), offsets, and effect HUD dimensions scale proportionally from the full stage's shorter edge (`Math.min(stageWidth, stageHeight) / 1080`), making `1920×1080` and `1080×1920` native `1:1`.

- **`space: "stage"`** *(default)* — Moves and scales with scheduled `camera[]` pans and zooms.
- **`space: "frame"`** — Stays pinned to the player frame (for HUD overlays, titles, corner watermarks, and picture-in-picture insets).

## Top-level `webvideo.json` map

Only `version`, `viewport`, `duration_ms` and `visuals` are required. This field map shows where optional features belong. Replace the empty `visuals` array with [timed layers](/layers) to display content.

```json
{
  "$schema": "https://webvideo.dev/schemas/webvideo.v1.json",
  "version": 1,
  "title": "Architecture Tour",
  "description": "Interactive 30-second system walkthrough.",
  "lang": "en",
  "poster": "poster.jpg",
  "background": "#0b0f19",
  "accent": "#60a5fa",
  "viewport": { "width": 1920, "height": 1080 },
  "duration_ms": 30000,
  "visuals": [],
  "audio": [
    { "id": "score", "kind": "music", "src": "assets/bed.m4a", "duration_ms": 30000 }
  ],
  "captions": [],
  "camera": [],
  "effects": [],
  "chapters": [],
  "cuts": [],
  "interactions": [],
  "companion": { "cues": [] },
  "locales": [],
  "files": [],
  "meta": {}
}
```

| Field | Required | Purpose |
| --- | --- | --- |
| `$schema` | No | Optional JSON Schema URI (such as `"https://webvideo.dev/schemas/webvideo.v1.json"`) for editor validation and autocomplete. |
| `version` | **Yes** | Always the integer `1` for WebVideo 1.0 manifests across all `1.x.y` releases of `@webvideo/player` and `@webvideo/play`. |
| `viewport` | **Yes** | Logical stage dimensions in CSS pixels (even integers `240..4320` on both `width` and `height`, supporting landscape, square, and `9:16` vertical formats). Preserves aspect ratio at any display size. |
| `duration_ms` | **Yes** | Total timeline length in milliseconds (`> 0`). |
| `visuals[]` | **Yes** | Visual layers (`html`, `svg`, `image`, `video`, `webvideo`) ordered by `start_ms`, then ascending `z`. See [Visual layers & compositing](/layers). |
| `title`, `description` | No | Human-readable title and summary shown on the hero screen and used for social card generators. |
| `lang` | No | BCP-47 language tag of this manifest (such as `"en"` or `"de"`). |
| `poster` | No | Relative path to a preview image displayed before first playback and used for [social link previews](/publishing#poster-social-link-previews). |
| `background`, `accent` | No | Stage backdrop hex color (default `#0b0f19`) and UI accent hex color. |
| `audio[]` | No | Unified `"speech"`, `"sfx"`, and `"music"` clips with fades, keyframed `gain[]`, stereo `pan`, looping, speech-triggered `ducking`, and optional `continue_on_pause`. See [Audio, ducking & captions](/audio). |
| `captions[]` | No | [Subtitle tracks](/audio#multi-track-captions-captions) with external `src` WebVTT files and/or inline `cues[]` for the reference player. |
| `camera[]` | No | Smooth stage pans and zooms across `space: "stage"` layers. See [Camera, effects & interactions](/effects). |
| `effects[]` | No | Thirteen vector and masking overlays (`highlight`, `underline`, `spotlight`, `laser`, `arrow`, `stamp`, `cursor`, `outline`, `callout`, `redact`, `keys`, `dimension`, `loupe`). |
| `chapters[]` | No | [Navigable timeline segments](/navigation) with optional `index`, `thumbnail`, word-timed `transcript[]`, copyable `notes[]` (with optional `id`), and `links[]` (with optional `id`). |
| `cuts[]` | No | Named sub-timeline edits (`segments[]` of `{ chapter }` or `{ start_ms, end_ms }`) sharing the same manifest. |
| `interactions[]` | No | Timed clickable `cta`, `hotspot`, and branching `choice` overlays sharing one orthogonal `action` object (`playback`, `seek`, `reveal`, `url`) with optional auto-pause. |
| `companion` | No | Default Companion panel `open` and initial target (`tab \| chapter \| note \| link`) plus timed `cues[]` (`{ at_ms, open?, tab?, chapter?, note?, link? }`). |
| `locales[]` | No | Sibling localized manifests (`webvideo.<lang>.json`) sharing neutral `assets/`. |
| `generated_at`, `files[]` | No | ISO-8601 build timestamp and `{ path, bytes?, sha256? }` integrity inventory. |
| `meta` | No | Optional freeform JSON metadata object (also available on `chapters[]`, `visuals[]`, and `interactions[]`). Conforming players ignore `meta`. |

Every discriminated union inside `webvideo.json` uses `kind` (`visuals[]`, `mask`, `effects[]`, `interactions[]`, `notes[]`, `audio[]`, and `enter` / `exit` transitions); `type` is reserved for `postMessage` bridge messages.

### Versioning

`@webvideo/player` and `@webvideo/play` are released in lockstep using `MAJOR.MINOR.PATCH` versions:

- **Major (`1.x.y`)** reflects the integer `"version"` field in `webvideo.json` (`1`). A major bump (`2.0.0`) marks a new format version.
- **Minor (`1.x.0`)** covers regular feature changes and schema updates. While WebVideo 1.0 is in pre-launch refinement, minor releases may still include breaking adjustments; once 1.0 is frozen at public launch, minor releases will remain strictly backwards-compatible.
- **Patch (`1.x.y`)** covers bug fixes and minor improvements.

## Validating your package

Validate `webvideo.json` against the canonical [WebVideo 1.0 JSON Schema](/schemas/webvideo.v1.json) (also bundled as `@webvideo/player/schema.json`) before publishing. From the parent of `my-video`, run a Draft-07 validator. Repeat for each localized manifest.

```sh
curl -fL https://webvideo.dev/schemas/webvideo.v1.json -o webvideo.v1.json
npx ajv-cli validate --spec=draft7 -s webvideo.v1.json -d ./my-video/webvideo.json
```

For a build script, keep the downloaded schema, install `ajv` and use this code in a Node.js `.mjs` file.

```js
import fs from 'node:fs'
import Ajv from 'ajv'

const schema = JSON.parse(fs.readFileSync('webvideo.v1.json', 'utf8'))
const manifest = JSON.parse(fs.readFileSync('./my-video/webvideo.json', 'utf8'))
const validate = new Ajv({ allErrors: true }).compile(schema)
if (!validate(manifest)) throw new Error(JSON.stringify(validate.errors, null, 2))
```

The `isWebVideoManifest` and `validateWebVideoManifest` runtime guards reject malformed manifests before playback starts—including invalid effect payloads, reversed intervals, duplicate IDs, parent cycles, cross-space parenting, and missing visual, parent, or chapter references. Use the full JSON Schema (`schemas/webvideo.v1.json`) in CI to also reject unknown fields.

Schema validation checks structure. It cannot detect missing assets, broken chapter references or unavailable servers. Check the [published files](/publishing#verify-the-upload) separately. For an example of checking local paths in a build, see [validateManifestAndAssets](https://github.com/webvideo-dev/webvideo/blob/main/site/generate.mjs).

A `files[]` inventory lists each relative `path` with its exact final `bytes` count and lowercase hex `sha256` digest. While optional in WebVideo 1.0 schema validation for compatibility with existing manifests, self-contained published bundles must keep `files[]` complete and up to date—see [Collect the files & generate the offline inventory](/publishing#collect-the-files-generate-the-offline-inventory). Titles that intentionally require network connectivity can declare `"meta": { "offline": false }`.
