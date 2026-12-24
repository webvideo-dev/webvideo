# WebVideo Examples

Every subfolder in `examples/` is a schema-validated [WebVideo 1.0](../SPEC.md) bundle containing its `webvideo.json` manifest (and optional localized `webvideo.<lang>.json`) alongside its browser-native assets.

## All Examples

| Directory | Title | Features Exercised |
| --- | --- | --- |
| [`turbofan/`](turbofan/) | **[Mach 2 Turbofan](https://webvideo.dev/examples/turbofan/)** | Fifty-six-second (`56,450 ms`, `2560x1440 @ 60 fps` BT.709) path-traced supersonic propulsion showcase: dark-to-floodlit Test Bay 04 cold-open prologue, 3D camera-projected intake/bypass/core/exhaust airflow vectors, stereo panned turbine & afterburner `sfx` with `gain[]` envelopes, continuous score `ducking` (`continue_on_pause: true`), three zero-seam interactive `html` pauses — live CFD smoke & Mach-modulated wind-shear audio (`flow_grid.bin`) over a spinning `2560x1440 @ 60 fps` fan loop, WebGL2 X-Ray / Thermal IR lens sampling a single `2x2` `2560x1440` quadrant atlas (`1280x720` per pass) with `O(1)` `part_id.png` 3D stage picking & Companion spec reveal, and a 40-frame `1920x1080` axial teardown with velocity-sensitive titanium detent Foley — finishing with Mach 2 shock diamonds and the 2,400-drone WebGL outro. |
| [`studio-genie/`](studio-genie/) | **[Studio in a Bottle](https://webvideo.dev/examples/studio-genie/)** | Five-minute (`316,700 ms`) narrated graphic-novel walkthrough: multi-panel comic spreads, decomposed transparent RGBA WebP `image` layers with `parent`-bound vector `svg` callouts, word-timed editorial typography, a deterministic word-clock & ducking-meter `html` view (`webvideo:step` `elapsedMs`), score `ducking` (`continue_on_pause: true`) across section breathers, stereo foley `sfx`, `cuts[]`, `hotspot` / `cta` `interactions[]`, word-locked `companion.cues[]` (`open` / `tab` / `snippet`), live self-referential `kind: "webvideo"` (`src: "webvideo.json"`) previews via cycle leaf-cutoff, and a 2,400-drone WebGL outro. |
| [`mechazilla-catch/`](mechazilla-catch/) | **[Catch the Starship](https://webvideo.dev/examples/mechazilla-catch/)** | Take control of Starship at 0:11. Steer with A/D, set thrust with W/S, and cut off individual engines with 1/2/3. Arrow keys and dragging also work. On touchscreens, hold the gimbal or drag the ship with one finger and tap an engine with another. The flight controls and catch rules are on the left. Choose **Resume Video** at the top right to continue. An engine stays off for the rest of the attempt. Reach the arms on one engine at 3 m/s or less before the fuel runs out. Replay a successful catch or retry a miss. |
| [`drones/`](drones/) | **[2,400 Drone Show](https://webvideo.dev/examples/drones/)** | Interactive Three.js WebGL `html` view (`webvideo:step` `elapsedMs`, 2,400 custom-shader LED drones): pauses at `0:07` to draw user-entered 8-character text or the `webvideo.dev` logo live in 3D, branches at `0:20` into two 5-second endings (`Yes` 3D rotating Thumbs-Up + fireworks vs. `Nope` meltdown), uses `audio[].gain[]` breath envelopes, and opens Companion Links via `companion.cues` (~1.5 MB). |
| [`dive/`](dive/) | **Beneath the Surface** | Flagship underwater field guide: `video` + `image` + `svg` + selectable `html` view, stage `camera[]` zoom, circular `radius: 0.5` macro PiP with Catmull-Rom `smooth` motion, unified `audio[]` `kind: "music"` with speech `ducking` & `sfx` chimes, named `cuts[]`, `hotspot` / `choice` / `cta` `interactions[]` (including `reveal`), and multi-track `captions[]`. |
| [`elk-bugle/`](elk-bugle/) | **[Yellowstone Elk Bugle](https://webvideo.dev/examples/elk-bugle/)** | Turn an existing MP4 into an interactive, localized video without re-encoding: a transparent [HTML view](elk-bugle/views/comic/index.html) draws motion-tracked SVG comic speech bubbles that live-translate across `en`, `de`, and `es` (`locales[]`), paired with panned comic `sfx` tracks, word-timed `transcript[]`, captions, and a non-pausing point `hotspot` revealing a Companion field note over the original stereo field recording ([Elk Bugle Three](https://www.nps.gov/media/video/view.htm?id=D6BBF79D-155D-451F-67E2164CFD4ED5DB) by NPS/Neal Herbert, public domain). |
| [`all-effects/`](all-effects/) | **[13 Native Effects](https://webvideo.dev/examples/all-effects/)** | High-tempo 60-second (`60,000 ms`) showcase of all 13 native WebVideo attention effects (`spotlight`, `outline`, `highlight`, `underline`, `callout`, `redact`, `cursor`, `keys`, `arrow`, `dimension`, `loupe`, `laser`, `stamp`) back-to-back across live `interactive_on_pause` HTML UIs and a high-resolution SVG topology map, paired with word-aligned narration, ducked music, stereo UI `sfx`, 13 copyable Companion `Notes` (`code`) snippets, and a direct visual morph from the Release Readiness Board into a 2,400-drone WebGL finale. |
| [`totality/`](totality/) | **Totality** | Narrated solar eclipse film (~2.2 MB, WebP + AAC `.m4a`): deterministic `html` view (`webvideo:step` `elapsedMs` procedural solar plasma & corona canvases, `webvideo:measure` / `webvideo:geometry`, `interactive_on_pause`), overlaid Catmull-Rom `smooth` `svg` motion (`umbra-marker.svg`), `camera[]` glides, `highlight` (with `words[]` & `bottom_border`), `laser`, feathered `spotlight`, `underline` wipe, static WebP `chapters[].thumbnail` previews, `cuts[]`, and `interactions[]`. |
| [`molecular-ramen/`](molecular-ramen/) | **[Impossible Kitchen: Molecular Ramen](https://webvideo.dev/examples/molecular-ramen/)** | Branching, playable food film: every bowl is assembled live from ~20 transparent `image` layers, toppings land on the spoken word (word-timed typography, call-outs, captions and transcript), offline physics baked into `motion.keyframes[]`, a live Matter.js `html` playground at each pause, `choice` branching with per-bowl `cuts[]`, trimmed narration clips, score `ducking`, panned foley `sfx`, camera, `screen` blend steam with radial masks. |
| [`after-hours/`](after-hours/) | **After Hours** | Motion poster: rotating transparent PNG vinyl + independently moving `svg` starburst composited over a looping MP4 wave backdrop across multi-act color shifts. |
| [`above-the-ridge/`](above-the-ridge/) | **Above the Ridge** | Multi-object Catmull-Rom `smooth` curves (PNG balloon + `svg` birds) over a moving landscape while typography stays pinned in `space: "frame"`. |
| [`interactive-tour/`](interactive-tour/) | **Interactive Dashboard Tour** | Timed `image` `frames[]` sequence paired with a bound `cursor` effect (glides & click ripples), named `cuts[]`, and auto-pausing (`pause: "start" \| "end"`) `hotspot`, `choice`, and `cta` stage interactions. |
| [`nested/`](nested/) | **Nested Composition** | Composes `dive` (`cut: "short"`), `totality` (variable-rate `segments[]`), and `above-the-ridge` as synchronized `kind: "webvideo"` layers on one master clock with wipes, spring scale, and blur dissolve. |
| [`basic/`](basic/) | **Explore WebVideo** | Minimal two-chapter `svg` + copyable `code` snippet bundle referenced by [`SPEC.md`](../SPEC.md) and unit tests. |

Find hosted examples at **[webvideo.dev/examples.html](https://webvideo.dev/examples.html)**.

## Playing Any Example Locally

From the repository root (after `npm ci && npm run build`):

```sh
node packages/play/play.js ./examples/dive
node packages/play/play.js ./examples/totality
```

For [Nested Composition](nested/README.md), serve the shared examples tree or open the [hosted player](https://webvideo.dev/examples/nested/). The launcher cannot resolve sibling bundles outside its root.

To bind on all network interfaces (for example on a remote host or container):

```sh
node packages/play/play.js ./examples/dive --host 0.0.0.0 --port 8080
```

## Offline Completeness & Inventory Verification

Every self-contained example must maintain a complete, up-to-date `files[]` inventory (exact `bytes` and `sha256` for every required local file, including HTML scripts, ES modules, fonts, audio, video, images, workers, WASM, and dynamically loaded assets). After editing any example asset or HTML view, regenerate and verify inventories from the repository root:

```sh
npm run inventory:sync
npm run inventory:verify
```
