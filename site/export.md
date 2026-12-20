---
title: MP4 Export CLI
description: Export local or remote WebVideo bundles, named cuts, chapters, or locales to frame-accurate MP4 video up to 4K 60fps with @webvideo/export.
---

# Export CLI (`@webvideo/export`)

`@webvideo/export` is a zero-dependency Node.js 22+ CLI that deterministically renders any local or remote WebVideo (`webvideo.json`) bundle—or a named `--cut`, `--chapter`, or `--lang`—into linear deliverables, starting with frame-accurate H.264 MP4 video up to 4K 60fps.

## Requirements

- **Node.js 22+**
- **Chrome, Chromium, or Microsoft Edge** (auto-discovered or configured via `--browser <path>`)
- **`ffmpeg`** on `PATH` (or configured via `--ffmpeg <path>`)

## Run with npm

```sh
npx @webvideo/export ./examples/molecular-ramen --cut tonkotsu --out tonkotsu.mp4
npx @webvideo/export https://webvideo.dev/examples/totality/webvideo.json --fps 60 --width 3840 --out totality-4k.mp4
```

To install in a project or globally:

```sh
npm install --save-dev @webvideo/export
npx webvideo-export ./my-video --out video.mp4
```

## Options

| Flag | Default | Description |
| --- | --- | --- |
| `-o, --out <path>` | required | Output file path. The format is inferred from the file extension (`.mp4`). |
| `--format <mp4>` | inferred | Explicit output format override. |
| `--cut <id>` | full timeline | Export a named cut from `manifest.cuts[]`, stitching included intervals monotonically. |
| `--chapter <id>` | full timeline | Export a single chapter from `manifest.chapters[]`. Cannot be combined with `--cut`. |
| `--lang <code>` | root manifest | Export a localized manifest from `manifest.locales[]`. |
| `--fps <number>` | `30` | Frame rate (`1` to `60`). |
| `--width <pixels>` | `manifest.viewport.width` | Output width in pixels (up to `3840`; preserves aspect ratio when `--height` is omitted). |
| `--height <pixels>` | `manifest.viewport.height` | Output height in pixels (up to `2160`; preserves aspect ratio when `--width` is omitted). |
| `--crf <0..51>` | `18` | H.264 constant rate factor (lower is higher quality). |
| `--preset <name>` | `medium` | x264 speed/compression preset (`ultrafast` through `veryslow`). |
| `--pix-fmt <fmt>` | `yuv420p` | Pixel format: `yuv420p` for universal playback, or `yuv444p` for razor-sharp 1px colored UI and code edges. |
| `--burn-captions` | off | Render active caption cues in-frame instead of muxing soft MP4 subtitle tracks. |
| `--software-gpu` | auto | Force SwiftShader software WebGL/compositing (also reads `WEBVIDEO_SOFTWARE_GPU=1`; enabled automatically on headless Linux hosts without `/dev/dri`). |
| `--browser <path>` | auto-discovered | Explicit Chrome, Chromium, or Edge executable path (also reads `WEBVIDEO_BROWSER`, `CHROME_PATH`, `CHROMIUM_PATH`). |
| `--ffmpeg <path>` | `ffmpeg` on `PATH` | Explicit `ffmpeg` executable path (also reads `FFMPEG_PATH`). |
| `-q, --quiet` | off | Suppress progress output. |
| `-h, --help` | — | Print usage and exit. |

## Deterministic export pipeline

- **Chrome-free stage mode & sRGB → Rec.709 color pipeline**: Loads the bundle on an ephemeral loopback server with `?controls=hidden`, forces `--force-color-profile=srgb` and `--font-render-hinting=none` in headless Chromium, converts RGB frames with `out_color_matrix=bt709:out_range=tv` and explicit BT.709 VUI tags (skipping redundant spatial resampling when captured frames already match the output dimensions), and bypasses interactive `pause: "start" | "end"` stalls so branching bundles export cleanly per cut.
- **Per-frame settle barrier & static-frame reuse**: Before capturing each frame, waits for `webvideo:applied` and `webvideo:geometry` on view/step changes in active `kind: "html"` views (including nested `kind: "webvideo"` stages), `document.fonts.ready`, decoded `<img>` elements, and exact `<video>` seeks. Unchanged static `svg`/`image` frames reuse the previous PNG buffer directly while preserving exact constant frame rate, and `ffmpeg` writes are pipelined with frame capture.
- **Sample-accurate offline audio bounce**: Renders the stitched audio mix inside Chromium's `OfflineAudioContext` using the canonical gain envelopes, fades, stereo pan, speech ducking, and nested sub-video curves.
- **Captions and chapter markers**: Muxes `captions[]` as soft `mov_text` subtitle tracks by default (or burns them into the frame with `--burn-captions`) and embeds chapter markers remapped to the exported cut's timeline.
