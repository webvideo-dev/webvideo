import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { symlinkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildBrowserOpenCommand,
  resolveBrowserOpenUrl,
  shouldAutoOpen,
} from '../dist/opener.js';
import { runPlayCli } from '../dist/play.js';

import { findBrowser, launchCdp, waitFor } from './helpers/chromium.mjs';
import { listen, startPlayCli } from './helpers/server.mjs';

test('browser launch respects headless environments and preserves URLs without a shell', () => {
  // Desktop interactive defaults
  assert.equal(shouldAutoOpen({ platform: 'darwin', stdoutIsTTY: true, env: {} }), true);
  assert.equal(shouldAutoOpen({ platform: 'win32', stdoutIsTTY: true, env: {} }), true);
  assert.equal(shouldAutoOpen({ platform: 'linux', stdoutIsTTY: true, env: { DISPLAY: ':0' } }), true);
  assert.equal(shouldAutoOpen({ platform: 'linux', stdoutIsTTY: true, env: { WAYLAND_DISPLAY: 'wayland-0' } }), true);

  // Suppressed in non-TTY, CI, SSH, and headless Linux
  assert.equal(shouldAutoOpen({ platform: 'darwin', stdoutIsTTY: false, env: {} }), false);
  assert.equal(shouldAutoOpen({ platform: 'darwin', stdoutIsTTY: true, env: { CI: 'true' } }), false);
  assert.equal(shouldAutoOpen({ platform: 'darwin', stdoutIsTTY: true, env: { GITHUB_ACTIONS: 'true' } }), false);
  assert.equal(shouldAutoOpen({ platform: 'linux', stdoutIsTTY: true, env: { DISPLAY: ':0', SSH_CONNECTION: '1.2.3.4 1 2 3' } }), false);
  assert.equal(shouldAutoOpen({ platform: 'linux', stdoutIsTTY: true, env: {} }), false);

  // Explicit overrides & conflict rejection
  assert.equal(shouldAutoOpen({ open: true, platform: 'linux', stdoutIsTTY: false, env: { CI: 'true' } }), true);
  assert.equal(shouldAutoOpen({ noOpen: true, platform: 'darwin', stdoutIsTTY: true, env: {} }), false);
  assert.throws(() => shouldAutoOpen({ open: true, noOpen: true }), /Cannot combine --open and --no-open/);

  // Wildcard host resolution preserving port & encoded query
  assert.deepEqual(
    resolveBrowserOpenUrl('http://0.0.0.0:4173/?t=12&q=a%20b'),
    { openUrl: 'http://127.0.0.1:4173/?t=12&q=a%20b', isWildcard: true },
  );
  assert.deepEqual(
    resolveBrowserOpenUrl('http://[::]:8080/?panel=1'),
    { openUrl: 'http://[::1]:8080/?panel=1', isWildcard: true },
  );
  assert.deepEqual(
    resolveBrowserOpenUrl('http://127.0.0.1:9000/'),
    { openUrl: 'http://127.0.0.1:9000/', isWildcard: false },
  );

  // Cross-platform command construction without shell interpolation
  assert.deepEqual(
    buildBrowserOpenCommand('http://127.0.0.1:4173/?a=1&b=2', 'darwin'),
    { command: 'open', args: ['http://127.0.0.1:4173/?a=1&b=2'] },
  );
  assert.deepEqual(
    buildBrowserOpenCommand('http://127.0.0.1:4173/?a=1&b=2', 'win32'),
    { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', 'http://127.0.0.1:4173/?a=1&b=2'] },
  );
  assert.deepEqual(
    buildBrowserOpenCommand('http://127.0.0.1:4173/?a=1&b=2', 'linux'),
    { command: 'xdg-open', args: ['http://127.0.0.1:4173/?a=1&b=2'] },
  );
  assert.throws(() => buildBrowserOpenCommand('file:///etc/passwd', 'linux'), /non-HTTP/);
});

test('the launcher opens a reachable URL only after a successful bind', async t => {
  const bundle = resolve('examples/basic');
  const opened = [];
  const warnings = [];
  const deps = {
    platform: 'linux', stdoutIsTTY: true, env: { DISPLAY: ':0' },
    log() {},
    warn: message => warnings.push(message),
    loadScripts: () => ({
      player: readFileSync('packages/play/player.js', 'utf8'),
      embed: readFileSync('packages/play/embed.js', 'utf8'),
    }),
    openBrowser: async url => {
      opened.push(url);
      return { opened: false, reason: 'opener unavailable' };
    },
  };
  await assert.rejects(runPlayCli([bundle, '--open', '--no-open'], deps), /Cannot combine/);
  await assert.rejects(runPlayCli(['https://example.com/v/webvideo.json', '--watch'], deps), /only supports local/);
  const blocker = createServer();
  const port = await listen(blocker);
  t.after(() => blocker.close());
  await assert.rejects(runPlayCli([bundle, '--port', String(port), '--open'], deps));
  assert.deepEqual(opened, []);

  const controller = new AbortController();
  const running = runPlayCli([bundle, '--host', '0.0.0.0', '--port', '0'], { ...deps, signal: controller.signal });
  try {
    await Promise.race([running, waitFor(() => warnings.some(w => w.includes('opener unavailable')))]);
    assert.equal(opened.length, 1);
    assert.equal(new URL(opened[0]).hostname, '127.0.0.1');
    assert.equal((await fetch(opened[0])).status, 200);
    assert.equal((await fetch(new URL('__webvideo_watch', opened[0]))).status, 404);
  } finally {
    controller.abort();
    await running;
  }
});

test('--watch hot reloads paused/playing edits, same-path assets, shorter timelines, invalid saves + repair, and shuts down cleanly', { timeout: 60000 }, async t => {
  const browserPath = findBrowser();
  if (!browserPath) {
    t.skip('No local Chromium binary available');
    return;
  }

  const playerJs = readFileSync(resolve('packages/player/player.js'), 'utf8');
  const embedJs = readFileSync(resolve('packages/player/embed.js'), 'utf8');
  const workDir = mkdtempSync(join(tmpdir(), 'wv-watch-fixture-'));
  mkdirSync(join(workDir, 'assets'), { recursive: true });
  mkdirSync(join(workDir, 'views'), { recursive: true });

  const makeManifest = ({ title, durationMs, bgX }) => JSON.stringify({
    version: 1,
    title,
    viewport: { width: 1280, height: 720 },
    duration_ms: durationMs,
    chapters: [
      { id: 'c1', index: 1, title, start_ms: 0, end_ms: durationMs, transcript: [], snippets: [], links: [] },
    ],
    visuals: [
      {
        id: 'bg',
        kind: 'svg',
        src: 'assets/bg.svg',
        start_ms: 0,
        end_ms: durationMs,
        box: { x: bgX, y: 0, width: 0.8, height: 1 },
      },
      {
        id: 'html1',
        kind: 'html',
        src: 'views/view.html',
        view: 'main',
        start_ms: 0,
        end_ms: durationMs,
      },
    ],
  }, null, 2);

  writeFileSync(join(workDir, 'assets/bg.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#1e293b"/></svg>');
  writeFileSync(join(workDir, 'views/view.html'), '<!doctype html><body><div id="v">v1</div><script>window.parent.postMessage({type:"webvideo:applied",view:"main",step:0},"*");</script></body>');
  writeFileSync(join(workDir, 'webvideo.json'), makeManifest({ title: 'Rev 1', durationMs: 6000, bgX: 0.05 }));

  const ac = new AbortController();
  const opened = [];
  let previewUrl = '';
  const serverPromise = runPlayCli([workDir, '--watch', '--no-open'], {
    log: line => {
      const m = line.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) previewUrl = m[0];
    },
    warn: () => {},
    openBrowser: async u => { opened.push(u); return { opened: true }; },
    loadScripts: () => ({ player: playerJs, embed: embedJs }),
    watchDebounceMs: 20,
    signal: ac.signal,
  });

  let cdp;
  try {
    await waitFor(() => Boolean(previewUrl));
    cdp = await launchCdp(browserPath);
    const { browserContextId, sessionId } = await cdp.openTab(`${previewUrl}?t=4`);
    const evalIn = expression => cdp.evaluate(sessionId, expression);
    await waitFor(() => evalIn(`document.getElementById('wv-chapter-pill')?.textContent?.includes('Rev 1')`));
    const initialLeft = await evalIn(`document.querySelector('#wv-stage-group .wv-layer img')?.closest('.wv-layer')?.style.left`);
    const initialTime = await evalIn(`document.getElementById('wv-time')?.textContent`);
    assert.match(initialTime, /^0:04 \/ 0:06/);

    // 1. Paused edit: change manifest + same-path SVG + HTML view; preserves t=4s and paused state
    writeFileSync(join(workDir, 'assets/bg.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#065f46"/></svg>');
    writeFileSync(join(workDir, 'views/view.html'), '<!doctype html><body><div id="v">v2</div><script>window.parent.postMessage({type:"webvideo:applied",view:"main",step:0},"*");</script></body>');
    writeFileSync(join(workDir, 'webvideo.json'), makeManifest({ title: 'Rev 2', durationMs: 6000, bgX: 0.2 }));

    await waitFor(() => evalIn(`document.getElementById('wv-chapter-pill')?.textContent?.includes('Rev 2')`));
    const rev2Left = await evalIn(`document.querySelector('#wv-stage-group .wv-layer img')?.closest('.wv-layer')?.style.left`);
    const rev2Time = await evalIn(`document.getElementById('wv-time')?.textContent`);
    assert.notEqual(rev2Left, initialLeft);
    assert.match(rev2Time, /^0:04 \/ 0:06/);
    assert.equal(await evalIn(`document.getElementById('wv-play-btn').classList.contains('alt')`), false, 'Must remain paused');

    // 2. Invalid/incomplete save keeps last working preview and shows actionable error banner
    writeFileSync(join(workDir, 'webvideo.json'), '{ "version": 1, broken');
    await waitFor(() => evalIn(`(() => { const el = document.getElementById('wv-watch-error'); return Boolean(el && !el.hidden && el.textContent.includes('Invalid JSON')); })()`));
    assert.match(await evalIn(`document.getElementById('wv-chapter-pill').textContent`), /Rev 2/, 'Last working preview stays active');

    // 3. Repair with a shorter timeline (3s): error clears (both hidden & display:none) and master time clamps from 4s to 3s
    writeFileSync(join(workDir, 'webvideo.json'), makeManifest({ title: 'Rev 3 Short', durationMs: 3000, bgX: 0.1 }));
    await waitFor(() => evalIn(`document.getElementById('wv-chapter-pill')?.textContent?.includes('Rev 3 Short')`));
    await waitFor(() => evalIn(`(() => { const el = document.getElementById('wv-watch-error'); return Boolean(el && el.hidden && getComputedStyle(el).display === 'none'); })()`));
    assert.match(await evalIn(`document.getElementById('wv-time').textContent`), /^0:03 \/ 0:03/);

    // 4. Playing edit: seek to 0, start playback, edit manifest -> stays playing with single clock
    await evalIn(`document.getElementById('wv-play-btn').click()`);
    await waitFor(() => evalIn(`document.getElementById('wv-play-btn').classList.contains('alt')`));
    writeFileSync(join(workDir, 'webvideo.json'), makeManifest({ title: 'Rev 4 Playing', durationMs: 8000, bgX: 0.15 }));
    await waitFor(() => evalIn(`document.getElementById('wv-chapter-pill')?.textContent?.includes('Rev 4 Playing')`));
    assert.equal(await evalIn(`document.getElementById('wv-play-btn').classList.contains('alt')`), true, 'Must stay playing after reload');
    assert.equal(await evalIn(`document.querySelectorAll('#wv-stage-group iframe').length`), 1, 'No duplicate iframes');
    assert.equal(opened.length, 0, 'Watch reloads must never open additional tabs');

    await cdp.send('Target.disposeBrowserContext', { browserContextId });
  } finally {
    await cdp?.close();
    ac.abort();
    await serverPromise;
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI local serving and remote proxying prevent access to unrelated local or host resources', async () => {
  const rawGetStatus = (baseUrl, rawPath) => new Promise((resolveStatus, rejectStatus) => {
    const u = new URL(baseUrl);
    const req = httpRequest({ hostname: u.hostname, port: u.port, path: rawPath, method: 'GET' }, res => {
      res.resume();
      resolveStatus(res.statusCode);
    });
    req.on('error', rejectStatus);
    req.end();
  });

  const tmpRoot = mkdtempSync(join(tmpdir(), 'wv-cli-scope-'));
  const bundleDir = join(tmpRoot, 'bundle');
  const outsideFile = join(tmpRoot, 'secret.txt');
  mkdirSync(join(bundleDir, 'assets'), { recursive: true });
  writeFileSync(outsideFile, 'OUTSIDE_LOCAL_SECRET', 'utf8');
  writeFileSync(join(bundleDir, 'assets', 'ok.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8');
  symlinkSync(outsideFile, join(bundleDir, 'assets', 'escape-link.txt'));
  const minimalManifest = {
    version: 1,
    title: 'Scope Test',
    viewport: { width: 1280, height: 720 },
    duration_ms: 2000,
    visuals: [{ id: 'bg', kind: 'svg', src: 'assets/ok.svg', start_ms: 0, end_ms: 2000 }],
  };
  writeFileSync(join(bundleDir, 'webvideo.json'), JSON.stringify(minimalManifest), 'utf8');

  let localCli;
  let remoteCli;
  let internalHits = 0;
  const internalServer = createServer((req, res) => {
    internalHits++;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('INTERNAL_HOST_SECRET');
  });
  let internalPort;
  let remotePort;
  const remoteServer = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/video/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...minimalManifest,
        visuals: [
          ...minimalManifest.visuals,
          { id: 'in-bundle-abs-html', kind: 'html', src: `http://127.0.0.1:${remotePort}/video/views/app/index.html`, start_ms: 0, end_ms: 2000 },
          { id: 'root-index-html', kind: 'html', src: `http://127.0.0.1:${remotePort}/video/index.html`, start_ms: 0, end_ms: 2000 },
          { id: 'out-of-scope-html', kind: 'html', src: `http://127.0.0.1:${remotePort}/other/view.html`, start_ms: 0, end_ms: 2000 },
        ],
      }));
      return;
    }
    if (u.pathname === '/video/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><p>publisher-root-view</p>');
      return;
    }
    if (u.pathname === '/video/child.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...minimalManifest,
        visuals: [
          { id: 'child-abs-html', kind: 'html', src: `http://127.0.0.1:${remotePort}/video/views/app/index.html`, start_ms: 0, end_ms: 2000 },
        ],
      }));
      return;
    }
    if (u.pathname === '/video/alias/webvideo.json') {
      res.writeHead(302, { Location: '/video/actual/webvideo.json' });
      res.end();
      return;
    }
    if (u.pathname === '/video/actual/webvideo.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...minimalManifest,
        visuals: [
          { id: 'redir-html', kind: 'html', src: `http://127.0.0.1:${remotePort}/video/actual/views/index.html?variant=de`, start_ms: 0, end_ms: 2000 },
        ],
      }));
      return;
    }
    if (u.pathname === '/video/actual/views/index.html') {
      if (u.searchParams.get('variant') !== 'de') {
        res.writeHead(404); res.end('missing variant');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><p>actual-de</p>');
      return;
    }
    if (u.pathname === '/video/views/alias-to-root.html') {
      res.writeHead(302, { Location: '/video/index.html' });
      res.end();
      return;
    }
    if (u.pathname === '/video/views/alias.html') {
      res.writeHead(302, { Location: '/video/views/actual/index.html' });
      res.end();
      return;
    }
    if (u.pathname === '/video/views/actual/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><link rel="stylesheet" href="style.css"><p>actual-view</p>');
      return;
    }
    if (u.pathname === '/video/views/actual/style.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end('body{color:#fff}');
      return;
    }
    if (u.pathname === '/video/__wv_remote__/cover.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      return;
    }
    if (u.pathname === '/video/assets/ok.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      return;
    }
    if (u.pathname === '/video/assets/in-scope-redirect.svg') {
      res.writeHead(302, { Location: '/video/assets/ok.svg' });
      res.end();
      return;
    }
    if (u.pathname === '/video/assets/escape-dir') {
      res.writeHead(302, { Location: '/other/secret.txt' });
      res.end();
      return;
    }
    if (u.pathname === '/video/assets/escape-host') {
      res.writeHead(302, { Location: `http://127.0.0.1:${internalPort}/secret` });
      res.end();
      return;
    }
    if (u.pathname === '/other/secret.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OTHER_REMOTE_DIR_SECRET');
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  try {
    // 1. CLI-local scoping
    localCli = await startPlayCli(bundleDir);
    assert.equal((await fetch(`${localCli.url}assets/ok.svg`)).status, 200);
    assert.equal((await fetch(`${localCli.url}assets/escape-link.txt`)).status, 403);
    assert.equal(await rawGetStatus(localCli.url, '/%2e%2e/secret.txt'), 403);

    // 2. CLI-remote scoping & redirect containment
    internalPort = await listen(internalServer);
    remotePort = await listen(remoteServer);
    remoteCli = await startPlayCli(`http://127.0.0.1:${remotePort}/video/webvideo.json`);

    const playerShellHtml = await (await fetch(remoteCli.url)).text();
    assert.ok(
      playerShellHtml.includes(`data-proxy-origin="http://127.0.0.1:${remotePort}"`),
      'CLI-remote player shell records upstream publisher origin for absolute HTML views',
    );
    const proxiedManifest = await (await fetch(`${remoteCli.url}webvideo.json`)).json();
    assert.equal(proxiedManifest.visuals.find(v => v.id === 'in-bundle-abs-html')?.src, `http://127.0.0.1:${remotePort}/video/views/app/index.html`);
    assert.equal(proxiedManifest.visuals.find(v => v.id === 'root-index-html')?.src, `http://127.0.0.1:${remotePort}/video/index.html`);
    assert.equal(proxiedManifest.visuals.find(v => v.id === 'out-of-scope-html')?.src, `http://127.0.0.1:${remotePort}/other/view.html`);
    assert.equal((await fetch(`${remoteCli.url}__wv_remote__/cover.svg`)).status, 200, 'ordinary bundle path named __wv_remote__ is proxied without collision');
    const redirectedManifestRes = await fetch(`${remoteCli.url}alias/webvideo.json`);
    assert.equal(redirectedManifestRes.status, 200);
    assert.equal(redirectedManifestRes.url, `${remoteCli.url}actual/webvideo.json`);
    const redirectedViewRes = await fetch(`${remoteCli.url}views/alias.html`);
    assert.equal(redirectedViewRes.status, 200);
    assert.equal(redirectedViewRes.url, `${remoteCli.url}views/actual/index.html`);
    assert.equal((await fetch(new URL('style.css', redirectedViewRes.url))).status, 200);
    const redirectedRootViewRes = await fetch(`${remoteCli.url}views/alias-to-root.html`);
    assert.equal(redirectedRootViewRes.status, 200);
    assert.ok((await redirectedRootViewRes.text()).includes('publisher-root-view'), 'redirect to bundle index.html serves publisher document instead of player shell');
    assert.equal((await fetch(`${remoteCli.url}actual/views/index.html?variant=de`)).status, 200);
    assert.equal((await fetch(`${remoteCli.url}assets/ok.svg`)).status, 200);
    assert.equal((await fetch(`${remoteCli.url}assets/in-scope-redirect.svg`)).status, 200);
    assert.equal((await fetch(`${remoteCli.url}assets/escape-dir`)).status, 403);
    assert.equal((await fetch(`${remoteCli.url}assets/escape-host`)).status, 403);
    assert.equal(await rawGetStatus(remoteCli.url, '/%2e%2e/other/secret.txt'), 403);
    assert.equal(internalHits, 0, 'remote proxy must never fetch redirected local/host service');
  } finally {
    await localCli?.stop();
    await remoteCli?.stop();
    internalServer.closeAllConnections?.();
    internalServer.close();
    remoteServer.closeAllConnections?.();
    remoteServer.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('watch validation treats localized self-nesting as a leaf cycle and validates localized cycle targets', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'wv-cli-loc-cycle-'));
  const watchErrors = [];
  const deps = {
    platform: 'linux',
    stdoutIsTTY: false,
    env: {},
    log() {},
    warn: msg => watchErrors.push(String(msg)),
    loadScripts: () => ({
      player: readFileSync('packages/play/player.js', 'utf8'),
      embed: readFileSync('packages/play/embed.js', 'utf8'),
    }),
    watchDebounceMs: 20,
  };
  const ac = new AbortController();
  let boundUrl = '';
  let running;
  try {
    writeFileSync(join(tmpDir, 'ok.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8');
    const baseManifest = {
      version: 1,
      title: 'Initial',
      lang: 'en',
      viewport: { width: 1280, height: 720 },
      duration_ms: 2000,
      visuals: [{ id: 'bg', kind: 'svg', src: 'ok.svg', start_ms: 0, end_ms: 2000 }],
    };
    writeFileSync(join(tmpDir, 'webvideo.json'), JSON.stringify(baseManifest), 'utf8');

    running = runPlayCli([tmpDir, '--watch', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      ...deps,
      signal: ac.signal,
      log: msg => {
        const m = String(msg).match(/http:\/\/[^\s]+/);
        if (m) boundUrl = m[0];
      },
    });
    await Promise.race([running, waitFor(() => Boolean(boundUrl))]);

    const getTitle = async () => {
      const html = await (await fetch(boundUrl)).text();
      return html.match(/<title>([^<]*)<\/title>/)?.[1];
    };
    assert.equal(await getTitle(), 'Initial');

    // 1. Root localized self-cycle (depth 0 -> depth 1 leaf cutoff: A(en) -> A(lang="de")) reloads cleanly
    const rootEnSelfDe = {
      ...baseManifest,
      title: 'Root EN Self DE',
      locales: [{ lang: 'de', label: 'Deutsch', src: 'webvideo.de.json' }],
      visuals: [
        ...baseManifest.visuals,
        { id: 'self-de', kind: 'webvideo', src: 'webvideo.json', lang: 'de', muted: true, start_ms: 0, end_ms: 2000 },
      ],
    };
    writeFileSync(join(tmpDir, 'webvideo.de.json'), JSON.stringify({ ...rootEnSelfDe, title: 'Root DE', lang: 'de' }), 'utf8');
    writeFileSync(join(tmpDir, 'webvideo.json'), JSON.stringify(rootEnSelfDe), 'utf8');
    await waitFor(async () => (await getTitle()) === 'Root EN Self DE');
    assert.deepEqual(watchErrors, []);

    // 2. Child localized self-cycle (root -> child(en) -> child(lang="de")) must validate child.de.json before leaf cutoff
    const childEn = {
      ...baseManifest,
      title: 'Child EN',
      locales: [{ lang: 'de', label: 'Deutsch', src: 'child.de.json' }],
      visuals: [
        ...baseManifest.visuals,
        { id: 'child-self-de', kind: 'webvideo', src: 'child.json', lang: 'de', muted: true, start_ms: 0, end_ms: 2000 },
      ],
    };
    writeFileSync(join(tmpDir, 'child.json'), JSON.stringify(childEn), 'utf8');
    writeFileSync(join(tmpDir, 'child.de.json'), '{ "version": 1, broken', 'utf8');
    writeFileSync(join(tmpDir, 'webvideo.json'), JSON.stringify({
      ...baseManifest,
      title: 'Root To Child',
      visuals: [
        ...baseManifest.visuals,
        { id: 'to-child', kind: 'webvideo', src: 'child.json', muted: true, start_ms: 0, end_ms: 2000 },
      ],
    }), 'utf8');
    await waitFor(() => watchErrors.some(e => e.includes('Invalid JSON in nested manifest child.de.json')));
    assert.equal(await getTitle(), 'Root EN Self DE');

    // 3. Repairing child.de.json completes the localized leaf-cycle reload cleanly
    writeFileSync(join(tmpDir, 'child.de.json'), JSON.stringify({ ...childEn, title: 'Child DE', lang: 'de' }), 'utf8');
    await waitFor(async () => (await getTitle()) === 'Root To Child');
  } finally {
    ac.abort();
    await running;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
