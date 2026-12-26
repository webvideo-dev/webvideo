---
title: Chapters, cuts & languages
description: Add chapter navigation, searchable transcripts, code, links, shorter cuts and translated timelines to a WebVideo.
---

# Chapters, cuts & languages

A chapter gives part of the timeline a name and a stable ID. A cut selects chapter or time-range segments to play. A locale loads a separate timeline so translated speech can run at a different pace.

## Add chapter navigation

Start from [Explore WebVideo](/examples/basic/webvideo.json). Its two visuals change at 5,000 ms. Replace the `chapters` property with the following fragment and add `cuts` alongside it. Chapter `index` is optional—when omitted, players derive 1-based numbering from array position (or pass an explicit integer such as `0` for a prologue).

```json
"chapters": [
  {
    "id": "intro", "title": "Introduction",
    "start_ms": 0, "end_ms": 5000,
    "links": [{ "id": "site", "label": "WebVideo", "url": "https://webvideo.dev/" }]
  },
  {
    "id": "link", "title": "Share a chapter",
    "start_ms": 5000, "end_ms": 10000,
    "notes": [{ "id": "share-url", "kind": "code", "text": "?chapter=link&panel=1&tab=notes" }]
  }
],
"cuts": [
  {
    "id": "short",
    "label": "Code only",
    "segments": [
      { "chapter": "link" }
    ]
  },
  {
    "id": "teaser",
    "label": "Sub-chapter highlight",
    "segments": [
      { "start_ms": 1500, "end_ms": 4000 },
      { "chapter": "link" }
    ]
  }
]
```

`transcript`, `notes`, and `links` are all optional on each chapter (defaulting to `[]` when omitted). Optional `id` fields on `notes[]` and `links[]` make them targetable from stage `reveal` actions, `companion` defaults and `cues[]`, and `?note=` / `?link=` deep-links. Add a relative `thumbnail` image for the scrubber. Open `?chapter=link&panel=1&tab=notes` to see the note, or `?cut=short` to skip the introduction.

Each item in `cuts[].segments[]` is mutually exclusive: either `{ "chapter": "<chapter-id>" }` or `{ "start_ms": <ms>, "end_ms": <ms> }`, in strictly chronological, non-overlapping order (time-only cuts are valid even without `chapters[]`). During cut playback, the scrubber and time readout show the cut's projected duration while actions, host timestamps, `webvideo:step.elapsedMs`, `webvideo:context.durationMs`, and shared `?t=` links stay on the source clock (preserving millisecond precision such as `?t=5.3`; `webvideo:context.cutDurationMs` exposes the projected cut duration separately). Seeks inside excluded gaps snap forward to the next included instant, speech clips inside excluded intervals are excluded from music ducking, and pauses and Companion cues flush through the last included millisecond before jumping across a gap.

## Synchronize the Companion

For narrated content, place entries like this one inside `transcript`. Use the same clock as the speech clip. The player highlights each word and lets viewers select it to seek.

```json
{
  "id": "line-1", "start_ms": 400, "end_ms": 1200, "text": "Hello WebVideo",
  "words": [
    { "text": "Hello", "start_ms": 400, "end_ms": 700 },
    { "text": "WebVideo", "start_ms": 700, "end_ms": 1200 }
  ]
}
```

Items in `notes[]` render inside the **Notes** tab and support three `kind` values—all using `"text"` for their content: `note` (readable prose cards; `language` disallowed), `code` (monospace blocks with optional `"language"`), and `terminal` (shell commands with optional `"language"`). Use `copy_text` to omit prompts from the clipboard. [Companion cues](/effects#companion-panel-cues-companion) can open a tab during playback.

## Offer another language

Copy `webvideo.json` to `webvideo.de.json` beside it. Translate the content, update the audio paths and retime the affected layers, chapters, interactions and transcripts. Keep matching chapter IDs so switching languages inside an active chapter preserves the viewer’s relative progress through that chapter (respecting active cuts and scheduled interaction pauses).

Keep `locales[]` symmetric across sibling localized manifests in the same bundle directory so viewers can switch freely in both directions and bundle verification passes cleanly (the player also retains discovered locales across switches if a localized manifest omits a back-link).

```json
"lang": "en",
"locales": [
  { "lang": "en", "label": "English", "src": "webvideo.json" },
  { "lang": "de", "label": "Deutsch", "src": "webvideo.de.json" }
]
```

Validate both files and try `?lang=de`. If only the subtitles change, add [caption tracks](/audio#multi-track-captions-captions) to one manifest.

### Origin boundaries when switching languages

Each localized manifest is evaluated in its own HTTP(S) origin context: relative assets and `kind: "html"` views resolve against the loaded locale manifest URL, and `kind: "html"` views stay restricted to that manifest’s own origin. Switching languages preserves embedding restrictions and never transfers host or parent permissions to a different publisher. If a localized manifest cannot load, the player emits an error and leaves the currently active manifest intact.
