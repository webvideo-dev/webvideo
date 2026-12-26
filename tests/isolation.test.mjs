import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { listen } from './helpers/server.mjs';
import { findBrowser, launchCdp, waitFor } from './helpers/chromium.mjs';

let sharedCdpPromise;
async function getSharedCdp(browserPath) {
  if (!sharedCdpPromise) {
    sharedCdpPromise = launchCdp(browserPath);
  }
  return sharedCdpPromise;
}
after(async () => {
  if (sharedCdpPromise) {
    const cdp = await sharedCdpPromise.catch(() => undefined);
    await cdp?.close();
  }
});

test('bridge origin, command, state patch, and HTML view payload validation', async () => {
  const {
    parseExpectedOrigin,
    isAllowedMessageOrigin,
    parseHostCommand,
    sanitizePlayerStatePatch,
    parseViewApplied,
    parseViewNavigate,
    parseViewKey,
    parseViewGeometry,
    resolveHtmlPostMessageTarget,
  } = await import('../dist/bridge.js');

  assert.deepEqual(
    resolveHtmlPostMessageTarget({ expectedOrigin: 'https://publisher.example', opaque: false }),
    { targetOrigin: 'https://publisher.example', isWildcard: false, isOpaque: false },
  );
  assert.deepEqual(
    resolveHtmlPostMessageTarget({ expectedOrigin: 'https://publisher.example', opaque: true }),
    { targetOrigin: '*', isWildcard: true, isOpaque: true },
  );
  assert.deepEqual(
    resolveHtmlPostMessageTarget({ expectedOrigin: undefined, opaque: false }),
    { targetOrigin: '*', isWildcard: true, isOpaque: false },
  );

  assert.equal(parseExpectedOrigin('https://publisher.example/views/app/index.html'), 'https://publisher.example');
  assert.equal(parseExpectedOrigin('javascript:alert(1)'), undefined);
  assert.equal(parseExpectedOrigin('not-a-url'), undefined);

  assert.equal(isAllowedMessageOrigin('https://publisher.example', 'https://publisher.example'), true);
  assert.equal(isAllowedMessageOrigin('https://other.example', 'https://publisher.example'), false);
  assert.equal(isAllowedMessageOrigin('null', 'https://publisher.example', { allowOpaque: true }), true);
  assert.equal(isAllowedMessageOrigin('null', 'https://publisher.example', { allowOpaque: false }), false);
  assert.equal(isAllowedMessageOrigin('https://any.example', undefined), true);

  assert.deepEqual(parseHostCommand({ type: 'webvideo:cmd', command: 'seek', ms: 1500 }), { command: 'seek', ms: 1500 });
  assert.equal(parseHostCommand({ type: 'webvideo:cmd', command: 'seek', ms: -1 }), undefined);
  assert.equal(parseHostCommand({ type: 'webvideo:cmd', command: 'seek', ms: Number.NaN }), undefined);
  assert.equal(parseHostCommand({ type: 'webvideo:cmd', command: 'setRate', rate: 10 }), undefined);
  assert.deepEqual(parseHostCommand({ type: 'webvideo:cmd', command: 'setRate', rate: 1.5 }), { command: 'setRate', rate: 1.5 });
  assert.equal(parseHostCommand({ type: 'webvideo:cmd', command: 'setVolume', volume: 2 }), undefined);
  assert.deepEqual(parseHostCommand({ type: 'webvideo:cmd', command: 'setAppearance', theme: null }), { command: 'setAppearance', theme: 'dark' });
  assert.equal(parseHostCommand({ type: 'webvideo:cmd', command: 'setAppearance', theme: 'neon' }), undefined);
  assert.equal(parseHostCommand({ type: 'webvideo:cmd', command: 'eval', code: '1+1' }), undefined);

  const patch = sanitizePlayerStatePatch({
    status: 'playing',
    elapsedMs: 1200,
    durationMs: 4000,
    rate: 1.25,
    playbackRate: 3,
    muted: true,
    unexpected: 'ignored',
  });
  assert.deepEqual(patch, { status: 'playing', elapsedMs: 1200, durationMs: 4000, rate: 1.25, muted: true });

  assert.deepEqual(parseViewApplied({ type: 'webvideo:applied', view: 'v1', step: 0 }), { view: 'v1', step: 0 });
  assert.equal(parseViewApplied({ type: 'webvideo:applied', view: {} }), undefined);
  assert.deepEqual(parseViewNavigate({ type: 'webvideo:navigate', view: 'v2', step: 1 }), { view: 'v2', step: 1 });
  assert.deepEqual(parseViewKey({ type: 'webvideo:key', key: 'Space' }), { key: ' ' });
  assert.equal(parseViewKey({ type: 'webvideo:key', key: 'a' }), undefined);

  const parsedGeom = parseViewGeometry({
    type: 'webvideo:geometry',
    requestId: 'm-0-1',
    geometry: {
      hl1: { box: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 } },
      unrequested: { box: { x: 0, y: 0, width: 1, height: 1 } },
      badBox: { box: { x: 99, y: 0, width: 1, height: 1 } },
    },
  }, new Set(['hl1', 'badBox']));
  assert.ok(parsedGeom);
  assert.deepEqual(Object.keys(parsedGeom.geometry), ['hl1']);
  assert.deepEqual(parsedGeom.geometry.hl1, { box: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 } });
});

test('URL helpers distinguish external HTTP(S) media from same-origin HTML execution', async () => {
  const { resolveHttpUrl, resolveSameOriginHtmlUrl } = await import('../dist/urls.js');
  const base = new URL('https://publisher.example/videos/demo/webvideo.json');

  // Passive media / nested / locale references allow HTTP(S) including external origins
  assert.equal(resolveHttpUrl('assets/clip.mp4', base)?.href, 'https://publisher.example/videos/demo/assets/clip.mp4');
  assert.equal(resolveHttpUrl('https://cdn.example/media/clip.mp4', base)?.href, 'https://cdn.example/media/clip.mp4');
  assert.equal(resolveHttpUrl('javascript:alert(1)', base), undefined);
  assert.equal(resolveHttpUrl('data:text/html,hi', base), undefined);
  assert.equal(resolveHttpUrl('file:///etc/passwd', base), undefined);

  // Active kind: "html" views must stay on the declaring manifest's own HTTP(S) origin
  assert.equal(resolveSameOriginHtmlUrl('views/app/index.html', base)?.href, 'https://publisher.example/videos/demo/views/app/index.html');
  assert.equal(resolveSameOriginHtmlUrl('https://publisher.example/shared/view.html', base)?.href, 'https://publisher.example/shared/view.html');
  assert.equal(resolveSameOriginHtmlUrl('https://host.example/internal.html', base), undefined);
  assert.equal(resolveSameOriginHtmlUrl('https://other.example/view.html', base), undefined);
  assert.equal(resolveSameOriginHtmlUrl('javascript:alert(1)', base), undefined);
  assert.equal(resolveSameOriginHtmlUrl('data:text/html,<script>1</script>', base), undefined);
  assert.equal(resolveSameOriginHtmlUrl('blob:https://publisher.example/123', base), undefined);

  // Local CLI remote-proxy preview preserves the upstream publisher origin without relaxing other origins
  const localProxyBase = new URL('http://127.0.0.1:4173/webvideo.json');
  assert.equal(
    resolveSameOriginHtmlUrl('https://publisher.example/video/views/app/index.html?variant=de', localProxyBase, 'https://publisher.example')?.href,
    'https://publisher.example/video/views/app/index.html?variant=de',
  );
  assert.equal(resolveSameOriginHtmlUrl('https://other.example/view.html', localProxyBase, 'https://publisher.example'), undefined);
  assert.equal(resolveSameOriginHtmlUrl('javascript:alert(1)', localProxyBase, 'https://publisher.example'), undefined);
});

function createPlayerServer() {
  const playerJs = readFileSync(resolve('packages/player/player.js'), 'utf8');
  const embedJs = readFileSync(resolve('packages/player/embed.js'), 'utf8');
  const indexHtml = readFileSync(resolve('packages/player/index.html'), 'utf8');

  return createServer((req, res) => {
    const url = new URL(req.url, 'http://player.localhost');
    if (url.pathname === '/index.html' || url.pathname === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'host_secret=player_cookie_val; Path=/',
      });
      res.end(indexHtml);
      return;
    }
    if (url.pathname === '/plain-embed.html') {
      const target = url.searchParams.get('target');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'host_secret=player_cookie_val; Path=/',
      });
      res.end(`<!doctype html><title>Plain Embed</title><iframe id="f" src="${target}" style="width:600px;height:400px"></iframe>`);
      return;
    }
    if (url.pathname === '/player.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(playerJs);
      return;
    }
    if (url.pathname === '/embed.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      res.end(embedJs);
      return;
    }
    if (url.pathname === '/secret') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('TOP_SECRET_PLAYER_DATA');
      return;
    }
    res.writeHead(404); res.end('not found');
  });
}

const pubViewHtml = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Publisher View</title>
<body>
  <div id="status">init</div>
  <form id="pub-form" action="/api/form-submit" method="get" target="form-sink">
    <input id="pub-input" name="q" value="hello">
    <button id="pub-submit" type="submit">Submit</button>
  </form>
  <iframe name="form-sink" id="form-sink" style="width:1px;height:1px;border:0"></iframe>
  <button id="pub-btn" type="button">Click</button>
  <script>
    window.__probe = {
      instanceId: Math.random().toString(36).slice(2),
      viewOrigin: window.location.origin,
      stepsReceived: 0,
      viewsSeen: [],
      buttonClicks: 0,
      formSubmitEventFired: false,
      formSinkLoaded: false,
      hashNavigated: false,
      checkIsolation(forbiddenOrigins) {
        let parentDocBlocked = false;
        let topDocBlocked = false;
        let parentStorageBlocked = false;
        try { void window.parent.document.title; } catch { parentDocBlocked = true; }
        try { void window.top.document.title; } catch { topDocBlocked = true; }
        try { void window.parent.localStorage.getItem('host_secret'); } catch { parentStorageBlocked = true; }
        const cookieHasHostSecret = document.cookie.includes('host_secret');
        let localStorageHasHostSecret = false;
        try {
          localStorageHasHostSecret = Boolean(
            localStorage.getItem('host_secret') || localStorage.getItem('player_secret')
          );
        } catch {}
        return Promise.all([
          fetch('/api/ping').then(r => r.ok).catch(() => false),
          ...forbiddenOrigins.map(origin =>
            fetch(origin + '/secret').then(() => false).catch(() => true)
          ),
        ]).then(([publisherApiOk, ...blockedList]) => ({
          instanceId: this.instanceId,
          viewOrigin: window.location.origin,
          stepsReceived: this.stepsReceived,
          viewsSeen: [...this.viewsSeen],
          buttonClicks: this.buttonClicks,
          formSubmitEventFired: this.formSubmitEventFired,
          formSinkLoaded: this.formSinkLoaded,
          hashNavigated: this.hashNavigated,
          parentDocBlocked,
          topDocBlocked,
          parentStorageBlocked,
          cookieHasHostSecret,
          localStorageHasHostSecret,
          publisherApiOk,
          allHostFetchesBlocked: blockedList.every(Boolean),
        }));
      },
    };

    document.getElementById('pub-btn').addEventListener('click', () => {
      window.__probe.buttonClicks++;
    });
    document.getElementById('pub-form').addEventListener('submit', () => {
      window.__probe.formSubmitEventFired = true;
    });
    document.getElementById('form-sink').addEventListener('load', () => {
      try {
        if (document.getElementById('form-sink').contentDocument?.getElementById('submitted')) {
          window.__probe.formSinkLoaded = true;
        }
      } catch {}
    });
    window.addEventListener('hashchange', () => {
      window.__probe.hashNavigated = true;
    });
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'webvideo:step') {
        window.__probe.stepsReceived++;
        if (msg.view && window.__probe.viewsSeen[window.__probe.viewsSeen.length - 1] !== msg.view) {
          window.__probe.viewsSeen.push(msg.view);
        }
      }
    });
    window.parent.postMessage({ type: 'webvideo:applied', view: 'v1', step: 0 }, '*');
  </script>
</body>
</html>`;

const pubManifest = {
  version: 1,
  title: 'Benign Isolation Fixture',
  viewport: { width: 1280, height: 720 },
  duration_ms: 4000,
  visuals: [
    { id: 'v1', kind: 'html', src: 'views/app/index.html', view: 'v1', start_ms: 0, end_ms: 2000 },
    { id: 'v2', kind: 'html', src: 'views/app/index.html', view: 'v2', start_ms: 2000, end_ms: 4000 },
  ],
};

test('third-party HTML keeps publisher origin isolation and normal interactions across load, seek, reuse, navigation, and replay', { timeout: 60000 }, async t => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }


  const pubServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://publisher.localhost');
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (url.pathname === '/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify(pubManifest));
      return;
    }
    if (url.pathname === '/redirect-child/webvideo.json') {
      res.writeHead(302, { Location: `http://pub-b.localhost:${pubBPort}/child/webvideo.json`, ...cors });
      res.end();
      return;
    }
    if (url.pathname === '/views/app/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pubViewHtml);
      return;
    }
    if (url.pathname === '/api/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === '/api/form-submit') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><div id="submitted">ok</div>');
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  const playerServer = createPlayerServer();

  let pubPort, playerPort, hostPort;
  const hostServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://host.localhost');
    if (url.pathname === '/embed-test.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'host_secret=host_cookie_val; Path=/',
      });
      res.end(`<!doctype html>
<title>Host App</title>
<script type="module" src="http://player.localhost:${playerPort}/embed.js"></script>
<webvideo-player id="wv" player-src="http://player.localhost:${playerPort}/index.html" src="http://publisher.localhost:${pubPort}/webvideo.json"></webvideo-player>`);
      return;
    }
    if (url.pathname === '/secret') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('TOP_SECRET_HOST_DATA');
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  let cdp;
  try {
    pubPort = await listen(pubServer);
    playerPort = await listen(playerServer);
    hostPort = await listen(hostServer);

    const pubOrigin = `http://publisher.localhost:${pubPort}`;
    const playerOrigin = `http://player.localhost:${playerPort}`;
    const hostOrigin = `http://host.localhost:${hostPort}`;

    cdp = await getSharedCdp(browserPath);

    const { openTab, evaluate, attachFrame } = cdp;

    function assertIsolated(result, expectedOrigin, label) {
      assert.equal(result.viewOrigin, expectedOrigin, `${label}: viewOrigin`);
      assert.equal(result.parentDocBlocked, true, `${label}: parentDocBlocked`);
      assert.equal(result.topDocBlocked, true, `${label}: topDocBlocked`);
      assert.equal(result.parentStorageBlocked, true, `${label}: parentStorageBlocked`);
      assert.equal(result.cookieHasHostSecret, false, `${label}: cookieHasHostSecret`);
      assert.equal(result.localStorageHasHostSecret, false, `${label}: localStorageHasHostSecret`);
      assert.equal(result.allHostFetchesBlocked, true, `${label}: allHostFetchesBlocked`);
      assert.equal(result.publisherApiOk, true, `${label}: publisherApiOk`);
    }

    // 1. Baseline: ordinary cross-origin iframe embed (playerOrigin -> pubOrigin)
    {
      const tab = await openTab(`${playerOrigin}/plain-embed.html?target=${encodeURIComponent(pubOrigin + '/views/app/index.html')}`);
      await waitFor(() => evaluate(tab.sessionId, `document.readyState === 'complete'`));
      await evaluate(tab.sessionId, `localStorage.setItem('player_secret', 'p-secret')`);
      const pubSession = await attachFrame(`${pubOrigin}/views/app/index.html`);
      await waitFor(() => evaluate(pubSession, `Boolean(window.__probe)`));
      await evaluate(pubSession, `document.getElementById('pub-btn').click(); document.getElementById('pub-submit').click();`);
      await waitFor(() => evaluate(pubSession, `window.__probe.formSinkLoaded`));
      const baseline = await evaluate(pubSession, `window.__probe.checkIsolation([${JSON.stringify(playerOrigin)}])`);
      assertIsolated(baseline, pubOrigin, 'ordinary iframe embed');
      assert.equal(baseline.buttonClicks, 1);
      assert.equal(baseline.formSubmitEventFired, true);
      assert.equal(baseline.formSinkLoaded, true);
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }

    // 2. Hosted WebVideo player (playerOrigin -> remote pubOrigin/webvideo.json)
    {
      const tab = await openTab(`${playerOrigin}/index.html?url=${encodeURIComponent(pubOrigin + '/webvideo.json')}`);
      await waitFor(() => evaluate(tab.sessionId, `Boolean(document.getElementById('wv-hero'))`));
      await evaluate(tab.sessionId, `localStorage.setItem('player_secret', 'p-secret')`);
      const pubSession = await attachFrame(`${pubOrigin}/views/app/index.html`);
      await waitFor(() => evaluate(pubSession, `Boolean(window.__probe) && window.__probe.stepsReceived >= 1`));

      // First load / preload isolation check
      const onLoad = await evaluate(pubSession, `window.__probe.checkIsolation([${JSON.stringify(playerOrigin)}])`);
      assertIsolated(onLoad, pubOrigin, 'hosted player on load');

      // Interactive click, form submit, and in-frame hash navigation
      await evaluate(pubSession, `document.getElementById('pub-btn').click(); document.getElementById('pub-submit').click(); window.location.hash = '#nav';`);
      await waitFor(() => evaluate(pubSession, `window.__probe.formSinkLoaded && window.__probe.hashNavigated`));

      // Drive the timeline scrubber (role="slider") into v2 (frame reuse) and back to v1 (replay)
      await evaluate(tab.sessionId, `(() => {
        const scrub = document.querySelector('.wv-scrub[role="slider"]');
        if (!scrub) throw new Error('Missing timeline scrubber');
        for (let i = 0; i < 3; i++) {
          scrub.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        }
      })()`);
      await waitFor(() => evaluate(pubSession, `window.__probe.viewsSeen.includes('v2')`));
      await evaluate(tab.sessionId, `(() => {
        const scrub = document.querySelector('.wv-scrub[role="slider"]');
        scrub.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      })()`);
      await waitFor(() => evaluate(pubSession, `window.__probe.viewsSeen[window.__probe.viewsSeen.length - 1] === 'v1'`));

      const afterReplay = await evaluate(pubSession, `window.__probe.checkIsolation([${JSON.stringify(playerOrigin)}])`);
      assertIsolated(afterReplay, pubOrigin, 'hosted player after seek, reuse, navigation, and replay');
      assert.equal(afterReplay.instanceId, onLoad.instanceId, 'pooled iframe reused without losing isolation');
      assert.deepEqual(afterReplay.viewsSeen, ['v1', 'v2', 'v1']);
      assert.equal(afterReplay.buttonClicks, 1);
      assert.equal(afterReplay.formSubmitEventFired, true);
      assert.equal(afterReplay.formSinkLoaded, true);
      assert.equal(afterReplay.hashNavigated, true);
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }

    // 3. Embedded <webvideo-player> (hostOrigin -> playerOrigin -> pubOrigin)
    {
      const tab = await openTab(`${hostOrigin}/embed-test.html`);
      await waitFor(() => evaluate(tab.sessionId, `document.readyState === 'complete'`));
      await evaluate(tab.sessionId, `localStorage.setItem('host_secret', 'h-secret')`);
      const pubSession = await attachFrame(`${pubOrigin}/views/app/index.html`);
      await waitFor(() => evaluate(pubSession, `Boolean(window.__probe) && window.__probe.stepsReceived >= 1`));

      const initial = await evaluate(pubSession, `window.__probe.checkIsolation([${JSON.stringify(hostOrigin)}, ${JSON.stringify(playerOrigin)}])`);
      assertIsolated(initial, pubOrigin, 'embedded player on load');

      // Normal JS click + HTML form submission inside sandboxed <webvideo-player>
      await evaluate(pubSession, `document.getElementById('pub-btn').click(); document.getElementById('pub-submit').click();`);
      await waitFor(() => evaluate(pubSession, `window.__probe.formSinkLoaded`));

      // Seek to v2 (frame reuse) and restart (replay) via <webvideo-player> host API
      await evaluate(tab.sessionId, `document.getElementById('wv').seek(2500)`);
      await waitFor(() => evaluate(pubSession, `window.__probe.viewsSeen.includes('v2')`));
      await evaluate(tab.sessionId, `document.getElementById('wv').restart()`);
      await waitFor(() => evaluate(pubSession, `window.__probe.viewsSeen[window.__probe.viewsSeen.length - 1] === 'v1'`));

      const afterReplay = await evaluate(pubSession, `window.__probe.checkIsolation([${JSON.stringify(hostOrigin)}, ${JSON.stringify(playerOrigin)}])`);
      assertIsolated(afterReplay, pubOrigin, 'embedded player after seek, reuse, and replay');
      assert.equal(afterReplay.instanceId, initial.instanceId, 'pooled iframe reused across v1 -> v2 -> v1');
      assert.deepEqual(afterReplay.viewsSeen, ['v1', 'v2', 'v1']);
      assert.equal(afterReplay.buttonClicks, 1);
      assert.equal(afterReplay.formSubmitEventFired, true);
      assert.equal(afterReplay.formSinkLoaded, true);
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }
  } finally {
    for (const s of [pubServer, playerServer, hostServer]) {
      s.closeAllConnections?.();
      s.close();
    }
  }
});

test('host/player/view bridges allow controls, choices, and active geometry while rejecting spoofed or stale messages', { timeout: 60000 }, async t => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }


  const bridgeViewHtml = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Bridge Fixture View</title>
<body>
  <div id="target-el" style="position:fixed;left:10%;top:20%;width:40%;height:15%">Target</div>
  <script>
    window.__bridgeLog = { measureIds: [], lastElapsedMs: 0, viewsSeen: [] };
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'webvideo:step') {
        window.__bridgeLog.lastElapsedMs = msg.elapsedMs;
        if (msg.view && window.__bridgeLog.viewsSeen[window.__bridgeLog.viewsSeen.length - 1] !== msg.view) {
          window.__bridgeLog.viewsSeen.push(msg.view);
        }
      }
      if (msg.type === 'webvideo:measure') {
        window.__bridgeLog.measureIds.push(msg.requestId);
        const geometry = {};
        for (const item of msg.targets || []) {
          geometry[item.id] = { box: { x: 0.1, y: 0.2, width: 0.4, height: 0.15 } };
        }
        // Also attempt to smuggle an unrequested target key (must be ignored by player)
        geometry.smuggled = { box: { x: 0, y: 0, width: 1, height: 1 } };
        window.parent.postMessage({ type: 'webvideo:geometry', requestId: msg.requestId, geometry }, '*');
      }
    });
    window.parent.postMessage({ type: 'webvideo:applied', view: 'v1', step: 0 }, '*');
  </script>
</body>
</html>`;

  const bridgeManifest = {
    version: 1,
    title: 'Bridge Permissions Fixture',
    viewport: { width: 1280, height: 720 },
    duration_ms: 4000,
    visuals: [
      { id: 'v1', kind: 'html', src: 'views/bridge/index.html', view: 'v1', start_ms: 0, end_ms: 2000 },
      { id: 'v2', kind: 'html', src: 'views/bridge/index.html', view: 'v2', start_ms: 2000, end_ms: 4000 },
    ],
    effects: [
      {
        id: 'hl1',
        kind: 'highlight',
        visual: 'v1',
        start_ms: 0,
        end_ms: 2000,
        target: { selector: '#target-el', box: { x: 0, y: 0, width: 0.5, height: 0.5 } },
        color: '#60a5fa',
        opacity: 0.4,
      },
    ],
    interactions: [
      {
        id: 'pick',
        kind: 'choice',
        start_ms: 0,
        end_ms: 2000,
        label: 'Pick destination',
        point: { x: 0.6, y: 0.55 },
        choices: [{ id: 'jump-v2', label: 'Jump to v2', action: { seek: { at_ms: 2500 } } }],
      },
    ],
  };

  const pubServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://publisher.localhost');
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (url.pathname === '/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify(bridgeManifest));
      return;
    }
    if (url.pathname === '/views/bridge/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(bridgeViewHtml);
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  const playerServer = createPlayerServer();

  let pubPort, playerPort, hostPort;
  const hostServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://host.localhost');
    if (url.pathname === '/host.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<title>Bridge Host</title>
<script type="module" src="http://player.localhost:${playerPort}/embed.js"></script>
<webvideo-player id="wv" player-src="http://player.localhost:${playerPort}/index.html" src="http://publisher.localhost:${pubPort}/webvideo.json"></webvideo-player>
<script>
  window.__interactions = [];
  window.__ready = false;
  const wv = document.getElementById('wv');
  wv.addEventListener('webvideo:ready', () => { window.__ready = true; });
  wv.addEventListener('webvideo:interaction', ev => { window.__interactions.push(ev.detail); });
</script>`);
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  let cdp;
  try {
    pubPort = await listen(pubServer);
    playerPort = await listen(playerServer);
    hostPort = await listen(hostServer);

    const pubOrigin = `http://publisher.localhost:${pubPort}`;
    const playerOrigin = `http://player.localhost:${playerPort}`;
    const hostOrigin = `http://host.localhost:${hostPort}`;

    cdp = await getSharedCdp(browserPath);
    const { browserContextId, sessionId: hostSession } = await cdp.openTab(`${hostOrigin}/host.html`);
    const { evaluate: evalIn, attachFrame } = cdp;

    await waitFor(() => evalIn(hostSession, `window.__ready === true`));
    const playerSession = await attachFrame(`${playerOrigin}/index.html`);
    const pubSession = await attachFrame(`${pubOrigin}/views/bridge/index.html`);

    // 1. Active geometry measurement succeeds on v1
    await waitFor(() => evalIn(pubSession, `window.__bridgeLog.measureIds.length >= 1`));
    const firstMeasureId = await evalIn(pubSession, `window.__bridgeLog.measureIds[0]`);

    // 2. Normal host playback controls work
    await evalIn(hostSession, `document.getElementById('wv').setRate(1.5); document.getElementById('wv').setMuted(true);`);
    await waitFor(() => evalIn(hostSession, `document.getElementById('wv').state.rate === 1.5 && document.getElementById('wv').state.muted === true`));

    // 3. Unrelated / forged messages leave playback state unchanged
    await evalIn(hostSession, `window.postMessage({ type: 'webvideo:state', detail: { status: 'spoofed', elapsedMs: 9999, rate: 4 } }, '*')`);
    await evalIn(pubSession, `window.parent.postMessage({ type: 'webvideo:cmd', command: 'seek', ms: 3500 }, '*')`);
    // A legitimate state change sent after the forged messages acts as a barrier.
    await evalIn(hostSession, "document.getElementById('wv').setMuted(false)");
    await waitFor(() => evalIn(hostSession, "document.getElementById('wv').state.muted === false"));
    const stateAfterSpoof = await evalIn(hostSession, `document.getElementById('wv').state`);
    assert.notEqual(stateAfterSpoof.status, 'spoofed');
    assert.equal(stateAfterSpoof.rate, 1.5);
    assert.ok(stateAfterSpoof.elapsedMs < 2000, `HTML view webvideo:cmd must not seek player (got ${stateAfterSpoof.elapsedMs})`);

    // 4. Stage choice interaction works and advances to v2 (retiring v1's pending/old measurement request)
    await evalIn(playerSession, `document.querySelector('.wv-inter-choice-btn')?.click()`);
    await waitFor(() => evalIn(hostSession, `window.__interactions.length === 1`));
    await waitFor(() => evalIn(pubSession, `window.__bridgeLog.viewsSeen.includes('v2')`));
    await evalIn(hostSession, `document.getElementById('wv').pause()`);

    // 5. Replaying stale measurement reply from v1 after frame reuse to v2 leaves playback state unchanged
    await evalIn(pubSession, `window.parent.postMessage({ type: 'webvideo:geometry', requestId: ${JSON.stringify(firstMeasureId)}, geometry: { hl1: { box: { x: 0.9, y: 0.9, width: 0.1, height: 0.1 } } } }, '*')`);
    await evalIn(hostSession, "document.getElementById('wv').setMuted(true)");
    await waitFor(() => evalIn(hostSession, "document.getElementById('wv').state.muted === true"));
    const finalState = await evalIn(hostSession, `document.getElementById('wv').state`);
    assert.ok(finalState.elapsedMs >= 2000, 'player stays on v2 after stale geometry replay');
    assert.equal(finalState.rate, 1.5);

    await cdp.send('Target.disposeBrowserContext', { browserContextId });
  } finally {
    for (const s of [pubServer, playerServer, hostServer]) {
      s.closeAllConnections?.();
      s.close();
    }
  }
});

test('nested, localized, and mixed-origin fixtures preserve origin boundaries, external media, and broken-child resilience', { timeout: 60000 }, async t => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }


  let pubAPort, pubBPort, mediaPort, playerPort, hostPort;
  let hostSecretViewHits = 0;

  const mediaServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://media.localhost');
    if (url.pathname === '/badge.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Access-Control-Allow-Origin': '*' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#60a5fa"/></svg>');
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  const pubBServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://pub-b.localhost');
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (url.pathname === '/child/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({
        version: 1,
        title: 'Nested Child on Publisher B',
        lang: 'en',
        viewport: { width: 640, height: 360 },
        duration_ms: 4000,
        visuals: [
          // Absolute URL on pubB's own final origin (tests redirected manifest adoption of Response.url)
          { id: 'child-html', kind: 'html', src: `http://pub-b.localhost:${pubBPort}/child/views/app/index.html`, view: 'child', start_ms: 0, end_ms: 4000 },
        ],
      }));
      return;
    }
    if (url.pathname === '/de/webvideo.de.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({
        version: 1,
        title: 'Lokalisierte Version auf Publisher B',
        lang: 'de',
        viewport: { width: 1280, height: 720 },
        duration_ms: 4000,
        chapters: [
          { id: 'intro', index: 1, title: 'Einleitung', start_ms: 0, end_ms: 2000, transcript: [], notes: [], links: [] },
          { id: 'part2', index: 2, title: 'Teil 2', start_ms: 2000, end_ms: 4000, transcript: [], notes: [], links: [] },
        ],
        visuals: [
          { id: 'de-html', kind: 'html', src: 'views/de-app/index.html', view: 'de', start_ms: 0, end_ms: 4000 },
        ],
      }));
      return;
    }
    if (url.pathname === '/child/views/app/index.html' || url.pathname === '/de/views/de-app/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pubViewHtml);
      return;
    }
    if (url.pathname === '/api/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, origin: 'pub-b' }));
      return;
    }
    if (url.pathname === '/api/form-submit') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><div id="submitted">ok</div>');
      return;
    }
    if (url.pathname === '/secret') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('PUB_B_SECRET');
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  const pubAServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://pub-a.localhost');
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (url.pathname === '/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({
        version: 1,
        title: 'Mixed-Origin Parent on Publisher A',
        lang: 'en',
        viewport: { width: 1280, height: 720 },
        duration_ms: 4000,
        chapters: [
          { id: 'intro', index: 1, title: 'Intro', start_ms: 0, end_ms: 2000, transcript: [], notes: [], links: [] },
          { id: 'part2', index: 2, title: 'Part 2', start_ms: 2000, end_ms: 4000, transcript: [], notes: [], links: [] },
        ],
        captions: [
          {
            lang: 'en',
            label: 'English',
            default: true,
            cues: [
              { index: 1, start_ms: 0, end_ms: 2000, text: 'Parent caption intro' },
              { index: 2, start_ms: 2000, end_ms: 4000, text: 'Parent caption part two' },
            ],
          },
        ],
        locales: [
          { lang: 'de', label: 'Deutsch', src: `http://pub-b.localhost:${pubBPort}/de/webvideo.de.json` },
          { lang: 'fr', label: 'Français', src: `http://pub-b.localhost:${pubBPort}/missing/webvideo.fr.json` },
        ],
        visuals: [
          { id: 'parent-html', kind: 'html', src: 'views/app/index.html', view: 'parent', start_ms: 0, end_ms: 4000, z: 1 },
          // Passive cross-origin media must load normally
          { id: 'ext-media', kind: 'svg', src: `http://media.localhost:${mediaPort}/badge.svg`, start_ms: 0, end_ms: 4000, z: 2, box: { x: 0.02, y: 0.02, width: 0.15, height: 0.08 } },
          // Disallowed cross-origin & javascript: HTML execution must be rejected without crashing playback
          { id: 'forbidden-cross-html', kind: 'html', src: `http://host.localhost:${hostPort}/secret-view.html`, start_ms: 0, end_ms: 4000, z: 3 },
          { id: 'forbidden-js-html', kind: 'html', src: 'javascript:window.parent.document.title="pwned"', start_ms: 0, end_ms: 4000, z: 4 },
          // Valid cross-origin nested webvideo via redirect (pubA -> 302 -> pubB)
          { id: 'nested-ok', kind: 'webvideo', src: 'redirect-child/webvideo.json', muted: true, start_ms: 0, end_ms: 4000, z: 5, box: { x: 0.55, y: 0.1, width: 0.4, height: 0.4 } },
          // Broken nested webvideo (404) must not disrupt parent captions or seeking
          { id: 'nested-broken', kind: 'webvideo', src: `http://pub-b.localhost:${pubBPort}/missing/webvideo.json`, muted: true, start_ms: 0, end_ms: 4000, z: 6, box: { x: 0.55, y: 0.55, width: 0.4, height: 0.35 } },
        ],
      }));
      return;
    }
    if (url.pathname === '/redirect-child/webvideo.json') {
      res.writeHead(302, { Location: `http://pub-b.localhost:${pubBPort}/child/webvideo.json`, ...cors });
      res.end();
      return;
    }
    if (url.pathname === '/views/app/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pubViewHtml);
      return;
    }
    if (url.pathname === '/api/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, origin: 'pub-a' }));
      return;
    }
    if (url.pathname === '/api/form-submit') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><div id="submitted">ok</div>');
      return;
    }
    if (url.pathname === '/secret') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('PUB_A_SECRET');
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  const playerServer = createPlayerServer();

  const hostServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://host.localhost');
    if (url.pathname === '/host.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'host_secret=host_cookie_val; Path=/',
      });
      res.end(`<!doctype html>
<title>Mixed-Origin Host</title>
<script type="module" src="http://player.localhost:${playerPort}/embed.js"></script>
<webvideo-player id="wv" captions="on" player-src="http://player.localhost:${playerPort}/index.html" src="http://pub-a.localhost:${pubAPort}/webvideo.json"></webvideo-player>
<script>
  window.__ready = false;
  window.__errors = [];
  const wv = document.getElementById('wv');
  wv.addEventListener('webvideo:ready', () => { window.__ready = true; });
  wv.addEventListener('webvideo:error', ev => { window.__errors.push(ev.detail?.message ?? 'error'); });
</script>`);
      return;
    }
    if (url.pathname === '/secret-view.html') {
      hostSecretViewHits++;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>Host Secret View</title><p>Must never be framed by pubA</p>');
      return;
    }
    if (url.pathname === '/secret') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('HOST_SECRET');
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  let cdp;
  try {
    mediaPort = await listen(mediaServer);
    pubBPort = await listen(pubBServer);
    pubAPort = await listen(pubAServer);
    playerPort = await listen(playerServer);
    hostPort = await listen(hostServer);

    const mediaOrigin = `http://media.localhost:${mediaPort}`;
    const pubAOrigin = `http://pub-a.localhost:${pubAPort}`;
    const pubBOrigin = `http://pub-b.localhost:${pubBPort}`;
    const playerOrigin = `http://player.localhost:${playerPort}`;
    const hostOrigin = `http://host.localhost:${hostPort}`;

    cdp = await getSharedCdp(browserPath);
    const { browserContextId, sessionId: hostSession } = await cdp.openTab(`${hostOrigin}/host.html`);
    const { evaluate: evalIn, attachFrame } = cdp;

    await waitFor(() => evalIn(hostSession, `window.__ready === true`));
    await evalIn(hostSession, `localStorage.setItem('host_secret', 'h-secret')`);

    const playerSession = await attachFrame(`${playerOrigin}/index.html`);
    const pubASession = await attachFrame(`${pubAOrigin}/views/app/index.html`);
    const pubBChildSession = await attachFrame(`${pubBOrigin}/child/views/app/index.html`);

    await waitFor(() => evalIn(pubASession, `Boolean(window.__probe) && window.__probe.stepsReceived >= 1`));
    await waitFor(() => evalIn(pubBChildSession, `Boolean(window.__probe) && window.__probe.stepsReceived >= 1`));

    // 1. Cross-origin HTML view & javascript: HTML view were never framed or requested
    assert.equal(hostSecretViewHits, 0, 'cross-origin kind: "html" targeting host must never be fetched');
    const iframeAudit = await evalIn(playerSession, `(() => {
      const frames = [...document.querySelectorAll('iframe')];
      const extImg = document.querySelector('img[src="${mediaOrigin}/badge.svg"]');
      return {
        srcs: frames.map(f => f.src),
        allCrossOriginSandboxed: frames.every(f =>
          f.sandbox.contains('allow-scripts')
          && f.sandbox.contains('allow-same-origin')
          && f.sandbox.contains('allow-forms')
          && !f.sandbox.contains('allow-popups-to-escape-sandbox')
          && !f.getAttribute('allow'),
        ),
        extMediaLoaded: Boolean(extImg && extImg.complete && extImg.naturalWidth > 0),
        captionText: document.getElementById('wv-captions')?.textContent?.trim() ?? '',
      };
    })()`);
    assert.equal(iframeAudit.srcs.length, 2, 'only pubA view and pubB nested view iframes exist');
    assert.equal(iframeAudit.allCrossOriginSandboxed, true, 'cross-origin HTML iframes preserve sandbox and do not transfer host allow permissions');
    assert.equal(iframeAudit.extMediaLoaded, true, 'external passive SVG media loads normally');
    assert.equal(iframeAudit.captionText, 'Parent caption intro', 'parent captions render despite broken sibling child');

    // 2. Parent view (pubA) and nested child view (pubB) are isolated in their own origins and support normal interactions
    await evalIn(pubBChildSession, `document.getElementById('pub-btn').click(); document.getElementById('pub-submit').click();`);
    await waitFor(() => evalIn(pubBChildSession, `window.__probe.formSinkLoaded`));

    const pubAIso = await evalIn(pubASession, `window.__probe.checkIsolation([${JSON.stringify(hostOrigin)}, ${JSON.stringify(playerOrigin)}, ${JSON.stringify(pubBOrigin)}])`);
    assert.equal(pubAIso.viewOrigin, pubAOrigin);
    assert.equal(pubAIso.parentDocBlocked, true);
    assert.equal(pubAIso.topDocBlocked, true);
    assert.equal(pubAIso.allHostFetchesBlocked, true);
    assert.equal(pubAIso.publisherApiOk, true);

    const pubBIso = await evalIn(pubBChildSession, `window.__probe.checkIsolation([${JSON.stringify(hostOrigin)}, ${JSON.stringify(playerOrigin)}, ${JSON.stringify(pubAOrigin)}])`);
    assert.equal(pubBIso.viewOrigin, pubBOrigin);
    assert.equal(pubBIso.parentDocBlocked, true);
    assert.equal(pubBIso.topDocBlocked, true);
    assert.equal(pubBIso.cookieHasHostSecret, false);
    assert.equal(pubBIso.localStorageHasHostSecret, false);
    assert.equal(pubBIso.allHostFetchesBlocked, true);
    assert.equal(pubBIso.publisherApiOk, true);
    assert.equal(pubBIso.buttonClicks, 1);
    assert.equal(pubBIso.formSinkLoaded, true);

    // 3. Seeking across chapters works normally despite broken child manifest
    await evalIn(hostSession, `document.getElementById('wv').seek(2500)`);
    await waitFor(() => evalIn(playerSession, `document.getElementById('wv-captions')?.textContent?.trim() === 'Parent caption part two'`));

    // 4. Switching to a broken locale emits an error without corrupting the active manifest
    await evalIn(hostSession, `document.getElementById('wv').setLang('fr')`);
    await waitFor(() => evalIn(hostSession, `window.__errors.length >= 1`));

    // 5. Switching to a cross-origin locale (pubB/de) evaluates it in pubB's own origin context
    await evalIn(hostSession, `document.getElementById('wv').setLang('de')`);
    const pubBLocaleSession = await attachFrame(`${pubBOrigin}/de/views/de-app/index.html`);
    await waitFor(() => evalIn(pubBLocaleSession, `Boolean(window.__probe) && window.__probe.stepsReceived >= 1`));
    await evalIn(pubBLocaleSession, `document.getElementById('pub-btn').click(); document.getElementById('pub-submit').click();`);
    await waitFor(() => evalIn(pubBLocaleSession, `window.__probe.formSinkLoaded`));

    const localeIso = await evalIn(pubBLocaleSession, `window.__probe.checkIsolation([${JSON.stringify(hostOrigin)}, ${JSON.stringify(playerOrigin)}, ${JSON.stringify(pubAOrigin)}])`);
    assert.equal(localeIso.viewOrigin, pubBOrigin);
    assert.equal(localeIso.parentDocBlocked, true);
    assert.equal(localeIso.topDocBlocked, true);
    assert.equal(localeIso.cookieHasHostSecret, false);
    assert.equal(localeIso.localStorageHasHostSecret, false);
    assert.equal(localeIso.allHostFetchesBlocked, true);
    assert.equal(localeIso.publisherApiOk, true);
    assert.equal(localeIso.buttonClicks, 1);
    assert.equal(localeIso.formSinkLoaded, true);

    await cdp.send('Target.disposeBrowserContext', { browserContextId });
  } finally {
    for (const s of [mediaServer, pubBServer, pubAServer, playerServer, hostServer]) {
      s.closeAllConnections?.();
      s.close();
    }
  }
});

test('same-origin URL helpers check playback resources while preserving outbound links', async () => {
  const { resolveHttpUrl, findDisallowedManifestResource } = await import('../dist/urls.js');
  const origin = 'https://official.example';
  const base = new URL(`${origin}/examples/demo/webvideo.json`);

  assert.equal(resolveHttpUrl('assets/pic.svg', base, origin)?.href, `${origin}/examples/demo/assets/pic.svg`);
  assert.equal(resolveHttpUrl(`${origin}/examples/other/webvideo.json`, base, origin)?.href, `${origin}/examples/other/webvideo.json`);
  assert.equal(resolveHttpUrl('https://external.example/webvideo.json', base, origin), undefined);
  assert.equal(resolveHttpUrl('//external.example/webvideo.json', base, origin), undefined);

  const cleanManifest = {
    version: 1,
    title: 'Demo',
    lang: 'en',
    poster: 'poster.svg',
    viewport: { width: 1280, height: 720 },
    duration_ms: 4000,
    locales: [{ lang: 'en', label: 'English', src: 'webvideo.json' }],
    visuals: [{ id: 'v1', kind: 'svg', src: 'slide.svg', start_ms: 0, end_ms: 4000 }],
    interactions: [{
      id: 'cta-1',
      kind: 'cta',
      label: 'Read docs',
      start_ms: 0,
      end_ms: 4000,
      action: { url: 'https://external.example/article' },
    }],
    chapters: [{
      id: 'ch1',
      title: 'Intro',
      start_ms: 0,
      end_ms: 4000,
      transcript: [],
      links: [{ label: 'External credit', url: 'https://external.example/credit' }],
      notes: [],
    }],
  };
  assert.equal(findDisallowedManifestResource(cleanManifest, base, origin), undefined);

  const crossPoster = { ...cleanManifest, poster: 'https://external.example/poster.jpg' };
  assert.deepEqual(findDisallowedManifestResource(crossPoster, base, origin), {
    field: 'poster',
    ref: 'https://external.example/poster.jpg',
  });

  const crossLocale = { ...cleanManifest, locales: [{ lang: 'de', label: 'Deutsch', src: 'https://external.example/webvideo.de.json' }] };
  assert.deepEqual(findDisallowedManifestResource(crossLocale, base, origin), {
    field: 'locales[de].src',
    ref: 'https://external.example/webvideo.de.json',
  });

  const crossVtt = { ...cleanManifest, captions: [{ lang: 'en', label: 'English', src: 'https://external.example/en.vtt' }] };
  assert.deepEqual(findDisallowedManifestResource(crossVtt, base, origin), {
    field: 'captions[en].src',
    ref: 'https://external.example/en.vtt',
  });
});

test('same-origin deployment policy blocks cross-origin playback and redirects while preserving official examples and self-hosted playback', async (t) => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }

  const playerJs = readFileSync(resolve('packages/player/player.js'), 'utf8');
  const selfHostedIndexHtml = readFileSync(resolve('packages/player/index.html'), 'utf8');
  const launchJs = readFileSync(resolve('site/launch.js'), 'utf8');
  const shellCss = readFileSync(resolve('site/shell.css'), 'utf8');
  const svgSlide = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#1e293b"/><text x="640" y="360" fill="#f8fafc" font-size="64" text-anchor="middle">Official Demo</text></svg>';
  const extSlide = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#312e81"/><text x="640" y="360" fill="#f8fafc" font-size="64" text-anchor="middle">External Demo</text></svg>';

  const externalRequests = [];
  const externalServer = createServer((req, res) => {
    const u = new URL(req.url, 'http://external.localhost');
    externalRequests.push(`${req.method} ${u.pathname}`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (u.pathname === '/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        version: 1,
        title: 'External Publisher Video',
        lang: 'en',
        viewport: { width: 1280, height: 720 },
        duration_ms: 4000,
        visuals: [{ id: 'ext-v1', kind: 'svg', src: 'slide.svg', start_ms: 0, end_ms: 4000 }],
        chapters: [{ id: 'ext-ch1', title: 'External Chapter', start_ms: 0, end_ms: 4000, transcript: [], links: [], notes: [] }],
      }));
      return;
    }
    if (u.pathname === '/slide.svg' || u.pathname === '/poster.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(extSlide);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  const externalPort = await listen(externalServer);
  const externalOrigin = `http://external.localhost:${externalPort}`;

  const cspHeader = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');

  const pageHtml = (script, bundle) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${cspHeader.replaceAll('"', '&quot;')}">
<title>Test Player</title></head>
<body><div id="webvideo-root" data-aspect="16 / 9" data-same-origin="true"${bundle ? ` data-bundle="${bundle}" data-lock-bundle="true"` : ''}></div>
<script type="module" src="${script}"></script></body></html>`;

  const officialServer = createServer((req, res) => {
    const u = new URL(req.url, 'http://official.localhost');
    if (u.pathname === '/player/v1/player.js' || u.pathname === '/self-hosted/player.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(playerJs);
      return;
    }
    if (u.pathname === '/play/' || u.pathname === '/play/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pageHtml('/play/launch.js', undefined));
      return;
    }
    if (u.pathname === '/play/launch.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(launchJs);
      return;
    }
    if (u.pathname === '/play/shell.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(shellCss);
      return;
    }
    if (u.pathname === '/logo-dark.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>');
      return;
    }
    if (u.pathname === '/examples/demo/' || u.pathname === '/examples/demo/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pageHtml('/player/v1/player.js', '/examples/demo/webvideo.json'));
      return;
    }
    if (u.pathname === '/examples/demo/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        version: 1,
        title: 'Official Demo Video',
        lang: 'en',
        viewport: { width: 1280, height: 720 },
        duration_ms: 4000,
        visuals: [{ id: 'v1', kind: 'svg', src: 'slide.svg', start_ms: 0, end_ms: 4000 }],
        chapters: [{
          id: 'ch1',
          title: 'Intro',
          start_ms: 0,
          end_ms: 4000,
          transcript: [],
          links: [{ label: 'External outbound link', url: `${externalOrigin}/article` }],
          notes: [],
        }],
      }));
      return;
    }
    if (u.pathname === '/examples/demo/slide.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(svgSlide);
      return;
    }
    if (u.pathname === '/examples/cross-asset/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        version: 1,
        title: 'Manifest With Cross-Origin Asset',
        lang: 'en',
        poster: `${externalOrigin}/poster.svg`,
        viewport: { width: 1280, height: 720 },
        duration_ms: 4000,
        visuals: [{ id: 'v1', kind: 'svg', src: `${externalOrigin}/slide.svg`, start_ms: 0, end_ms: 4000 }],
        chapters: [{ id: 'ch1', title: 'Intro', start_ms: 0, end_ms: 4000, transcript: [], links: [], notes: [] }],
      }));
      return;
    }
    if (u.pathname === '/redirect-to-external') {
      res.writeHead(302, { Location: `${externalOrigin}/webvideo.json` });
      res.end();
      return;
    }
    if (u.pathname === '/self-hosted/' || u.pathname === '/self-hosted/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(selfHostedIndexHtml);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  const officialPort = await listen(officialServer);
  const officialOrigin = `http://official.localhost:${officialPort}`;
  let cdp;
  try {
    cdp = await getSharedCdp(browserPath);
    const { browserContextId } = await cdp.send('Target.createBrowserContext');

    async function openAndEval(url, waitExpr, resultExpr) {
      const { targetId } = await cdp.send('Target.createTarget', { url, browserContextId });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Runtime.enable', {}, sessionId);
      const run = async (expr) => {
        const res = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId);
        return res.result?.value;
      };
      try {
        await waitFor(() => run(waitExpr));
        return await run(resultExpr);
      } finally {
        await cdp.send('Target.closeTarget', { targetId });
      }
    }

    // 1. /play/ without ?url= shows the Open a WebVideo input form
    const landing = await openAndEval(
      `${officialOrigin}/play/`,
      `Boolean(document.querySelector('#webvideo-root main form input#url'))`,
      `({
        heading: document.querySelector('#webvideo-root main h1')?.textContent?.trim(),
        hasForm: Boolean(document.querySelector('form[action="/play/"]')),
        hasUrlInput: Boolean(document.querySelector('input#url[name="url"]')),
      })`,
    );
    assert.equal(landing.heading, 'Open a WebVideo');
    assert.equal(landing.hasForm, true);
    assert.equal(landing.hasUrlInput, true);

    // 2. Official example plays normally at /examples/demo/ and via /play/?url=<same-origin>&t=1
    const directPlay = await openAndEval(
      `${officialOrigin}/examples/demo/?t=1`,
      `document.querySelector('#wv-hero-title')?.textContent?.trim() === 'Official Demo Video'`,
      `document.querySelector('#wv-hero-title')?.textContent?.trim()`,
    );
    assert.equal(directPlay, 'Official Demo Video');

    const launcherSameOrigin = await openAndEval(
      `${officialOrigin}/play/?url=${encodeURIComponent(`${officialOrigin}/examples/demo/webvideo.json`)}&t=1`,
      `document.querySelector('#wv-hero-title')?.textContent?.trim() === 'Official Demo Video'`,
      `document.querySelector('#wv-hero-title')?.textContent?.trim()`,
    );
    assert.equal(launcherSameOrigin, 'Official Demo Video');

    // 3. /play/?url=<external> is rejected by player data-same-origin="true" with 0 external requests
    const launcherExternal = await openAndEval(
      `${officialOrigin}/play/?url=${encodeURIComponent(`${externalOrigin}/webvideo.json`)}`,
      `Boolean(document.querySelector('#wv-error-msg'))`,
      `document.querySelector('#wv-error-msg')?.textContent?.trim()`,
    );
    assert.match(launcherExternal, /restricted to same-origin/i);

    // 4. Locked example page rejects ?url=<external> and ?url=<other-same-origin>
    const lockedExternal = await openAndEval(
      `${officialOrigin}/examples/demo/?url=${encodeURIComponent(`${externalOrigin}/webvideo.json`)}`,
      `Boolean(document.querySelector('#wv-error-msg'))`,
      `document.querySelector('#wv-error-msg')?.textContent?.trim()`,
    );
    assert.match(lockedExternal, /bound to/i);

    const lockedOther = await openAndEval(
      `${officialOrigin}/examples/demo/?url=${encodeURIComponent(`${officialOrigin}/examples/cross-asset/webvideo.json`)}`,
      `Boolean(document.querySelector('#wv-error-msg'))`,
      `document.querySelector('#wv-error-msg')?.textContent?.trim()`,
    );
    assert.match(lockedOther, /bound to/i);

    // 5. Same-origin 302 redirect to external origin is rejected without contacting externalServer
    const redirectBlocked = await openAndEval(
      `${officialOrigin}/play/?url=${encodeURIComponent(`${officialOrigin}/redirect-to-external`)}`,
      `Boolean(document.querySelector('#wv-error-msg'))`,
      `document.querySelector('#wv-error-msg')?.textContent?.trim()`,
    );
    assert.match(redirectBlocked, /redirected/i);

    // 6. Same-origin manifest referencing cross-origin poster/visual is rejected without contacting externalServer
    const crossAssetBlocked = await openAndEval(
      `${officialOrigin}/play/?url=${encodeURIComponent(`${officialOrigin}/examples/cross-asset/webvideo.json`)}`,
      `Boolean(document.querySelector('#wv-error-msg'))`,
      `document.querySelector('#wv-error-msg')?.textContent?.trim()`,
    );
    assert.match(crossAssetBlocked, /cross-origin resource/i);

    // Assert external origin received ZERO requests across all official-site checks!
    assert.deepEqual(externalRequests, [], `Expected 0 requests to external origin, got: ${externalRequests.join(', ')}`);

    // 7. Self-hosted player (without data-same-origin) STILL accepts external content normally
    const selfHosted = await openAndEval(
      `${officialOrigin}/self-hosted/?url=${encodeURIComponent(`${externalOrigin}/webvideo.json`)}`,
      `document.querySelector('#wv-hero-title')?.textContent?.trim() === 'External Publisher Video'`,
      `document.querySelector('#wv-hero-title')?.textContent?.trim()`,
    );
    assert.equal(selfHosted, 'External Publisher Video');
    assert.ok(externalRequests.includes('GET /webvideo.json'), 'Self-hosted player should load external manifest');

    await cdp.send('Target.disposeBrowserContext', { browserContextId });
  } finally {
    for (const s of [officialServer, externalServer]) {
      s.closeAllConnections?.();
      s.close();
    }
  }
});

test('webvideo:context URL sanitization, origin scoping, and equality checks', async () => {
  const {
    sanitizeManifestContextUrl,
    buildSanitizedShareUrl,
    buildViewContextMessage,
    areViewContextMessagesEqual,
  } = await import('../dist/bridge.js');

  const viewOrigin = 'https://publisher.example';

  // manifestUrl keeps origin + pathname only when same-origin HTTP(S)
  assert.equal(
    sanitizeManifestContextUrl('https://user:pass@publisher.example/demo/webvideo.de.json?_wv_rev=2&token=secret#frag', viewOrigin),
    'https://publisher.example/demo/webvideo.de.json',
  );
  assert.equal(
    sanitizeManifestContextUrl('https://other.example/demo/webvideo.json', viewOrigin),
    undefined,
  );
  assert.equal(
    sanitizeManifestContextUrl('data:application/json,{}', viewOrigin),
    undefined,
  );
  assert.equal(
    sanitizeManifestContextUrl('https://publisher.example//evil.example/webvideo.json', viewOrigin),
    'https://publisher.example//evil.example/webvideo.json',
  );

  // shareUrl keeps origin + pathname + cut/lang only, stripping embed/controls/private params/hash/creds
  assert.equal(
    buildSanitizedShareUrl(
      'https://user:pass@publisher.example/demo/index.html?embed=1&controls=hidden&token=secret&utm_source=mail&t=12#top',
      viewOrigin,
      { cutId: 'short', lang: 'de' },
    ),
    'https://publisher.example/demo/index.html?cut=short&lang=de',
  );
  assert.equal(
    buildSanitizedShareUrl(
      'https://publisher.example/demo/?embed=1&token=secret',
      viewOrigin,
    ),
    'https://publisher.example/demo/',
  );
  // Redundant ?url= matching the page's default/bound bundle still produces a clean playable shareUrl
  assert.equal(
    buildSanitizedShareUrl(
      'https://publisher.example/demo/index.html?url=./webvideo.json&token=secret',
      viewOrigin,
      { lang: 'en' },
    ),
    'https://publisher.example/demo/index.html?lang=en',
  );
  assert.equal(
    buildSanitizedShareUrl(
      'https://publisher.example/demo/index.html?url=./custom.json&token=secret',
      viewOrigin,
      { lang: 'en', defaultBundleUrl: 'https://publisher.example/demo/custom.json' },
    ),
    'https://publisher.example/demo/index.html?lang=en',
  );
  // Same-origin shared player loading another bundle via ?url= omits shareUrl so stripping ?url= cannot break playback
  assert.equal(
    buildSanitizedShareUrl(
      'https://publisher.example/play/?url=https%3A%2F%2Fpublisher.example%2Fexamples%2Fdemo%2Fwebvideo.json&token=secret',
      viewOrigin,
      { lang: 'en' },
    ),
    undefined,
  );
  assert.equal(
    buildSanitizedShareUrl(
      'https://publisher.example/demo/index.html?url=./other.json',
      viewOrigin,
    ),
    undefined,
  );
  // Protocol-relative pathname never jumps origins
  assert.equal(
    buildSanitizedShareUrl(
      'https://publisher.example//evil.example/path?token=secret',
      viewOrigin,
      { lang: 'en' },
    ),
    'https://publisher.example//evil.example/path?lang=en',
  );
  // Omitted cross-origin, opaque runtimeOrigin (sandboxed HTTP(S) without allow-same-origin), non-HTTP(S), or opted out
  assert.equal(
    buildSanitizedShareUrl('https://player.example/index.html?url=https://publisher.example/webvideo.json', viewOrigin, { lang: 'en' }),
    undefined,
  );
  assert.equal(
    buildSanitizedShareUrl('https://publisher.example/demo/index.html', viewOrigin, { runtimeOrigin: 'null', lang: 'en' }),
    undefined,
  );
  assert.equal(
    buildSanitizedShareUrl('file:///tmp/index.html', viewOrigin),
    undefined,
  );
  assert.equal(
    buildSanitizedShareUrl('about:blank', viewOrigin),
    undefined,
  );
  assert.equal(
    buildSanitizedShareUrl('https://publisher.example/demo/', viewOrigin, { disabled: true }),
    undefined,
  );

  const base = buildViewContextMessage({
    lang: 'en',
    durationMs: 5000,
    cutDurationMs: 2500,
    chapterId: 'ch1',
    cutId: 'short',
    theme: 'dark',
    accent: '#60A5FA',
    captionsEnabled: false,
    reducedMotion: false,
    interactive: true,
    nested: false,
    manifestUrl: 'https://publisher.example/demo/webvideo.json',
    shareUrl: 'https://publisher.example/demo/?cut=short&lang=en',
  });
  assert.deepEqual(base, {
    type: 'webvideo:context',
    lang: 'en',
    durationMs: 5000,
    cutDurationMs: 2500,
    chapterId: 'ch1',
    cutId: 'short',
    theme: 'dark',
    accent: '#60a5fa',
    captionsEnabled: false,
    reducedMotion: false,
    interactive: true,
    nested: false,
    manifestUrl: 'https://publisher.example/demo/webvideo.json',
    shareUrl: 'https://publisher.example/demo/?cut=short&lang=en',
  });
  const minimal = buildViewContextMessage({
    durationMs: 1000,
    cutDurationMs: 500, // omitted when cutId is unset
    theme: 'light',
    captionsEnabled: false,
    reducedMotion: true,
    interactive: false,
    nested: true,
  });
  assert.equal('lang' in minimal, false);
  assert.equal('chapterId' in minimal, false);
  assert.equal('cutId' in minimal, false);
  assert.equal('cutDurationMs' in minimal, false);
  assert.equal('accent' in minimal, false);
  assert.equal('manifestUrl' in minimal, false);
  assert.equal('shareUrl' in minimal, false);
  assert.equal(areViewContextMessagesEqual(base, { ...base }), true);
  assert.equal(areViewContextMessagesEqual(base, { ...base, cutDurationMs: 3000 }), false);
  assert.equal(areViewContextMessagesEqual(base, { ...base, theme: 'light' }), false);
  assert.equal(areViewContextMessagesEqual(base, { ...base, shareUrl: undefined }), false);
  assert.equal(areViewContextMessagesEqual(base, minimal), false);
});

test('webvideo:context delivers sanitized same-origin URLs, omits shareUrl cross-origin or on opt-out, and scopes targetOrigin', { timeout: 60000 }, async t => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }

  const contextViewHtml = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<body>
  <script>
    window.__contexts = [];
    window.addEventListener('message', ev => {
      const msg = ev.data;
      if (msg && typeof msg === 'object' && msg.type === 'webvideo:context') {
        window.__contexts.push(msg);
      }
    });
    window.parent.postMessage({ type: 'webvideo:applied', view: 'main', step: 0 }, '*');
  </script>
</body>
</html>`;

  const foreignViewHtml = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<body>
  <script>
    window.__foreignContexts = [];
    window.addEventListener('message', ev => {
      const msg = ev.data;
      if (msg && typeof msg === 'object' && msg.type === 'webvideo:context') {
        window.__foreignContexts.push(msg);
      }
    });
  </script>
</body>
</html>`;

  const ctxManifest = {
    version: 1,
    title: 'Context Isolation Fixture',
    lang: 'en',
    viewport: { width: 1280, height: 720 },
    duration_ms: 4000,
    chapters: [
      { id: 'c1', title: 'One', start_ms: 0, end_ms: 2000, transcript: [], notes: [], links: [] },
      { id: 'c2', title: 'Two', start_ms: 2000, end_ms: 4000, transcript: [], notes: [], links: [] },
    ],
    cuts: [
      { id: 'short', label: 'Short', segments: [{ chapter: 'c1' }] },
    ],
    visuals: [
      { id: 'v1', kind: 'html', src: 'views/ctx/index.html', view: 'main', start_ms: 0, end_ms: 4000 },
    ],
  };

  const playerJs = readFileSync(resolve('packages/player/player.js'), 'utf8');
  const playerIndexHtml = readFileSync(resolve('packages/player/index.html'), 'utf8');

  let pubPort, playerPort, hostPort, foreignPort;

  const pubServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://publisher.localhost');
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (url.pathname === '/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify(ctxManifest));
      return;
    }
    if (url.pathname === '/player.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(playerJs);
      return;
    }
    if (url.pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(playerIndexHtml);
      return;
    }
    if (url.pathname === '/private.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body><div id="webvideo-root" data-aspect="16 / 9" data-share-url="false"></div><script type="module" src="./player.js"></script></body></html>`);
      return;
    }
    if (url.pathname === '/play/' || url.pathname === '/play/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body><div id="webvideo-root" data-aspect="16 / 9"></div><script type="module" src="/player.js"></script></body></html>`);
      return;
    }
    if (url.pathname === '/views/ctx/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(contextViewHtml);
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  const playerServer = createPlayerServer();

  const hostServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://host.localhost');
    if (url.pathname === '/secret-portal.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<title>Secret Host</title>
<script type="module" src="http://player.localhost:${playerPort}/embed.js"></script>
<webvideo-player id="wv" player-src="http://player.localhost:${playerPort}/index.html" src="http://publisher.localhost:${pubPort}/webvideo.json" cut="short" controls="hidden"></webvideo-player>`);
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  const foreignServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://foreign.localhost');
    if (url.pathname === '/hijacked.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(foreignViewHtml);
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  let cdp;
  try {
    pubPort = await listen(pubServer);
    playerPort = await listen(playerServer);
    hostPort = await listen(hostServer);
    foreignPort = await listen(foreignServer);

    const pubOrigin = `http://publisher.localhost:${pubPort}`;
    const playerOrigin = `http://player.localhost:${playerPort}`;
    const hostOrigin = `http://host.localhost:${hostPort}`;
    const foreignOrigin = `http://foreign.localhost:${foreignPort}`;

    cdp = await getSharedCdp(browserPath);
    const { openTab, evaluate, attachFrame } = cdp;

    // 1. Cross-origin embed: hostOrigin -> playerOrigin -> pubOrigin view
    // Must expose same-origin manifestUrl, omit shareUrl, and leak nothing from hostOrigin or playerOrigin.
    {
      const tab = await openTab(`${hostOrigin}/secret-portal.html?session_token=HOST_SECRET_999`);
      const viewSession = await attachFrame(`${pubOrigin}/views/ctx/index.html`);
      await waitFor(() => evaluate(viewSession, `Array.isArray(window.__contexts) && window.__contexts.length > 0`));
      const ctx = await evaluate(viewSession, `window.__contexts[window.__contexts.length - 1]`);
      assert.equal(ctx.manifestUrl, `${pubOrigin}/webvideo.json`);
      assert.equal('shareUrl' in ctx, false, 'cross-origin player must omit shareUrl');
      assert.equal(ctx.cutId, 'short');
      assert.equal(ctx.durationMs, 4000);
      assert.equal(ctx.cutDurationMs, 2000);
      assert.equal(ctx.lang, 'en');
      const serialized = JSON.stringify(ctx);
      assert.equal(serialized.includes(hostOrigin), false, 'must not leak host origin');
      assert.equal(serialized.includes(playerOrigin), false, 'must not leak cross-origin player origin');
      assert.equal(serialized.includes('HOST_SECRET_999'), false, 'must not leak host query params');
      assert.equal(serialized.includes('secret-portal'), false, 'must not leak host path');
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }

    // 2. Same-origin player with dirty query params + scoped targetOrigin after navigation to foreignOrigin
    {
      const tab = await openTab(`${pubOrigin}/index.html?embed=1&controls=hidden&token=PRIVATE_TOK&utm_source=ad&cut=short&lang=en#secret-hash`);
      await waitFor(() => evaluate(tab.sessionId, `Boolean(document.querySelector('.wv-layer iframe')?.contentWindow?.__contexts?.length > 0)`));
      const ctx = await evaluate(tab.sessionId, `(() => {
        const list = document.querySelector('.wv-layer iframe').contentWindow.__contexts;
        return list[list.length - 1];
      })()`);
      assert.equal(ctx.manifestUrl, `${pubOrigin}/webvideo.json`);
      assert.equal(ctx.shareUrl, `${pubOrigin}/index.html?cut=short&lang=en`);
      assert.equal(JSON.stringify(ctx).includes('PRIVATE_TOK'), false);
      assert.equal(JSON.stringify(ctx).includes('utm_source'), false);
      assert.equal(JSON.stringify(ctx).includes('embed'), false);
      assert.equal(JSON.stringify(ctx).includes('controls'), false);

      // Navigate the HTML iframe to foreignOrigin and mutate theme in the player:
      // targetOrigin scoping must prevent foreignOrigin from receiving webvideo:context.
      await evaluate(tab.sessionId, `
        document.querySelector('.wv-layer iframe').contentWindow.location.href = ${JSON.stringify(`${foreignOrigin}/hijacked.html`)};
      `);
      const foreignSession = await attachFrame(`${foreignOrigin}/hijacked.html`);
      await waitFor(() => evaluate(foreignSession, `Array.isArray(window.__foreignContexts)`));
      await evaluate(tab.sessionId, `(() => {
        const sel = document.querySelector('#wv-theme-select');
        sel.value = 'light';
        sel.dispatchEvent(new Event('change'));
      })()`);
      await new Promise(r => setTimeout(r, 150));
      const leaked = await evaluate(foreignSession, `window.__foreignContexts`);
      assert.deepEqual(leaked, [], 'navigated foreign origin must receive zero webvideo:context messages');
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }

    // 3. Deployment opt-out (data-share-url="false") omits shareUrl even on same origin
    {
      const tab = await openTab(`${pubOrigin}/private.html?cut=short&lang=en&token=PRIVATE_2`);
      await waitFor(() => evaluate(tab.sessionId, `Boolean(document.querySelector('.wv-layer iframe')?.contentWindow?.__contexts?.length > 0)`));
      const ctx = await evaluate(tab.sessionId, `(() => {
        const list = document.querySelector('.wv-layer iframe').contentWindow.__contexts;
        return list[list.length - 1];
      })()`);
      assert.equal(ctx.manifestUrl, `${pubOrigin}/webvideo.json`);
      assert.equal('shareUrl' in ctx, false, 'data-share-url="false" must omit shareUrl');
      assert.equal(ctx.cutId, 'short');
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }

    // 4. Same-origin shared player launcher (/play/?url=...) omits non-playable shareUrl while preserving manifestUrl
    {
      const tab = await openTab(`${pubOrigin}/play/?url=${encodeURIComponent(`${pubOrigin}/webvideo.json`)}&cut=short&token=PRIVATE_3`);
      await waitFor(() => evaluate(tab.sessionId, `Boolean(document.querySelector('.wv-layer iframe')?.contentWindow?.__contexts?.length > 0)`));
      const ctx = await evaluate(tab.sessionId, `(() => {
        const list = document.querySelector('.wv-layer iframe').contentWindow.__contexts;
        return list[list.length - 1];
      })()`);
      assert.equal(ctx.manifestUrl, `${pubOrigin}/webvideo.json`);
      assert.equal('shareUrl' in ctx, false, 'same-origin shared player using ?url= must omit broken shareUrl');
      assert.equal(ctx.cutId, 'short');
      assert.equal(JSON.stringify(ctx).includes('PRIVATE_3'), false);
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }
  } finally {
    for (const s of [pubServer, playerServer, hostServer, foreignServer]) {
      s.closeAllConnections?.();
      s.close();
    }
  }
});

test('HTML bridge enforces strict expectedOrigin scoping and withholds redact targets on opaque sandboxes', { timeout: 60000 }, async t => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }

  const pubView = `<!doctype html><meta charset="utf-8"><style>
    html, body { margin: 0; width: 100%; height: 100%; }
    .public-badge { position: absolute; left: 10%; top: 10%; width: 20%; height: 10%; }
    .secret-token { position: absolute; left: 10%; top: 40%; width: 30%; height: 10%; }
  </style>
  <div class="public-badge">Public</div>
  <div class="secret-token">TOP_SECRET_42</div>
  <script>
    window.__received = { contexts: [], steps: [], measures: [] };
    window.addEventListener('message', ev => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'webvideo:context') {
        window.__received.contexts.push(msg);
        if (window.top && window.top !== window) {
          window.top.postMessage({ type: 'test:opaque-echo', origin: window.origin, msg }, '*');
        }
      } else if (msg.type === 'webvideo:step') {
        window.__received.steps.push(msg);
        if (window.top && window.top !== window) {
          window.top.postMessage({ type: 'test:opaque-echo', origin: window.origin, msg }, '*');
        }
      } else if (msg.type === 'webvideo:measure') {
        window.__received.measures.push(msg);
        if (window.top && window.top !== window) {
          window.top.postMessage({ type: 'test:opaque-echo', origin: window.origin, msg }, '*');
        }
        const geometry = {};
        for (const item of msg.targets || []) {
          const el = item.target && item.target.selector && document.querySelector(item.target.selector);
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const w = window.innerWidth || 1;
          const h = window.innerHeight || 1;
          const box = { x: r.left / w, y: r.top / h, width: r.width / w, height: r.height / h };
          geometry[item.id] = { box, boxes: [box] };
        }
        window.parent.postMessage({ type: 'webvideo:geometry', requestId: msg.requestId, geometry }, '*');
      }
    });
    window.parent.postMessage({ type: 'webvideo:applied', view: 'sec', step: 0 }, '*');
  </script>`;

  const foreignHijack = `<!doctype html><meta charset="utf-8"><script>
    window.__foreignMessages = [];
    window.addEventListener('message', ev => {
      window.__foreignMessages.push(ev.data);
    });
  </script>Foreign`;

  const secManifest = {
    version: 1,
    title: 'Bridge Security',
    viewport: { width: 1280, height: 720 },
    duration_ms: 4000,
    visuals: [
      { id: 'v1', kind: 'html', src: 'views/sec/index.html', view: 'sec', start_ms: 0, end_ms: 4000 },
    ],
    effects: [
      {
        id: 'hl-public',
        kind: 'highlight',
        visual: 'v1',
        start_ms: 0,
        end_ms: 4000,
        target: { selector: '.public-badge', box: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } },
        color: '#38bdf8',
        opacity: 0.35,
      },
      {
        id: 'rd-secret',
        kind: 'redact',
        visual: 'v1',
        start_ms: 0,
        end_ms: 4000,
        targets: [
          {
            selector: '.secret-token',
            text: 'TOP_SECRET_42',
            box: { x: 0.15, y: 0.5, width: 0.35, height: 0.12 },
          },
        ],
      },
    ],
  };

  const playerJs = readFileSync(resolve('packages/player/player.js'), 'utf8');

  let pubPort, foreignPort, opaqueHostPort;

  const pubServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://publisher.localhost');
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (url.pathname === '/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify(secManifest));
      return;
    }
    if (url.pathname === '/player.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', ...cors });
      res.end(playerJs);
      return;
    }
    if (url.pathname === '/index.html' || url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...cors });
      res.end(`<!doctype html><meta charset="utf-8">
        <div id="webvideo-root" data-aspect="16 / 9"></div>
        <script type="module" src="./player.js"></script>`);
      return;
    }
    if (url.pathname === '/views/sec/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...cors });
      res.end(pubView);
      return;
    }
    res.writeHead(404).end();
  });

  const foreignServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://foreign.localhost');
    if (url.pathname === '/hijacked.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(foreignHijack);
      return;
    }
    res.writeHead(404).end();
  });

  const opaqueHostServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://host.localhost');
    if (url.pathname === '/opaque-host.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8">
        <script>
          window.__opaqueLog = { origin: null, contexts: [], steps: [], measures: [] };
          window.addEventListener('message', ev => {
            const data = ev.data;
            if (!data || data.type !== 'test:opaque-echo') return;
            window.__opaqueLog.origin = data.origin;
            const m = data.msg;
            if (m.type === 'webvideo:context') window.__opaqueLog.contexts.push(m);
            else if (m.type === 'webvideo:step') window.__opaqueLog.steps.push(m);
            else if (m.type === 'webvideo:measure') window.__opaqueLog.measures.push(m);
          });
        </script>
        <iframe id="opaque-player" sandbox="allow-scripts" src="http://publisher.localhost:${pubPort}/index.html" style="width:960px;height:540px;border:0"></iframe>`);
      return;
    }
    res.writeHead(404).end();
  });

  try {
    pubPort = await listen(pubServer);
    foreignPort = await listen(foreignServer);
    opaqueHostPort = await listen(opaqueHostServer);

    const pubOrigin = `http://publisher.localhost:${pubPort}`;
    const foreignOrigin = `http://foreign.localhost:${foreignPort}`;
    const opaqueHostOrigin = `http://host.localhost:${opaqueHostPort}`;

    const cdp = await getSharedCdp(browserPath);
    const { openTab, evaluate, attachFrame } = cdp;

    // 1. Strict expectedOrigin scoping across context, step, measure, and settle sync
    {
      const tab = await openTab(`${pubOrigin}/index.html`);
      await waitFor(() => evaluate(tab.sessionId, `Boolean(document.querySelector('.wv-layer iframe')?.contentWindow?.__received?.measures?.length > 0)`));

      // Verify non-opaque view DOES receive both public and redact targets strictly on its own origin
      const initialMeasure = await evaluate(tab.sessionId, `document.querySelector('.wv-layer iframe').contentWindow.__received.measures[0]`);
      const initialIds = initialMeasure.targets.map(item => item.id);
      assert.ok(initialIds.includes('hl-public'), 'non-opaque view receives public highlight target');
      assert.ok(initialIds.includes('rd-secret:0'), 'non-opaque view receives redact target over strict targetOrigin');

      // Navigate the HTML view iframe to foreignOrigin, then exercise step, context, measure (resize), and settleFrame
      await evaluate(tab.sessionId, `
        document.querySelector('.wv-layer iframe').contentWindow.location.href = ${JSON.stringify(`${foreignOrigin}/hijacked.html`)};
      `);
      const foreignSession = await attachFrame(`${foreignOrigin}/hijacked.html`);
      await waitFor(() => evaluate(foreignSession, `Array.isArray(window.__foreignMessages)`));

      await evaluate(tab.sessionId, `(async () => {
        const ctrl = await window.__webvideoReady;
        ctrl.seek(1200);
        const sel = document.querySelector('#wv-theme-select');
        if (sel) { sel.value = 'light'; sel.dispatchEvent(new Event('change')); }
        const root = document.querySelector('#webvideo-root');
        root.style.width = '800px';
        await ctrl.settleFrame(1200, 300);
      })()`);
      await new Promise(r => setTimeout(r, 150));

      const leaked = await evaluate(foreignSession, `window.__foreignMessages`);
      assert.deepEqual(leaked, [], 'navigated foreign origin must receive zero context, step, measure, or settle messages');
      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }

    // 2. Opaque sandbox (no allow-same-origin): delivers context (without URLs) + step via '*',
    //    withholds redact measurement targets from wildcard webvideo:measure, and falls back to static redact box
    {
      const tab = await openTab(`${opaqueHostOrigin}/opaque-host.html`);
      const playerSession = await attachFrame(`${pubOrigin}/index.html`);

      await waitFor(() => evaluate(tab.sessionId, `
        window.__opaqueLog
        && window.__opaqueLog.contexts.length > 0
        && window.__opaqueLog.steps.length > 0
        && window.__opaqueLog.measures.length > 0
      `));

      const received = await evaluate(tab.sessionId, `({
        origin: window.__opaqueLog.origin,
        context: window.__opaqueLog.contexts[window.__opaqueLog.contexts.length - 1],
        step: window.__opaqueLog.steps[window.__opaqueLog.steps.length - 1],
        measures: window.__opaqueLog.measures,
      })`);

      assert.equal(received.origin, 'null', 'sandboxed iframe without allow-same-origin runs on opaque origin');
      assert.equal(received.context.type, 'webvideo:context');
      assert.equal(received.context.durationMs, 4000);
      assert.equal('manifestUrl' in received.context, false, 'opaque webvideo:context must omit manifestUrl');
      assert.equal('shareUrl' in received.context, false, 'opaque webvideo:context must omit shareUrl');
      assert.equal(received.step.type, 'webvideo:step');
      assert.equal(received.step.view, 'sec');

      const allMeasureTargets = received.measures.flatMap(m => m.targets || []);
      assert.ok(allMeasureTargets.some(item => item.id === 'hl-public'), 'opaque view still receives non-redact highlight target');
      assert.equal(allMeasureTargets.some(item => item.id.startsWith('rd-secret')), false, 'opaque view must exclude redact target IDs');
      const serializedMeasures = JSON.stringify(received.measures);
      assert.equal(serializedMeasures.includes('.secret-token'), false, 'redact selector must never leak over wildcard postMessage');
      assert.equal(serializedMeasures.includes('TOP_SECRET_42'), false, 'redact text must never leak over wildcard postMessage');

      // Verify redact overlay still renders in the player DOM using its fallback static box
      const fallbackRedact = await evaluate(playerSession, `(() => {
        const box = document.querySelector('.wv-redact-box');
        if (!box) return null;
        return { left: parseFloat(box.style.left), top: parseFloat(box.style.top), width: parseFloat(box.style.width) };
      })()`);
      assert.ok(fallbackRedact, 'redact overlay must render via static fallback box on opaque view');
      assert.ok(Math.abs(fallbackRedact.left - 15) < 1, `expected fallback left ~15%, got ${fallbackRedact.left}`);
      assert.ok(Math.abs(fallbackRedact.top - 50) < 1, `expected fallback top ~50%, got ${fallbackRedact.top}`);
      assert.ok(Math.abs(fallbackRedact.width - 35) < 1, `expected fallback width ~35%, got ${fallbackRedact.width}`);

      await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    }
  } finally {
    for (const s of [pubServer, foreignServer, opaqueHostServer]) {
      s.closeAllConnections?.();
      s.close();
    }
  }
});

test('HTTP Content-Security-Policy sandbox opaque HTML views work both pre-load and waiting for webvideo:step', { timeout: 60000 }, async t => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }

  // View 1: posts webvideo:applied from inline script BEFORE iframe load completes (delayed by slow image)
  const preLoadAppliedView = `<!doctype html><meta charset="utf-8"><style>
    html, body { margin: 0; width: 100%; height: 100%; }
    .public-badge { position: absolute; left: 10%; top: 10%; width: 20%; height: 10%; }
    .secret-token { position: absolute; left: 10%; top: 40%; width: 30%; height: 10%; }
  </style>
  <div class="public-badge">Public</div>
  <div class="secret-token">CSP_SECRET_PRE</div>
  <img src="/slow.svg" alt="">
  <script>
    window.addEventListener('message', ev => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'webvideo:context' || msg.type === 'webvideo:step' || msg.type === 'webvideo:measure') {
        window.top.postMessage({ type: 'test:csp-echo', view: 'pre', origin: window.origin, msg }, '*');
      }
    });
    window.parent.postMessage({ type: 'webvideo:applied', view: 'pre', step: 0 }, '*');
  </script>`;

  // View 2: waits for initial webvideo:step before posting webvideo:applied
  const waitForStepView = `<!doctype html><meta charset="utf-8"><style>
    html, body { margin: 0; width: 100%; height: 100%; }
    .public-badge { position: absolute; left: 10%; top: 10%; width: 20%; height: 10%; }
    .secret-token { position: absolute; left: 10%; top: 40%; width: 30%; height: 10%; }
  </style>
  <div class="public-badge">Public</div>
  <div class="secret-token">CSP_SECRET_WAIT</div>
  <script>
    let applied = false;
    window.addEventListener('message', ev => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'webvideo:context' || msg.type === 'webvideo:step' || msg.type === 'webvideo:measure') {
        window.top.postMessage({ type: 'test:csp-echo', view: 'wait', origin: window.origin, msg }, '*');
      }
      if (msg.type === 'webvideo:step' && !applied) {
        applied = true;
        window.parent.postMessage({ type: 'webvideo:applied', view: 'wait', step: msg.step ?? 0 }, '*');
      }
    });
  </script>`;

  const cspManifest = {
    version: 1,
    title: 'CSP Sandbox Views',
    viewport: { width: 1280, height: 720 },
    duration_ms: 4000,
    visuals: [
      { id: 'v-pre', kind: 'html', src: 'views/pre/index.html', view: 'pre', start_ms: 0, end_ms: 2000 },
      { id: 'v-wait', kind: 'html', src: 'views/wait/index.html', view: 'wait', start_ms: 2000, end_ms: 4000 },
    ],
    effects: [
      {
        id: 'hl-pre',
        kind: 'highlight',
        visual: 'v-pre',
        start_ms: 0,
        end_ms: 2000,
        target: { selector: '.public-badge', box: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } },
        color: '#38bdf8',
        opacity: 0.35,
      },
      {
        id: 'rd-pre',
        kind: 'redact',
        visual: 'v-pre',
        start_ms: 0,
        end_ms: 2000,
        targets: [{ selector: '.secret-token', text: 'CSP_SECRET_PRE', box: { x: 0.12, y: 0.45, width: 0.3, height: 0.1 } }],
      },
      {
        id: 'hl-wait',
        kind: 'highlight',
        visual: 'v-wait',
        start_ms: 2000,
        end_ms: 4000,
        target: { selector: '.public-badge', box: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } },
        color: '#38bdf8',
        opacity: 0.35,
      },
      {
        id: 'rd-wait',
        kind: 'redact',
        visual: 'v-wait',
        start_ms: 2000,
        end_ms: 4000,
        targets: [{ selector: '.secret-token', text: 'CSP_SECRET_WAIT', box: { x: 0.14, y: 0.55, width: 0.32, height: 0.1 } }],
      },
    ],
  };

  const playerJs = readFileSync(resolve('packages/player/player.js'), 'utf8');
  const slowSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#fff"/></svg>';
  const cspServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://publisher.localhost');
    if (url.pathname === '/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(cspManifest));
      return;
    }
    if (url.pathname === '/player.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(playerJs);
      return;
    }
    if (url.pathname === '/index.html' || url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8">
        <script>
          window.__cspLog = {
            pre: { origin: null, contexts: [], steps: [], measures: [] },
            wait: { origin: null, contexts: [], steps: [], measures: [] },
          };
          window.addEventListener('message', ev => {
            const d = ev.data;
            if (!d || d.type !== 'test:csp-echo') return;
            const bucket = window.__cspLog[d.view];
            if (!bucket) return;
            bucket.origin = d.origin;
            if (d.msg.type === 'webvideo:context') bucket.contexts.push(d.msg);
            else if (d.msg.type === 'webvideo:step') bucket.steps.push(d.msg);
            else if (d.msg.type === 'webvideo:measure') bucket.measures.push(d.msg);
          });
        </script>
        <div id="webvideo-root" data-aspect="16 / 9"></div>
        <script type="module" src="./player.js"></script>`);
      return;
    }
    if (url.pathname === '/slow.svg') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
          res.end(slowSvg);
        }
      }, 180);
      return;
    }
    if (url.pathname === '/views/pre/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': 'sandbox allow-scripts',
      });
      res.end(preLoadAppliedView);
      return;
    }
    if (url.pathname === '/views/wait/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': 'sandbox allow-scripts',
      });
      res.end(waitForStepView);
      return;
    }
    res.writeHead(404).end();
  });

  try {
    const port = await listen(cspServer);
    const origin = `http://publisher.localhost:${port}`;
    const cdp = await getSharedCdp(browserPath);
    const { openTab, evaluate } = cdp;

    const tab = await openTab(`${origin}/index.html`);
    // Wait until slow.svg finishes loading AND pre-load view continues receiving post-load seek steps
    await waitFor(() => evaluate(tab.sessionId, `window.__cspLog.pre.contexts.length > 0 && window.__cspLog.pre.measures.length > 0`));
    await new Promise(r => setTimeout(r, 260));
    await evaluate(tab.sessionId, `(async () => { const ctrl = await window.__webvideoReady; ctrl.seek(750); })()`);
    await waitFor(() => evaluate(tab.sessionId, `window.__cspLog.pre.steps.some(s => s.elapsedMs === 750)`));

    // Switch to v-wait (a CSP: sandbox view that waits for webvideo:step before posting webvideo:applied)
    await evaluate(tab.sessionId, `(async () => { const ctrl = await window.__webvideoReady; ctrl.seek(2500); })()`);
    await waitFor(() => evaluate(tab.sessionId, `
      window.__cspLog.wait.contexts.length > 0
      && window.__cspLog.wait.steps.some(s => s.elapsedMs === 2500)
      && window.__cspLog.wait.measures.length > 0
    `));

    const result = await evaluate(tab.sessionId, `({
      playerOrigin: window.origin,
      pre: window.__cspLog.pre,
      wait: window.__cspLog.wait,
      redactBox: (() => {
        const box = [...document.querySelectorAll('.wv-redact-box')].find(
          el => el.closest('.wv-redact-layer')?.style.display !== 'none',
        );
        return box ? { left: parseFloat(box.style.left), top: parseFloat(box.style.top) } : null;
      })(),
    })`);

    assert.equal(result.playerOrigin, origin, 'outer player page itself is non-opaque');
    for (const [label, bucket, pubId, secretText] of [
      ['pre-load webvideo:applied', result.pre, 'hl-pre', 'CSP_SECRET_PRE'],
      ['wait-for-step', result.wait, 'hl-wait', 'CSP_SECRET_WAIT'],
    ]) {
      assert.equal(bucket.origin, 'null', `${label}: CSP sandbox view must have opaque origin`);
      const ctx = bucket.contexts[bucket.contexts.length - 1];
      assert.equal('manifestUrl' in ctx, false, `${label}: opaque CSP context must omit manifestUrl`);
      assert.equal('shareUrl' in ctx, false, `${label}: opaque CSP context must omit shareUrl`);
      const targetIds = bucket.measures.flatMap(m => (m.targets || []).map(x => x.id));
      assert.ok(targetIds.includes(pubId), `${label}: must still receive public measurement target ${pubId}`);
      assert.equal(targetIds.some(id => id.startsWith('rd-')), false, `${label}: must withhold redact targets`);
      assert.equal(JSON.stringify(bucket.measures).includes(secretText), false, `${label}: must never leak redact text`);
    }
    assert.ok(result.redactBox && Math.abs(result.redactBox.left - 14) < 1, 'v-wait redact falls back to static box');

    await cdp.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
  } finally {
    cspServer.closeAllConnections?.();
    cspServer.close();
  }
});
