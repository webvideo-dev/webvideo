import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Ajv from 'ajv';
import { validateWebVideoManifest } from '../dist/contracts.js';
import { formatVideoMediaError, sanitizeMediaErrorUrl } from '../dist/stage.js';
import { parsePlaybackQuery, webVideoUrls } from '../dist/urls.js';
import { buildShareUrl, isLoopbackUrl, renderQrSvg } from '../dist/share.js';
import { getChapterIndex } from '../dist/motion.js';
import { button, chapter, cut, manifest, music } from './helpers/fixtures.mjs';

const schema = JSON.parse(await readFile('schemas/webvideo.v1.json', 'utf8'));
const validate = new Ajv({ allErrors: true }).compile(schema);

function assertValid(value, source) {
  assert.equal(validate(value), true, source + ' ' + JSON.stringify(validate.errors));
  assert.equal(validateWebVideoManifest(value), null, source);
}

test('schemas/webvideo.v1.json compiles cleanly under default strict Ajv v8 with zero warnings', () => {
  const logs = [];
  const logger = {
    log: (...args) => logs.push(['log', ...args]),
    warn: (...args) => logs.push(['warn', ...args]),
    error: (...args) => logs.push(['error', ...args]),
  };
  const compiled = new Ajv({ logger }).compile(schema);
  assert.equal(typeof compiled, 'function');
  assert.deepEqual(logs, [], `Expected zero Ajv strict warnings/errors, got: ${JSON.stringify(logs)}`);
});

test('published examples and localized manifests conform to both validators', async () => {
  const dirs = (await readdir('examples', { withFileTypes: true })).filter(d => d.isDirectory());
  assert.ok(dirs.length);
  for (const dir of dirs) {
    const folder = join('examples', dir.name);
    const files = (await readdir(folder)).filter(f => /^webvideo(?:[.][a-z0-9-]+)?[.]json$/i.test(f));
    assert.ok(files.includes('webvideo.json'), folder);
    for (const file of files) {
      const path = join(folder, file);
      assertValid(JSON.parse(await readFile(path, 'utf8')), path);
    }
  }
});

test('manifest examples in the specification and documentation guides are playable', async () => {
  for (const path of ['SPEC.md', 'site/start.md', 'site/layers.md', 'site/effects.md']) {
    const md = await readFile(path, 'utf8');
    let count = 0;
    for (const [, raw] of md.matchAll(/`{3}json\n([\s\S]*?)\n`{3}/g)) {
      if (!raw.trimStart().startsWith('{')) continue;
      const parsed = JSON.parse(raw);
      if (parsed?.version !== 1) continue;
      assertValid(parsed, path);
      count++;
    }
    assert.ok(count, path);
  }
});

test('src/** and schemas/webvideo.v1.json contain zero authoring-tool leaks', async () => {
  const srcFiles = (await readdir('src', { recursive: true }))
    .filter(f => f.endsWith('.ts'))
    .map(f => join('src', f));
  const forbidden = /\b(slidevideo|slidev|reveal\.js|marp|html-deck|webapp-keyframes|sceneId)\b|\?scene=/i;
  for (const file of [...srcFiles, 'schemas/webvideo.v1.json', 'SPEC.md']) {
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(text, forbidden, `${file} contains forbidden vocabulary`);
  }
});

function interactiveManifest() {
  const doc = manifest({
    $schema: 'https://webvideo.dev/schemas/webvideo.v1.json',
    duration_ms: 120000,
    meta: { tags: ['demo'] },
    audio: [
      music({ ducking: { gain: 0.25, attack_ms: 150, release_ms: 300 } }),
      music({ id: 'outro', start_ms: 60000, end_ms: 120000, loop: false, duration_ms: undefined }),
      { id: 'voice', kind: 'speech', src: 'voice.wav', start_ms: 6000, end_ms: 8000 },
    ],
    chapters: [
      chapter('intro', 0, 5250, { index: 0, meta: { custom: true } }),
      chapter('ch1', 5250, 15250, {
        notes: [{ id: 'note-1', kind: 'code', text: '{}' }],
        links: [{ id: 'link-1', label: 'Docs', url: 'https://example.com' }],
      }),
      { id: 'ch2', title: 'Chapter 2', start_ms: 60000, end_ms: 90000 },
    ],
    cuts: [cut('ch1', [60000, 90000])],
    interactions: [
      { ...button('continue', 1000, 2000, { playback: 'resume' }, 'end'), meta: { analytics: 'cta' } },
      {
        id: 'branch', kind: 'choice', start_ms: 5300, end_ms: 15250, pause: 'end',
        choices: [
          { id: 'c-seek-ch', label: 'Ch2', action: { seek: { chapter: 'ch2' } } },
          { id: 'c-seek-ms', label: 'At 70s', action: { seek: { at_ms: 70000 } } },
          { id: 'c-rev-n', label: 'Code', action: { reveal: { note: 'note-1' } } },
          { id: 'c-rev-l', label: 'Link', action: { reveal: { link: 'link-1' } } },
          { id: 'c-rev-t', label: 'Tab', action: { reveal: { tab: 'chapters' } } },
          { id: 'c-link', label: 'External', action: { url: 'https://example.com' } },
          { id: 'c-resume', label: 'Resume', action: { playback: 'resume' } },
          { id: 'c-pause', label: 'Pause', action: { playback: 'pause' } },
        ],
      },
    ],
  });
  delete doc.audio[1].duration_ms;
  doc.visuals[0].meta = { source: 'diagram' };
  return doc;
}

test('mixed and chapterless cuts, action targets, metadata, optional chapter arrays and 9:16 viewports are valid', () => {
  const valid = interactiveManifest();
  assertValid(valid, 'interactive manifest');
  assert.deepEqual(valid.chapters.map(getChapterIndex), [0, 2, 3]);
  assertValid(manifest({ cuts: [cut([0, 500], [1000, 4000])] }), 'chapterless cut');

  for (const [label, viewport] of [
    ['9:16 1080p vertical', { width: 1080, height: 1920 }],
    ['9:16 QHD vertical', { width: 1440, height: 2560 }],
    ['9:16 4K vertical', { width: 2160, height: 3840 }],
    ['minimum symmetric 240x240', { width: 240, height: 240 }],
    ['maximum symmetric 4320x4320', { width: 4320, height: 4320 }],
  ]) {
    assertValid(manifest({ viewport }), label);
  }

  assertValid(manifest({
    captions: [
      { lang: 'en', label: 'English', src: 'captions.vtt' },
      { lang: 'de', label: 'Deutsch', cues: [{ start_ms: 0, end_ms: 1000, text: 'Hallo' }] },
    ],
  }), 'captions with src or index-less cues');
});

test('schema and runtime reject ambiguous actions, obsolete fields and invalid audio/viewport/captions', () => {
  const valid = interactiveManifest();
  const rejectBoth = (label, mutate) => {
    const m = structuredClone(valid);
    mutate(m);
    assert.equal(validate(m), false, `Ajv should reject: ${label}`);
    assert.notEqual(validateWebVideoManifest(m), null, `Runtime should reject: ${label}`);
  };

  assert.equal(validate({ ...valid, scenes: [] }), false, 'The schema rejects unknown root fields');
  rejectBoth('empty $schema', m => { m.$schema = ''; });
  rejectBoth('removed top-level fonts', m => { m.fonts = 'assets/fonts.json'; });
  rejectBoth('viewport width below 240', m => { m.viewport = { width: 238, height: 720 }; });
  rejectBoth('viewport height below 240', m => { m.viewport = { width: 720, height: 238 }; });
  rejectBoth('viewport width above 4320', m => { m.viewport = { width: 4322, height: 720 }; });
  rejectBoth('viewport height above 4320', m => { m.viewport = { width: 720, height: 4322 }; });
  rejectBoth('odd viewport dimension', m => { m.viewport = { width: 1081, height: 1920 }; });

  rejectBoth('empty action object', m => { m.interactions[0].action = {}; });
  rejectBoth('obsolete actions array', m => { delete m.interactions[0].action; m.interactions[0].actions = [{ kind: 'resume' }]; });
  rejectBoth('obsolete kind inside action', m => { m.interactions[0].action = { kind: 'resume' }; });
  rejectBoth('invalid playback value', m => { m.interactions[0].action = { playback: 'toggle' }; });
  rejectBoth('seek with zero targets', m => { m.interactions[0].action = { seek: {} }; });
  rejectBoth('seek with both chapter and at_ms', m => { m.interactions[0].action = { seek: { chapter: 'ch1', at_ms: 500 } }; });
  rejectBoth('reveal with zero targets', m => { m.interactions[0].action = { reveal: {} }; });
  rejectBoth('reveal with two targets', m => { m.interactions[0].action = { reveal: { note: 'note-1', tab: 'notes' } }; });
  rejectBoth('reveal with obsolete snippet key', m => { m.interactions[0].action = { reveal: { snippet: 'note-1' } }; });
  rejectBoth('reveal with obsolete all tab', m => { m.interactions[0].action = { reveal: { tab: 'all' } }; });
  rejectBoth('reveal with obsolete code tab', m => { m.interactions[0].action = { reveal: { tab: 'code' } }; });
  rejectBoth('companion cue with obsolete all tab', m => { m.companion = { cues: [{ at_ms: 100, tab: 'all' }] }; });
  rejectBoth('companion cue with obsolete snippet key', m => { m.companion = { cues: [{ at_ms: 100, snippet: 'note-1' }] }; });
  rejectBoth('chapter with obsolete snippets array', m => { m.chapters[1].snippets = []; });
  rejectBoth('note card using code instead of text', m => {
    m.chapters[1].notes.push({ id: 'bad-note', kind: 'note', code: 'prose' });
  });
  rejectBoth('note card with language', m => {
    m.chapters[1].notes.push({ id: 'bad-note-lang', kind: 'note', text: 'prose', language: 'markdown' });
  });
  rejectBoth('code card using obsolete code field instead of text', m => {
    m.chapters[1].notes.push({ id: 'bad-code', kind: 'code', code: '{}' });
  });
  rejectBoth('empty url in action', m => { m.interactions[0].action = { url: '' }; });
  rejectBoth('url combined with seek', m => { m.interactions[0].action = { url: 'https://example.com', seek: { at_ms: 500 } }; });
  rejectBoth('url combined with playback resume', m => { m.interactions[0].action = { url: 'https://example.com', playback: 'resume' }; });

  const withNoteCard = structuredClone(valid);
  withNoteCard.chapters[1].notes.push(
    { id: 'note-prose', kind: 'note', label: 'Field note', text: 'Autumn rut observation.' },
    { id: 'note-term', kind: 'terminal', label: 'CLI', language: 'bash', text: 'echo hi' },
  );
  assertValid(withNoteCard, 'note prose and terminal cards using text');

  for (const [label, action] of [
    ['pause + reveal', { playback: 'pause', reveal: { note: 'note-1' } }],
    ['resume + reveal', { playback: 'resume', reveal: { tab: 'notes' } }],
    ['seek + reveal', { seek: { at_ms: 1200 }, reveal: { tab: 'transcript' } }],
    ['seek + pause + reveal', { seek: { chapter: 'ch1' }, playback: 'pause', reveal: { link: 'link-1' } }],
    ['url + pause', { url: 'https://example.com', playback: 'pause' }],
    ['url + reveal', { url: 'https://example.com', reveal: { tab: 'links' } }],
    ['url + pause + reveal', { url: 'https://example.com', playback: 'pause', reveal: { tab: 'links' } }],
  ]) {
    const composed = structuredClone(valid);
    composed.interactions[0].action = action;
    assertValid(composed, label);
  }

  rejectBoth('legacy enter.type', m => { m.visuals[0].enter = { type: 'fade', duration_ms: 200 }; });
  rejectBoth('legacy soundtrack', m => { m.soundtrack = { src: 'bed.wav', duration_ms: 5000 }; });
  rejectBoth('legacy cut.chapters', m => { m.cuts = [{ id: 'old', label: 'Old', chapters: ['ch1'] }]; });
  rejectBoth('hybrid cut segment', m => { m.cuts[0].segments = [{ chapter: 'ch1', start_ms: 0, end_ms: 5000 }]; });
  rejectBoth('legacy flat choice', m => { m.interactions[1].choices = [{ label: 'Old', chapter: 'ch1' }]; });
  rejectBoth('ducking on speech', m => { m.audio[2].ducking = { gain: 0.3 }; });
  rejectBoth('continue_on_pause on speech', m => { m.audio[2].continue_on_pause = true; });
  rejectBoth('unbounded music omitting duration_ms', m => { delete m.audio[0].duration_ms; });
  rejectBoth('nested webvideo soundtrack prop', m => {
    m.visuals.push({ id: 'sub', kind: 'webvideo', src: 'child/webvideo.json', start_ms: 0, end_ms: 5000, soundtrack: true });
  });

  rejectBoth('caption track missing both src and cues', m => {
    m.captions = [{ lang: 'en', label: 'English' }];
  });
  rejectBoth('caption track using obsolete vtt field', m => {
    m.captions = [{ lang: 'en', label: 'English', vtt: 'captions.vtt' }];
  });

  rejectBoth('cta missing action', m => { delete m.interactions[0].action; });
  rejectBoth('choice with top-level action', m => { m.interactions[1].action = { playback: 'resume' }; });
  rejectBoth('choice missing choices', m => { delete m.interactions[1].choices; });
  rejectBoth('cta with choices', m => {
    m.interactions[0].choices = [{ label: 'Bad', action: { playback: 'resume' } }];
  });
  rejectBoth('cta with target', m => {
    m.interactions[0].target = { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } };
  });
  rejectBoth('interaction with out-of-range point', m => {
    m.interactions[0].point = { x: 3, y: 0.5 };
  });
  rejectBoth('hotspot target selector without visual', m => {
    m.interactions.push({ id: 'hs-bad-sel', kind: 'hotspot', start_ms: 0, end_ms: 1000, target: { selector: '#btn' }, action: { playback: 'resume' } });
  });
  const visualId = valid.visuals[0].id;
  rejectBoth('hotspot combining point and target', m => {
    m.interactions.push({
      id: 'hs-both',
      kind: 'hotspot',
      visual: visualId,
      point: { x: 0.5, y: 0.5 },
      target: { selector: '#btn' },
      start_ms: 0,
      end_ms: 1000,
      action: { playback: 'resume' },
    });
  });
  rejectBoth('hotspot with obsolete root selector', m => {
    m.interactions.push({ id: 'hs-root-sel', kind: 'hotspot', visual: visualId, selector: '#btn', start_ms: 0, end_ms: 1000, action: { playback: 'resume' } });
  });
  rejectBoth('cta with root selector', m => {
    m.interactions[0].visual = visualId;
    m.interactions[0].selector = '#btn';
  });

  const withHotspotVariants = structuredClone(valid);
  withHotspotVariants.interactions.push(
    { id: 'hs-point', kind: 'hotspot', label: 'Pin', point: { x: 0.5, y: 0.5 }, start_ms: 0, end_ms: 1000, action: { playback: 'resume' } },
    { id: 'hs-box', kind: 'hotspot', label: 'Stage box', target: { box: { x: 0.2, y: 0.2, width: 0.3, height: 0.2 } }, start_ms: 0, end_ms: 1000, action: { playback: 'resume' } },
    { id: 'hs-visual', kind: 'hotspot', label: 'Whole visual', visual: visualId, start_ms: 0, end_ms: 1000, action: { seek: { at_ms: 100 }, playback: 'pause', reveal: { tab: 'notes' } } },
    { id: 'hs-selector', kind: 'hotspot', label: 'Element', visual: visualId, target: { selector: '#cta', occurrence: 0 }, start_ms: 0, end_ms: 1000, action: { url: 'https://example.com', playback: 'pause', reveal: { tab: 'links' } } },
  );
  assertValid(withHotspotVariants, 'point, box, visual, and selector target hotspots');

  rejectBoth('music with null gain entries', m => { m.audio[0].gain = [null, null]; });
  rejectBoth('music with volume > 2', m => { m.audio[0].volume = 5; });
  rejectBoth('music with pan > 1', m => { m.audio[0].pan = 2; });
  rejectBoth('music with speaker', m => { m.audio[0].speaker = 'Narrator'; });
  rejectBoth('music with duration_ms = 0', m => { m.audio[0].duration_ms = 0; });
  rejectBoth('speech with duration_ms = 0', m => { m.audio[2].duration_ms = 0; });
  rejectBoth('companion cue without open or target', m => {
    m.companion = { cues: [{ at_ms: 100 }] };
  });
  rejectBoth('companion cue with multiple targets', m => {
    m.companion = { cues: [{ at_ms: 100, tab: 'notes', note: 'note-1' }] };
  });
  rejectBoth('top-level companion with multiple targets', m => {
    m.companion = { open: true, tab: 'notes', note: 'note-1' };
  });
});

test('references, unique IDs and cut order are checked within their declaring manifest', () => {
  const valid = interactiveManifest();
  const rejectRuntime = (label, mutate, pattern) => {
    const m = structuredClone(valid);
    mutate(m);
    const err = validateWebVideoManifest(m);
    assert.ok(err, `Runtime should reject: ${label}`);
    assert.match(err, pattern, `${label}: got "${err}"`);
  };

  rejectRuntime('visual exceeding duration_ms', m => {
    m.visuals[0].end_ms = m.duration_ms + 1;
  }, /duration_ms/i);

  rejectRuntime('chapter exceeding duration_ms', m => {
    m.chapters[2].end_ms = 200000;
  }, /duration_ms/i);

  rejectRuntime('missing note ref', m => { m.interactions[0].action = { reveal: { note: 'missing' } }; }, /missing note/i);
  rejectRuntime('missing link ref', m => { m.interactions[0].action = { reveal: { link: 'missing' } }; }, /missing link/i);
  rejectRuntime('missing reveal chapter ref', m => { m.interactions[0].action = { reveal: { chapter: 'missing' } }; }, /missing chapter/i);
  rejectRuntime('missing seek chapter ref', m => { m.interactions[0].action = { seek: { chapter: 'missing' } }; }, /missing chapter/i);
  rejectRuntime('missing companion chapter ref', m => { m.companion = { chapter: 'missing' }; }, /missing chapter/i);
  rejectRuntime('missing companion cue chapter ref', m => { m.companion = { cues: [{ at_ms: 100, chapter: 'missing' }] }; }, /missing chapter/i);
  rejectRuntime('duplicate note id across chapters', m => {
    m.chapters[2].notes = [{ id: 'note-1', kind: 'code', text: 'x' }];
  }, /duplicate note id/i);
  rejectRuntime('duplicate link id across chapters', m => {
    m.chapters[2].links = [{ id: 'link-1', label: 'Dup', url: 'https://example.com' }];
  }, /duplicate link id/i);
  rejectRuntime('duplicate choice id within interaction', m => {
    m.interactions[1].choices[1].id = 'c-seek-ch';
  }, /duplicate choice id/i);
  rejectRuntime('out-of-order cut segments', m => {
    m.cuts[0].segments = [{ chapter: 'ch2' }, { chapter: 'ch1' }];
  }, /chronological/i);
  rejectRuntime('overlapping cut segments', m => {
    m.cuts[0].segments = [{ start_ms: 5000, end_ms: 20000 }, { start_ms: 15000, end_ms: 30000 }];
  }, /chronological/i);
  rejectRuntime('cut segment past duration_ms', m => {
    m.cuts[0].segments = [{ start_ms: 60000, end_ms: 130000 }];
  }, /duration_ms/i);
});

test('localized links preserve the manifest path and playback options', () => {
  const fromDir = webVideoUrls(new URL('https://webvideo.dev/examples/totality'));
  assert.equal(fromDir.page.href, 'https://webvideo.dev/examples/totality/index.html');
  assert.equal(fromDir.manifest.href, 'https://webvideo.dev/examples/totality/webvideo.json');

  const fromLocale = webVideoUrls(new URL('https://webvideo.dev/examples/totality/webvideo.de.json?chapter=intro'));
  assert.equal(fromLocale.page.href, 'https://webvideo.dev/examples/totality/index.html');
  assert.equal(fromLocale.manifest.href, 'https://webvideo.dev/examples/totality/webvideo.de.json');

  const q = parsePlaybackQuery('?chapter=details&t=4.5&lang=de&cut=overview&panel=1&tab=transcript&note=n1&link=l1&captions=1');
  assert.deepEqual(q, {
    chapter: 'details',
    startSec: 4.5,
    lang: 'de',
    cut: 'overview',
    panel: 'open',
    tab: 'transcript',
    note: 'n1',
    link: 'l1',
    captions: true,
  });
  assert.equal(parsePlaybackQuery('?tab=all').tab, undefined);
  assert.equal(parsePlaybackQuery('?tab=code').tab, undefined);
  assert.equal(parsePlaybackQuery('?snippet=s1').note, undefined);
  assert.equal(parsePlaybackQuery('?panel=none').panel, 'none');

  // Explicit time unit suffixes on ?t= (defaulting unitless to seconds)
  assert.equal(parsePlaybackQuery('?t=7').startSec, 7);
  assert.equal(parsePlaybackQuery('?t=7s').startSec, 7);
  assert.equal(parsePlaybackQuery('?t=7.5S').startSec, 7.5);
  assert.equal(parsePlaybackQuery('?t=7000ms').startSec, 7);
  assert.equal(parsePlaybackQuery('?t=750MS').startSec, 0.75);
  assert.equal(parsePlaybackQuery('?t=0ms').startSec, 0);
  assert.equal(parsePlaybackQuery('?t=-5').startSec, undefined);
  assert.equal(parsePlaybackQuery('?t=-500ms').startSec, undefined);
  assert.equal(parsePlaybackQuery('?t=7min').startSec, undefined);
});

test('active content and locale sources reject unsupported URL schemes', () => {
  const baseDoc = { version: 1, viewport: { width: 1280, height: 720 }, duration_ms: 2000 };
  assert.equal(validate({ ...baseDoc, visuals: [{ id: 'h', kind: 'html', src: 'views/app/index.html', start_ms: 0, end_ms: 2000 }] }), true);
  assert.equal(validate({ ...baseDoc, visuals: [{ id: 'h', kind: 'html', src: 'javascript:alert(1)', start_ms: 0, end_ms: 2000 }] }), false);
  assert.equal(validate({ ...baseDoc, visuals: [{ id: 'h', kind: 'html', src: 'data:text/html,hi', start_ms: 0, end_ms: 2000 }] }), false);
  assert.equal(validate({ ...baseDoc, visuals: [{ id: 'w', kind: 'webvideo', src: 'https://partner.example/webvideo.json', start_ms: 0, end_ms: 2000 }] }), true);
  assert.equal(validate({ ...baseDoc, visuals: [{ id: 'w', kind: 'webvideo', src: 'data:application/json,{}', start_ms: 0, end_ms: 2000 }] }), false);
  assert.equal(validate({
    ...baseDoc,
    visuals: [{ id: 's', kind: 'svg', src: 'a.svg', start_ms: 0, end_ms: 2000 }],
    locales: [{ lang: 'de', label: 'Deutsch', src: 'javascript:alert(1)' }],
  }), false);
});

test('invalid curve control points cannot change the playback timeline', () => {
  const doc = manifest({ camera: [{
    id: 'zoom', start_ms: 0, end_ms: 2500, easing: [0.42, 0, 0.58, 1],
    target: { box: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } },
  }] });
  assertValid(doc, 'camera');
  doc.camera[0].easing[0] = 1.5;
  assert.equal(validate(doc), false);
});

test('malformed geometry, invalid intervals and dangling visual references are rejected', () => {
  const visual = manifest().visuals[0];
  const effect = { id: 'mark', start_ms: 0, end_ms: 1000, opacity: 1, color: '#ff0000' };
  const box = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 };
  for (const [fields, reason] of [
    [{ visuals: [visual, visual] }, /duplicate visual id/i],
    [{ visuals: [{ ...visual, start_ms: 2000, end_ms: 1000 }] }, /end_ms > start_ms/i],
    [{ visuals: [{ ...visual, parent: 'ghost' }] }, /missing parent/i],
    [{ chapters: [chapter('intro', 0, 1000)], cuts: [cut('intro', 'missing')] }, /missing chapter/i],
    [{ effects: [{ ...effect, kind: 'laser', waypoints: [], radius: 5 }] }, /laser.*points/i],
    [{ effects: [{ ...effect, kind: 'spotlight', target: { box } }] }, /spotlight.*targets/i],
    [{ effects: [{ ...effect, kind: 'highlight', visual: 'missing', target: { box } }] }, /missing visual/i],
    [{ effects: [{ ...effect, kind: 'highlight', color: '#ff0', target: { box } }] }, /#rrggbb/i],
    [{ effects: [{ ...effect, kind: 'underline', color: 'red', width: 2, target: { box } }] }, /#rrggbb/i],
    [{ effects: [{ ...effect, kind: 'stamp', color: '#ffffff', anchor: 'middle', target: { box } }] }, /anchor/i],
    [{ companion: { cues: [{ at_ms: 500, note: 'ghost' }] } }, /missing note/i],
    [{ companion: { cues: [{ at_ms: 500, tab: 'notes', note: 'n1' }] }, chapters: [chapter('c1', 0, 1000, { notes: [{ id: 'n1', kind: 'code', text: '{}' }] })] }, /at most one of tab, chapter, note, or link/i],
  ]) {
    assert.match(validateWebVideoManifest(manifest(fields)) ?? '', reason);
  }
  assertValid(manifest({
    chapters: [chapter('c1', 0, 1000, { notes: [{ id: 'n1', kind: 'code', text: '{}' }] })],
    interactions: [{ id: 'rev-ch', kind: 'cta', label: 'Chapter', start_ms: 0, end_ms: 500, action: { reveal: { chapter: 'c1' } } }],
    companion: { open: true, chapter: 'c1', cues: [{ at_ms: 200, open: true, tab: 'transcript' }, { at_ms: 600, note: 'n1' }, { at_ms: 800, open: false }] },
  }), 'companion.cues open, note, and chapter reveal');
});

test('share URLs strip embed-only params, detect loopback hosts, and render deterministic vector QR SVGs', () => {
  const clean = buildShareUrl(
    'https://example.org/demo/index.html?embed=1&controls=hidden&background=transparent&branding=0&_wv_rev=42&theme=light',
    { chapter: 'intro', startSec: '12.5', panel: true, tab: 'notes', captions: true, cut: 'short', lang: 'en' },
  );
  assert.equal(clean.searchParams.has('embed'), false);
  assert.equal(clean.searchParams.has('controls'), false);
  assert.equal(clean.searchParams.has('background'), false);
  assert.equal(clean.searchParams.has('branding'), false);
  assert.equal(clean.searchParams.has('_wv_rev'), false);
  assert.equal(clean.searchParams.get('theme'), 'light');
  assert.equal(clean.searchParams.get('chapter'), 'intro');
  assert.equal(clean.searchParams.get('t'), '12.5');
  assert.equal(clean.searchParams.get('panel'), '1');
  assert.equal(clean.searchParams.get('tab'), 'notes');
  assert.equal(clean.searchParams.get('captions'), '1');
  assert.equal(clean.searchParams.get('cut'), 'short');
  assert.equal(clean.searchParams.get('lang'), 'en');

  const withNote = buildShareUrl(clean.href, { panel: true, tab: 'notes', note: 'n1' });
  assert.equal(withNote.searchParams.get('panel'), '1');
  assert.equal(withNote.searchParams.get('note'), 'n1');
  assert.equal(withNote.searchParams.has('tab'), false);
  const withDefaultTab = buildShareUrl(clean.href, { panel: true, tab: 'transcript' });
  assert.equal(withDefaultTab.searchParams.get('panel'), '1');
  assert.equal(withDefaultTab.searchParams.has('tab'), false);
  const withoutPanel = buildShareUrl(withNote.href, { panel: false });
  assert.equal(withoutPanel.searchParams.has('panel'), false);
  assert.equal(withoutPanel.searchParams.has('note'), false);

  for (const local of ['http://localhost:8080/', 'http://app.localhost:3000/', 'http://127.0.0.1:4173/', 'http://[::1]:8080/', 'http://0.0.0.0:8080/']) {
    assert.equal(isLoopbackUrl(local), true, local);
  }
  for (const remote of ['https://webvideo.dev/examples/totality/', 'http://192.168.1.42:8080/', 'http://10.0.0.5:8080/']) {
    assert.equal(isLoopbackUrl(remote), false, remote);
  }

  const qr1 = renderQrSvg(clean.href);
  const qr2 = renderQrSvg(buildShareUrl(clean.href, { chapter: 'intro', startSec: '20' }).href);
  assert.ok(qr1.size >= 25);
  assert.match(qr1.path, /^M\d+ \d+h\d+v1h-\d+z/);
  assert.notEqual(qr1.path, qr2.path);
});

test('external video error messages explain failure causes and strip signed URL query parameters', () => {
  const base = new URL('https://docs.example.com/demo/webvideo.json');
  const signed = 'https://cdn.example.com/videos/demo.mp4?X-Amz-Signature=secret-token&Expires=12345#frag';
  assert.equal(sanitizeMediaErrorUrl(signed, base), 'https://cdn.example.com/videos/demo.mp4');
  assert.equal(sanitizeMediaErrorUrl('assets/demo.mp4?v=1', base), 'assets/demo.mp4');
  assert.equal(sanitizeMediaErrorUrl('s3://bucket/clip.mp4?X-Amz-Signature=secret#frag', base), 's3://bucket/clip.mp4');
  assert.equal(sanitizeMediaErrorUrl('ftp://user:pass@host.example.com/clip.mp4?token=secret#frag', base), 'ftp://host.example.com/clip.mp4');
  assert.equal(sanitizeMediaErrorUrl('data:video/mp4;base64,AAAA', base), 'data:');
  assert.equal(sanitizeMediaErrorUrl('javascript:alert(1)', base), 'javascript:');

  const netErr = formatVideoMediaError({ code: 2 }, 'main', signed, base);
  assert.match(netErr, /Network error loading video "main"/);
  assert.match(netErr, /https:\/\/cdn\.example\.com\/videos\/demo\.mp4/);
  assert.match(netErr, /HTTP Range/);
  assert.doesNotMatch(netErr, /secret-token/);

  const srcErr = formatVideoMediaError({ code: 4 }, 'main', signed, base);
  assert.match(srcErr, /Could not load video "main"/);
  assert.doesNotMatch(srcErr, /secret-token/);
});

test('DOM-targeted cursor waypoints and animated arrow draw_ms/flow conform to both validators', () => {
  const valid = manifest({
    duration_ms: 5000,
    effects: [
      {
        id: 'cur',
        kind: 'cursor',
        start_ms: 0,
        end_ms: 3000,
        color: '#38bdf8',
        samples: [
          { at_ms: 0, x: 0.1, y: 0.2 },
          {
            at_ms: 1000,
            target: { selector: '#deploy-btn', box: { x: 0.6, y: 0.5, width: 0.2, height: 0.1 } },
            anchor: 'center',
            click: true,
            click_duration_ms: 400,
          },
          { at_ms: 2000, target: { text: 'Done', occurrence: 0 }, anchor: 'top-left', click: true, click_duration_ms: 350 },
        ],
      },
      {
        id: 'arr-dots',
        kind: 'arrow',
        start_ms: 0,
        end_ms: 3000,
        from: { target: { selector: '#a' }, anchor: 'right' },
        to: { target: { selector: '#b' }, anchor: 'left' },
        color: '#38bdf8',
        opacity: 0.95,
        width: 3,
        draw_ms: 500,
        flow: { style: 'dots', speed: 1.5, count: 4, color: '#ffffff' },
      },
      {
        id: 'arr-dash',
        kind: 'arrow',
        start_ms: 1000,
        end_ms: 4000,
        from: { x: 0.1, y: 0.5 },
        to: { x: 0.9, y: 0.5 },
        color: '#22c55e',
        opacity: 1,
        width: 2,
        draw_ms: 0,
        flow: { style: 'dash', speed: 0.8, count: 3 },
      },
      {
        id: 'arr-pulse',
        kind: 'arrow',
        start_ms: 2000,
        end_ms: 5000,
        from: { x: 0.2, y: 0.8 },
        to: { x: 0.8, y: 0.2 },
        color: '#f59e0b',
        opacity: 1,
        width: 3,
        curve: 0.2,
        flow: { style: 'pulse' },
      },
    ],
  });
  assertValid(valid, 'DOM-targeted cursor + animated arrows');

  const rejectBoth = (label, mutate) => {
    const m = structuredClone(valid);
    mutate(m);
    assert.equal(validate(m), false, `Ajv should reject: ${label}`);
    assert.notEqual(validateWebVideoManifest(m), null, `Runtime should reject: ${label}`);
  };

  rejectBoth('cursor sample mixing x/y and target', m => {
    m.effects[0].samples[0] = { at_ms: 0, x: 0.1, y: 0.2, target: { selector: '#x' } };
  });
  rejectBoth('cursor sample with click_duration_ms <= 0', m => {
    m.effects[0].samples[1].click_duration_ms = 0;
  });
  rejectBoth('cursor with obsolete clicks array', m => {
    m.effects[0].clicks = [{ at_ms: 500, x: 0.5, y: 0.5 }];
  });
  rejectBoth('cursor sample with invalid anchor', m => {
    m.effects[0].samples[1].anchor = 'middle';
  });
  rejectBoth('cursor with non-hex color', m => {
    m.effects[0].color = 'cyan';
  });
  rejectBoth('arrow with invalid endpoint anchor', m => {
    m.effects[1].from.anchor = 'middle';
  });
  rejectBoth('arrow with non-hex flow.color', m => {
    m.effects[1].flow.color = 'white';
  });
  rejectBoth('arrow with negative draw_ms', m => {
    m.effects[1].draw_ms = -50;
  });
  rejectBoth('arrow with invalid flow.style', m => {
    m.effects[1].flow.style = 'wave';
  });
  rejectBoth('arrow with flow.speed <= 0', m => {
    m.effects[1].flow.speed = 0;
  });
  rejectBoth('arrow with non-integer flow.count', m => {
    m.effects[1].flow.count = 1.5;
  });
});

test('outline, callout, and redact effects conform to both validators', () => {
  const valid = manifest({
    duration_ms: 5000,
    effects: [
      {
        id: 'ol',
        kind: 'outline',
        start_ms: 0,
        end_ms: 2500,
        target: { selector: '#panel', box: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } },
        color: '#38bdf8',
        opacity: 1,
        width: 3,
        style: 'brackets',
        shape: 'rounded-rect',
        corner_radius: 12,
        padding: { x: 0.01, y: 0.01 },
        draw_ms: 400,
      },
      {
        id: 'co',
        kind: 'callout',
        start_ms: 500,
        end_ms: 3500,
        target: { selector: '#webhook' },
        anchor: 'right',
        badge: '1',
        title: 'Copy endpoint',
        text: 'Paste this URL into your webhook settings.',
        placement: 'auto',
        offset: 24,
        max_width: 260,
        color: '#f8fafc',
        background: '#0f172a',
        opacity: 0.96,
      },
      {
        id: 'co-text-only',
        kind: 'callout',
        start_ms: 1000,
        end_ms: 3000,
        target: { box: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 } },
        text: 'Standalone note',
      },
      {
        id: 'rd-blur',
        kind: 'redact',
        start_ms: 0,
        end_ms: 5000,
        targets: [
          { selector: '.api-key', box: { x: 0.1, y: 0.7, width: 0.3, height: 0.06 } },
        ],
        mode: 'blur',
        blur: 21,
        padding: { x: 0.005, y: 0.005 },
        corner_radius: 9,
      },
      {
        id: 'rd-solid',
        kind: 'redact',
        start_ms: 0,
        end_ms: 5000,
        targets: [{ box: { x: 0.5, y: 0.7, width: 0.25, height: 0.06 } }],
        mode: 'solid',
        color: '#0f172a',
        label: 'REDACTED',
        opacity: 1,
      },
      {
        id: 'rd-pattern',
        kind: 'redact',
        start_ms: 0,
        end_ms: 5000,
        targets: [{ box: { x: 0.5, y: 0.8, width: 0.25, height: 0.06 } }],
        mode: 'pattern',
      },
    ],
  });
  assertValid(valid, 'outline + callout + redact effects');

  const rejectBoth = (label, mutate) => {
    const m = structuredClone(valid);
    mutate(m);
    assert.equal(validate(m), false, `Ajv should reject: ${label}`);
    assert.notEqual(validateWebVideoManifest(m), null, `Runtime should reject: ${label}`);
  };

  rejectBoth('outline with invalid style', m => { m.effects[0].style = 'dotted'; });
  rejectBoth('outline with invalid shape', m => { m.effects[0].shape = 'circle'; });
  rejectBoth('outline with negative draw_ms', m => { m.effects[0].draw_ms = -10; });
  rejectBoth('outline with width <= 0', m => { m.effects[0].width = 0; });
  rejectBoth('callout missing both title and text', m => {
    delete m.effects[1].title;
    delete m.effects[1].text;
  });
  rejectBoth('callout with invalid placement', m => { m.effects[1].placement = 'diagonal'; });
  rejectBoth('callout with max_width <= 0', m => { m.effects[1].max_width = 0; });
  rejectBoth('callout with negative offset', m => { m.effects[1].offset = -4; });
  rejectBoth('redact with empty targets', m => { m.effects[3].targets = []; });
  rejectBoth('redact with invalid mode', m => { m.effects[3].mode = 'mosaic'; });
  rejectBoth('redact with blur <= 0', m => { m.effects[3].blur = 0; });
  rejectBoth('callout with invalid anchor', m => { m.effects[1].anchor = 'middle'; });
  rejectBoth('callout with non-hex color', m => { m.effects[1].color = 'white'; });
  rejectBoth('outline with non-hex color', m => { m.effects[0].color = 'blue'; });
  rejectBoth('redact with non-hex color', m => { m.effects[4].color = 'black'; });
  rejectBoth('redact with negative corner_radius', m => { m.effects[3].corner_radius = -2; });
  rejectBoth('redact with legacy mode pixelate', m => { m.effects[5].mode = 'pixelate'; });
  rejectBoth('redact with legacy radius', m => { delete m.effects[3].corner_radius; m.effects[3].radius = 6; });
  rejectBoth('outline with legacy radius', m => { delete m.effects[0].corner_radius; m.effects[0].radius = 8; });
});

test('keys, dimension, and loupe effects conform to both validators', () => {
  const valid = manifest({
    duration_ms: 5000,
    effects: [
      {
        id: 'k-single',
        kind: 'keys',
        start_ms: 0,
        end_ms: 1500,
        keys: ['Cmd', 'K'],
        label: 'Open palette',
        position: 'bottom-center',
        scale: 1.1,
      },
      {
        id: 'k-steps',
        kind: 'keys',
        start_ms: 1500,
        end_ms: 3500,
        steps: [
          { at_ms: 1500, keys: ['g'] },
          { at_ms: 2300, keys: ['d'], label: 'Go to definition' },
        ],
        target: { selector: '#editor' },
        anchor: 'bottom',
      },
      {
        id: 'dim-target',
        kind: 'dimension',
        start_ms: 0,
        end_ms: 3000,
        target: { selector: '#card', box: { x: 0.2, y: 0.3, width: 0.3, height: 0.2 } },
        axis: 'x',
        side: 'top',
        color: '#38bdf8',
        unit: 'px',
        guide_lines: true,
        offset: 20,
      },
      {
        id: 'dim-span',
        kind: 'dimension',
        start_ms: 1000,
        end_ms: 4000,
        from: { target: { selector: '#a' }, anchor: 'right' },
        to: { target: { selector: '#b' }, anchor: 'left' },
        color: '#22c55e',
        label: '--space-4 (16px)',
        width: 2,
      },
      {
        id: 'lp-target',
        kind: 'loupe',
        start_ms: 0,
        end_ms: 2500,
        target: { box: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } },
        zoom: 2.5,
        shape: 'circle',
        radius: 90,
        lens_offset: { x: 0.15, y: -0.1 },
        border_color: '#38bdf8',
      },
      {
        id: 'lp-points',
        kind: 'loupe',
        start_ms: 2500,
        end_ms: 5000,
        points: [
          { x: 0.2, y: 0.5, dwell_ms: 300 },
          { x: 0.8, y: 0.5 },
        ],
        interpolation: 'smooth',
        zoom: 3,
        shape: 'rounded-rect',
        size: { width: 0.28, height: 0.24 },
      },
    ],
  });
  assertValid(valid, 'keys + dimension + loupe effects');

  const rejectBoth = (label, mutate) => {
    const m = structuredClone(valid);
    mutate(m);
    assert.equal(validate(m), false, `Ajv should reject: ${label}`);
    assert.notEqual(validateWebVideoManifest(m), null, `Runtime should reject: ${label}`);
  };

  rejectBoth('keys with both keys and steps', m => { m.effects[0].steps = [{ keys: ['Esc'] }]; });
  rejectBoth('keys with neither keys nor steps', m => { delete m.effects[0].keys; });
  rejectBoth('keys with empty keys array', m => { m.effects[0].keys = []; });
  rejectBoth('keys with invalid position', m => { m.effects[0].position = 'middle'; });
  rejectBoth('dimension mixing target and from', m => { m.effects[2].from = { x: 0.1, y: 0.1 }; });
  rejectBoth('dimension missing to endpoint', m => { delete m.effects[3].to; });
  rejectBoth('dimension with invalid axis', m => { m.effects[2].axis = 'z'; });
  rejectBoth('dimension with invalid unit', m => { m.effects[2].unit = 'rem'; });
  rejectBoth('dimension with negative offset', m => { m.effects[2].offset = -5; });
  rejectBoth('loupe with both target and points', m => { m.effects[4].points = [{ x: 0.5, y: 0.5 }]; });
  rejectBoth('loupe with neither target nor points', m => { delete m.effects[4].target; });
  rejectBoth('loupe with zoom < 1.1', m => { m.effects[4].zoom = 1.0; });
  rejectBoth('loupe with zoom > 10', m => { m.effects[4].zoom = 12; });
  rejectBoth('loupe with invalid shape', m => { m.effects[4].shape = 'hex'; });
  rejectBoth('loupe with out-of-range lens_offset', m => { m.effects[4].lens_offset = { x: 1.5, y: 0 }; });
  rejectBoth('loupe with invalid interpolation', m => { m.effects[5].interpolation = 'cubic'; });
  rejectBoth('loupe with non-hex border_color', m => { m.effects[4].border_color = 'cyan'; });
  rejectBoth('keys with non-hex color', m => { m.effects[0].color = 'white'; });
  rejectBoth('keys with invalid anchor', m => { m.effects[1].anchor = 'middle'; });
  rejectBoth('keys with non-string anchor', m => { m.effects[1].anchor = 42; });
  rejectBoth('dimension with non-hex color', m => { m.effects[2].color = 'blue'; });
});

test('camera[].target rejects selector/text/boxes and visual/effect corner_radius disambiguation is enforced', () => {
  const valid = manifest({
    viewport: { width: 1920, height: 1080 },
    duration_ms: 4000,
    visuals: [
      {
        id: 'v1',
        kind: 'svg',
        src: 'slide.svg',
        start_ms: 0,
        end_ms: 4000,
        corner_radius: 24,
        motion: {
          keyframes: [
            { at_ms: 0, corner_radius: 0 },
            { at_ms: 4000, corner_radius: 48 },
          ],
        },
      },
    ],
    camera: [
      {
        id: 'cam1',
        start_ms: 0,
        end_ms: 4000,
        visual: 'v1',
        target: { box: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } },
      },
    ],
    effects: [
      {
        id: 'hl',
        kind: 'highlight',
        start_ms: 0,
        end_ms: 2000,
        target: { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } },
        color: '#60a5fa',
        opacity: 0.4,
        corner_radius: 9,
      },
      {
        id: 'sp',
        kind: 'spotlight',
        start_ms: 0,
        end_ms: 2000,
        targets: [{ box: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 } }],
        opacity: 0.7,
        corner_radius: 21,
      },
      {
        id: 'ls',
        kind: 'laser',
        start_ms: 0,
        end_ms: 2000,
        points: [{ x: 0.5, y: 0.5 }],
        color: '#ef4444',
        opacity: 1,
        radius: 9,
      },
    ],
  });
  assertValid(valid, 'camera box target + corner_radius visuals/effects + circular laser radius');

  const rejectBoth = (label, mutate) => {
    const m = structuredClone(valid);
    mutate(m);
    assert.equal(validate(m), false, `Ajv should reject: ${label}`);
    assert.notEqual(validateWebVideoManifest(m), null, `Runtime should reject: ${label}`);
  };

  rejectBoth('camera target with selector', m => { m.camera[0].target = { selector: '#hero' }; });
  rejectBoth('camera target with text', m => { m.camera[0].target = { text: 'Hello' }; });
  rejectBoth('camera target with boxes', m => { m.camera[0].target = { boxes: [{ x: 0, y: 0, width: 0.5, height: 0.5 }] }; });
  rejectBoth('camera target mixing box and selector', m => { m.camera[0].target = { box: { x: 0, y: 0, width: 0.5, height: 0.5 }, selector: '#hero' }; });
  rejectBoth('camera target missing box', m => { m.camera[0].target = {}; });
  rejectBoth('visual with legacy radius', m => { delete m.visuals[0].corner_radius; m.visuals[0].radius = 0.2; });
  rejectBoth('visual with negative corner_radius', m => { m.visuals[0].corner_radius = -4; });
  rejectBoth('motion keyframe with legacy radius', m => { m.visuals[0].motion.keyframes[1] = { at_ms: 4000, radius: 0.2 }; });
  rejectBoth('highlight with legacy radius', m => { delete m.effects[0].corner_radius; m.effects[0].radius = 6; });
  rejectBoth('spotlight with legacy radius', m => { delete m.effects[1].corner_radius; m.effects[1].radius = 14; });
});
