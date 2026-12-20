# `@webvideo/export`

Zero-dependency Node.js CLI for deterministically exporting any local or remote WebVideo (`webvideo.json`) bundle—or a named `--cut`, `--chapter`, or `--lang`—to linear deliverables, starting with frame-accurate MP4 video (up to 4K 60fps).

## Requirements

- **Node.js 22+**
- **Chrome, Chromium, or Microsoft Edge** (auto-discovered or passed via `--browser <path>`)
- **`ffmpeg`** on `PATH` (or passed via `--ffmpeg <path>`)

## Quick start

```sh
npx @webvideo/export ./examples/molecular-ramen --cut tonkotsu --out tonkotsu.mp4
npx @webvideo/export https://webvideo.dev/examples/totality/webvideo.json --fps 60 --width 3840 --out totality-4k.mp4
```

Or install globally:

```sh
npm install -g @webvideo/export
webvideo-export ./my-video --out video.mp4
```

## Options

| Flag | Description |
| --- | --- |
| `-o, --out <path>` | Output file path (required; format inferred from extension, e.g. `.mp4`) |
| `--format <mp4>` | Explicit output format override |
| `--cut <id>` | Export a named cut from `manifest.cuts[]` |
| `--chapter <id>` | Export a single chapter from `manifest.chapters[]` (mutually exclusive with `--cut`) |
| `--lang <code>` | Export a localized manifest from `manifest.locales[]` |
| `--fps <number>` | Frame rate (default `30`, max `60`) |
| `--width <pixels>` | Output width in pixels (max `3840`; preserves aspect ratio when `--height` is omitted) |
| `--height <pixels>` | Output height in pixels (max `2160`; preserves aspect ratio when `--width` is omitted) |
| `--crf <0..51>` | H.264 constant rate factor; lower is higher quality (default `18`) |
| `--preset <name>` | x264 speed/compression preset: `ultrafast`..`veryslow` (default `medium`) |
| `--pix-fmt <fmt>` | Pixel format: `yuv420p` (default, universal playback) or `yuv444p` (sharp 1px colored UI/code edges) |
| `--burn-captions` | Render active caption cues in-frame instead of muxing soft MP4 subtitle tracks |
| `--software-gpu` | Force SwiftShader software WebGL/compositing (also reads `WEBVIDEO_SOFTWARE_GPU=1`; used automatically on headless Linux hosts without `/dev/dri`) |
| `--browser <path>` | Path to Chrome, Chromium, or Edge executable (also reads `WEBVIDEO_BROWSER`, `CHROME_PATH`, `CHROMIUM_PATH`) |
| `--ffmpeg <path>` | Path to `ffmpeg` executable (also reads `FFMPEG_PATH`) |
| `-q, --quiet` | Suppress progress output |
| `-h, --help` | Show usage help |

## How it works

1. **Same-origin loopback server:** Serves local bundles or proxies remote `http(s)://.../webvideo.json` manifests on an ephemeral `127.0.0.1` port while preserving `kind: "html"` origin isolation.
2. **Headless CDP over stdio pipes:** Launches Chromium with `--headless=new --remote-debugging-pipe --force-color-profile=srgb --font-render-hinting=none` (zero open debug TCP ports on Linux/macOS, consistent sRGB colors, and jitter-free text during pans/zooms) and runs the player in chrome-free stage export mode (`?controls=hidden`), bypassing interactive `pause: "start" | "end"` stalls.
3. **Deterministic frame settling & static-frame reuse:** Steps monotonically through the resolved cut intervals and awaits `webvideo:applied` + `webvideo:geometry` from active `kind: "html"` views (including nested `kind: "webvideo"` stages), `document.fonts.ready`, decoded `<img>` elements, and exact `<video>` frame seeks before capturing each PNG frame. Unchanged static `svg`/`image` frames reuse the previous PNG buffer directly while keeping exact constant frame rate, and `ffmpeg` stdin writes are pipelined with capture.
4. **Sample-accurate offline audio bounce:** Renders the stitched cut's audio mix inside Chromium's `OfflineAudioContext` using the canonical gain envelopes, fades, stereo pan, speech ducking, and nested sub-video curves so exported audio matches live playback 1:1.
5. **Color-accurate MP4 encoding, captions, and chapters:** Streams frames to `ffmpeg` (`libx264`, sRGB → Rec.709 `bt709`/`tv` matrix and VUI tags, skipping redundant spatial scaling when captured frames already match the output dimensions, `+faststart`), supports `--crf`, `--preset`, and `--pix-fmt` (`yuv420p` or `yuv444p`), muxes `captions[]` as soft `mov_text` subtitle tracks (or burns them in-frame with `--burn-captions`), and embeds remapped chapter markers via `FFMETADATA1`.

## License

Apache-2.0
