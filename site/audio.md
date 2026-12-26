---
title: Audio, Ducking & Captions
description: Place speech, sound effects, and background music on the WebVideo master clock with fade envelopes, keyframed gain automation, stereo pan, automatic ducking, interaction-pause music, and multi-track captions.
---

# Audio, ducking & captions

WebVideo mixes speech, sound effects, and background music through one unified `audio[]` array and shared Web Audio bus synchronized to the master clock.

## Speech and sound effects (`kind: "speech" | "sfx"`)

Each entry in `audio[]` defaults to `kind: "speech"` (or set `kind: "sfx"` for sound effects) and requires `start_ms` and `end_ms` (`duration_ms` is optional and falls back to `end_ms - start_ms` / decoded audio duration):

```json
{
  "id": "sonar-right",
  "kind": "sfx",
  "src": "assets/ping.wav",
  "start_ms": 47670,
  "end_ms": 48920,
  "duration_ms": 1250,
  "volume": 0.54,
  "fade_in_ms": 20,
  "fade_out_ms": 120,
  "pan": 0.65,
  "gain": [
    { "at_ms": 47670, "value": 1.0 },
    { "at_ms": 48920, "value": 0.4 }
  ]
}
```

- **`trim_start_ms`**: Offset into the source audio file when playback starts.
- **`fade_in_ms` / `fade_out_ms`**: Linear click-free fade envelopes at clip boundaries.
- **`gain[]`**: Keyframed volume automation on the master clock (`{ at_ms, value }`, multiplied with `volume`).
- **`pan`**: Stereo placement from `-1` (hard left) to `1` (hard right) via `StereoPannerNode`.

## Background music & automatic ducking (`kind: "music"`)

Place one or more `kind: "music"` clips in `audio[]` for full-video scores, multi-act beds, or branch-specific tracks. On `kind: "music"`, `start_ms` defaults to `0`, `end_ms` defaults to `manifest.duration_ms` (`duration_ms` is required only when `end_ms` is omitted), and `loop` defaults to `true`:

```json
"audio": [
  {
    "id": "score",
    "kind": "music",
    "src": "assets/bed.m4a",
    "duration_ms": 64000,
    "volume": 0.32,
    "fade_in_ms": 600,
    "fade_out_ms": 1800,
    "ducking": {
      "gain": 0.28,
      "attack_ms": 180,
      "release_ms": 420
    },
    "continue_on_pause": true
  }
]
```

The music begins to fade `attack_ms` before audible speech starts and returns to its regular level over `release_ms` after speech ends. Silent speech clips (`volume: 0` or an all-zero `gain[]` envelope) and muted child segments do not trigger ducking on either root or nested timelines. Whenever at least one `kind: "music"` clip is present, the reference player shows an independent music mixer (`♫`) controlling a shared gain bus for all music clips.

### Keeping music alive on interaction pauses (`continue_on_pause`)

Set `continue_on_pause: true` on a `kind: "music"` clip so it keeps playing at pause/ducked gain (`ducking.gain ?? 1` multiplied by the clip's evaluated gain at the paused timestamp) during scheduled interaction pauses (`pause: "start" | "end"`). Non-looping clips (`loop: false`) stop naturally if they reach their source end, and playback stops immediately on manual pause, mute, music-mute, or seek. When the viewer resumes or seeks, playback deterministically recovers to the master-clock buffer offset (with a ~150 ms equal-power crossfade in `@webvideo/player`).

## Multi-track captions (`captions[]`)

Provide inline `cues[]`, an external WebVTT `src` path resolved relative to the active manifest, or both (at least one of `src` or `cues` is required; non-empty inline `cues[]` take precedence, and cue `index` is optional). A [chapter transcript](/navigation) supplies searchable text in the Companion independently of captions.

```json
"captions": [
  {
    "lang": "en",
    "label": "English",
    "default": true,
    "src": "assets/captions.en.vtt"
  }
]
```

Toggle captions with the `CC` button, keyboard shortcut `C`, or `?captions=1`.
