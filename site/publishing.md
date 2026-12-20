---
title: Packaging & Static Hosting
description: Optionally optimize a valid WebVideo bundle with standard web tools, decide whether to include player.js, deploy to any static HTTP host or CDN, or export linear MP4 deliverables.
---

# Packaging & static hosting

Choose the URL you want to share before uploading anything. A **folder URL** needs a player page. A **manifest URL** needs a player somewhere else. Both use the same timeline and assets.

## Should you include the player?

### Share a playable page

For a folder URL that opens directly in a browser, place an `index.html` shell beside `webvideo.json` that loads the `v1` player matching `"version": 1` in your manifest:

```text
my-video/
  index.html
  webvideo.json
  title.svg
```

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

Upload this directory and share `https://example.com/my-video/`. An [iframe](/embed) can load the same page. Because the ES module executes inside your own page's origin, `webvideo.json`, media, and same-origin `kind: "html"` views load directly from your host without publisher CORS setup, while your published video automatically receives `v1` player updates and browser fixes without redeploying the bundle. Local preview (`@webvideo/play`) and dedicated WebVideo players ignore `index.html` and run their own `v1` runtime against `webvideo.json` and `files[]`.

You can also customize where `index.html` loads `player.js` from (or pass `playerScriptUrl` to `buildWebVideoPlayerHtml` from `@webvideo/player/html`):

- **Custom hosted player URL**: If you do not want to point to `https://webvideo.dev/player/v1/player.js`, point the `<script type="module" src="...">` tag at a `player.js` URL you host yourself (for example `/player/v1/player.js` on your own domain, or another static server you control that returns `Access-Control-Allow-Origin` for cross-origin module loads). That lets you update just the player in one place without modifying or re-uploading published bundles.
- **Bundled `./player.js` inside the folder**: To keep the folder self-contained with zero external script requests, copy [`player.js`](/player/v1/player.js) (or `node_modules/@webvideo/player/player.js`) beside `index.html` and set `src="./player.js"`. **Note:** bundling `./player.js` freezes that copy of the player inside the folder, which means you must replace `player.js` in the bundle and redeploy it whenever you want to update the player.

To test the standalone page locally before uploading, run this command from the parent of `my-video` and open `http://127.0.0.1:8080/`.

```sh
npx http-server ./my-video -a 127.0.0.1 -p 8080 -c-1
```

### Share a manifest with your own shared player

For multiple videos on one domain without copying `index.html` and `player.js` into every folder, host `@webvideo/player` once at a shared path on your own origin (for example `/player/index.html` + `/player/player.js`), then open `/player/?url=...` or set [`player-src` on `<webvideo-player>`](/embed#use-a-self-hosted-shared-player). A raw JSON link opens the manifest itself. Note that `https://webvideo.dev/play/` is restricted to official `https://webvideo.dev` examples and does not play external manifests.

## Collect the files & generate the offline inventory

Offline completeness is a publishing requirement for every self-contained WebVideo. Include every local file required for playback—posters, thumbnails, frame sequences, masks, fonts, captions, localized manifests, HTML views, third-party libraries, ES module imports, stylesheets, Web Workers, WebAssembly binaries, and assets loaded dynamically by JavaScript. Keep relative paths intact.

Generate `files[]` automatically from the final published directory **after** all bundling and asset optimization steps—never hand-maintain byte counts or SHA-256 digests. From a built `webvideo-dev/webvideo` checkout (`npm ci --ignore-scripts && npm run build`):

```sh
node scripts/bundle-inventory.mjs sync ./my-video
node scripts/bundle-inventory.mjs verify ./my-video
```

- **Dynamic dependencies**: `sync` walks the publishable directory (excluding dotfiles, `.env`, credentials, temp files, and root player shells like `index.html` and `player.js`) in addition to scanning HTML, CSS, JS, SVG, and JSON references. For paths outside standard discovery, pass `--include <relative-path>` or keep them explicitly listed in `files[]`.
- **Self-contained vs. online titles**: By default, `verify` fails if an offline-capable bundle references external `http://` or `https://` playback resources. For titles that intentionally require live connectivity, set `"meta": { "offline": false }` in `webvideo.json` (or pass `--allow-external`).
- **Localized bundles**: Run `sync` and `verify` on the bundle folder so every localized manifest (`webvideo.json`, `webvideo.de.json`, etc.) gets its own complete `files[]` inventory.
- **Nested compositions**: Also publish the child bundles at the expected URLs and verify each child bundle's own `files[]` inventory. Uploading only `nested/` breaks references such as `../dive/webvideo.json`.
- **Verify deployed artifacts**: After uploading to static hosting or a CDN, verify that every deployed file matches the published manifest's declared byte count and SHA-256 digest:

```sh
node scripts/bundle-inventory.mjs verify-remote https://example.com/my-video/webvideo.json
```

## Static hosting

Upload the packaged folder to any static HTTPS host or CDN—Amazon S3 + CloudFront, Cloudflare Pages, GitHub Pages, Netlify, nginx, or an internal web server. No media streaming server is required.

- Serve `webvideo.json` and all relative assets from the same directory tree.
- Set standard MIME types (`application/json` for `.json`, `text/javascript` for `.js`, `image/svg+xml` for `.svg`, `text/vtt` for `.vtt`, `audio/mpeg` / `audio/mp4` for audio, `video/mp4` / `video/webm` for video).
- Enable HTTP `Range` (`206 Partial Content`) support on your host/CDN so embedded `video` and audio layers seek smoothly.
- Use long-lived immutable cache headers on versioned assets, short or revalidating cache headers (for example `max-age=300` with `ETag`) on unversioned `player.js` and `embed.js` files so player updates propagate promptly, and short lifetimes (`max-age=60` or `no-cache`) on `webvideo.json` and `index.html`.

## Cross-origin playback (CORS)

Compare the origin of the **player page** with the origin serving the manifest and assets. A parent page on another domain can frame a standalone player that reads its own files without CORS. If the player itself reads files across origins, configure the public file host to return this header on the manifest and assets.

```http
Access-Control-Allow-Origin: *
```

For private or intranet bundles, restrict the header to the specific player origin instead of `*`.

## Restricting a player page to your own origin

By default, a self-hosted player page accepts `?url=...` and external HTTPS resources. If you want your deployed player to play only WebVideos hosted on your own origin, add `data-same-origin="true"` (and `data-lock-bundle="true"` on single-video pages) to `#webvideo-root`:

```html
<div
  id="webvideo-root"
  data-aspect="16 / 9"
  data-same-origin="true"
  data-bundle="./webvideo.json"
  data-lock-bundle="true"
></div>
<script type="module" src="./player.js"></script>
```

- **`data-same-origin="true"`** restricts manifests, `?url=` parameters, localized manifests, nested `kind: "webvideo"` layers, HTML views, posters, thumbnails, media, audio, VTT captions, and fonts to `location.origin`, and rejects HTTP redirects (`redirect: 'manual'`) on fetched manifests, captions, and Web Audio buffers. Ordinary user-activated outbound links still work.
- **`data-lock-bundle="true"`** keeps the page bound to `data-bundle` and rejects `?url=` overrides before loading.
- **`data-share-url="false"`** omits `shareUrl` from outbound `webvideo:context` bridge messages delivered to `kind: "html"` views (see [HTML views & bridge](/html-views)).
- Pair these attributes with a matching `Content-Security-Policy` (`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'`) to enforce the same boundary on media elements and HTML view subresources. `style-src 'self' 'unsafe-inline'` is required for the player’s injected stylesheet and dynamic layer transforms, and `script-src 'self' 'unsafe-inline'` covers the packaged `index.html` theme bootstrap script and inline scripts in same-origin HTML views (use nonces or hashes in `script-src` if your custom host removes inline scripts).

## Separating third-party content

How you host and play a bundle determines which origin its `kind: "html"` views run in and what browser boundaries apply:

| Environment | Player origin | `kind: "html"` view origin | Origin boundary & notes |
| --- | --- | --- | --- |
| **Standalone** | Publisher origin | Publisher origin | Same origin as visiting the publisher’s site directly; normal browser permissions apply. |
| **Hosted (`?url=`)** | Shared player origin | Declaring manifest’s origin | Cross-origin HTML views load directly from the publisher’s origin in a sandboxed iframe without transferring player permissions. |
| **Embedded (`<webvideo-player>`)** | Publisher or shared player origin | Declaring manifest’s origin | Sandboxed outer iframe (`allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox`) isolates playback from the embedding host and is inherited by nested iframes. |
| **CLI-local (`@webvideo/play ./dir`)** | `http://127.0.0.1:<port>` | `http://127.0.0.1:<port>` | Serves only the target directory (blocking path traversal and escaping symlinks); no access to unrelated local files. |
| **CLI-remote (`@webvideo/play https://...`)** | `http://127.0.0.1:<port>` | `http://127.0.0.1:<port>` (for proxied views) | **Proxying changes the browser-visible origin** of proxied assets to the local preview origin and omits upstream CSP headers. Redirects outside the remote manifest’s origin or directory prefix are blocked. |

- **Media loading vs. HTML execution**: Passive media and data (`video`, `image`, `svg`, `audio`, `captions`) may load over HTTP/HTTPS (including cross-origin media hosts with CORS where required) without executing scripts. Active `kind: "html"` views must stay on the declaring manifest’s own HTTP(S) origin and run with embedding restrictions whenever cross-origin to the player.
- **Publisher-hosted bundles (recommended default)**: Serve your own `webvideo.json`, assets, and `views/` from your own static origin (optionally alongside `index.html` and `player.js`). First-party content keeps normal same-origin access on your domain, while any external player or embedding site remains separated by the browser’s same-origin policy.
- **Third-party uploads hosted by your platform**: Never serve untrusted third-party WebVideo bundles from the same origin as a privileged web application (where users hold session cookies, auth tokens, or admin APIs). Serve user-uploaded bundles from a dedicated, unprivileged content origin (for example a separate static CDN domain with no application cookies) and enforce `Content-Security-Policy` headers appropriate to static content.
- **Embedding policies**: Pair origin separation with `frame-ancestors`, `frame-src`, and [MDN’s `iframe` sandbox guidance](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox) as described in [Origins, sandboxing & Content Security Policy](/embed#origins-sandboxing-content-security-policy-csp).

## Verify the upload

1. Open the published folder URL or shared player link in a fresh tab. The preview CLI supplies its own page, so local playback alone cannot verify the upload.
2. Check the browser’s Network panel for missing files, incorrect content types and blocked cross-origin requests. If the frame is blank, check the [embedding policy](/embed#origins-sandboxing-content-security-policy-csp).
3. Play and seek across a transition. Test each cut, language, caption track and nested scene you included.

## Optional optimization before publishing

Because a WebVideo is pure browser-native files rather than a proprietary media container, everyday web build and compression tools work directly on your bundle:

- **Bundle HTML views locally**: Use Vite, esbuild, Rollup, or Rolldown to bundle scripts, stylesheets, and libraries (such as Three.js or D3) directly inside each `views/<name>/` subfolder so the video runs with zero external CDN requests.
- **Compress media assets**: Use SVGO for `.svg`, WebP or AVIF for raster `image` layers, AAC (`.m4a`) or MP3 for audio, and H.264/WebM for `video` clips to keep initial loads fast on mobile.

## Poster & social link previews

Merge these fields into your manifest and include the image in the upload.

```json
{
  "version": 1,
  "title": "2,400 Drone Show",
  "description": "Interactive Three.js WebVideo synchronized on one master clock.",
  "poster": "poster.jpg"
}
```

`@webvideo/player` displays `poster` behind the Play button before first playback (unless deep-linked with `?t=`, `?chapter=`, or `?autoplay=1`).

For social crawlers that skip JavaScript, include static Open Graph and Twitter Card tags in your standalone `index.html` pointing to the same absolute `poster.jpg` URL:

```html
<meta name="description" content="Interactive Three.js WebVideo synchronized on one master clock.">
<link rel="canonical" href="https://example.com/my-video/">
<meta property="og:type" content="website">
<meta property="og:title" content="2,400 Drone Show">
<meta property="og:description" content="Interactive Three.js WebVideo synchronized on one master clock.">
<meta property="og:url" content="https://example.com/my-video/">
<meta property="og:image" content="https://example.com/my-video/poster.jpg">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="720">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="2,400 Drone Show">
<meta name="twitter:description" content="Interactive Three.js WebVideo synchronized on one master clock.">
<meta name="twitter:image" content="https://example.com/my-video/poster.jpg">
```

When generating static player pages from Node.js or build scripts, you can also call `buildWebVideoPlayerHtml(title, viewport, { description, canonicalUrl, posterUrl, playerScriptUrl })` from `@webvideo/player/html` to emit a dark/light-aware HTML shell with `description`, `canonical`, Open Graph (`og:*`), and Twitter Card (`twitter:*`) tags pre-wired.

## Exporting linear MP4 deliverables

Publish the native WebVideo bundle whenever viewers open your video on the web or inside documentation—vector typography, live `kind: "html"` views, stage interactions, searchable transcripts, and localized tracks stay interactive and crisp at any display resolution.

When you also need a flat video file for destinations that do not run web embeds (video hosting platforms, social feeds, chat attachments, or offline presentation files), export a deterministic Rec.709 H.264 `.mp4` (up to 4K 60fps) from the same local directory or remote `webvideo.json` URL with [`@webvideo/export`](/export):

```sh
# Default H.264 MP4 (30fps, manifest viewport resolution, soft captions + chapters)
npx @webvideo/export ./my-video --out my-video.mp4

# Export a specific cut, chapter, or language at 4K 60fps
npx @webvideo/export ./my-video --cut highlight --fps 60 --width 3840 --out highlight-4k.mp4

# High-fidelity 4:4:4 chroma for razor-sharp 1px UI and diagram edges
npx @webvideo/export ./my-video --crf 14 --preset slow --pix-fmt yuv444p --out my-video-444.mp4
```

During export, `@webvideo/export` automatically suppresses clickable stage `interactions[]` prompts and interactive pause stalls, bounces sample-accurate 48 kHz audio (preserving gain envelopes, fades, stereo pan, and speech ducking), muxes `captions[]` as soft `mov_text` subtitle tracks (or burns them in-frame with `--burn-captions`), embeds remapped chapter markers, and uses parallel headless browser workers plus hardware H.264 encoding (`h264_nvenc` / `h264_videotoolbox` with `libx264` fallback) when available. See [Exporting to MP4](/export) for all CLI flags.
