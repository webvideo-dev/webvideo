---
title: Quick start
description: Make an interactive WebVideo from two files, preview it locally, validate the manifest and share it with a hosted or standalone player.
---

# Quick start

Create a six-second video that pauses for a **Continue** button. The complete bundle contains two files, `webvideo.json` and `title.svg`. Use a text editor to create them and a browser to watch the result. If you already have a video, [choose a way to play it](/player).

## 1. Create the artwork

Create a folder called `my-video` and save this as `my-video/title.svg`.

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
  <rect width="1920" height="1080" fill="#0b0f19"/>
  <text x="960" y="405" text-anchor="middle" fill="#fff"
        font-family="sans-serif" font-size="108">Hello WebVideo</text>
</svg>
```

## 2. Write the timeline

Save this as `my-video/webvideo.json`. The manifest uses milliseconds, so the button appears two seconds into playback. The player resolves `title.svg` relative to the manifest.

```json
{
  "version": 1,
  "title": "Hello WebVideo",
  "viewport": { "width": 1920, "height": 1080 },
  "duration_ms": 6000,
  "visuals": [
    {
      "id": "intro",
      "kind": "svg",
      "src": "title.svg",
      "start_ms": 0,
      "end_ms": 6000,
      "enter": { "kind": "fade", "duration_ms": 400 }
    }
  ],
  "interactions": [
    {
      "id": "continue",
      "kind": "cta",
      "label": "Continue",
      "start_ms": 2000,
      "end_ms": 3000,
      "pause": "start",
      "action": { "playback": "resume" }
    }
  ]
}
```

## 3. Preview locally

With Node.js 22 or later and npm, run this command from the directory containing `my-video`. The [CLI launcher](/cli) supplies the player and watches for edits:

```sh
npx @webvideo/play ./my-video --watch
```

On an interactive desktop, the preview opens automatically in your default browser (in SSH, CI, or headless sessions, open the URL printed in the terminal, or pass `--no-open` to print only). Press Play: the title fades in, playback pauses at 0:02 and **Continue** resumes it. Change `start_ms` on the button to `1000` and save—the preview reloads in place at the current playback position (keeping the last working frame with an error banner if a save is invalid, and recovering on the next valid save). Stop the server with `Ctrl+C`.

## 4. Check the bundle

From the same parent directory, download the schema, then check the manifest.

```sh
curl -fL https://webvideo.dev/schemas/webvideo.v1.json -o webvideo.v1.json
npx ajv-cli validate --spec=draft7 -s webvideo.v1.json -d my-video/webvideo.json
```

Look for `my-video/webvideo.json valid`. This checks the JSON structure. Confirm the SVG loads during preview too. A missing file can pass schema validation.

## 5. Share the video

Add the minimal `index.html` below beside `webvideo.json` and `title.svg`, matching the `v1` player URL to `"version": 1` in `webvideo.json`, then upload the folder to any static HTTPS host:

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>My WebVideo</title>
<link rel="icon" href="data:,">
<div id="webvideo-root" data-aspect="16 / 9"></div>
<script type="module" src="https://webvideo.dev/player/v1/player.js"></script>
</html>
```

```text
my-video/
  index.html
  webvideo.json
  title.svg
```

Viewers can open `https://example.com/my-video/` directly or you can [embed that page in an iframe](/embed#embed-a-player-page), and your published bundle receives `v1` player updates automatically. If you prefer not to load the runtime from `webvideo.dev`, point the `<script>` tag at your own hosted `player.js` URL so you can still update just the player in one place—or save [`player.js`](/player/v1/player.js) into the folder and use `./player.js` (keeping in mind that bundling `./player.js` means you must update and redeploy the bundle to update the player; see [Should you include the player?](/publishing#should-you-include-the-player)). To preview any public manifest URL locally without uploading a player page, run `npx @webvideo/play https://example.com/my-video/webvideo.json`.

## Next steps

- [Author a timeline](/format) with [layers](/layers), [sound and captions](/audio), or [chapters and cuts](/navigation).
- [Package and verify `files[]` for offline publishing](/publishing#collect-the-files-generate-the-offline-inventory).
- [Export a linear MP4 deliverable up to 4K 60fps](/export).
- [Explore a two-chapter example](/examples#explore-webvideo) and inspect its source.
