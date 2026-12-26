---
title: Visual Layers & Compositing
description: Compose html, svg, image, video, and nested webvideo layers with normalized boxes, blend modes, CSS filters, masks, parent tracking, transitions, and custom easing.
---

# Visual layers & compositing

Every visual in `visuals[]` renders natively in the browser and shares one spatial, compositing, and motion envelope. Overlapping intervals are encouraged—stack video, photos, vector graphics, interactive HTML, and nested WebVideos freely.

## Visual primitives

| `kind` | Best for | Key fields |
| --- | --- | --- |
| `html` | Live interactive pages, animated Canvas/CSS views, selectable text | `src`, `view`, `steps[]`, `media[]`, `interactive_on_pause` |
| `svg` | Crisp titles, diagrams, HUD badges, vector overlays | `src` |
| `image` | Still photography or timed frame sequences | `src` or `frames: [{ at_ms, src }]` |
| `video` | Background loops, screen captures, picture-in-picture clips | `src`, `segments[]`, `muted`, `volume` |
| `webvideo` | Synchronized sub-compositions on the shared master clock | `src`, `cut`, `lang`, `segments[]`, `muted`, `volume`, `music` |

## Geometry & coordinate spaces

Place layers in a [normalized box](/format#normalized-coordinates-spaces) relative to the viewport. The visible area spans `0..1`. A box can extend beyond its edges.

- **`space: "stage"`** *(default)*: Pans and zooms with scheduled `camera[]` moves.
- **`space: "frame"`**: Stays pinned to the viewport frame (titles, corner logos, HUD overlays, picture-in-picture).

Use `z` to control stacking order within each space, `fit: "contain" | "cover"` to frame media, `crop` for normalized intrinsic source UV cropping (applied prior to `fit` so a cropped sub-region fits cleanly inside `box` using its own cropped aspect ratio), `corner_radius` (`>= 0` in `1080p`-reference pixels), and `shadow: true` for depth.

Numeric `z` values (including fractional values and values above `999`) preserve exact stacking order within each space, with document order breaking equal-`z` ties; bound effects sit directly above their visual, and stage-wide effects always composite above all stage visuals and below `space: "frame"` layers. HTML views reflow inside their iframe—handle fitting and cropping in the view’s CSS because the player does not apply `fit` or `crop` to HTML.

## Compositing: `blend`, `filter`, `backdrop_blur` & `mask`

Layers map directly onto hardware-accelerated CSS compositing:

```json
{
  "id": "glass-callout",
  "kind": "svg",
  "src": "assets/callout.svg",
  "start_ms": 1800,
  "end_ms": 12000,
  "space": "frame",
  "z": 30,
  "box": { "x": 0.06, "y": 0.66, "width": 0.34, "height": 0.08 },
  "corner_radius": 40,
  "backdrop_blur": 18,
  "blend": "normal",
  "filter": { "brightness": 1.05, "contrast": 1.05 }
}
```

- **`blend`**: `"normal"`, `"multiply"`, `"screen"`, `"overlay"`, `"darken"`, `"lighten"`, `"plus-lighter"`.
- **`filter`**: `{ blur, brightness, contrast, saturate, grayscale }` (`blur` in `1080p`-reference pixels).
- **`backdrop_blur`**: Frosted-glass blur radius in `1080p`-reference pixels behind translucent layers.
- **`mask`**: Alpha mask mapped to CSS `mask-image`:
  - `{ "kind": "radial", "cx": 0.5, "cy": 0.5, "inner": 0.35, "outer": 0.75, "invert": false }`
  - `{ "kind": "linear", "angle_deg": 180, "start": 0.2, "end": 0.9, "invert": false }`
  - `{ "kind": "svg", "src": "assets/mask.svg" }`

## Transitions, keyframes & custom easing

Every layer supports `enter` and `exit` transitions (`kind`: `"fade"`, `"scale"`, `"slide-up"`, `"slide-down"`, `"slide-left"`, `"slide-right"`, `"wipe-right"`, `"wipe-left"`, `"wipe-down"`, `"wipe-up"`, `"blur"`; `duration_ms`; optional `easing`).

For continuous motion, add `motion.keyframes[]` with `"interpolation": "linear"` or Catmull-Rom `"smooth"`. Keyframes animate `box`, `x`, `y`, `crop`, `corner_radius`, `opacity`, `scale`, `rotation_deg`, and `blur` (for deterministic rack-focus pulls).

`easing` across `motion.keyframes[]`, `camera[]`, and `enter`/`exit` accepts:
- Named curves: `"linear"`, `"ease-in"`, `"ease-out"`, `"ease-in-out"`, `"spring"`
- Custom CSS cubic-bezier 4-tuples: `[x1, y1, x2, y2]` (`0 <= x1, x2 <= 1`), e.g. `[0.22, 1, 0.36, 1]`

## Parent tracking (`parent`)

Set `parent` to the `id` of another visual in the same `space` to inherit its evaluated translation, scale, and rotation offset without duplicating keyframes. Parent cycles and cross-space parents are rejected at load time.

## External HTTPS media URLs

Passive media layers (`video`, `image`, `svg`, `mask.src`, `audio[]`, and `captions[].src`) accept direct `https://` URLs in addition to relative bundle paths:

- **Direct media files over HTTPS**: Point `kind: "video"` `src` directly at a browser-playable `MP4` or `WebM` file hosted on S3, CloudFront, R2, or any CDN (not an HTML watch page).
- **HTTP `Range` (`206 Partial Content`)**: Required on the media host so scrubbing, `cuts[]`, and `segments[]` seek accurately without downloading the entire file first.
- **CORS for `fetch()`-loaded assets**: External `audio[].src` and `captions[].src` URLs require `Access-Control-Allow-Origin` headers on the media host. External `video`, `image`, and `svg` layers play without CORS unless the player runs in same-origin-only mode.
- **Buffering & error handling**: `@webvideo/player` pauses the master clock and Web Audio while a remote `<video>` buffers (`waiting` → `canplay`) so overlays, captions, and audio do not drift ahead, and displays a clear error notice if the remote video fails to load.
- **Offline bundle tradeoff**: `files[]` tracks local bundle files only. Set `"meta": { "offline": false }` on manifests that depend on external URLs.

### Recipe: Make an existing MP4 interactive

Place a small `webvideo.json` in front of an existing hosted MP4 to add chapters, copyable commands, timed vector callouts, camera zooms, interactive pauses, and non-destructive summary cuts—without duplicating or re-encoding the video file:

```json
{
  "version": 1,
  "title": "Deploying in 90 Seconds",
  "viewport": { "width": 1920, "height": 1080 },
  "duration_ms": 90000,
  "meta": { "offline": false },
  "visuals": [
    {
      "id": "recording",
      "kind": "video",
      "src": "https://cdn.example.com/videos/deploy-demo.mp4",
      "start_ms": 0,
      "end_ms": 90000,
      "z": 1,
      "box": { "x": 0, "y": 0, "width": 1, "height": 1 }
    }
  ],
  "camera": [
    {
      "id": "zoom-cli",
      "start_ms": 18000,
      "end_ms": 28000,
      "target": { "box": { "x": 0.08, "y": 0.14, "width": 0.48, "height": 0.48 } },
      "easing": "ease-in-out"
    }
  ],
  "effects": [
    {
      "id": "focus-cli",
      "kind": "highlight",
      "start_ms": 19000,
      "end_ms": 27000,
      "target": { "box": { "x": 0.12, "y": 0.22, "width": 0.36, "height": 0.12 } },
      "color": "#60a5fa",
      "opacity": 0.35
    }
  ],
  "interactions": [
    {
      "id": "copy-cmd",
      "kind": "cta",
      "start_ms": 24000,
      "end_ms": 30000,
      "pause": "end",
      "label": "Copy deploy command",
      "point": { "x": 0.5, "y": 0.84 },
      "action": { "reveal": { "note": "deploy-cli" } }
    }
  ],
  "chapters": [
    {
      "id": "setup",
      "title": "Configure environment",
      "start_ms": 0,
      "end_ms": 30000,
      "notes": [
        { "id": "deploy-cli", "kind": "terminal", "label": "Deploy", "text": "npx deploy-cli --prod" }
      ],
      "links": [
        { "id": "docs", "label": "Deployment guide", "url": "https://docs.example.com/deploy" }
      ]
    },
    {
      "id": "verify",
      "title": "Verify rollout",
      "start_ms": 30000,
      "end_ms": 90000
    }
  ],
  "cuts": [
    {
      "id": "quick-summary",
      "label": "30s summary",
      "segments": [{ "chapter": "setup" }]
    }
  ]
}
```

To replace the original soundtrack with dubbed `audio[]` tracks, set `"muted": true` on the `kind: "video"` layer and schedule `audio[]` clips on the master clock.

## Nested `kind: "webvideo"` compositions

Compose one WebVideo inside another stage-only (no nested transport chrome, Companion panel, or captions) clipped inside `box` on the shared master clock:

```json
{
  "id": "totality-pip",
  "kind": "webvideo",
  "src": "../totality/webvideo.json",
  "muted": true,
  "music": false,
  "start_ms": 1200,
  "end_ms": 16000,
  "box": { "x": 0.67, "y": 0.16, "width": 0.29, "height": 0.29 },
  "enter": { "kind": "scale", "duration_ms": 460, "easing": "spring" },
  "segments": [
    { "start_ms": 1200, "end_ms": 6500, "trim_start_ms": 12600, "rate": 1.25 },
    { "start_ms": 9000, "end_ms": 16000, "trim_start_ms": 23600, "rate": 1 }
  ]
}
```

- Use `segments[]` to trim (`trim_start_ms`), vary playback `rate`, or leave gaps between segments. During a gap between segments, playback pauses, mutes, and holds whichever adjacent segment boundary (`prev.end_ms` vs `next.start_ms`) is closer (breaking exact midpoint ties in favor of the preceding segment’s end; before the first segment it holds the first segment’s start, and after the last it holds the last segment’s end).
- Set `cut` or `lang` to select a named cut or localized variant of the child manifest.
- Unmuted child `speech` clips route through the shared Web Audio bus and automatically duck parent `kind: "music"` clips (`music` on child layers defaults to `false`). Nested stages have no Companion panel, so child `reveal` actions are suppressed and any child pause left with zero usable actions is skipped. Nesting deeper than `2` levels is rejected; when a nested manifest's canonical URL already appears in its ancestor chain (`A -> A` or `A -> B -> A`), it mounts once as a leaf stage whose own `kind: "webvideo"` layers (and interactions bound to them) are omitted. When a child lives in a sibling folder, [preview the shared directory tree](/cli#preview-nested-bundles). See the [Nested Composition example](/examples#nested-composition) and [Format specification](/spec#visual-primitives).
- **Origin boundaries & failure isolation**: Each nested manifest is evaluated in its own origin context—relative assets and `kind: "html"` views resolve against the child manifest URL, and active `kind: "html"` views must stay on that child’s own HTTP(S) origin (running in a sandboxed iframe without transferring host or parent permissions when cross-origin to the player). Passive media (`video`, `image`, `svg`, `audio`, `captions`) loads without script execution and may reference external HTTP(S) media URLs (subject to CORS where required). If a nested child manifest cannot load (for example due to a network error, CORS restriction, or invalid manifest), the parent’s audio, captions, seeking, and remaining layers continue working normally.
