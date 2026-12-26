---
title: Embedding & Docs Frameworks
description: Embed WebVideo presentations with a zero-script iframe or the webvideo-player custom element, self-host player.js beside your assets, and integrate with VitePress, Mintlify, Docusaurus, Astro, and GitHub Pages.
---

# Embedding & docs frameworks

## Embed a player page

Point an `<iframe>` at a [published player page](/publishing#share-a-playable-page). The host page needs no script. Use the folder or `index.html` URL here. A manifest URL would display JSON.

```html
<iframe src="https://webvideo.dev/examples/drones/?embed=1"
  title="2,400 Drone Show"
  style="width:100%;aspect-ratio:16/9;border:0"
  loading="lazy" allow="autoplay; fullscreen; clipboard-write"
  allowfullscreen></iframe>
```

Appending `?embed=1` optimizes the player chrome for embedded frames. On host pages that support mobile or iPhone Safari fullscreen, include `viewport-fit=cover` in `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">` so viewport-filling fullscreen extends edge-to-edge behind notched safe areas. For programmatic control (`play()`, `seek(ms)`, `setCut()`, `webvideo:interaction` events), use `<webvideo-player>`—see [Player API](/player-api).

## Use a self-hosted shared player

Use `<webvideo-player>` for JavaScript control or events. By default, even when `src` names a manifest, the element opens the sibling `index.html`. If your bundles contain only data and assets, host `@webvideo/player`’s `index.html` and `player.js` once on your own domain (for example under `/player/`) and point `player-src` at it:

```html
<script type="module" src="/player/embed.js"></script>
<webvideo-player
  player-src="/player/index.html"
  src="https://media.example.com/demo/webvideo.json"
  title="Product Demo">
</webvideo-player>
```

When your shared player page and asset host are on different origins, [enable cross-origin reads](/publishing#cross-origin-playback-cors) on the asset host. Official examples hosted on `https://webvideo.dev/examples/*` can still be embedded directly on external sites via `<iframe>` or `<webvideo-player src="https://webvideo.dev/examples/dive/webvideo.json" />`, while `https://webvideo.dev/play/` only plays same-origin `https://webvideo.dev` manifests.

## Self-hosting `player.js` and `embed.js`

By default, a bundle's `index.html` loads `https://webvideo.dev/player/v1/player.js` (matching `"version": 1` in `webvideo.json`) so published videos stay current automatically. If you do not want to point to `webvideo.dev`, you can point `index.html` at your own hosted `player.js` URL so you can still update just the player in one place, or copy `player.js` directly beside `index.html` (`src="./player.js"`) for a self-contained folder with zero external requests—keeping in mind that bundling `./player.js` means you must update and redeploy the bundle to update the player (see [Should you include the player?](/publishing#should-you-include-the-player)). To register `<webvideo-player>` from your own origin as well, serve [`embed.js`](/player/v1/embed.js) alongside your site scripts.

*(Note: To compose one WebVideo inside another WebVideo on a single synchronized master clock rather than embedding a separate player frame, use a [`kind: "webvideo"` visual layer](/layers#nested-kind-webvideo-compositions).)*

### Origins, sandboxing & Content Security Policy (CSP)

- **Origin separation first**: Frame third-party WebVideos from a different origin than any privileged host application. `<webvideo-player>` applies `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"`, which preserves normal JavaScript interactions, form submissions, and publisher API requests for cross-origin views while keeping them isolated from the host page’s DOM, storage, and cookies (cross-origin `kind: "html"` view iframes created by the player additionally omit `allow-popups-to-escape-sandbox`). As noted in [MDN’s `iframe` sandbox guidance](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox), combining `allow-scripts` and `allow-same-origin` does **not** isolate a document served from the *same* origin as the host—never rely on `sandbox` alone to contain untrusted same-origin HTML.
- **Stricter iframe restrictions**: If you embed untrusted content and do not need publisher storage, cookies, or same-origin API requests, you can use a manual `<iframe>` without `allow-same-origin` (creating an opaque origin) or without `allow-forms`. Explain any affected interactive views rather than relaxing host isolation.
- **Host page CSP**: Allow the player origin in `frame-src`. When loading `<webvideo-player>` via `embed.js`, allow its script origin in `script-src` (self-hosting works with `script-src 'self'`).
- **Player page CSP**: Allow the embedding site in `frame-ancestors`, allow the `player.js` origin in `script-src` (for example `https://webvideo.dev`, or `'self'` when self-hosted), permit inline styles for dynamic layer transforms, and allow image, font, media, frame, and fetch origins (plus `blob:` if loading object URLs). Restrict `frame-src` to expected publisher origins when operating a private player.
- **Cross-origin manifests**: When your own shared player page (`player-src="/player/index.html"`) loads a manifest from another origin, the asset host must enable CORS (`Access-Control-Allow-Origin`) on `webvideo.json` and all referenced media, SVG, and font files.

## VitePress

In your [VitePress config](https://vitepress.dev/guide/using-vue), load `embed.js` and mark `webvideo-player` as a custom element so Vue passes it straight to the browser:

```ts
export default {
  head: [['script', { type: 'module', src: 'https://webvideo.dev/player/v1/embed.js' }]],
  vue: {
    template: {
      compilerOptions: { isCustomElement: tag => tag === 'webvideo-player' }
    }
  }
}
```

Then drop `<webvideo-player src="..." />` directly into any Markdown page.

## Mintlify

Place the `<iframe>` JSX snippet in any MDX page (optionally wrapped in Mintlify's `<Frame>` for a caption):

```jsx
<iframe
  src="https://webvideo.dev/examples/drones/?embed=1"
  title="2,400 Drone Show"
  style={{ width: '100%', aspectRatio: '16 / 9', border: 0 }}
  allow="autoplay; fullscreen; clipboard-write"
  allowFullScreen
/>
```

## Docusaurus & Fumadocs

In [Docusaurus](https://docusaurus.io/docs/markdown-features/react) or [Fumadocs](https://fumadocs.dev/docs/mdx), paste the JSX `<iframe>` above directly into MDX, or wrap it in a reusable `Video.jsx` component:

```mdx
import Video from './Video.jsx'

<Video />
```

## Astro & Starlight

Load `embed.js` in an [Astro component](https://docs.astro.build/en/guides/client-side-scripts/) and render `<webvideo-player>` directly in Astro or Starlight MDX pages:

```astro
<script is:inline type="module" src="https://webvideo.dev/player/v1/embed.js"></script>
<webvideo-player src="https://webvideo.dev/examples/drones/" title="2,400 Drone Show"></webvideo-player>
```

## GitHub Pages

Copy your bundle folder (including `index.html`, and optionally `player.js` if bundling the script locally) into your published repository (for example under `videos/demo/`) and embed `./videos/demo/index.html?embed=1` or link directly to `https://<user>.github.io/<repo>/videos/demo/`. Add a `.nojekyll` file at the repository root so underscore or dot paths are served untouched.
