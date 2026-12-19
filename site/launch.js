const root = document.getElementById('webvideo-root')
if (new URLSearchParams(location.search).get('url')?.trim()) {
  await import('/player/v1/player.js')
} else {
  const style = document.createElement('link')
  style.rel = 'stylesheet'
  style.href = '/play/shell.css'
  document.head.append(style)
  root.innerHTML = `<main><img src="/logo-dark.svg" width="56" alt="">
    <h1>Open a WebVideo</h1>
    <form action="/play/" method="get">
      <label for="url">Public HTTPS manifest URL</label>
      <input id="url" name="url" type="url" required pattern="https://.*" placeholder="https://webvideo.dev/examples/dive/webvideo.json">
      <button>Open video</button>
    </form>
    <p>The address appears in the page URL and access logs. Use a public link without private tokens.</p>
    <a href="/examples/dive/">Play the example</a> · <a href="/player.html">Player reference</a>
  </main>`
}
