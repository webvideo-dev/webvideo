---
title: HTML Views & Bridge
description: Build deterministic, scrub-accurate kind html views for WebVideo using the framework-neutral postMessage protocol for elapsedMs animation, DOM geometry measurement, and navigation.
---

# HTML views & bridge

A `kind: "html"` layer renders an external HTML document inside a pooled `<iframe>`. Static HTML pages work with zero JavaScript; animated or interactive views communicate with the player through a small, framework-neutral `postMessage` bridge.

## Deterministic `elapsedMs` animation

Avoid wall-clock CSS animations or `setInterval` timers inside animated HTML views—they drift out of sync on pause, seek, or playback-rate changes. Instead, compute all visual state directly from `webvideo:step`'s `elapsedMs`:

```js
window.addEventListener('message', event => {
  const msg = event.data
  if (!msg || typeof msg !== 'object') return

  if (msg.type === 'webvideo:step') {
    renderAt(msg.view, msg.step, msg.elapsedMs)
  }
})

// Notify the player once initial render is ready
window.parent.postMessage({ type: 'webvideo:applied', view: 'intro', step: 0 }, '*')
```

When paused and `interactive_on_pause` is not `false`, the player enables pointer events on the iframe so viewers can select text, follow links, drag canvases, or inspect elements directly on the stage. For same-origin HTML views, the reference player automatically forwards keyboard shortcuts and resumes user-paused playback on plain non-drag clicks outside interactive controls; cross-origin views (when using a shared `player-src` on another origin) can forward shortcuts via `webvideo:key`.

### Change-driven updates (`updates: "change"`)

By default (`updates: "frame"`), the player sends `webvideo:step` on every rendered frame so views that animate continuously from `elapsedMs` stay frame-accurate on every clock tick. Static HTML pages and discrete step-driven views that do not interpolate per-frame motion can opt into `"updates": "change"` on their `kind: "html"` visual entry to avoid redundant per-frame `postMessage` traffic and iframe work:

```json
{
  "id": "architecture-card",
  "kind": "html",
  "src": "views/card/index.html",
  "view": "overview",
  "updates": "change",
  "start_ms": 0,
  "end_ms": 12000,
  "steps": [
    { "at_ms": 0, "step": 0 },
    { "at_ms": 4000, "step": 1 },
    { "at_ms": 8000, "step": 2 }
  ]
}
```

With `"updates": "change"`, the player still delivers `webvideo:step` on initial mount or pooled-iframe reuse, on every `view` or `step` transition, on seeks, loop wraps, and cut jumps, on transport changes (`playing`, `rate`, `muted`, interaction pauses, and buffering holds), and whenever an evaluated embedded `media[]` entry changes (continuing frame updates while an embedded media track is actively playing and going quiet while paused or holding in a segment gap). Keep the default `"frame"` mode for any view whose rendering depends on continuous `elapsedMs` changes within a single step.

## Built-in stage interactions vs. custom HTML views

- **Built-in stage interactions** (`interactions[]` in `webvideo.json`: `cta`, `choice`, and `hotspot`) are rendered by the reference player and inherit the WebVideo and Companion theme (`dark`/`light` surface, text, border, typography, and `accent` color) automatically.
- **Publisher-defined HTML views** (`kind: "html"`) run inside isolated `<iframe>` documents where the author owns all HTML, CSS, and JavaScript. The player never overrides styles inside an HTML view, so custom interactive widgets, diagrams, and application UIs retain full visual freedom.

## Bridge message reference

| Direction | `data.type` | Payload | Purpose |
| --- | --- | --- | --- |
| Player → HTML | `webvideo:step` | `{ view, step, seek, elapsedMs, playing, rate, muted, media }` | Sent on view/step changes and every rendered frame while active by default (`updates: "frame"`), or only on mount/reuse, view/step changes, seeks/loops/cut jumps, transport changes, and embedded `media[]` updates when `updates: "change"` is set. |
| Player → HTML | `webvideo:context` | `{ lang?, durationMs, chapterId?, cutId?, theme, accent?, captionsEnabled, reducedMotion, interactive, nested, manifestUrl?, shareUrl? }` | Low-frequency read-only runtime context sent on view mount/reuse and whenever any context field changes. |
| HTML → Player | `webvideo:applied` | `{ view, step }` | Confirms async mount completed so the player reveals the iframe without flash. |
| Player → HTML | `webvideo:measure` | `{ requestId, view, step, targets }` | Requests normalized `0..1` boxes for semantic CSS selectors. |
| HTML → Player | `webvideo:geometry` | `{ requestId, geometry }` | Replies with `{ box, boxes, words }` after `document.fonts.ready`. |
| HTML → Player | `webvideo:navigate` | `{ view, step }` | Syncs the player timeline when a viewer navigates inside a paused HTML view. |
| HTML → Player | `webvideo:key` | `{ key, code }` | Forwards documented player keyboard shortcuts (`Space`, arrows, `[`, `]`, `M`, `C`, `T`, `/`, `F`, `S`, `?`, `Escape`) from cross-origin views. |

### Bridge security & scoping guarantees

Following [MDN’s `postMessage` security guidance](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage#security_concerns), the reference player keeps HTML view messages strictly within their documented permissions:

- **Source & origin checks**: Every inbound message must match `event.source === iframe.contentWindow` and the view’s expected origin (allowing opaque `'null'` origins when iframe sandboxing omits `allow-same-origin`). Outbound `webvideo:context` messages are delivered strictly to the view’s verified expected origin (never `'*'`).
- **Payload & operation limits**: Only the four documented HTML → Player message types (`webvideo:applied`, `webvideo:geometry`, `webvideo:navigate`, `webvideo:key`) are accepted. `webvideo:navigate` and `webvideo:key` are ignored when the sending view is inactive; `webvideo:key` accepts only documented player shortcut keys; `webvideo:geometry` accepts only finite normalized boxes keyed by the exact target IDs requested. HTML views cannot invoke host APIs or issue `webvideo:cmd` playback commands.
- **Request & session scoping**: Each `webvideo:measure` request is scoped to its active `requestId`, visual, `view`, `step`, and requested target IDs. Pending measurement requests are retired automatically when a new request is issued, when a pooled iframe is reused for another visual/view/step, when the iframe navigates or reloads, or when the stage is torn down. Stale or cross-frame replies are ignored.

## Runtime context (`webvideo:context`)

Reusable HTML views can opt into read-only runtime context instead of hardcoding locales, themes, durations, or deployment domains. The player delivers `webvideo:context` once when a view mounts or a pooled iframe is reused for another visual, and again only when a field changes (`theme`, `accent`, `lang`, `cutId`, `chapterId`, `captionsEnabled`, `interactive`, `reducedMotion`, `durationMs`, or URLs):

```js
const ctx = { theme: 'dark', accent: '#60a5fa', lang: 'en', reducedMotion: false }

window.addEventListener('message', event => {
  const msg = event.data
  if (!msg || typeof msg !== 'object') return

  if (msg.type === 'webvideo:context') {
    Object.assign(ctx, msg)
    document.documentElement.dataset.theme = msg.theme
    if (msg.accent) document.documentElement.style.setProperty('--accent', msg.accent)
    // Optional shareUrl is omitted in cross-origin players, opaque sandboxes, or offline export
    renderShareBadge(msg.shareUrl ?? null)
  }
})
```

### Fields, optionality, and privacy boundaries

- **Playback & UI state**: `durationMs` (active declaring manifest or cut duration), `theme` (`"dark"` or `"light"`), `captionsEnabled` (`true` when captions are enabled and caption tracks are available), `reducedMotion` (`prefers-reduced-motion: reduce`), `interactive` (whether pointer/keyboard interaction is currently enabled on this layer), and `nested` (`true` inside a nested `kind: "webvideo"` stage). Optional fields `lang`, `chapterId` (present only while a chapter’s half-open `[start_ms, end_ms)` interval is active), `cutId`, and `accent` (`#rrggbb`) are omitted when unset.
- **Same-origin URL hygiene**: `manifestUrl` is the declaring manifest’s sanitized HTTP(S) URL (`origin + pathname`, without query strings, fragments, or credentials) and is sent only when its origin matches the HTML view. `shareUrl` is built strictly from the player page’s `origin + pathname` plus safe `cut` and `lang` parameters—stripping `embed`, `controls`, and all unrecognized query parameters—and is omitted when the player runs on an opaque origin (including sandboxed HTTP(S) frames without `allow-same-origin`), when the player origin differs from the HTML view’s origin, when playback depends on a `?url=` manifest selector differing from the page’s default bundle, or when the deployment sets `data-share-url="false"` on `#webvideo-root`.
- **Zero host leakage**: Outer embedding host page URLs, arbitrary `location.search` parameters, cookies, and user-specific state are never exposed to HTML views.
- **Deterministic fallbacks**: Treat `webvideo:context` and optional fields like `shareUrl` as progressive enhancement so views remain deterministic in minimal players or offline video export.

## Measuring DOM targets (`webvideo:measure`)

Bind an effect or element-attached `hotspot` to the HTML visual with `visual` and provide a CSS `selector` or visible `text`. Return geometry keyed by the exact target IDs you receive (multi-target effects such as arrows, spotlights, and lasers send individual suffixed IDs and match each reply back to each endpoint or target).

Use explicit boxes for cameras, `point` for positioned interactions, and optional fallback boxes on effects when cross-origin or static fallback is desired. This handler resolves a selector after fonts load:

```js
if (msg.type === 'webvideo:measure') {
  const send = () => {
    const geometry = {}
    for (const item of msg.targets) {
      const el = item.target.selector && document.querySelector(item.target.selector)
      if (!el) continue
      const r = el.getBoundingClientRect()
      const w = window.innerWidth || 1
      const h = window.innerHeight || 1
      const box = { x: r.left / w, y: r.top / h, width: r.width / w, height: r.height / h }
      geometry[item.id] = { box, boxes: [box] }
    }
    window.parent.postMessage({ type: 'webvideo:geometry', requestId: msg.requestId, geometry }, '*')
  }
  document.fonts?.ready ? document.fonts.ready.then(send) : send()
}
```

## Isolation & pooling

Give each distinct HTML view its own subfolder (e.g. `views/main/index.html`) so relative assets stay isolated. Consecutive non-overlapping `kind: "html"` layers sharing the same `src` automatically reuse one kept-alive iframe; overlapping layers allocate separate pooled iframes. See [Totality](/examples/totality/views/totality/index.html) for a complete single-file reference view.

### Origin boundaries and feature expectations

Each `kind: "html"` iframe loads directly from the manifest’s resolved URL from the very first load—including during preload, frame reuse, seeking, and replay. A pooled iframe is only reused by layers with the exact same resolved `src`.

- **Publisher-hosted views (cross-origin to the player or host)**: When a hosted or embedded player loads a publisher’s remote bundle, the HTML view runs on the publisher’s origin. The browser’s same-origin policy blocks access to the player or embedding host’s DOM, cookies, storage, and non-CORS endpoints, matching an ordinary cross-origin `<iframe>`. Normal JavaScript interactions, HTML forms, and same-origin requests to the publisher’s own endpoints continue to work under browser policies.
- **First-party views (same-origin with the publisher’s player)**: When a publisher serves `index.html`, `player.js`, and `views/` together on one origin, first-party same-origin behavior works as usual.
- **Third-party uploads served by a host**: Serving untrusted third-party bundles from the same origin as a privileged application grants their HTML views same-origin access to that application. Always separate third-party uploads onto a dedicated, unprivileged origin—see [Separating third-party content](/publishing#separating-third-party-content).
- **Embedding and sandbox limitations**: `<webvideo-player>` sets `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"` (see [MDN’s `iframe` sandbox reference](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox)). If a host removes `allow-same-origin`, the view runs in an opaque origin where `localStorage`, cookies, and same-origin fetches are unavailable; if a host removes `allow-forms` or blocks the publisher origin in CSP `frame-src`, form submission or view loading will be blocked by the browser. When a deployment cannot safely isolate a view, explain the affected view rather than granting additional host access.

## Offline completeness for HTML views

Every local script, third-party library, ES module import, stylesheet, font, image, audio file, Web Worker, WebAssembly binary, JSON dataset, and dynamically loaded resource referenced by an HTML view must live inside the bundle directory and be included in `webvideo.json`'s `files[]` inventory with exact `bytes` and `sha256` values. Vendor runtime libraries locally instead of loading from external CDNs, regenerate `files[]` automatically after building (see [Packaging & static hosting](/publishing#collect-the-files-generate-the-offline-inventory)), and declare `"meta": { "offline": false }` if a view intentionally requires live connectivity.
