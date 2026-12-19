---
title: Open a WebVideo
description: Open a WebVideo manifest hosted on webvideo.dev in the browser player.
---

# Open a WebVideo

<form class="wv-open-form" action="/play/" method="get">
  <label class="wv-open-field" for="url">
    <span>Public HTTPS manifest URL</span>
    <input
      id="url"
      name="url"
      type="url"
      required
      pattern="https://.*"
      placeholder="https://webvideo.dev/examples/dive/webvideo.json"
    >
  </label>
  <div class="wv-open-actions">
    <button type="submit" class="wv-open-submit">Open video</button>
  </div>
</form>

The address appears in the page URL and access logs. Use a public link without private tokens. The hosted player at `/play/` only plays WebVideos hosted on `webvideo.dev`—to preview any other public manifest locally, run `npx @webvideo/play <url>`.

[Play the example](/examples/dive/) · [Player reference](/player)

<style scoped>
.wv-open-form {
  display: grid;
  gap: 18px;
  max-width: 680px;
  margin: 24px 0 20px;
  padding: 24px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg-soft);
}
.wv-open-field {
  display: grid;
  gap: 6px;
}
.wv-open-field > span {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--vp-c-text-1);
}
.wv-open-field input {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font: inherit;
  font-size: 14.5px;
  line-height: 1.5;
  transition: border-color 0.15s ease;
}
.wv-open-field input:focus {
  outline: none;
  border-color: var(--vp-c-brand-1);
}
.wv-open-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
}
.wv-open-submit {
  padding: 10px 20px;
  border: 1px solid var(--vp-c-brand-1);
  border-radius: 8px;
  background: var(--vp-c-brand-1);
  color: var(--vp-c-bg);
  font-weight: 600;
  font-size: 14.5px;
  cursor: pointer;
  transition: opacity 0.15s ease, transform 0.15s ease;
}
.wv-open-submit:hover {
  opacity: 0.92;
  transform: translateY(-1px);
}
</style>
