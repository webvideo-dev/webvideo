---
title: Camera, Effects & Interactions
description: Direct viewer focus with smooth camera-to-camera handoffs, thirteen vector and masking effects, stage interactions and Companion cues.
---

# Camera, effects & interactions

WebVideo separates vector camera moves, vector attention overlays, and interactive navigation from visual assets so they stay crisp at any display DPI.

## Stage camera (`camera[]`)

Camera moves pan and zoom all `space: "stage"` layers. Frame layers stay pinned. Use `target.box` for the reference player. A selector alone leaves the camera at full stage.

```json
"camera": [
  {
    "id": "push",
    "start_ms": 32500,
    "end_ms": 36800,
    "transition_ms": 2650,
    "target": { "box": { "x": 0.52, "y": 0.12, "width": 0.43, "height": 0.46 } },
    "easing": [0.33, 0, 0.2, 1]
  },
  {
    "id": "drift",
    "start_ms": 36800,
    "end_ms": 40500,
    "transition_ms": 2200,
    "target": { "box": { "x": 0.44, "y": 0.22, "width": 0.5, "height": 0.5 } },
    "easing": [0.37, 0, 0.63, 1]
  }
]
```

Each move eases in over `transition_ms` and holds until `end_ms`. When a camera move starts immediately at (or overlaps) the preceding move's `end_ms`, the player smoothly interpolates from the outgoing camera's `{ scale, tx, ty }` instead of snapping back to `1x`.

## Vector attention effects (`effects[]`)

Thirteen built-in vector and masking effects render cleanly at any display DPI without baking overlays into media:

- **`highlight`** — Use `bottom_border.height` for the border and `words[]` entries with `index`, `start_ms` and `end_ms` for word timing.
- **`underline`** — Set `width` and choose `solid` or `dashed`. The same indexed word schedule controls the wipe.
- **`spotlight`** — Supply `targets[]` even for a single cutout. Choose `rounded-rect` or `ellipse`.
- **`laser`** — Set `points[]`, `radius`, `color` and `opacity`. Each point can set `dwell_ms` to hold at that point before moving across the remaining effect duration (both head and trail honor `dwell_ms`).
- **`arrow`** — Curved or straight directional arrow between normalized points or measured target anchors. Set `draw_ms` (`>= 0`) for progressive draw-on from `from` to `to`, and `flow` (`{ style?: "dots" | "dash" | "pulse", speed?, count?, color? }`) for master-clock-locked directional traffic along the path.
- **`stamp`** — Animated callout badge (`fade` or `pop`) with optional icon (`check`, `cross`, `warning`, `star`, `info`, `arrow-right`) and label.
- **`cursor`** — Pointer path and click ripples driven by `samples[]` and optional `clicks[]`. Each sample or click accepts either `{ at_ms, x, y }` or `{ at_ms, target, anchor? }` so paths automatically track live measured elements across layouts and languages. Samples also accept inline `click: true` and `click_duration_ms` (default `450`).
- **`outline`** — Crisp undimmed border (`solid`, `dashed`, or HUD corner `brackets`) in `rounded-rect` or `ellipse` shape around `target`, with optional progressive `draw_ms` wipe. Leaves both the target interior and surrounding context untouched.
- **`callout`** — Theme-aware coachmark card (`title` and/or `text`, optional step `badge`) connected by a vector leader line to `target`, automatically flipped and clamped inside stage bounds without blocking `interactive_on_pause` clicks.
- **`redact`** — Live DOM and region privacy masking over `targets[]` using `mode: "blur"` (`backdrop-filter: blur(...)`), `"solid"` (opaque bar with optional `label`), or `"pixelate"` (deterministic mosaic). Defaults to zero-ms fades and applies fallback `box` immediately before measurement completes.
- **`keys`** — Theme-aware vector keycap HUD for single shortcuts (`keys: ["Cmd", "K"]`) or timed multi-chord sequences (`steps[]`) with an optional localized `label`, placed at a HUD `position` or anchored near a `target`.
- **`dimension`** — Live spacing and measurement guides (`target` with `axis`/`side` or span between `from` and `to`) with dashed extension `guide_lines` and either an explicit `label` or automatic `px`/`percent` readout.
- **`loupe`** — Inset magnifier (`zoom`, `circle` or `rounded-rect`, optional `lens_offset` with leader cone) inspecting a `target` or panning along `points[]` over `image`, `svg`, and `video` layers without zooming the whole stage (renders a clean reticle fallback on `html` iframes and cross-origin media).

See the [core seven-effect conformance example](/spec#effect-conformance-example).

### DOM-targeted cursor and animated flow arrows

Bind `cursor` waypoints and `arrow` endpoints to live HTML selectors (with optional fallback `box` coordinates) to keep product tours and architecture diagrams aligned across responsive breakpoints and localized builds:

```json
{
  "version": 1,
  "viewport": { "width": 1280, "height": 720 },
  "duration_ms": 5000,
  "visuals": [
    { "id": "app", "kind": "html", "src": "views/app.html", "start_ms": 0, "end_ms": 5000 }
  ],
  "effects": [
    {
      "id": "tour-cursor",
      "kind": "cursor",
      "visual": "app",
      "start_ms": 0,
      "end_ms": 2600,
      "color": "#38bdf8",
      "samples": [
        { "at_ms": 0, "x": 0.15, "y": 0.2 },
        {
          "at_ms": 1100,
          "target": {
            "selector": "#deploy-btn",
            "box": { "x": 0.62, "y": 0.54, "width": 0.18, "height": 0.08 }
          },
          "anchor": "center",
          "click": true,
          "click_duration_ms": 400
        },
        {
          "at_ms": 2200,
          "target": { "selector": "#status-pill" },
          "anchor": "center"
        }
      ],
      "clicks": [
        {
          "at_ms": 2250,
          "target": { "selector": "#status-pill" },
          "duration_ms": 380
        }
      ]
    },
    {
      "id": "request-flow",
      "kind": "arrow",
      "visual": "app",
      "start_ms": 2400,
      "end_ms": 5000,
      "from": { "target": { "selector": "#api-gateway" }, "anchor": "right" },
      "to": { "target": { "selector": "#db-primary" }, "anchor": "left" },
      "color": "#38bdf8",
      "opacity": 0.95,
      "width": 3,
      "curve": -0.14,
      "draw_ms": 600,
      "flow": { "style": "pulse", "speed": 1.2, "count": 3, "color": "#f8fafc" }
    }
  ]
}
```

### Outlines, coachmark callouts, and live redaction

Combine `outline` (undimmed framing), `callout` (self-localizing leader-line tooltips), and `redact` (live DOM privacy masks) directly over interactive HTML views:

```json
{
  "version": 1,
  "viewport": { "width": 1280, "height": 720 },
  "duration_ms": 5000,
  "visuals": [
    { "id": "console", "kind": "html", "src": "views/console.html", "start_ms": 0, "end_ms": 5000 }
  ],
  "effects": [
    {
      "id": "mask-secrets",
      "kind": "redact",
      "visual": "console",
      "start_ms": 0,
      "end_ms": 5000,
      "targets": [
        { "selector": ".api-key", "box": { "x": 0.12, "y": 0.68, "width": 0.36, "height": 0.06 } }
      ],
      "mode": "blur",
      "blur": 14,
      "radius": 6
    },
    {
      "id": "frame-region",
      "kind": "outline",
      "visual": "console",
      "start_ms": 400,
      "end_ms": 4600,
      "target": { "selector": "#region-select" },
      "color": "#38bdf8",
      "opacity": 1,
      "width": 3,
      "style": "brackets",
      "draw_ms": 450
    },
    {
      "id": "step-callout",
      "kind": "callout",
      "visual": "console",
      "start_ms": 600,
      "end_ms": 4600,
      "target": { "selector": "#region-select" },
      "anchor": "right",
      "badge": "1",
      "title": "Select deployment region",
      "text": "Pick the cluster closest to your users before copying the webhook URL.",
      "placement": "auto",
      "max_width": 260
    }
  ]
}
```

### Keycap HUDs, live spacing guides, and inset magnification

Combine `keys`, `dimension`, and `loupe` for shortcut tutorials, design-system redlines, and dense diagram inspection:

```json
{
  "version": 1,
  "viewport": { "width": 1280, "height": 720 },
  "duration_ms": 5000,
  "visuals": [
    { "id": "diagram", "kind": "svg", "src": "assets/intro.svg", "start_ms": 0, "end_ms": 5000 }
  ],
  "effects": [
    {
      "id": "shortcut",
      "kind": "keys",
      "start_ms": 0,
      "end_ms": 2400,
      "steps": [
        { "at_ms": 0, "keys": ["Cmd", "K"], "label": "Open command palette" },
        { "at_ms": 1200, "keys": ["Enter"], "label": "Run selected command" }
      ],
      "position": "bottom-center"
    },
    {
      "id": "spacing",
      "kind": "dimension",
      "visual": "diagram",
      "start_ms": 1000,
      "end_ms": 4000,
      "target": { "box": { "x": 0.2, "y": 0.35, "width": 0.3, "height": 0.2 } },
      "axis": "x",
      "side": "top",
      "color": "#38bdf8",
      "unit": "px"
    },
    {
      "id": "inspect",
      "kind": "loupe",
      "visual": "diagram",
      "start_ms": 2200,
      "end_ms": 5000,
      "points": [
        { "x": 0.3, "y": 0.45, "dwell_ms": 400 },
        { "x": 0.65, "y": 0.45 }
      ],
      "zoom": 2.5,
      "shape": "circle",
      "radius": 88,
      "lens_offset": { "x": 0.14, "y": -0.14 },
      "border_color": "#38bdf8"
    }
  ]
}
```

Set `visual` on an effect to bind it to a specific layer's local `0..1` coordinates, `z`, `space`, and motion transform; omit `visual` for stage-wide coordinates.

## Stage interactions (`interactions[]`)

Schedule a clickable overlay with `start_ms` and `end_ms`. Set `pause` to `"start"` or `"end"` to wait for input. See the [quick start](/start) for a working button.

Every `cta`, `hotspot`, and `choices[]` item takes a non-empty `actions[]` array composed from five mutually exclusive `kind`-discriminated action types:

- `{ "kind": "resume" }` — Resume playback (no target fields).
- `{ "kind": "pause" }` — Pause playback (no target fields).
- `{ "kind": "seek", "chapter": "<chapter-id>" }` **or** `{ "kind": "seek", "at_ms": 45100 }` — Jump to a chapter or source-clock millisecond (resumes playback unless paired with `pause`).
- `{ "kind": "reveal", "snippet": "<snippet-id>" }` **or** `{ "kind": "reveal", "link": "<link-id>" }` **or** `{ "kind": "reveal", "chapter": "<chapter-id>" }` **or** `{ "kind": "reveal", "tab": "notes" }` — Open the Companion and surface the requested card or tab while preserving playback state.
- `{ "kind": "link", "url": "https://example.com" }` — Pause playback and open an external URL.

- **`cta`** — Action button with `label`, optional `point: { x, y }`, optional `visual`, and `actions[]`.
- **`hotspot`** — Clickable trigger with `actions[]` in two placement modes: set `point: { x, y }` (optionally anchored to `visual`) for a pulsing point marker with an unclipped floating label, or set `visual` without `point` (and optionally `selector` / `text` / `occurrence` for a measured element inside an HTML visual) to attach a transparent pointer-cursor hit surface directly to the rendered element across motion, scale, rotation, camera moves, resizing, and fullscreen.
- **`choice`** — Multi-branch prompt card (`choices: [{ id?, label, actions }]`) with optional `point: { x, y }` and optional `visual`, letting viewers branch, inspect Companion snippets, or open URLs. Optional `id` is emitted as `choiceId` in `webvideo:interaction` host events.

Each `actions[]` array may contain at most one `seek`, at most one playback control (`resume` or `pause`), at most one `reveal`, and at most one `link` (`link` may not be combined with `seek` or `resume`, and `resume` may not be combined with `pause`). A standalone `reveal` preserves playback so viewers can inspect snippets, links, or chapters while listening, and never auto-resumes when paused; compose `reveal` with `pause`, `resume`, or `seek` in `actions[]` when activation itself should also pause, resume, or jump to a guided walkthrough segment.

For the [two-chapter example](/examples#explore-webvideo), add this property to the manifest. A hotspot or button uses the same `actions` array directly, for example `[{ "kind": "seek", "chapter": "link" }]`:

```json
"interactions": [
  {
    "id": "next", "kind": "choice", "label": "Where next?",
    "start_ms": 3000, "end_ms": 4500, "pause": "start",
    "choices": [
      { "id": "replay", "label": "Replay", "actions": [{ "kind": "seek", "chapter": "intro" }] },
      { "id": "show-code", "label": "Inspect code", "actions": [{ "kind": "reveal", "snippet": "share-url" }] },
      { "id": "continue", "label": "Continue", "actions": [{ "kind": "resume" }] }
    ]
  }
]
```

Interactions use half-open `[start_ms, end_ms)` intervals, so adjacent controls can share a boundary (`[3000, 4500)` followed by `[4500, 6000)`) without overlapping. `pause: "end"` pauses at `max(start_ms, end_ms - 1)` so the overlay stays visible and clickable even at elevated playback rates.

Built-in stage interactions (`cta`, `choice`, and `hotspot`) inherit the WebVideo theme and Companion design system by default—sharing `dark`/`light` surface, ink, border, typography, and `accent` colors (with automatic contrasting foreground ink) while staying legible over arbitrary video scenes and clamping inside the stage on compact screens. Use built-in `interactions[]` when you want cohesive player-themed prompts, buttons, and hotspots without writing custom UI; use a [`kind: "html"` view](/html-views) when you want a fully custom publisher-designed interactive experience with your own HTML, CSS, and JavaScript.

## Companion panel cues (`companion`)

Set initial Companion defaults (`open`, plus an optional initial `tab`, `chapter`, `snippet`, or `link` target) and synchronize or open the drawer at key moments on the master clock:

```json
"companion": {
  "open": false,
  "tab": "all",
  "cues": [
    { "at_ms": 18500, "open": true, "snippet": "snip-setup" },
    { "at_ms": 24550, "tab": "links" }
  ]
}
```

Each cue supplies `at_ms` plus `open` and/or at most one target (`tab`, `chapter`, `snippet`, or `link`) without stealing keyboard focus. Tabs are `all`, `chapters`, `notes`, and `links`; `chapter`, `snippet`, and `link` select `chapters`, `notes`, or `links` respectively and scroll/highlight the matching card ID. Viewers can disable automatic opening via **Auto-open companion** in player Settings, while background target sync and explicit stage `reveal` actions stay active. Cues fire in timeline order whenever continuous playback crosses `at_ms`, skip excluded cut intervals, reset on replay or automatic loops, and deterministically resolve the latest included target cue `<= t` on initial load and external timeline seeks.
