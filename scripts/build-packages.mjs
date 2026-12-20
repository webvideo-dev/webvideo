import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import Ajv from 'ajv';
import { rolldown } from 'rolldown';
import { buildWebVideoPlayerHtml } from '../dist/html.js';

const root = resolve(import.meta.dirname, '..');
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/, 'Expected a stable release version');

const repository = 'git+https://github.com/webvideo-dev/webvideo.git';
const work = await mkdtemp(join(tmpdir(), 'webvideo-build-'));

async function bundle(input, platform, cwd = root) {
  const build = await rolldown({
    input,
    platform,
    cwd,
    onwarn(warning) { throw new Error(warning.message); },
  });
  try {
    const { output: chunks } = await build.generate({ format: 'esm', minify: true });
    assert.equal(chunks.length, 1);
    const [chunk] = chunks;
    assert.equal(chunk.type, 'chunk');
    assert(chunk.imports.every(name => platform === 'node' && isBuiltin(name)));
    assert.equal(chunk.dynamicImports.length, 0);
    if (platform === 'node') assert.ok(chunk.code.startsWith('#!/usr/bin/env node'));
    assert(!chunk.code.includes(basename(work)));
    assert.doesNotMatch(chunk.code, /slidevideo/i);
    return chunk.code;
  } finally {
    await build.close();
  }
}

async function verifyLaunch(entry, args, verify) {
  const started = performance.now();
  const child = spawn(process.execPath, [entry, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    const { value = '' } = await lines[Symbol.asyncIterator]().next();
    const ms = Math.round(performance.now() - started);
    const url = value.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    assert(url, 'Launcher failed to print a playback URL');
    assert(ms < 1000, `Launcher took ${ms} ms`);
    clearTimeout(timeout);
    console.log(`Launcher ready in ${ms} ms`);
    await verify(url);
  } finally {
    clearTimeout(timeout);
    lines.close();
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  }
}

async function writePackage(name, files, options) {
  const directory = `packages/${name}`;
  const dir = join(root, directory);
  await mkdir(dir, { recursive: true });
  const manifest = {
    name: `@webvideo/${name}`,
    version,
    type: 'module',
    license: 'Apache-2.0',
    repository: { type: 'git', url: repository, directory },
    publishConfig: { access: 'public', provenance: true },
    ...options,
  };
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  await copyFile(join(root, 'LICENSE'), join(dir, 'LICENSE'));
  for (const [file, text] of Object.entries(files)) {
    const target = join(dir, file);
    await mkdir(resolve(target, '..'), { recursive: true });
    await writeFile(target, text);
  }
  if (manifest.bin) {
    for (const binFile of Object.values(manifest.bin)) {
      await chmod(join(dir, binFile), 0o755);
    }
  }

  const report = JSON.parse(execFileSync(process.execPath,
    [process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', work], { cwd: dir }));
  const [result] = Object.values(report);
  assert.equal(result.id, `${manifest.name}@${version}`);
  assert.deepEqual(result.files.map(f => f.path).sort(), ['LICENSE', 'README.md', 'package.json', ...Object.keys(files)].sort());
  assert.deepEqual(result.bundled, []);
  console.log(`${result.id} packed ${result.size} bytes`);
  if (manifest.bin) {
    assert(result.size <= 140 * 1024, `${manifest.name} exceeds 140 KiB packed (${result.size} bytes)`);
    const unpackDir = join(work, `unpack-${name}`);
    await mkdir(unpackDir, { recursive: true });
    execFileSync('tar', ['-xzf', join(work, result.filename), '-C', unpackDir]);
  }
}

try {
  const schemaPath = join(root, 'schemas/webvideo.v1.json');
  const schemaText = await readFile(schemaPath, 'utf8');
  const schema = JSON.parse(schemaText);
  assert.equal(schema.$id, 'https://webvideo.dev/schemas/webvideo.v1.json');
  const validate = new Ajv({ strict: false }).compile(schema);

  const basicDir = join(root, 'examples/basic');
  const basicData = JSON.parse(await readFile(join(basicDir, 'webvideo.json'), 'utf8'));
  assert(validate(basicData), 'examples/basic/webvideo.json failed schema validation');
  await writeFile(join(basicDir, 'index.html'), buildWebVideoPlayerHtml(basicData.title || 'WebVideo', basicData.viewport, {
    playerScriptUrl: '../../packages/player/player.js',
  }));

  const scripts = {
    'player.js': await bundle(join(root, 'dist/player.js'), 'browser'),
    'embed.js': await bundle(join(root, 'dist/embed.js'), 'browser'),
  };
  const playerPage = buildWebVideoPlayerHtml('WebVideo', { width: 16, height: 9 }, { offline: true });

  // Export reusable helpers, TS declarations, and schema from @webvideo/player
  const helperFiles = {};
  for (const mod of ['contracts', 'urls', 'html']) {
    helperFiles[`lib/${mod}.js`] = await readFile(join(root, `dist/${mod}.js`), 'utf8');
    helperFiles[`lib/${mod}.d.ts`] = await readFile(join(root, `dist/${mod}.d.ts`), 'utf8');
  }

  await writePackage('player', {
    ...scripts,
    'index.html': playerPage,
    'schema.json': schemaText,
    ...helperFiles,
  }, {
    exports: {
      '.': './embed.js',
      './embed.js': './embed.js',
      './player.js': './player.js',
      './index.html': './index.html',
      './schema.json': './schema.json',
      './contracts': { types: './lib/contracts.d.ts', default: './lib/contracts.js' },
      './urls': { types: './lib/urls.d.ts', default: './lib/urls.js' },
      './html': { types: './lib/html.d.ts', default: './lib/html.js' },
    },
  });

  // Verify consumer can bundle just the component entry without pulling player.js
  const consumer = join(work, 'consumer');
  const installed = join(consumer, 'node_modules/@webvideo/player');
  await mkdir(installed, { recursive: true });
  for (const file of ['package.json', 'embed.js']) {
    await copyFile(join(root, 'packages/player', file), join(installed, file));
  }
  await writeFile(join(consumer, 'app.js'), "import '@webvideo/player';\n");
  const app = await bundle(join(consumer, 'app.js'), 'browser', consumer);
  assert.match(app, /webvideo-player/);
  assert.doesNotMatch(app, /import\.meta|player\.js|srcdoc/);

  const launcher = await bundle(join(root, 'dist/cli.js'), 'node');
  await writePackage('play', { ...scripts, 'play.js': launcher }, {
    bin: { 'webvideo-play': 'play.js' },
    engines: { node: '>=22' },
  });

  const entry = join(work, 'unpack-play/package/play.js');
  for (const value of ['-1', '65536', '1.5']) {
    const invalid = spawnSync(process.execPath, [entry, basicDir, '--port=' + value], { encoding: 'utf8', timeout: 2000 });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /--port must be between 0 and 65535/);
  }
  await verifyLaunch(entry, [basicDir], async local => {
    await verifyLaunch(entry, ['--host', '127.0.0.1', local + 'webvideo.json', '--port', '0'], async remote => {
      assert.match(await (await fetch(remote)).text(), /webvideo-root/);
      assert.equal((await (await fetch(remote + 'webvideo.json')).json()).version, 1);
      for (const [name, text] of Object.entries(scripts)) {
        assert.equal(await (await fetch(remote + name)).text(), text);
      }
    });
  });

  const exporter = await bundle(join(root, 'dist/export-cli.js'), 'node');
  await writePackage('export', { ...scripts, 'export.js': exporter }, {
    bin: { 'webvideo-export': 'export.js' },
    engines: { node: '>=22' },
  });

  const exportEntry = join(work, 'unpack-export/package/export.js');
  const exportHelp = spawnSync(process.execPath, [exportEntry, '--help'], { encoding: 'utf8', timeout: 2000 });
  assert.equal(exportHelp.status, 0);
  assert.match(exportHelp.stdout, /Usage: webvideo-export/);
  const exportNoOut = spawnSync(process.execPath, [exportEntry, basicDir], { encoding: 'utf8', timeout: 2000 });
  assert.equal(exportNoOut.status, 1);
  assert.match(exportNoOut.stderr, /--out <path> is required/);
  const exportBadFps = spawnSync(process.execPath, [exportEntry, basicDir, '--out', 'out.mp4', '--fps', '120'], { encoding: 'utf8', timeout: 2000 });
  assert.equal(exportBadFps.status, 1);
  assert.match(exportBadFps.stderr, /--fps must be a number between 1 and 60/);
} finally {
  await rm(work, { recursive: true, force: true });
}
