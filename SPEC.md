# WebVideo 1.0 Specification

A WebVideo is a UTF-8 JSON document named `webvideo.json` (or `webvideo.<lang>.json` for localized variants) paired with the browser-native assets it references. A conforming manifest must satisfy the [WebVideo 1.0 JSON Schema](schemas/webvideo.v1.json) and the timing, compositing, and protocol rules below.

WebVideo defines presentations strictly in terms of browser-native visual primitives—**`html`**, **`svg`**, **`image`**, **`video`**, and nested **`webvideo`** compositions—alongside Web Audio, multi-track captions, vector camera moves, vector attention effects, chapters, cuts, stage interactions, and Companion cues. The format is authoring-tool and player-runtime agnostic: any tool can emit a conforming directory, and any conforming player can render it.

## Conformance checks

The required top-level fields are `version`, `viewport`, `duration_ms` and `visuals`. The schema defines the permitted fields, types and bounds for each object. Unknown fields and unsupported versions fail schema validation. Colors use six hexadecimal digits after `#`.

Schema validation alone cannot verify relationships between entries. Authors should also check the following before publishing.

- Each visual, audio clip, camera move, effect, interaction, chapter and cut has an ID unique within its collection. Optional `notes[].id` and `links[].id` must be unique across the declaring manifest when present, and optional `choices[].id` must be unique within its interaction when present. A chapter and visual may share an ID.
- Timed intervals satisfy `0 <= start_ms < end_ms <= duration_ms` on the containing manifest’s clock. This includes media segments, caption cues, transcript blocks and words. For `audio[]` clips with `kind: "music"`, `start_ms` defaults to `0` and `end_ms` defaults to `duration_ms`. Source trim offsets use the source clock.
- Every `parent` and `visual` reference resolves to a visual in the same manifest. Every `cuts[].segments[]` chapter reference resolves to a chapter in the same manifest, and resolved cut intervals must be strictly chronological and non-overlapping (`prev.end_ms <= next.start_ms`). Every `action` and `companion` target (`action.seek.chapter`, `action.reveal.chapter`, `action.reveal.note`, `action.reveal.link`, `companion.chapter` / `note` / `link`, and `companion.cues[].chapter` / `note` / `link`) resolves within the declaring manifest, and mutually exclusive target branches (`action.seek`, `action.reveal`, `cuts[].segments[]`) must supply exactly one valid target (`companion` and `companion.cues[]` may supply at most one target, and each `companion.cues[]` entry must supply `open` or a target).
- Every discriminated union inside `webvideo.json` (`visuals[]`, `mask`, `effects[]`, `interactions[]`, `notes[]`, `audio[]`, and `enter` / `exit` transitions) uses `kind`. Bridge `postMessage` frames keep `type`.
- Validate localized and nested manifests independently when loading them. Report malformed input before rendering. Missing files and unsupported media codecs require separate playback checks.

## Directory layout and references

Serve the video directory over HTTP or HTTPS. Resolve every relative path in `webvideo.json` (visual `src`, `frames[].src`, `mask.src` when `kind: "svg"`, `audio[].src`, `captions[].src`, `chapters[].thumbnail`, `poster`, `locales[].src`, and `files[].path`) against the directory containing the active manifest. All manifest, locale, nested `kind: "webvideo"`, and media references must resolve to `http:` or `https:` URLs (non-HTTP(S) schemes such as `javascript:`, `data:`, `blob:`, or `file:` are not valid).

- **Local assets and `kind: "html"` views**: Relative asset paths must stay inside the video directory, and `kind: "html"` `src` must resolve to the declaring manifest’s own HTTP(S) origin.
- **External HTTPS media URLs**: Passive media references (`kind: "video"` `src`, `kind: "image"` `src` / `frames[].src`, `kind: "svg"` `src`, `mask.src`, `audio[].src`, `captions[].src`, `poster`, and `chapters[].thumbnail`) may use direct `https://` URLs (or `http://` for local development) when same-origin playback restrictions are not active.
  - **`kind: "video"` requirements**: External video URLs must point directly to a browser-playable media file (such as `MP4` or `WebM`, not an HTML watch page) served over HTTPS with HTTP `Range` (`206 Partial Content`) support so seeking, `cuts[]`, and `segments[]` work accurately.
  - **CORS requirements**: External `audio[].src` and `captions[].src` files are fetched via `fetch()` (for Web Audio decoding and WebVTT parsing), so their host must send `Access-Control-Allow-Origin` headers permitting the player origin. External `video`, `image`, and `svg` layers render natively without CORS unless a deployment restricts playback to same-origin resources.
  - **Self-contained bundle tradeoff**: `files[]` inventories local bundle assets only and never lists external URLs. Manifests that intentionally depend on external HTTPS media URLs are not self-contained offline bundles and should declare `"meta": { "offline": false }` so publishing verifiers distinguish them from offline-complete bundles.
- **Links, locales, and nested compositions**: Companion links, interaction links, localized manifests (`locales[].src`), and `kind: "webvideo"` `src` URLs may reference sibling or cross-origin HTTP(S) targets (with CORS enabled on the asset host when the player fetches manifests from a different origin).

```text
webvideo.json
webvideo.de.json        # optional localized manifest sharing assets/
poster.jpg              # optional preview frame
assets/
  diagram.svg
  narration-01.m4a
  clip.mp4
views/
  main/index.html       # optional isolated HTML view subfolder
```

The [basic example](examples/basic/webvideo.json) demonstrates a minimal two-chapter manifest with SVG visuals and a copyable code note.

## Document metadata and master clock

Set `version` to `1`, define the logical stage in `viewport` (even integers `240..4320` on both `width` and `height`, supporting landscape, square, and `9:16` vertical formats), and specify total length in `duration_ms` (`> 0`). Optional top-level metadata includes `$schema` (JSON Schema URI for editor IntelliSense and validation), `title`, `description`, `lang` (BCP-47), `poster`, `background` (CSS hex color, default `#0b0f19`), `accent` (CSS hex color), `generated_at` (ISO-8601), `files[]` (relative file inventory `{ path, bytes?, sha256? }` for deterministic integrity checks and offline precaching), and `meta` (freeform JSON object).

### Offline completeness (`files[]`)

While `files[]` remains schema-optional for backward compatibility with existing WebVideo 1.0 manifests, **complete `files[]` inventories are a publishing requirement for self-contained, offline-capable WebVideos**:

- Every local file required for complete offline playback—including HTML views, scripts, ES module imports, stylesheets, fonts, images, SVGs, textures, audio, video, captions, JSON data, Web Workers, WebAssembly binaries, and dynamically loaded assets—must appear in `files[]` with a normalized relative POSIX `path` (never absolute, never escaping `..`, never self-referencing the manifest), its exact final `bytes` count, and its lowercase hex `sha256` digest computed from the final published bytes.
- Localized manifests (`locales[].src`) each maintain their own `files[]` inventory for their locale's assets (manifests must not list each other in `files[]`, which would create circular digests).
- Titles that intentionally require network connectivity at playback time may declare `"meta": { "offline": false }` so publishing verifiers distinguish them from self-contained offline bundles.
- Publishers should generate and verify `files[]` automatically after all build and optimization steps rather than hand-maintaining byte counts or hashes.

### Extension metadata (`meta`)

The root manifest, `chapters[]`, `visuals[]`, and `interactions[]` each accept an optional `meta` object for arbitrary application-defined JSON metadata while keeping strict schema validation (`additionalProperties: false`) on all other fields.

**Normative rule:** Conforming players must ignore `meta`. Nothing inside `meta` may alter visual rendering, timing, audio playback, captions, or interactive behavior.

All `start_ms`, `end_ms`, and `at_ms` values share one master clock measured in milliseconds from `0`. Intervals are half-open `[start_ms, end_ms)`: an item is active when `start_ms <= t < end_ms`, and when holding the terminal frame at `t === endBoundary` (`duration_ms` or the active cut's final `end_ms`), items whose interval covers the terminal boundary (`start_ms < endBoundary && end_ms >= endBoundary`) remain active while motion keyframes, exit transitions, and `webvideo:step.elapsedMs` evaluate at exact `t = endBoundary`. Seeking to any timestamp `t` must deterministically reconstruct the visible, camera, effect, and audio state at `t`.

## Geometry, units, and coordinate spaces

WebVideo standardizes visual measurements on two unit systems:

- **Normalized coordinates (`0..1`)**: Positions, boxes, points, and padding span `0` to `1` along each axis from the top-left corner (`x: 0, y: 0`) to the bottom-right corner (`x: 1, y: 1`). Multiply `x` and `width` by `viewport.width` and `y` and `height` by `viewport.height`. Preserve the viewport aspect ratio when scaling to display size. A normalized box may extend off screen (`x` and `y` in `-1..2`, `width` and `height` positive and at most `2`). Motion keyframe positions share those limits. Cursor samples stay within `0..1`.
- **`1080p`-reference pixels**: Corner radii (`corner_radius`), circular radii (`laser.radius`, `loupe.radius`), stroke widths, blur radii (`filter.blur`, `backdrop_blur`, `"blur"` transitions, `redact.blur`), offsets, and effect HUD dimensions are authored in `1080p`-reference pixels scaled by the full stage's shorter edge: `Math.min(stageWidth, stageHeight) / 1080`. Landscape `1920×1080` and portrait `1080×1920` are native `1:1`; `3840×2160` scales `2×`; visual-bound effects derive the same full-stage reference scale so attaching an effect to a smaller inset visual does not shrink strokes or HUD typography.

Every visual layer belongs to one of two coordinate spaces:

- **`space: "stage"`** *(default)*: Transforms with scheduled `camera[]` pans and zooms.
- **`space: "frame"`**: Stays pinned to the viewport frame (picture-in-picture video, corner logos, and HUD overlays).

## Visual layers (`visuals[]`)

Authors should order `visuals[]` by `start_ms`, then ascending `z`. Draw stage layers first, then unbound stage effects, then frame layers. Within a space, higher `z` values appear above lower ones. Use distinct values when the order matters. Draw a bound effect immediately above its layer. Intervals **may overlap** across layers to compose crossfades, vector callouts over HTML views, watermarks, split screens, and circular picture-in-picture video.

```json
{
  "id": "intro",
  "kind": "svg",
  "src": "assets/intro.svg",
  "title": "Explore WebVideo",
  "start_ms": 0,
  "end_ms": 5000
}
```

### Shared layer properties

All visual kinds accept the following fields. Fitting and cropping apply to media with intrinsic dimensions.

| Field | Default | Meaning |
| --- | --- | --- |
| `id`, `start_ms`, `end_ms` | *(required)* | Unique layer ID and active half-open interval `[start_ms, end_ms)`. |
| `title` | — | Optional human-readable label. |
| `box` | `{ x: 0, y: 0, width: 1, height: 1 }` | Normalized placement box inside the viewport. |
| `z` | `0` | Stacking order within the layer's `space`. |
| `space` | `"stage"` | `"stage"` (follows camera) or `"frame"` (pinned to frame). |
| `opacity` | `1` | Layer opacity (`0..1`). |
| `fit` | `"contain"` | Media fitting mode (`"contain"` or `"cover"`). HTML reflows inside the box by default. For predictable HTML sizing, use responsive styles in the view. |
| `crop` | — | Normalized source crop `{ x, y, width, height }` (`0..1` of intrinsic source dimensions) sliced in intrinsic UV coordinates prior to `fit`, so the cropped sub-rectangle fits inside `box` using its own cropped aspect ratio without slicing letterbox bars. |
| `corner_radius` | `0` | Rounded-rectangle corner radius in `1080p`-reference pixels (`>= 0`, scaled by `Math.min(stageWidth, stageHeight) / 1080` and clamped by CSS `border-radius` to half the box's shorter edge). |
| `shadow` | `false` | Drop shadow for inset or picture-in-picture boxes. |
| `background` | — | CSS hex backdrop fill behind transparent content. |
| `blend` | `"normal"` | CSS compositing blend mode (`"normal"`, `"multiply"`, `"screen"`, `"overlay"`, `"darken"`, `"lighten"`, `"plus-lighter"`). |
| `filter` | — | CSS visual filter object (`{ blur, brightness, contrast, saturate, grayscale }`; `blur` in `1080p`-reference pixels, multipliers default to `1`, `grayscale` in `0..1`). |
| `backdrop_blur` | — | Backdrop blur radius in `1080p`-reference pixels (`backdrop-filter: blur(...)`) for frosted-glass callout and HUD layers. |
| `mask` | — | Layer alpha mask mapped to CSS `mask-image`: `{ kind: "radial", cx, cy, inner, outer, invert }`, `{ kind: "linear", angle_deg, start, end, invert }`, or `{ kind: "svg", src }`. |
| `parent` | — | ID of another visual in the same `space`; inherits the parent's evaluated translation, scale, and rotation offset without duplicating keyframes. Parent cycles and cross-space parents are invalid. |
| `enter`, `exit` | — | Layer transitions (`kind`: `"fade"`, `"scale"`, `"slide-up"`, `"slide-down"`, `"slide-left"`, `"slide-right"`, `"wipe-right"`, `"wipe-left"`, `"wipe-down"`, `"wipe-up"`, `"blur"`; `duration_ms`; optional `easing` defaulting to `"ease-out"` on `enter` and `"ease-in"` on `exit`). |
| `motion` | — | Keyframed layout and path animation (`interpolation`: `"linear"` or Catmull-Rom `"smooth"`, `keyframes[]` with `at_ms`, `box`, `x`, `y`, `crop`, `corner_radius`, `opacity`, `scale`, `rotation_deg`, `blur`, `easing`). |
| `meta` | — | Optional freeform JSON object ignored by conforming players. |

`easing` across `motion.keyframes[]`, `camera[]`, and `enter` / `exit` accepts `"linear"`, `"ease-in"`, `"ease-out"`, `"ease-in-out"`, `"spring"` (normalized under-damped spring curve), or a 4-number CSS cubic-bezier tuple `[x1, y1, x2, y2]` (`0 <= x1, x2 <= 1`).

### Motion and transition evaluation

Sort keyframes by `at_ms`. Initialize the box, crop, opacity, `corner_radius`, and `blur` from the layer, scale to `1` and rotation to `0`. Each keyframe inherits omitted values from the previous one. A complete `box` takes precedence over `x` and `y`. Hold the first and last states outside the keyframe span.

Use the destination keyframe’s easing (default `linear`). Interpolate numeric values linearly after easing. With `smooth` and at least three keyframes, interpolate `box.x` and `box.y` with uniform Catmull-Rom splines (linearly interpolating `width`, `height`, `crop`, `corner_radius`, `opacity`, `scale`, `rotation_deg`, and `blur`), using clamped endpoint phantom control points (`p0 = p1` on the first segment, `p3 = p2` on the last segment):

```text
catmullRom(p0, p1, p2, p3, t) = 0.5 * (
  2*p1
  + (-p0 + p2)*t
  + (2*p0 - 5*p1 + 4*p2 - p3)*t^2
  + (-p0 + 3*p1 - 3*p2 + p3)*t^3
)
```

Rotate and scale child centers around the parent’s original center in pixel coordinates, then translate to its current center.

For clamped progress `x = clamp(t, 0, 1)`, easing functions evaluate as:

- `linear`: `f(x) = x`
- `ease-in`: `f(x) = x^3`
- `ease-out`: `f(x) = 1 - (1 - x)^3`
- `ease-in-out`: `f(x) = 4*x^3` for `x < 0.5`, else `1 - (-2*x + 2)^3 / 2`
- `spring`: normalized underdamped harmonic oscillator with damping ratio `zeta = 0.65`, natural angular frequency `omega_n = 10`, and damped frequency `omega_d = omega_n * sqrt(1 - zeta^2)`:
  - `g(x) = 1 - exp(-zeta * omega_n * x) * (cos(omega_d * x) + (zeta * omega_n / omega_d) * sin(omega_d * x))`
  - `f(0) = 0`, `f(1) = 1`, and `f(x) = g(x) / g(1)` for `0 < x < 1`
- Cubic Bézier `[x1, y1, x2, y2]` (`0 <= x1, x2 <= 1`): `f(0) = 0`, `f(1) = 1`; for `0 < x < 1`, solve `B_x(u) = 3*(1 - u)^2*u*x1 + 3*(1 - u)*u^2*x2 + u^3 = x` for `u` in `[0, 1]` and return `B_y(u) = 3*(1 - u)^2*u*y1 + 3*(1 - u)*u^2*y2 + u^3` (returning `x` directly when `x1 === y1 && x2 === y2`).

For entry, ease elapsed time divided by transition duration. For exit, ease remaining time divided by duration. Zero duration skips the transition. Apply both when they overlap. Each transition except a wipe multiplies opacity by the eased fraction clamped to `0..1`.

- `scale` multiplies size by `0.92 + 0.08 × fraction`.
- Slides travel 6% of the viewport along the named axis, into position on entry and away on exit.
- Wipes expose or conceal the layer along the named direction. Blur adds up to `24` `1080p`-reference pixels (scaled by `Math.min(stageWidth, stageHeight) / 1080`) at the transparent end.
- Radial masks default to center `(0.5, 0.5)` and stops 0.4 and 0.7. Linear masks default to 180 degrees and stops 0 and 1. Both start opaque and end transparent unless inverted.

### Visual primitives

| `kind` | Payload | Behavior |
| --- | --- | --- |
| **`html`** | `src`, optional `view`, `steps: [{ at_ms, step }]`, `media: [{ target, segments }]`, `interactive_on_pause` (default `true`) | Renders an external HTML document in a pooled `<iframe>`. `src` must resolve to an `http:` or `https:` URL on the declaring manifest’s own origin (non-HTTP(S) schemes and cross-origin HTML URLs are ignored). Give each distinct HTML app its own subfolder (e.g. `views/main/index.html`) so relative assets stay isolated. Consecutive non-overlapping layers sharing `src` reuse one kept-alive iframe; overlapping layers allocate separate pooled iframes. When paused and `interactive_on_pause` is not `false`, pointer events pass into the iframe for text selection and inspection. |
| **`svg`** | `src` | Renders a vector `.svg` graphic at display resolution. |
| **`image`** | `src` **or** `frames: [{ at_ms, src }]` | Renders a single raster image (`PNG`, `JPEG`, `WebP`, `AVIF`, `GIF`) or a timed frame sequence where seeking picks the latest frame with `at_ms <= t`. |
| **`video`** | `src`, optional `segments[]`, `muted`, `volume` | Renders an `MP4` or `WebM` video layer from a relative path or direct external `https://` media URL (requiring HTTP `Range` / `206 Partial Content` support for seeking, `cuts[]`, and `segments[]`). Conforming players support at least three simultaneously active video layers, pause master-clock advancement while an active playing video buffers so playback does not drift ahead of a stalling remote file, and surface clear load/network errors when a video fails to load. If `segments[]` is provided, each segment specifies `{ start_ms, end_ms, trim_start_ms?, rate?, muted?, volume? }`; gaps before, between, or after segments freeze-hold on the nearest video frame. |
| **`webvideo`** | `src`, optional `cut`, `lang`, `segments[]`, `muted`, `volume`, `music` (default `false`) | Composes another WebVideo manifest stage-only (no nested transport chrome, Companion panel, or captions) clipped inside the layer's `box` on the shared master clock. Relative paths in the child resolve against the child manifest URL, child `camera[]` transforms only the child's `space: "stage"` group, and child `space: "frame"` pins to `box`. Timing follows `segments[]` (or plays from `0` at `1x` when omitted) and maps across resolved `cut` intervals when `cut` is set. Child audio routes into the shared Web Audio bus scaled by `volume` (or `0` when `muted`), active unmuted child `speech` clips duck parent `kind: "music"` clips, and child `kind: "music"` playback defaults to `false` unless `music: true`. Because nested stages have no Companion panel, `reveal` actions inside a child manifest are suppressed and any child pause left with zero usable actions is skipped. Players enforce a maximum nesting depth of `2`. When a nested manifest's canonical URL already appears in its ancestor chain (`A -> A` or `A -> B -> A`), it mounts once as a leaf stage whose own `kind: "webvideo"` layers (and interactions bound to them) are omitted, preventing infinite recursion while permitting self-referential previews. |

### Media clocks

Without segments, playback starts at source time zero when the layer begins. Otherwise sort segments by start time and use the first active segment. Source time in milliseconds equals `trim_start_ms + (t − start_ms) × rate`, with defaults 0 and 1. Segment mute and volume override layer defaults. In a gap, pause and mute the media and hold the nearest source boundary: before the first segment use its start, after the last use its end, and between two segments use whichever boundary (`prev.end_ms` vs `next.start_ms`) is closer (breaking exact midpoint ties in favor of the preceding segment's end).

For a nested cut, map source time across the cut's resolved segment intervals in chronological order, skipping excluded time. A child seek or navigation maps back through the cut and segments to the parent clock when reachable, preserving any choice `id`. Hold the last frame after child playback ends. The root has depth 0. Depth 2 permits a child and grandchild.

## HTML view bridge protocol (`postMessage`)

Players communicate with `kind: "html"` iframes using framework-neutral `postMessage` events. Players **must** match `event.source === iframe.contentWindow` so concurrent HTML layers never cross-talk.

| Direction | `data.type` | Payload | Purpose |
| --- | --- | --- | --- |
| Player → HTML | `webvideo:step` | `{ view, step, seek, elapsedMs, playing, rate, muted, media }` | Sent on view/step changes and every rendered frame while active to drive deterministic `elapsedMs` animations and sync embedded `<video>` segments. |
| Player → HTML | `webvideo:context` | `{ lang?, durationMs, cutDurationMs?, chapterId?, cutId?, theme, accent?, captionsEnabled, reducedMotion, interactive, nested, manifestUrl?, shareUrl? }` | Low-frequency read-only runtime context sent on view mount/reuse and whenever any context field changes. |
| HTML → Player | `webvideo:applied` | `{ view, step }` | Confirms async view/step mount completed. |
| Player → HTML | `webvideo:measure` | `{ requestId, view, step, targets }` | Requests normalized bounding boxes for semantic selectors inside the view. |
| HTML → Player | `webvideo:geometry` | `{ requestId, geometry }` | Returns measured boxes (`{ box, boxes, words }`) for same- and cross-origin views after `document.fonts.ready`. |
| HTML → Player | `webvideo:navigate` | `{ view, step }` | Aligns the player timeline when a viewer navigates a paused HTML view. |
| HTML → Player | `webvideo:key` | `{ key, code }` | Forwards player keyboard shortcuts (`Space`, `[`, `]`, `T`, `F`, `/`). |

The following rules define the message payloads.

- `view` and `step` may be strings or numbers and may be absent. Use the latest scheduled step at or before the current time, or step 0 when there is no schedule. `elapsedMs` is time on the containing manifest’s clock. `seek`, `playing` and `muted` are booleans. `rate` is the playback multiplier. The keyboard `code` is optional.
- Optional `media[]` entries carry `{ target, active, timeMs, playing, rate, muted, volume }`. Match the target string to the media element. `timeMs` is source time in milliseconds. A gap sets `active` and `playing` to false.
- `webvideo:context` is an optional, low-frequency read-only message delivered on view mount or pooled-iframe reuse (before the first `webvideo:step` when loaded) and whenever any field changes—never redundantly on steady frames. `durationMs` is always the declaring manifest’s source duration (`manifest.duration_ms`) in milliseconds, matching the source clock of `webvideo:step.elapsedMs` so `elapsedMs <= durationMs` holds even during active cuts that skip early segments; optional `cutDurationMs` is included whenever an active cut is selected (`cutId` is set) to report the active cut’s projected duration in milliseconds. `lang`, `chapterId`, and `cutId` reflect the declaring manifest’s active language, chapter (using half-open `[start_ms, end_ms)` containment, omitted when no chapter is active), and cut (omitted when unset); `theme` is `"dark"` or `"light"`; optional `accent` is a `#rrggbb` hex color; `captionsEnabled`, `reducedMotion`, `interactive`, and `nested` (`depth > 0`) are booleans. `manifestUrl` is the declaring manifest’s sanitized HTTP(S) URL (`origin + pathname`, without query, fragment, or credentials) included only when its origin matches the HTML view’s verified expected origin and delivery is not wildcard/opaque. `shareUrl` is a clean playable page URL built strictly from the player page’s `origin + pathname` plus only safe playback parameters (`cut`, `lang`)—stripping embed-only flags (`embed`, `controls`) and all unrecognized query parameters—and is omitted when the player or view runs on an opaque origin (including sandboxed HTTP(S) frames without `allow-same-origin`), when the player page’s origin differs from the HTML view’s origin, when playback relies on a `?url=` manifest selector differing from the page’s default bundle, or when the deployment or offline export opts out. Players must never expose the outer embedding host page URL, arbitrary query parameters, cookies, or user-specific state. HTML views must remain deterministic when `webvideo:context` is absent or optional fields such as `shareUrl` are omitted.
- Each measurement request carries a string `requestId` and `targets: [{ id, target }]`. Echo the request ID and key the `geometry` object by the supplied opaque target IDs. Each value may include `box`, `boxes[]` and `words[]` normalized to the view. Omit unresolved targets. Pair each reply with its request.
- An HTML view can use `selector`, `text` and the optional nonnegative `occurrence` index to locate a target. For effects, use measured boxes when available, then explicit `boxes`, then `box`. Cameras accept strictly `target: { box: NormalizedBox }` (omitting `target` frames the whole stage). Interactions use `point` (defaulting to center when omitted), `visual` attachment, or `target: EffectTarget` on `hotspot`.
- **Target-origin scoping, opaque sandboxes, and `redact` target protection**: When an HTML view iframe is not sandboxed to an opaque origin and has a concrete HTTP(S) expected origin, players must post `webvideo:context`, `webvideo:step`, and `webvideo:measure` strictly to that expected origin (never `'*'`). When an iframe runs in an opaque `'null'` origin (for example, sandboxed without `allow-same-origin`), players deliver `webvideo:context` (with `manifestUrl` and `shareUrl` omitted) and `webvideo:step` via `'*'`, and must **exclude any `redact`-originating measurement targets** (`selector` / `text`) whenever posting `webvideo:measure` to `'*'` so sensitive redaction search strings never leak over wildcard `postMessage` (falling back cleanly to static `box` / `boxes` on opaque views). Cross-origin sandboxed HTML view iframes must not include `allow-popups-to-escape-sandbox`.
- **Bridge verification and scoping**: Players verify the sending window (`event.source === iframe.contentWindow`), the expected view origin when available (allowing opaque `'null'` origins when iframe sandboxing omits `allow-same-origin`), message shape, and payload bounds (such as finite normalized boxes and documented shortcut keys). Players ignore `webvideo:navigate` and `webvideo:key` messages from inactive views, scope `webvideo:geometry` replies to the active `requestId`, view, step, and requested target IDs, and retire pending measurement requests on frame reuse, iframe navigation, and stage teardown. When resolving `webvideo:navigate`, players prefer the currently assigned visual when its `view` matches `nav.view` (searching other `kind: "html"` visuals sharing `src` and `view` only when `nav.view` targets a different view), matching strict `step === nav.step` before string-coerced fallback.

Static HTML pages without JavaScript work automatically: the player reveals the iframe after `load` and a short fallback timeout if no `webvideo:applied` message arrives. Animated HTML views must drive motion deterministically from `elapsedMs` (rather than wall-clock CSS transitions or timers) so pause, scrubbing, and playback-rate changes remain synchronized, and must await `document.fonts.ready` before replying to `webvideo:measure`. Players re-request measurements when the active view/step changes, when the stage resizes, when `webvideo:applied` arrives, or when same-origin iframe fonts finish loading—with `webvideo:applied` and `document.fonts.ready` forcing a fresh request that supersedes any premature in-flight pre-apply measurement request.

### Offline frame-capture (`settleFrame`) contract

During deterministic offline frame capture (`settleFrame(nowMs)`), players use a two-level settle state for active `kind: "html"` views:

- `webvideo:step` delivers `playing: true` (and disables interactive-on-pause pointer hit-testing) so HTML views render their active playback visuals rather than paused interactive HUDs or idle prompts.
- Any embedded `media[]` entries in that `webvideo:step` carry `playing: false` with the exact source timestamp `timeMs`, so embedded `<video>` elements hold frame-locked at `timeMs` rather than advancing asynchronously during capture.
- When a view or step changes, the settle barrier awaits `webvideo:applied` (bounded by a fallback timeout for static HTML pages) and any resulting `webvideo:geometry` replies before painting. On steady frames where neither view nor step changed, any same-origin `postMessage` queue flush ping used to guarantee FIFO `webvideo:step` processing before paint must be scoped to the view’s resolved target origin (never unconditional `'*'`).

## Host ↔ player embed bridge protocol (`postMessage`)

When a player document runs inside an embedding host `<iframe>` (such as `<webvideo-player>`), host and player communicate over a narrow, validated `postMessage` protocol completely separate from the HTML view bridge above.

### Host → Player commands (`webvideo:cmd`)

All host commands use the envelope `{ type: "webvideo:cmd", command, ... }`:

| `command` | Payload fields | Semantics |
| --- | --- | --- |
| `play`, `pause`, `restart` | *(none)* | Start playback, pause playback, or restart from the start of the active cut. |
| `seek` | `ms` (finite number `>= 0`) | Seek deterministically to `ms` on the master clock. |
| `setRate` | `rate` (finite number in `0.25..4`) | Set the playback speed multiplier. |
| `setMuted` | `muted` (`boolean`) | Mute or unmute master audio. |
| `setVolume` | `volume` (finite number in `0..1`) | Set master audio volume. |
| `setChapter` | `chapterId` (string, `<= 256` chars) | Jump to a chapter by `chapters[].id`. |
| `setCut` | `cutId` (string, `<= 256` chars) | Select a named cut (`""` restores the full timeline). |
| `setLang` | `lang` (string, `<= 256` chars) | Switch to a localized manifest (`locales[].lang`). |
| `setPanel` | `open` (`boolean`) | Open or close the Companion panel when available. |
| `reveal` | Exactly one of `tab` (`"transcript" \| "chapters" \| "notes" \| "links"`), `chapter`, `note`, or `link` (non-empty string, `<= 256` chars) | Open the Companion panel and surface the requested tab or item. |
| `setAppearance` | At least one of `theme` (`"dark" \| "light" \| null`, where `null` resets to `"dark"`) or `accent` (string `<= 32` chars or `null`) | Update player theme or accent color live without reloading the iframe. |

Host wrappers queue commands issued before `webvideo:ready` and flush them in order once the active frame emits `webvideo:ready` (clearing queued commands if the iframe reloads). Host wrappers post `webvideo:cmd` to the iframe’s resolved HTTP(S) origin when known (falling back to `'*'` only when no concrete origin is available).

### Player → Host events (`webvideo:<event>`)

Embedded players emit `{ type: "webvideo:<event>", detail }` to `window.parent` scoped to the embedding ancestor origin when available (`location.ancestorOrigins[0]` when non-`'null'`, otherwise `'*'`). The canonical state snapshot `WebVideoPlayerState` carries `{ status, pauseReason?, elapsedMs, durationMs, chapterId?, cutId?, lang?, rate, muted, panelOpen?, autoOpenCompanion? }`, where `rate` is the playback speed multiplier. Cut (`cutId`), locale (`lang`), and Companion (`panelOpen`, `autoOpenCompanion`) changes are reported through `webvideo:state`.

| `data.type` | `detail` payload | When emitted |
| --- | --- | --- |
| `webvideo:ready` | `WebVideoPlayerState` | Initial playable state and manifest metadata are ready. |
| `webvideo:state` | `WebVideoPlayerState` | Playback `status` (`"ready" \| "playing" \| "buffering" \| "paused"` with optional `pauseReason: "user" \| "interaction" \| "ended"`), `rate`, `muted`, `cutId`, `lang`, `panelOpen`, or `autoOpenCompanion` changed. |
| `webvideo:chapter` | `{ chapterId, index, title, startMs }` | Active chapter changed. |
| `webvideo:copy` | `{ chapterId, kind, label, language? }` | Viewer copied a Companion note, code, or terminal card. |
| `webvideo:link` | `{ source: "companion" \| "stage", label, url, chapterId? \| interactionId? }` | Viewer activated a Companion link or stage `url` action. |
| `webvideo:interaction` | `{ id, kind, label, action, choice?, choiceId? }` | Viewer activated a stage `cta`, `hotspot`, or `choice`. |
| `webvideo:fullscreen` | `{ active: boolean }` | Player entered or exited viewport-filling fullscreen fallback. |
| `webvideo:ended` | `{ elapsedMs }` | Playback reached the end of the timeline or active cut. |
| `webvideo:error` | `{ message }` or `{ message, visualId, src }` | Fatal manifest/locale load error or non-fatal `kind: "video"` media error (`src` sanitized of query strings and credentials). |

### Origin verification and session gating

- **Player side**: Players accept `webvideo:cmd` only when embedded (`window.parent !== window`), `event.source === window.parent`, and `event.origin` matches the embedding ancestor origin when known (allowing opaque `'null'` origins when sandboxed without `allow-same-origin`). Unknown commands and out-of-range payloads are silently ignored. Nested `kind: "html"` iframes cannot issue `webvideo:cmd`.
- **Host side**: Embedding hosts accept only the nine documented `webvideo:*` event types from `event.source === iframe.contentWindow` matching the expected player origin (allowing opaque `'null'` origins when sandboxed without `allow-same-origin`). Non-`ready`/`error` events arriving before the active frame emits `webvideo:ready` are ignored, and host state caches merge only validated `WebVideoPlayerState` fields.

## Audio, music ducking, and captions

- **`audio[]`**: All timeline audio clips (`id`, `kind: "speech" | "sfx" | "music"` defaulting to `"speech"`, `src`, optional `duration_ms`, optional `trim_start_ms`, `volume`, `fade_in_ms`, `fade_out_ms`, `pan` in `-1..1` for left-to-right stereo placement, `gain: [{ at_ms, value }]` keyframed automation envelope on the master clock, optional `loop`):
  - **`speech` and `sfx`** require `start_ms` and `end_ms` (`0 <= start_ms < end_ms`), make `duration_ms` optional (falling back to `end_ms - start_ms` / decoded media duration), default `loop` to `false`, and accept optional `speaker` and `text`.
  - **`music`** makes `start_ms` optional (default `0`) and `end_ms` optional (default `manifest.duration_ms`), requires `duration_ms` only when `end_ms` is omitted, defaults `loop` to `true`, and accepts optional **`ducking`** (`{ gain, attack_ms?, release_ms? }`) and optional **`continue_on_pause`** (`boolean`, default `false`). Multiple `kind: "music"` clips may be scheduled for multi-act or branch-specific background scores.
- **`captions[]`**: Multi-language subtitle tracks (`lang`, `label`, optional `default`, `src`, `cues: [{ index?, start_ms, end_ms, text, speaker? }]`) sharing the master clock. Each track must supply at least one of `src` or `cues`.

The clip interval `[start_ms, end_ms)` controls playback on the master clock. `duration_ms` describes the source duration. Begin at `trim_start_ms` (default 0); when `loop` is `true`, wrap the source buffer offset modulo `(bufferDuration - trim_start_ms)` starting from `trim_start_ms`. Multiply volume (default 1) by the linearly interpolated gain envelope and linear fade factors (`fade_in_ms` from `start_ms`, `fade_out_ms` before `end_ms`), clamping the result to `0..2`. Hold endpoint gains outside the keyframes. Pan defaults to center.

For `kind: "music"` clips with `ducking`, ducking starts `attack_ms` before audible speech (default 180 ms), reaches `gain` at speech onset and recovers over `release_ms` (default 420 ms). Use the lowest factor for overlapping windows. Speech clips with `volume <= 0` or an all-zero `gain[]` envelope, as well as muted child segments, contribute no ducking windows on either root or nested timelines. When a cut is active, intersect/clip all speech ducking windows (including projected nested child speech windows) against the active cut intervals so `speech` clips inside skipped cut intervals never duck active background music near cut boundaries in live playback or offline audio bounce.

### Music during interaction pauses (`continue_on_pause`)

- **Normative semantics**: `continue_on_pause: true` applies only to active `kind: "music"` clips during scheduled interaction pauses (`pause: "start" | "end"`). While paused on an interaction, the clip continues playing at pause/ducked gain (`(ducking.gain ?? 1)` multiplied by the clip's evaluated volume, fades, and gain automation at the paused `elapsedMs`), honors `loop: false` (stopping naturally if a non-looping source reaches its end), and stops immediately on manual user pause, mute, music-mute, or seek. Upon resuming playback or seeking to any timestamp `t`, conforming players must deterministically recover to the master-clock buffer offset `f(t)` so seeking to `t` always reproduces the exact master-clock audio state.
- **Reference-player transition convention**: To avoid audible clicks when recovering from a drifted interaction-pause offset back onto the master clock, the reference player performs a short (~150 ms) equal-power Web Audio crossfade on resume.

Use the first default caption track or the first track if none is marked. When a track provides non-empty inline `cues[]`, those cues take precedence; otherwise players fetch and parse the relative WebVTT file referenced by `src` against the active manifest URL. Display the first active cue matching `start_ms <= t < end_ms` as text.

## Stage camera and vector effects

- **`camera[]`**: Scheduled pans and zooms (`id`, `start_ms`, `end_ms`, optional `visual`, optional `target: { box: NormalizedBox }`, `padding`, `transition_ms`, `easing`) applied to all `space: "stage"` layers. `camera[].target` accepts strictly `{ box: NormalizedBox }` (`selector`, `text`, and `boxes` are rejected at schema validation). When `visual` is set alongside `target.box`, `target.box` is projected through the target visual's active `box`, offset, `scale`, and `rotation_deg` by computing the stage-space axis-aligned bounding box of its 4 transformed corners around the visual's center. Each move eases in over `transition_ms` from `start_ms` and holds its target framing until `end_ms` (add a full-stage `{ box: { x: 0, y: 0, width: 1, height: 1 } }` camera move to explicitly ease back out). When a camera move starts immediately at or overlaps the preceding move's `end_ms`, it interpolates smoothly from the outgoing camera's resolved `{ scale, tx, ty }` over `transition_ms` instead of snapping back to `1x`.

  The default transition lasts 350 ms with `ease-in-out` easing. Given resolved target box `{ x, y, width, height }` and padding `padX = padding.x ?? 0.04`, `padY = padding.y ?? 0.04`, target framing computes:

  ```text
  paddedW = clamp(width + 2 * padX, 0.08, 1)
  paddedH = clamp(height + 2 * padY, 0.08, 1)
  scale   = clamp(min(1 / paddedW, 1 / paddedH), 1, 6)
  cx      = clamp(x + width / 2, 0, 1)
  cy      = clamp(y + height / 2, 0, 1)
  maxPan  = (scale - 1) / (2 * scale)
  tx      = clamp(0.5 - cx, -maxPan, maxPan)
  ty      = clamp(0.5 - cy, -maxPan, maxPan)
  ```

  During the transition window `[start_ms, start_ms + transition_ms)`, interpolate `from -> target` with eased `weight = applyEasing((t - start_ms) / transition_ms, easing)` (`from` is `{ scale: 1, tx: 0, ty: 0 }` unless an earlier move satisfies `prev.start_ms <= move.start_ms <= prev.end_ms`, in which case `from` is that move evaluated at `move.start_ms`), computing `scale = clamp(lerp(from.scale, target.scale, weight), 1, 6)`, recomputing `maxPan = (scale - 1) / (2 * scale)` at the interpolated `scale`, and re-clamping `tx = clamp(lerp(from.tx, target.tx, weight), -maxPan, maxPan)` and `ty = clamp(lerp(from.ty, target.ty, weight), -maxPan, maxPan)`. The latest started active move wins, with later document order breaking ties.
- **`EffectTarget`**: Targets a normalized `box`, multi-rect `boxes[]`, semantic CSS `selector`, or visible `text` with optional `occurrence` (combining `selector`/`text` with fallback `box`/`boxes` so live HTML views re-measure dynamically while static or cross-origin layers fall back cleanly). **`EffectEndpoint`** (used by `arrow`, `cursor`, and `dimension`) is either normalized coordinates `{ x, y }` or `{ target: EffectTarget, anchor? }`, and **`EffectPoint`** (used by `laser` and `loupe`) extends `EffectEndpoint` with optional `dwell_ms`.
- **`effects[]`**: Time-resolved vector attention overlays sharing `id`, `kind`, `start_ms`, `end_ms`, and optional `visual`, `in_ms`, `out_ms`:
  - **`highlight`** requires `target`, `color` and `opacity`. Optional fields are `blend`, `padding`, `corner_radius`, `bottom_border: { color, opacity?, height? }` and `words[]`. Border height is a fraction of canvas height, default 0.004. Border opacity defaults to 0.95.
  - **`underline`** requires `target`, `color`, `opacity` and `width`. Optional fields are `blend`, `style` (`solid` or `dashed`), `offset` (default `4.5`) and `words[]`. Word timing drives the wipe.
  - **`spotlight`** requires `targets[]` and `opacity`. Optional fields are `shape` (`rounded-rect` or `ellipse`), `padding`, `corner_radius` (default `21`), `softness` and `color`.
  - **`laser`** requires `points[]`, `color`, `opacity` and circular `radius`. Each point has `{ x, y }` or `{ target, anchor? }` and optional `dwell_ms` (hold duration at that point). Individual points have no `at_ms` field. Remaining duration (`end_ms - start_ms - sum(dwell_ms)`) is split evenly across the travel segments between points, and both head and trail sample this schedule; if total `dwell_ms` meets or exceeds the effect duration, holds scale proportionally to fit with zero travel time. Optional fields are `glow` (default `21`), `trail_ms` and `interpolation` (`linear` or `smooth`).
  - **`arrow`** requires `from` and `to` endpoints, `color`, `opacity` and `width`. Optional `curve` offsets the quadratic control point perpendicular to the line by a fraction of its length. Optional `draw_ms` (`>= 0`) progressively reveals the shaft and arrowhead from `from` to `to` over `[start_ms, start_ms + draw_ms)` (`0` draws immediately; when omitted, defaults to `min(in_ms ?? 320, end_ms - start_ms)`). Optional `flow` (`{ style?: "dots" | "dash" | "pulse", speed?: number, count?: number, color?: HexColor }`) renders deterministic directional packets or marching dashes along the path as a pure function of `elapsedMs - start_ms` (`style` defaults to `"dots"`, `speed` defaults to `1` path length per second, `count` defaults to `3`, and `color` defaults to the arrow `color`).
  - **`stamp`** requires `target` and `color`. Optional fields are `anchor`, `icon: "check" | "cross" | "warning" | "star" | "info" | "arrow-right"`, `text`, `background`, `opacity`, `scale`, `rotation_deg`, `motion: "fade" | "pop"`.
  - **`cursor`** requires non-empty `samples[]`. Each sample requires `at_ms` plus either normalized `{ x, y }` or `{ target: EffectTarget, anchor? }`, and optionally `click: true` and `click_duration_ms` (default 450 ms) to trigger an inline click ripple at that waypoint. Optional `color` applies to the pointer and click rings. Pointer motion interpolates deterministically from `elapsedMs` between resolved sample positions (using live `webvideo:measure` geometry when available and falling back to `target.box` / `target.boxes`).
  - **`outline`** requires `target`, `color`, `opacity` and `width`. Draws a crisp undimmed border around the target without tinting the interior or darkening the stage. Optional fields are `style: "solid" | "dashed" | "brackets"` (default `"solid"`), `shape: "rounded-rect" | "ellipse"` (default `"rounded-rect"`), `corner_radius` (default `12`), `padding` (default `{ x: 0.008, y: 0.008 }`), and `draw_ms` (`>= 0`, progressive perimeter draw-on over `[start_ms, start_ms + draw_ms)`).
  - **`callout`** requires `target` and at least one of non-empty `title` or `text`. Renders a theme-aware coachmark card connected by a vector leader line to the target anchor, flipped and clamped inside bounds without intercepting pointer events. Optional fields are `anchor` (default `"center"`), `badge`, `placement: "auto" | "top" | "bottom" | "left" | "right"` (default `"auto"`), `offset` (default `42`), `max_width` (default `420`), `color`, `background`, and `opacity` (default 1).
  - **`redact`** requires non-empty `targets[]`. Masks sensitive DOM elements or regions deterministically across layouts, resizes, camera moves, and interactive pauses. Optional fields are `mode: "blur" | "solid" | "pattern"` (default `"blur"`, where `"pattern"` renders an opaque deterministic mosaic pattern rather than sampling underlying pixels), `blur` (default `18` in `1080p`-reference pixels), `color` (default `"#0f172a"`), `label` (optional centered text such as `"REDACTED"`), `padding` (default `{ x: 0.004, y: 0.004 }`), `corner_radius` (default `9`), and `opacity` (default 1). `in_ms` and `out_ms` default to `0` so masked regions apply immediately without a translucent fade-in; when a `selector` or `text` target also supplies a fallback `box`/`boxes`, the fallback mask applies immediately until `webvideo:geometry` arrives. `redact` respects authored `effects[]` z-order relative to sibling effects on the same target surface, while `loupe` continues to mask active `redact` regions so magnification never exposes redacted content.
  - **`keys`** requires either `keys: string[]` (single chord) or `steps: [{ at_ms?, keys: string[], label? }]` (sequential chords, mutually exclusive with `keys`). Renders a theme-aware vector keycap HUD with deterministic key-press depression derived from `elapsedMs`. When `steps[]` supplies explicit `at_ms` values, timestamps are on the master clock and nothing renders prior to the earliest `at_ms`; when `at_ms` is omitted, `[start_ms, end_ms)` splits evenly across steps. Optional fields are `label`, `target: EffectTarget` with `anchor` (default `"bottom"`), `position: "bottom-center" | "bottom-left" | "bottom-right" | "top-left" | "top-right" | "top-center"` (default `"bottom-center"`), `color`, `background`, `opacity` (default 1), and `scale` (default 1).
  - **`dimension`** requires `color` plus either a single `target: EffectTarget` (with optional `axis: "x" | "y"`, `side: "top" | "bottom" | "left" | "right"`, `offset` defaulting to `27`) or a span between `from` and `to` (`EffectEndpoint`, mutually exclusive with `target`). Renders vector dimension bars, end ticks, optional dashed extension `guide_lines` (default `true`), and either an explicit `label` or an automatic live readout (`unit: "px" | "percent"`, default `"px"` against manifest viewport dimensions). Optional fields are `opacity` (default 0.95) and `width` (default `3`).
  - **`loupe`** requires `zoom` (`1.1..10`) plus either `target: EffectTarget` or `points: EffectPoint[]` (mutually exclusive; `points[]` reuses `laser`'s deterministic dwell/travel schedule with optional `interpolation: "linear" | "smooth"`). Renders an inset magnifier lens without full-stage camera zoom. Optional fields are `shape: "circle" | "rounded-rect"` (default `"circle"`), circular `radius` (default `126`), `size: { width, height }` (normalized `0..1`, for `rounded-rect`), `lens_offset: { x, y }` (draws a focal reticle and leader cone when offset), `border_color` (default `"#38bdf8"`), `border_width` (default `4.5`), and `opacity` (default 1). Normatively samples pixels from `image`, `svg`, and `video` visuals (same-origin or CORS-enabled); for `html` iframes or cross-origin tainted media where browser security prevents canvas pixel reads, renders a deterministic reticle fallback with zoom badge without throwing.

When `visual` is set, coordinates and selectors are local (`0..1`) to that visual's `box`, and the effect composites directly above that visual, inheriting its `z`, `space`, and motion transform. When `visual` is omitted, coordinates are stage-wide (`0..1`) in `space: "stage"`, above stage visuals and below `space: "frame"` layers.

Effect fades default to 180 ms at each end (except `redact`, which defaults to 0 ms at each end for zero-flash masking). Highlight and underline accept `blend` (`source-over` or `darken`) and `words: [{ index, start_ms, end_ms }]`. Each zero-based index addresses a measured word box. Without measured words, reveal the fallback span in proportion to the number of words started.

Padding is `{ x, y }` in fractions of the target canvas. Highlight, redact, outline, and spotlight default to 0.004, 0.004, 0.008, and 0.012 per axis, with `corner_radius` defaults of `9`, `9`, `12`, and `21` respectively. Underline `width` and `offset`, arrow `width`, highlight/spotlight/outline/redact `corner_radius`, outline `width`, callout `offset` and `max_width`, redact `blur`, keys HUD sizing/`scale`, dimension `width` and `offset`, loupe `radius` and `border_width`, and laser `radius` and `glow` all use `1080p`-reference pixels scaled by the full stage's shorter edge (`Math.min(stageWidth, stageHeight) / 1080`). Laser `glow` defaults to `21` and trail duration to `260` ms. Anchors use the 9-value `Anchor` enum: `center`, `top`, `bottom`, `left`, `right`, `top-left`, `top-right`, `bottom-left`, and `bottom-right`. Stamps default to `top-right`, `keys` defaults `anchor` to `bottom`, and other endpoints default to `center`.

### Effect conformance example

Save [the basic example’s SVG](examples/basic/assets/intro.svg) as `assets/intro.svg` beside this `webvideo.json`. The five-second timeline exercises the seven core effects.

```json
{
  "version": 1,
  "viewport": { "width": 1920, "height": 1080 },
  "duration_ms": 5000,
  "visuals": [
    { "id": "intro", "kind": "svg", "src": "assets/intro.svg", "start_ms": 0, "end_ms": 5000 }
  ],
  "effects": [
    {
      "id": "mark", "kind": "highlight", "start_ms": 0, "end_ms": 1000,
      "target": { "box": { "x": 0.1, "y": 0.45, "width": 0.5, "height": 0.1 } },
      "color": "#60a5fa", "opacity": 0.4, "blend": "darken",
      "bottom_border": { "color": "#ffffff", "height": 0.005 },
      "words": [{ "index": 0, "start_ms": 0, "end_ms": 900 }]
    },
    {
      "id": "line", "kind": "underline", "start_ms": 500, "end_ms": 1500,
      "target": { "box": { "x": 0.1, "y": 0.45, "width": 0.5, "height": 0.1 } },
      "color": "#ffffff", "opacity": 1, "width": 4.5,
      "words": [{ "index": 0, "start_ms": 500, "end_ms": 1300 }]
    },
    {
      "id": "focus", "kind": "spotlight", "start_ms": 1000, "end_ms": 2000,
      "targets": [{ "box": { "x": 0.1, "y": 0.45, "width": 0.5, "height": 0.1 } }],
      "opacity": 0.7
    },
    {
      "id": "point", "kind": "laser", "start_ms": 1500, "end_ms": 2500,
      "points": [{ "x": 0.1, "y": 0.5, "dwell_ms": 200 }, { "x": 0.6, "y": 0.5 }],
      "color": "#ff0000", "opacity": 1, "radius": 6, "glow": 18
    },
    {
      "id": "pointer", "kind": "arrow", "start_ms": 2000, "end_ms": 3000,
      "from": { "x": 0.8, "y": 0.3 }, "to": { "x": 0.6, "y": 0.5 },
      "color": "#ffffff", "opacity": 1, "width": 4.5
    },
    {
      "id": "done", "kind": "stamp", "start_ms": 3000, "end_ms": 4000,
      "target": { "box": { "x": 0.1, "y": 0.45, "width": 0.5, "height": 0.1 } },
      "color": "#ffffff", "icon": "check"
    },
    {
      "id": "click", "kind": "cursor", "start_ms": 4000, "end_ms": 5000,
      "samples": [
        { "at_ms": 4000, "x": 0.6, "y": 0.5 },
        { "at_ms": 4300, "x": 0.6, "y": 0.5, "click": true, "click_duration_ms": 350 }
      ]
    }
  ]
}
```

## Chapters, cuts, interactions, Companion cues, and localization

- **`chapters[]`**: Navigation entries (`id`, optional integer `index >= 0`, `title`, `start_ms`, `end_ms`, optional static `thumbnail`, optional `meta`), plus three optional Companion arrays (defaulting to `[]` when omitted). When `index` is omitted, players derive 1-based numbering from array position (`1..N`); explicit values such as `0` allow prologues.
  - `transcript[]`: `{ id, start_ms, end_ms, text, speaker?, words: [{ text, start_ms, end_ms }] }`.
  - `notes[]`: `{ id?, kind: "note", text, label?, copy_text? }` **or** `{ id?, kind: "code" | "terminal", text, label?, language?, copy_text? }` (`language` is disallowed on `"note"`).
  - `links[]`: `{ id?, label, url }`.
- **`cuts[]`**: Named sub-timeline edits (`id`, `label`, `segments[]`) played on the same manifest by skipping excluded intervals. Each entry in `segments[]` is mutually exclusive: either `{ chapter: "<chapter-id>" }` or `{ start_ms, end_ms }` (`0 <= start_ms < end_ms <= duration_ms`). Resolved half-open intervals `[start_ms, end_ms)` must be strictly chronological and non-overlapping (`prev.end_ms <= next.start_ms`). Time-only cuts are valid even when `chapters[]` is omitted. An absent or unknown cut selects the full timeline.
- **`interactions[]`**: Timed stage overlays (`id`, `start_ms`, `end_ms`, `kind: "cta" | "hotspot" | "choice"`, optional `visual`, `pause: "start" | "end"`, `label`, optional `point: { x, y }`, optional `meta`):
  - `hotspot` takes an `action` object and supports two placement modes:
    - **Point hotspot**: set `point: { x, y }` (stage coordinates, or visual-local coordinates when `visual` is also set; defaults to `{ x: 0.5, y: 0.5 }` when `point`, `target`, and `visual` are all omitted). Renders a compact clickable marker with a pointer cursor and an unclipped floating label; future revisions may add optional appearance properties without changing placement.
    - **Element-attached hotspot**: set `target: EffectTarget` (mutually exclusive with `point`; requires `visual` when `target` uses `selector` or `text`) and/or `visual` without `point` to attach to the whole visual or a measured DOM element / normalized box. Tracks the rendered visual or element across motion, scale, rotation, camera transforms, resizing, and fullscreen as a transparent clickable hit surface with a pointer cursor and accessible focus ring (no box border or inner label drawn over the element).
  - `cta` takes an `action` object and optional `point` (and optional `visual`).
  - `choice` takes `choices[]`: `[{ id?, label, action }]` and optional `point` (and optional `visual`).
  - Every `action` is an orthogonal object with at least one property (`minProperties: 1`, `additionalProperties: false`):
    - `playback`: `"resume"` or `"pause"`
    - `seek`: `{ chapter: "<chapter-id>" }` **or** `{ at_ms: <number> }`
    - `reveal`: `{ tab: "transcript" | "chapters" | "notes" | "links" }` **or** `{ chapter: "<chapter-id>" }` **or** `{ note: "<note-id>" }` **or** `{ link: "<link-id>" }`
    - `url`: `"<url>"` (mutually exclusive with `seek` and with `playback: "resume"`)
- **`companion`**: Optional Companion panel defaults and timeline cues (`open`, optional initial target `tab | chapter | note | link`, and `cues: [{ at_ms, open?, tab? | chapter? | note? | link? }]`). Top-level `companion` may specify at most one initial target (`tab: "transcript" | "chapters" | "notes" | "links"`, `chapter`, `note`, or `link`), and each entry in `cues[]` must specify `at_ms >= 0` plus `open` and/or at most one target (`tab`, `chapter`, `note`, or `link`). Every `chapter`, `note`, or `link` ID must resolve within the declaring manifest. `open` (top-level and in `cues[]`) is an advisory presentation hint that players may suppress when automatic Companion opening is disabled by viewer preference or on Companion-less surfaces, while explicit viewer controls and stage `reveal` actions always open the Companion on Companion-capable surfaces.
- **`locales[]`**: Alternate localized manifests (`lang`, `label`, `src`, such as sibling `webvideo.de.json`) sharing neutral `assets/` while keeping each language's own word-locked timing. Keep `locales[]` tables symmetric across sibling localized manifests in the same bundle directory; players also retain and merge resolved locale entries across switches so an asymmetric manifest never drops previously reachable languages or hides the language selector. Keep chapter IDs stable across locales so switching languages inside an active chapter preserves the viewer's relative progress fraction `frac = (elapsedMs - prevChapter.start_ms) / Math.max(1, prevChapter.end_ms - prevChapter.start_ms)` by seeking to `targetChapter.start_ms + frac * (targetChapter.end_ms - targetChapter.start_ms)` (preserving scheduled interaction-pause landing when currently paused at an interaction pause, and respecting active cut intervals). If there is no active chapter, start at zero. An unknown language leaves the current manifest active.

### Cut playback contract

- **Cut-projected scrubber & source clock**: When a cut is active, display the cut's projected elapsed and total duration on the scrubber and time readout (for example, `[5250, 15250)` + `[60000, 90000)` has a `0:40` cut total and shows `0:12 / 0:40` when source `elapsedMs` is `62000`), while keeping all internal actions, host bridge timestamps, `webvideo:step.elapsedMs`, `webvideo:context.durationMs`, and `?t=` links on the source clock (and exposing projected cut duration separately via `webvideo:context.cutDurationMs`).
- **Excluded-interval speech ducking**: Clip speech ducking windows (including projected nested child speech windows) to the active cut intervals so `speech` clips inside skipped cut intervals never duck active background music near cut boundaries in live playback or offline audio bounce.
- **Sub-second `?t=` links**: Preserve millisecond precision in shared `?t=` query values (up to 3 fractional digits trimmed of trailing zeros, e.g. `5300 ms` → `?t=5.3`, `5000 ms` → `?t=5`) and parse fractional `?t=` on load so sub-second cut segments never round outside the cut.
- **Gap seeking, chapter navigation & end hold**: Navigating to a chapter jumps to the first included instant of that chapter within the active cut. Seeks landing inside an excluded gap snap forward to the next included instant; seeks or playback at or beyond the final segment hold the final included visual frame at exact `last.end_ms` (evaluating keyframes, exit transitions, and `webvideo:step.elapsedMs` at `last.end_ms` while excluding items starting at `last.end_ms`).
- **Half-open boundary pauses & cues**: Because intervals `[start_ms, end_ms)` are half-open, an interaction ending at `prevSeg.end_ms` with `pause: "end"` is active through `prevSeg.end_ms - 1` and inactive at `prevSeg.end_ms`. Before jumping across a cut gap, players must process interaction pauses and Companion cues through the last included millisecond (`prevSeg.end_ms - 1`) and skip events strictly inside excluded gaps.

### Interaction & `reveal` semantics

An interaction is visible only during its half-open interval `[start_ms, end_ms)`. Use `pause: "start"` to pause at `start_ms` or `pause: "end"` to pause at `max(start_ms, end_ms - 1)` so the overlay remains visible and actionable even when a frame steps past `end_ms`.

- **Normative `action` & `reveal` semantics**: A standalone `{ reveal }` action opens the Companion (if closed) and surfaces the requested `note`, `link`, `chapter`, or `tab` while preserving playback state (continuing playback when playing, and never auto-resuming when paused). Combine `reveal` with `playback` (`"pause"` or `"resume"`) or `seek` on the same `action` object when activation should also pause, resume (advancing past `end_ms` when resuming from a `pause: "end"` boundary), or seek (`seek` resumes playback unless paired with `playback: "pause"`; `url` always pauses playback before opening the URL). Scheduled reading breaks continue to use `pause: "start" | "end"` on the interaction. Target IDs (`chapter`, `note`, `link`) are scoped strictly to the declaring manifest. When a player surface has no Companion (including nested `kind: "webvideo"` sub-videos and Companion-less embeds), `reveal` is stripped from `action`, and any choice or interaction left with an empty `action` is suppressed (including skipping its `pause`). When a choice has an optional `id`, host `webvideo:interaction` events include `choiceId` alongside `label` and `action`.
- **Hotspot placement & keyboard semantics**: Point `hotspot`s render a compact clickable marker with a pointer cursor and an unclipped floating label; element-attached `hotspot`s (`target: EffectTarget` and/or `visual` without `point`) follow the rendered visual or element across motion, scale, rotation, camera transforms, resizing, and fullscreen as a transparent clickable hit surface with a pointer cursor. Plain `Space` toggles play/pause across player controls (including focused hotspots, choices, transcript entries, and Companion buttons) while preserving native typing in inputs, textareas, selects, editable content, editors, and modal dialogs; `Enter` activates the focused control.
- **Reference-player Companion conventions**: The reference player opens the Companion if closed, clears any active search filter so a query cannot hide the revealed card, switches to the matching tab (`notes` for `note`, `links` for `link`, `chapters` for `chapter`, or the explicit `tab`), scrolls and highlights/focuses the card, renders a stateful `↩ Return` control back to the timestamp where `reveal` was triggered, derives scene-jump chips on note/link/chapter cards from referring `reveal` interactions (`start_ms` + label), and marks interactive chapters in the `Chapters` tab (`✦ Interactive` badge plus clickable nested jump chips for scheduled interactive pauses and `hotspot` / `choice` moments within the active cut).

List Companion cues in chronological order. Each cue changes only the fields it supplies without stealing keyboard focus: continuous playback fires cues in timeline order as playback crosses `at_ms` (skipping cues inside excluded cut intervals, honoring viewer auto-open preferences when `open` is present, and resetting fired cues on automatic loops and replays), while initial load and external timeline seeks deterministically resolve the latest included target cue (`tab`, `chapter`, `note`, or `link`) at or before the target timestamp (falling back to top-level `companion` target defaults) without opening or closing the panel.

## Security and browser permissions

Opening a WebVideo must give its publisher no more access than visiting the publisher’s site directly. Normal browser security policies—including the same-origin policy, CORS, Content Security Policy, iframe embedding restrictions, native permission prompts, and user-gesture requirements—remain in force.

- **Ordinary playback without extra gates**: Conforming players allow `kind: "html"` documents, JavaScript, interactive views, and requests to publisher services under ordinary browser policies. Ordinary playback must not require a WebVideo-specific confirmation dialog, publisher allowlist, or cryptographic signature. Optional integrity fields such as `files[].sha256` and optional tighter viewer or host restrictions do not change this baseline.
- **Resource ownership and manifest authority**: A WebVideo manifest declares timeline structure and references to publisher resources. A manifest cannot grant itself or its views access to another origin’s data, credentials, storage, or embedding-host capabilities beyond what the browser and embedding context already permit.
- **Consistent boundaries across compositions and locales**: Localized manifests (`locales[]`) and nested `kind: "webvideo"` compositions are subject to the same browser origin and permission boundaries as a root manifest. Each manifest is evaluated in its own HTTP(S) origin context: active `kind: "html"` views must stay on the declaring manifest’s own origin (and run with embedding restrictions without transferring host permissions when cross-origin to the player), whereas passive media (`video`, `image`, `svg`, `audio`, `captions`) loads without script execution. Loading a locale or nested video must not transfer player or embedding-host privileges to another publisher, and if a nested child cannot load, the parent’s ordinary audio, captions, seeking, and remaining layers must continue working.
