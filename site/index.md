---
layout: page
title: WebVideo
titleTemplate: A browser-native format for interactive video
description: An open, browser-native JSON format and player for timed, interactive video with live HTML, SVG, media, Web Audio, captions, and chapters.
---
<script setup>
import { useData } from 'vitepress'
import Example from './.vitepress/theme/Example.vue'
const { isDark } = useData()
</script>

<div class="wv-home">
<header>
<div>
<span class="version">FORMAT VERSION 1.0 · APACHE-2.0</span>
<h1><img :src="isDark ? '/logo-dark.svg' : '/logo-light.svg'" alt="">WebVideo</h1>
<p>WebVideo is an open format for interactive video. A JSON timeline tells a browser player when to show HTML, SVG, images and clips, play audio, and let viewers choose what happens next.</p>
</div>
<nav aria-label="Get started">
<a href="/start.html">Get started</a>
<a href="/format.html">Authoring guide</a>
<a href="/publishing.html">Package &amp; publish</a>
<a href="/player.html">Play a video</a>
</nav>
</header>

<Example src="/examples/drones/webvideo.json" title="2,400 Drone Show" featured />

<section>
<div>
<h2>Try the drone show</h2>
<p>Press play to watch 2,400 WebGL drones lift off, choose at <code>0:07</code> whether they form a message of up to eight characters or the <code>webvideo.dev</code> logo, and pick the finale at <code>0:20</code>.</p>
</div>
<div>
<h2>Keep the original assets</h2>
<p>An MP4 flattens 3D scenes, diagrams, and UI into pixels. WebVideo renders live HTML, WebGL, and SVG at display resolution and composites effects, motion, and PiP layers live. Watch <a href="/examples/studio-genie/">Studio in a Bottle</a> for a five-minute narrated walkthrough, or explore <a href="/examples.html">all reference examples</a>.</p>
</div>
<div>
<h2>Use a static host</h2>
<p>A bundle is a folder containing <code>webvideo.json</code> and its assets. <a href="/publishing.html">Add a player page</a> to share a single link. <a href="/examples/drones/" target="_blank">Open the 2,400 Drone Show</a> on its own, inspect the <a href="/schemas/webvideo.v1.json" target="_blank">JSON Schema</a>, or <a href="/cli.html">run the local player</a>.</p>
</div>
</section>

<div class="wv-compare">
<h2>WebVideo vs. MP4</h2>
<div class="wv-compare-scroll">
<table>
  <thead>
    <tr>
      <th scope="col">Dimension</th>
      <th scope="col">MP4 (<code>&lt;video&gt;</code>)</th>
      <th scope="col">WebVideo (<code>webvideo.json</code>)</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <th scope="row">Resolution &amp; text</th>
      <td>Fixed pixel grid; UI, code, and diagrams soften on zoom or 4K/Retina screens.</td>
      <td><code>html</code> and <code>svg</code> render crisply at native display DPI alongside <code>image</code> and <code>video</code> layers.</td>
    </tr>
    <tr>
      <th scope="row">File size</th>
      <td>Size depends on duration, bitrate and codec.</td>
      <td>Cuts and languages can share diagrams and media. Large clips still count toward the download.</td>
    </tr>
    <tr>
      <th scope="row">Re-editing</th>
      <td>Changing text baked into the picture requires editing the video.</td>
      <td>Directly editable open files (<code>.json</code>, <code>.html</code>, <code>.svg</code>, <code>.m4a</code>); update a label or swap one clip in Git with zero re-encoding.</td>
    </tr>
    <tr>
      <th scope="row">Interactivity</th>
      <td>Linear playback with browser controls. The host page can add interactions.</td>
      <td>Pause to select text or follow links, trigger stage CTAs/hotspots/choices, search a word-timed transcript, or copy code.</td>
    </tr>
    <tr>
      <th scope="row">Variants &amp; localization</th>
      <td>Alternate audio and subtitle tracks can share a video. Different edits often require separate exports.</td>
      <td>Switch <code>cuts[]</code> and sibling <code>locales[]</code> (<code>webvideo.&lt;lang&gt;.json</code>) live on the same visual assets.</td>
    </tr>
    <tr>
      <th scope="row">Hosting</th>
      <td>Static file or streaming CDN.</td>
      <td>Static folder on any HTTP host or CDN (no media streaming server required).</td>
    </tr>
    <tr>
      <th scope="row">Best for</th>
      <td>Camera footage, social feeds, video platforms, and non-web apps <em>(and embedded as <code>kind: "video"</code> layers inside WebVideo)</em>.</td>
      <td>Interactive product and docs walkthroughs, technical explainers, playable specs, and multi-language demos.</td>
    </tr>
  </tbody>
</table>
</div>
</div>
</div>
