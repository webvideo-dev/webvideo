import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildCleanOfflineBundle,
  findManifestFiles,
  generateBundleInventory,
  syncBundleManifest,
  verifyBundle,
} from '../dist/bundle.js';
import { findBrowser, launchCdp, waitFor } from './helpers/chromium.mjs';
import { manifest } from './helpers/fixtures.mjs';
import { startPlayCli } from './helpers/server.mjs';

const browserPath = findBrowser();

test('every published example manifest passes strict offline inventory verification', async () => {
  const dirs = (await readdir('examples', { withFileTypes: true }))
    .filter(d => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  assert.ok(dirs.length > 0);
  for (const dir of dirs) {
    const manifests = await findManifestFiles(join('examples', dir.name));
    assert.ok(manifests.length > 0, `No manifests in examples/${dir.name}`);
    for (const mPath of manifests) {
      const res = await verifyBundle(mPath);
      assert.equal(res.ok, true, `${mPath} failed offline verification:\n${res.issues.map(i => `  [${i.code}] ${i.message}`).join('\n')}`);
    }
  }
});

test('bundle verifier catches missing deps, stale hashes, unsafe paths, undeclared externals, and supports sync + explicit includes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wv-bundle-unit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(join(dir, 'views/app'), { recursive: true });
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'views/app/index.html'), `<!doctype html>
    <style>@font-face { font-family: Test; src: url("../../assets/font.woff2"); }</style>
    <script type="module" src="./main.js"></script>
  `);
  await writeFile(join(dir, 'views/app/main.js'), `
    import { helper } from './helper.js';
    const w = new Worker('./worker.js');
    fetch('../../assets/data.wasm');
    console.log(helper, w);
  `);
  await writeFile(join(dir, 'views/app/helper.js'), 'export const helper = 1;\n');
  await writeFile(join(dir, 'views/app/worker.js'), 'self.onmessage = () => {};\n');
  await writeFile(join(dir, 'assets/font.woff2'), 'fake-woff2-bytes');
  await writeFile(join(dir, 'assets/data.wasm'), 'fake-wasm-bytes');
  await writeFile(join(dir, 'assets/dynamic-sprite.webp'), 'dynamic-bytes');
  await writeFile(join(dir, '.env'), 'SECRET=should-never-be-inventoried\n');
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Shell</title>');

  const doc = manifest({
    visuals: [{ id: 'app', kind: 'html', src: 'views/app/index.html', start_ms: 0, end_ms: 4000 }],
  });
  const mPath = join(dir, 'webvideo.json');
  await writeFile(mPath, JSON.stringify(doc, null, 2));

  // 1. Empty files[] fails with missing dependencies and stale inventory
  const emptyCheck = await verifyBundle(mPath);
  assert.equal(emptyCheck.ok, false);
  const missingPaths = emptyCheck.issues.filter(i => i.code === 'missing-dependency').map(i => i.path);
  for (const required of [
    'views/app/index.html',
    'views/app/main.js',
    'views/app/helper.js',
    'views/app/worker.js',
    'assets/font.woff2',
    'assets/data.wasm',
  ]) {
    assert.ok(missingPaths.includes(required), `Expected missing-dependency for ${required}, got ${JSON.stringify(missingPaths)}`);
  }
  assert.ok(
    emptyCheck.issues.some(i => i.code === 'stale-inventory' && i.path === 'assets/dynamic-sprite.webp'),
    'Expected stale-inventory for dynamically loaded asset on disk',
  );

  // 2. syncBundleManifest generates complete deterministic inventory, excluding .env and root index.html
  const synced = await syncBundleManifest(mPath);
  assert.equal(synced.changed, true);
  const syncedPaths = synced.files.map(f => f.path);
  assert.ok(syncedPaths.includes('views/app/helper.js'));
  assert.ok(syncedPaths.includes('views/app/worker.js'));
  assert.ok(syncedPaths.includes('assets/font.woff2'));
  assert.ok(syncedPaths.includes('assets/data.wasm'));
  assert.ok(syncedPaths.includes('assets/dynamic-sprite.webp'));
  assert.ok(!syncedPaths.includes('.env'));
  assert.ok(!syncedPaths.includes('index.html'));
  assert.ok(!syncedPaths.includes('webvideo.json'));

  const okCheck = await verifyBundle(mPath);
  assert.equal(okCheck.ok, true, JSON.stringify(okCheck.issues));

  // 3. Deterministic repeat sync reports changed: false
  const repeatSync = await syncBundleManifest(mPath);
  assert.equal(repeatSync.changed, false);

  // 4. Script `sync --check` and `verify` pass on clean bundle
  execFileSync(process.execPath, ['scripts/bundle-inventory.mjs', 'sync', '--check', dir], { stdio: 'pipe' });
  execFileSync(process.execPath, ['scripts/bundle-inventory.mjs', 'verify', dir], { stdio: 'pipe' });

  // 5. Mutating a file invalidates bytes & sha256 AND blocks clean copy
  await writeFile(join(dir, 'views/app/helper.js'), 'export const helper = 42;\n');
  const staleRes = await verifyBundle(mPath);
  assert.equal(staleRes.ok, false);
  assert.ok(staleRes.issues.some(i => i.code === 'bytes-mismatch' && i.path === 'views/app/helper.js'));
  assert.ok(staleRes.issues.some(i => i.code === 'sha256-mismatch' && i.path === 'views/app/helper.js'));
  const cleanFailDir = await mkdtemp(join(tmpdir(), 'wv-clean-fail-'));
  t.after(() => rm(cleanFailDir, { recursive: true, force: true }));
  await assert.rejects(
    () => buildCleanOfflineBundle(mPath, cleanFailDir),
    /Integrity check failed/,
  );

  // 6. Script `sync --check` fails when stale
  assert.throws(
    () => execFileSync(process.execPath, ['scripts/bundle-inventory.mjs', 'sync', '--check', dir], { stdio: 'pipe' }),
  );

  // 7. Re-syncing restores valid inventory
  execFileSync(process.execPath, ['scripts/bundle-inventory.mjs', 'sync', dir], { stdio: 'pipe' });
  assert.equal((await verifyBundle(mPath)).ok, true);

  // 8. Unsafe paths and missing declared files fail verification
  const tampered = JSON.parse(await readFile(mPath, 'utf8'));
  tampered.files.push({ path: '../escape.js', bytes: 1, sha256: '0'.repeat(64) });
  tampered.files.push({ path: 'assets/does-not-exist.png', bytes: 1, sha256: '0'.repeat(64) });
  await writeFile(mPath, JSON.stringify(tampered, null, 2));
  const unsafeRes = await verifyBundle(mPath);
  assert.equal(unsafeRes.ok, false);
  assert.ok(unsafeRes.issues.some(i => i.code === 'unsafe-path' && i.path === '../escape.js'));
  assert.ok(unsafeRes.issues.some(i => i.code === 'missing-file' && i.path === 'assets/does-not-exist.png'));

  // 9. Undeclared external resource fails offline check unless meta.offline === false
  await writeFile(join(dir, 'views/app/index.html'), '<script src="https://cdn.example.com/lib.js"></script><script type="module" src="./main.js"></script>');
  await syncBundleManifest(mPath);
  const extFail = await verifyBundle(mPath);
  assert.equal(extFail.ok, false);
  assert.ok(extFail.issues.some(i => i.code === 'undeclared-external'));

  const onlineManifest = JSON.parse(await readFile(mPath, 'utf8'));
  onlineManifest.meta = { offline: false };
  await writeFile(mPath, JSON.stringify(onlineManifest, null, 2));
  const extOk = await verifyBundle(mPath);
  assert.equal(extOk.ok, true, JSON.stringify(extOk.issues));

  // 10. Explicit --include works when scanDirectory is disabled
  const manualOnly = await generateBundleInventory(mPath, { scanDirectory: false, include: ['assets/dynamic-sprite.webp'] });
  assert.ok(manualOnly.files.some(f => f.path === 'assets/dynamic-sprite.webp'));
});

test('bundle scanner handles document-relative fetch, URL-encoded names, escaping refs, dynamic modules, included dirs, and nested locales', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wv-bundle-edge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1. Document-relative fetch() from subdirectory script + URL-encoded filename + explicitly included excluded dir
  await mkdir(join(dir, 'js'), { recursive: true });
  await mkdir(join(dir, 'private'), { recursive: true });
  await mkdir(join(dir, 'de'), { recursive: true });
  await writeFile(join(dir, 'view one.html'), '<script type="module" src="./js/main.js"></script>');
  await writeFile(join(dir, 'js/main.js'), "import './helper.js'; fetch('./data.json');");
  await writeFile(join(dir, 'js/helper.js'), 'export const x = 1;');
  await writeFile(join(dir, 'data.json'), '{"ok":true}');
  await writeFile(join(dir, 'private/secret-asset.bin'), 'bytes');

  await writeFile(join(dir, 'de/de-view.html'), '<!doctype html><p>Hallo</p>');
  const deDoc = manifest({
    lang: 'de',
    visuals: [{ id: 'v1', kind: 'html', src: 'de-view.html', start_ms: 0, end_ms: 4000 }],
  });
  const dePath = join(dir, 'de/webvideo.json');
  await writeFile(dePath, JSON.stringify(deDoc, null, 2));
  await syncBundleManifest(dePath);

  const rootDoc = manifest({
    locales: [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'de/webvideo.json' },
    ],
    visuals: [{ id: 'v1', kind: 'html', src: 'view%20one.html', start_ms: 0, end_ms: 4000 }],
  });
  const mPath = join(dir, 'webvideo.json');
  await writeFile(mPath, JSON.stringify(rootDoc, null, 2));

  await syncBundleManifest(mPath, { include: ['private/'] });
  const res1 = await verifyBundle(mPath, { include: ['private/'] });
  assert.equal(res1.ok, true, JSON.stringify(res1.issues));
  assert.ok(res1.expectedFiles.some(f => f.path === 'view one.html'));
  assert.ok(res1.expectedFiles.some(f => f.path === 'data.json'));
  assert.ok(res1.expectedFiles.some(f => f.path === 'private/secret-asset.bin'));

  // 2. Subdirectory localized manifest assets resolve relative to de/webvideo.json in buildCleanOfflineBundle
  const cleanDir = join(dir, 'clean-out');
  const copied = await buildCleanOfflineBundle(mPath, cleanDir);
  assert.ok(copied.copiedFiles.includes('de/de-view.html'), `Expected de/de-view.html in ${JSON.stringify(copied.copiedFiles)}`);

  // 3. Escaping dependency fails verification
  await writeFile(join(dir, 'view one.html'), '<img src="../../outside.png"><script type="module" src="./js/main.js"></script>');
  await syncBundleManifest(mPath, { include: ['private/'] });
  const escapeRes = await verifyBundle(mPath, { include: ['private/'] });
  assert.equal(escapeRes.ok, false);
  assert.ok(escapeRes.issues.some(i => i.code === 'unsafe-path' && i.path === '../../outside.png'));

  // 4. Directory-discovered dynamically loaded module is scanned for missing local & external imports
  await writeFile(join(dir, 'view one.html'), '<script type="module" src="./js/main.js"></script>');
  await writeFile(join(dir, 'js/dynamic.js'), "import './missing.js'; import 'https://cdn.example.com/x.js';");
  await syncBundleManifest(mPath, { include: ['private/'] });
  const dynRes = await verifyBundle(mPath, { include: ['private/'] });
  assert.equal(dynRes.ok, false);
  assert.ok(dynRes.issues.some(i => i.code === 'missing-dependency' && i.path === 'js/missing.js'));
  assert.ok(dynRes.issues.some(i => i.code === 'undeclared-external' && i.path === 'https://cdn.example.com/x.js'));

  // 5. Manifest-level escaping asset ref and missing localized manifest fail verification
  await rm(join(dir, 'js/dynamic.js'));
  const badRefDoc = manifest({
    locales: [{ lang: 'fr', label: 'Français', src: 'webvideo.fr.json' }],
    poster: '../outside-poster.jpg',
    visuals: [{ id: 'v1', kind: 'html', src: 'view%20one.html', start_ms: 0, end_ms: 4000 }],
  });
  await writeFile(mPath, JSON.stringify(badRefDoc, null, 2));
  await syncBundleManifest(mPath, { include: ['private/'] });
  const badRefRes = await verifyBundle(mPath, { include: ['private/'] });
  assert.equal(badRefRes.ok, false);
  assert.ok(badRefRes.issues.some(i => i.code === 'unsafe-path' && i.path === '../outside-poster.jpg'));
  assert.ok(badRefRes.issues.some(i => i.code === 'missing-file' && i.path === 'webvideo.fr.json'));

  // 6. Malformed manifests and non-array files[] return { ok: false, issues } without throwing
  await writeFile(mPath, JSON.stringify({ version: 1, viewport: { width: 1280, height: 720 }, duration_ms: 1000 }));
  const missingVisualsRes = await verifyBundle(mPath);
  assert.equal(missingVisualsRes.ok, false);
  assert.ok(missingVisualsRes.issues.some(i => i.code === 'invalid-manifest'));

  const badFilesDoc = manifest({
    visuals: [{ id: 'v1', kind: 'html', src: 'view%20one.html', start_ms: 0, end_ms: 4000 }],
  });
  badFilesDoc.files = 'not-an-array';
  await writeFile(mPath, JSON.stringify(badFilesDoc, null, 2));
  const badFilesRes = await verifyBundle(mPath);
  assert.equal(badFilesRes.ok, false);
  assert.ok(badFilesRes.issues.some(i => i.code === 'invalid-manifest'));
});

test('bundle inventory excludes transitive sibling-locale-only assets, keeps shared transitive assets, and flags asymmetric locales[]', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wv-bundle-locale-sym-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await mkdir(join(dir, 'views/en'), { recursive: true });
  await mkdir(join(dir, 'views/de'), { recursive: true });
  await mkdir(join(dir, 'views/shared'), { recursive: true });

  await writeFile(
    join(dir, 'views/en/index.html'),
    '<!doctype html><link rel="stylesheet" href="../shared/common.css"><script type="module" src="./en-only.js"></script>',
  );
  await writeFile(join(dir, 'views/en/en-only.js'), "fetch('./en-data.json');");
  await writeFile(join(dir, 'views/en/en-data.json'), '{"locale":"en"}');

  await writeFile(
    join(dir, 'views/de/index.html'),
    '<!doctype html><link rel="stylesheet" href="../shared/common.css"><script type="module" src="./de-only.js"></script>',
  );
  await writeFile(join(dir, 'views/de/de-only.js'), "fetch('./de-data.json');");
  await writeFile(join(dir, 'views/de/de-data.json'), '{"locale":"de"}');
  await writeFile(join(dir, 'views/shared/common.css'), 'body { color: #fff; }');

  const locales = [
    { lang: 'en', label: 'English', src: 'webvideo.json' },
    { lang: 'de', label: 'Deutsch', src: 'webvideo.de.json' },
  ];
  const enPath = join(dir, 'webvideo.json');
  const dePath = join(dir, 'webvideo.de.json');

  await writeFile(
    enPath,
    JSON.stringify(manifest({
      lang: 'en',
      locales,
      visuals: [{ id: 'v1', kind: 'html', src: 'views/en/index.html', start_ms: 0, end_ms: 4000 }],
    }), null, 2),
  );
  await writeFile(
    dePath,
    JSON.stringify(manifest({
      lang: 'de',
      locales,
      visuals: [{ id: 'v1', kind: 'html', src: 'views/de/index.html', start_ms: 0, end_ms: 4000 }],
    }), null, 2),
  );

  const enSynced = await syncBundleManifest(enPath);
  const deSynced = await syncBundleManifest(dePath);

  const enPaths = enSynced.files.map(f => f.path);
  const dePaths = deSynced.files.map(f => f.path);

  assert.deepEqual(enPaths, [
    'views/en/en-data.json',
    'views/en/en-only.js',
    'views/en/index.html',
    'views/shared/common.css',
  ]);
  assert.deepEqual(dePaths, [
    'views/de/de-data.json',
    'views/de/de-only.js',
    'views/de/index.html',
    'views/shared/common.css',
  ]);

  assert.equal((await verifyBundle(enPath)).ok, true);
  assert.equal((await verifyBundle(dePath)).ok, true);

  // Explicitly declared dynamically-loaded shared asset in EN files[] is preserved even when statically referenced by sibling DE
  await writeFile(join(dir, 'views/shared/dynamic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(
    join(dir, 'views/de/index.html'),
    '<!doctype html><link rel="stylesheet" href="../shared/common.css"><img src="../shared/dynamic.svg"><script type="module" src="./de-only.js"></script>',
  );
  const enWithDynamic = JSON.parse(await readFile(enPath, 'utf8'));
  enWithDynamic.files.push({ path: 'views/shared/dynamic.svg' });
  await writeFile(enPath, JSON.stringify(enWithDynamic, null, 2));
  const enResynced = await syncBundleManifest(enPath);
  await syncBundleManifest(dePath);
  assert.ok(
    enResynced.files.some(f => f.path === 'views/shared/dynamic.svg'),
    'Explicitly declared dynamic shared asset must not be stripped by sibling static ref',
  );
  assert.equal((await verifyBundle(enPath)).ok, true);
  assert.equal((await verifyBundle(dePath)).ok, true);

  // Removing back-link in webvideo.de.json must fail symmetry verification from both manifests
  const asymDe = JSON.parse(await readFile(dePath, 'utf8'));
  asymDe.locales = [{ lang: 'de', label: 'Deutsch', src: 'webvideo.de.json' }];
  await writeFile(dePath, JSON.stringify(asymDe, null, 2));

  const enVerifyAsym = await verifyBundle(enPath);
  assert.equal(enVerifyAsym.ok, false);
  assert.ok(
    enVerifyAsym.issues.some(i => i.code === 'asymmetric-locales' && i.path === 'webvideo.de.json'),
    JSON.stringify(enVerifyAsym.issues),
  );

  const deVerifyAsym = await verifyBundle(dePath);
  assert.equal(deVerifyAsym.ok, false);
  assert.ok(
    deVerifyAsym.issues.some(i => i.code === 'asymmetric-locales' && i.path === 'webvideo.json'),
    JSON.stringify(deVerifyAsym.issues),
  );
});

test('offline E2E acceptance suite (clean inventory-only bundles, external network blocked)', { skip: !browserPath && 'No Chromium binary found' }, async t => {
  const browser = await launchCdp(browserPath, { webgl: true });
  t.after(() => browser.close());

  async function serveCleanExample(tCtx, exampleName, extraSiblings = []) {
    const cleanRoot = await mkdtemp(join(tmpdir(), `wv-offline-${exampleName}-`));
    const bundleDest = extraSiblings.length > 0 ? join(cleanRoot, exampleName) : cleanRoot;
    const bundleOpts = { verifyIntegrity: false, hardlink: true };
    await buildCleanOfflineBundle(resolve('examples', exampleName, 'webvideo.json'), bundleDest, bundleOpts);
    for (const sibling of extraSiblings) {
      await buildCleanOfflineBundle(resolve('examples', sibling, 'webvideo.json'), join(cleanRoot, sibling), bundleOpts);
    }
    const cli = await startPlayCli(bundleDest);
    tCtx.after(async () => {
      await cli.stop();
      await rm(cleanRoot, { recursive: true, force: true });
    });
    return { cli, cleanRoot, bundleDest };
  }

  await t.test('Molecular Ramen: broth choices, Matter.js bowl drag/flick physics, and Done playing resumes to choices', async st => {
    const { cli } = await serveCleanExample(st, 'molecular-ramen');
    const errors = [];
    const tab = await browser.openTab(`${cli.url}?t=24.72`, errors, { blockExternal: true });
    st.after(async () => {
      await browser.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
      assert.deepEqual(errors, [], `Offline Molecular Ramen errors: ${errors.join('\n')}`);
    });

    const evalPage = (expr, gesture = false) => browser.evaluate(tab.sessionId, expr, gesture);

    // 1. Verify Choose your broth shows all three broth selections
    await waitFor(() => evalPage(`document.querySelectorAll('.wv-inter-choice-btn').length === 3`));
    const brothLabels = await evalPage(`[...document.querySelectorAll('.wv-inter-choice-btn')].map(b => b.textContent.trim())`);
    assert.equal(brothLabels.length, 3);
    assert.ok(brothLabels.some(l => /tonkotsu/i.test(l)), `Missing Tonkotsu choice: ${brothLabels}`);
    assert.ok(brothLabels.some(l => /shio/i.test(l)), `Missing Shio choice: ${brothLabels}`);
    assert.ok(brothLabels.some(l => /miso/i.test(l)), `Missing Miso choice: ${brothLabels}`);

    // 2. Verify interactive playground bowl: drag & flick toppings, Matter.js physics movement, and Done playing -> next choices
    await browser.send('Page.navigate', { url: `${cli.url}?t=49.25&autoplay=1` }, tab.sessionId);
    await waitFor(() => evalPage(`!!document.querySelector('.wv-inter-cta') && document.querySelector('#wv-play-btn')?.getAttribute('aria-label') === 'Play'`), 10000);
    const ctaText = await evalPage(`document.querySelector('.wv-inter-cta').textContent.trim()`);
    assert.match(ctaText, /done playing/i, 'Expected Done playing CTA for tonkotsu');

    const dragResult = await evalPage(`(async () => {
      const deadline = performance.now() + 8000;
      let iframe;
      while (performance.now() < deadline) {
        iframe = [...document.querySelectorAll('iframe')].find(f => f.src.includes('views/playground/index.html') && f.contentWindow?.Matter && f.contentDocument?.body?.classList.contains('live'));
        if (iframe) break;
        await new Promise(r => setTimeout(r, 40));
      }
      if (!iframe) throw new Error('Playground iframe with Matter.js did not become live for tonkotsu');
      const doc = iframe.contentDocument;
      const win = iframe.contentWindow;
      const canvas = doc.getElementById('c');
      await new Promise(r => setTimeout(r, 150));
      const before = canvas.toDataURL();
      const rect = canvas.getBoundingClientRect();
      const startX = rect.left + rect.width * 0.42;
      const startY = rect.top + rect.height * 0.48;
      const PointerEv = win.PointerEvent || win.MouseEvent;
      canvas.dispatchEvent(new PointerEv('pointerdown', { clientX: startX, clientY: startY, pointerId: 1, bubbles: true }));
      for (let i = 1; i <= 6; i++) {
        canvas.dispatchEvent(new PointerEv('pointermove', {
          clientX: startX + i * 28,
          clientY: startY - i * 18,
          pointerId: 1,
          bubbles: true,
        }));
        await new Promise(r => setTimeout(r, 20));
      }
      canvas.dispatchEvent(new PointerEv('pointerup', {
        clientX: startX + 180,
        clientY: startY - 120,
        pointerId: 1,
        bubbles: true,
      }));
      await new Promise(r => setTimeout(r, 200));
      const after = canvas.toDataURL();
      return {
        hasMatter: typeof win.Matter?.Engine?.create === 'function',
        changed: before !== after,
      };
    })()`, true);

    assert.equal(dragResult.hasMatter, true, 'Matter.js missing in tonkotsu');
    assert.equal(dragResult.changed, true, 'Bowl canvas did not respond to drag/flick in tonkotsu');

    // Click "Done playing →" and verify playback resumes to the "Serve it, or another bowl?" choice
    await evalPage(`document.querySelector('.wv-inter-cta').click()`, true);
    await waitFor(() => evalPage(`document.querySelectorAll('.wv-inter-choice-btn').length === 4`), 8000);
  });

  await t.test('2,400 Drone Show: offline Three.js formation, custom text entry, and chapter transitions', async st => {
    const { cli } = await serveCleanExample(st, 'drones');
    const errors = [];
    const tab = await browser.openTab(`${cli.url}?t=6.85&autoplay=1`, errors, { blockExternal: true });
    st.after(async () => {
      await browser.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
      assert.deepEqual(errors, [], `Offline Drones errors: ${errors.join('\n')}`);
    });

    const evalPage = (expr, gesture = false) => browser.evaluate(tab.sessionId, expr, gesture);

    // Wait for playback to pause at 7.0s custom-word prompt, submit custom word, and seek forward into formation lock
    await waitFor(() => evalPage(`!!document.querySelector('.wv-inter-cta') && document.querySelector('#wv-play-btn')?.getAttribute('aria-label') === 'Play'`), 10000);
    const customResult = await evalPage(`(async () => {
      const deadline = performance.now() + 8000;
      let iframe;
      while (performance.now() < deadline) {
        iframe = [...document.querySelectorAll('iframe')].find(f => f.src.includes('views/drones/index.html') && f.contentDocument?.getElementById('custom-input'));
        if (iframe) break;
        await new Promise(r => setTimeout(r, 80));
      }
      if (!iframe) throw new Error('Drones iframe with #custom-input did not load');
      const doc = iframe.contentDocument;
      const input = doc.getElementById('custom-input');
      input.value = 'OFFLINE';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const form = input.closest('form');
      if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      else doc.querySelector('.custom-btn')?.click();
      await new Promise(r => setTimeout(r, 150));
      // Seek forward (+5s x 2 -> ~17s) inside the same session so the custom word formation locks in
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
      await new Promise(r => setTimeout(r, 350));
      const status = doc.getElementById('status-text')?.textContent ?? '';
      const hasCanvas = !!doc.querySelector('canvas');
      return { status, hasCanvas };
    })()`, true);

    assert.equal(customResult.hasCanvas, true, 'Drone Three.js canvas missing');
    assert.match(customResult.status, /OFFLINE/i, `Custom text did not update drone formation status: "${customResult.status}"`);

    // Verify chapter transition to Aurora Thumbs Up finale
    await browser.send('Page.navigate', { url: `${cli.url}?chapter=ending-thumbs` }, tab.sessionId);
    await waitFor(() => evalPage(`!!document.querySelector('#wv-play-btn')`));
    await evalPage(`document.querySelector('#wv-play-btn').click()`, true);
    await new Promise(r => setTimeout(r, 300));
  });

  await t.test('Yellowstone Elk Bugle: localized multi-manifest video and comic view play cleanly offline', async st => {
    const { cli } = await serveCleanExample(st, 'elk-bugle');
    const errors = [];
    const tab = await browser.openTab(cli.url, errors, { blockExternal: true });
    st.after(async () => {
      await browser.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
      assert.deepEqual(errors, [], `Offline errors in examples/elk-bugle: ${errors.join('\n')}`);
    });

    const evalPage = (expr, gesture = false) => browser.evaluate(tab.sessionId, expr, gesture);
    await waitFor(() => evalPage(`!!document.querySelector('#wv-play-btn')`));
    await evalPage(`document.querySelector('#wv-play-btn').click()`, true);
    await new Promise(r => setTimeout(r, 300));
    await evalPage(`(() => {
      const sel = document.querySelector('#wv-lang-select');
      if (!sel) throw new Error('Missing #wv-lang-select');
      sel.value = 'de';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`, true);
    await new Promise(r => setTimeout(r, 300));
  });
});
