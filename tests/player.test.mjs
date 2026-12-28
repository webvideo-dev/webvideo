import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { findBrowser, launchCdp, waitFor } from './helpers/chromium.mjs';
import { button, chapter, cut, makeTestWebm, manifest, music } from './helpers/fixtures.mjs';
import { openPlayer } from './helpers/player.mjs';
import { startPlayCli } from './helpers/server.mjs';

const chromium = findBrowser();
const subvideo = options => ({
  id: 'child', kind: 'webvideo', src: 'child.json', start_ms: 0, end_ms: 6000, music: true, ...options,
});

describe('player', { skip: chromium ? false : 'Chromium unavailable', timeout: 120000 }, () => {
  let browser;
  before(async () => { browser = await launchCdp(chromium); });
  after(async () => { await browser?.close(); });

  test('Catch the Starship lets a second finger cut an engine without releasing the gimbal', async t => {
    const cli = await startPlayCli('examples/mechazilla-catch');
    t.after(() => cli.stop());
    const errors = [];
    const { sessionId, browserContextId } = await browser.openTab(cli.url + 'views/catch/index.html', errors);
    t.after(() => browser.send('Target.disposeBrowserContext', { browserContextId }));
    const read = expression => browser.evaluate(sessionId, expression);
    const send = (method, params) => browser.send(method, params, sessionId);
    const touch = (type, ...touchPoints) => send('Input.dispatchTouchEvent', { type, touchPoints });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 576, mobile: true, deviceScaleFactor: 1 });
    await waitFor(() => read("document.readyState === 'complete' && !!document.querySelector('#gimbal')"));
    await read(`import('./catch.js').then(() => window.postMessage({
      type: 'webvideo:step', view: 'catch', step: 1, elapsedMs: 11000, playing: false, muted: true
    }, '*'))`);
    await waitFor(() => read("document.body.classList.contains('live')"));
    assert.ok(await read("Math.abs(document.querySelector('.panel').getBoundingClientRect().top - document.querySelector('.readouts').getBoundingClientRect().top) < 1"));
    const [knob, engine, cutNext] = await read(`['#gimbal', '#engines button', '#cut-next'].map((selector, i) => {
      const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
      return { id: i === 0 ? 1 : 2, x: x + width / 2, y: y + height / 2 };
    })`);
    const right = { ...knob, x: knob.x + 60 };
    await touch('touchStart', knob);
    await touch('touchMove', right);
    await waitFor(() => read("document.querySelector('#gimbal').valueAsNumber > 5"));
    // Sliding off the button cancels the cutoff without ending the steering drag.
    const away = { ...engine, x: engine.x - 250 };
    await touch('touchStart', right, engine);
    await touch('touchMove', right, away);
    await touch('touchEnd', away);
    await read('new Promise(requestAnimationFrame)');
    assert.equal(await read("document.querySelector('#count').textContent"), '3 FIRING');
    await touch('touchStart', right, engine);
    await touch('touchEnd', engine);
    await waitFor(() => read("document.querySelector('#engines button').disabled"));
    assert.equal(await read("document.querySelector('#count').textContent"), '2 FIRING');
    assert.ok(await read("document.querySelector('#gimbal').valueAsNumber > 5"));
    // Tapping the sequential red Cut Engine button cuts Raptor 3 next, leaving center Raptor 2 lit.
    await touch('touchStart', right, cutNext);
    await touch('touchEnd', cutNext);
    await waitFor(() => read("document.querySelector('#count').textContent === '1 FIRING'"));
    assert.equal(await read("document.querySelectorAll('#engines button')[1].disabled"), false);
    assert.equal(await read("document.querySelectorAll('#engines button')[2].disabled"), true);
    await touch('touchMove', { ...knob, x: knob.x - 60 });
    await waitFor(() => read("document.querySelector('#gimbal').valueAsNumber < -5"));
    await touch('touchEnd');
    await waitFor(() => read("document.querySelector('#gimbal').valueAsNumber === 0"));

    // Desktop keyboard shortcut 'O' cuts engines sequentially (1 -> 3 -> 2) from parent #webvideo-root
    // or iframe focus while ignoring focused parent text inputs.
    const { sessionId: deskSession, browserContextId: deskCtx } = await browser.openTab(cli.url + 'webvideo.json', errors);
    t.after(() => browser.send('Target.disposeBrowserContext', { browserContextId: deskCtx }));
    const readDesk = expression => browser.evaluate(deskSession, expression);
    await waitFor(() => readDesk("document.readyState === 'complete'"));
    await readDesk(`(() => {
      document.body.innerHTML = '<div id="webvideo-root"><button id="rules" type="button">Catch Rules</button><input id="search" type="search"><iframe id="stage" src="/views/catch/index.html"></iframe></div>';
    })()`);
    await waitFor(() => readDesk("!!document.querySelector('#stage')?.contentDocument?.querySelector('#cut-next')"));
    await readDesk(`(() => {
      const win = document.querySelector('#stage').contentWindow;
      return win.eval("import('./catch.js')").then(() => win.postMessage({
        type: 'webvideo:step', view: 'catch', step: 1, elapsedMs: 11000, playing: false, muted: true
      }, '*'));
    })()`);
    const pressO = async () => {
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'o', code: 'KeyO', text: 'o' }, deskSession);
      await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO' }, deskSession);
    };
    const firingState = () => readDesk(`(() => {
      const doc = document.querySelector('#stage')?.contentDocument;
      if (!doc || !doc.body.classList.contains('live')) return null;
      return {
        count: doc.querySelector('#count')?.textContent,
        topDelta: Math.abs(doc.querySelector('.panel').getBoundingClientRect().top - doc.querySelector('.readouts').getBoundingClientRect().top),
        off: [...doc.querySelectorAll('#engines button')].map(b => b.classList.contains('off')),
        cutDisabled: doc.querySelector('#cut-next')?.disabled,
      };
    })()`);
    await waitFor(async () => (await firingState())?.count === '3 FIRING');
    assert.ok((await firingState()).topDelta < 1);
    await pressO();
    await waitFor(async () => (await firingState())?.count === '2 FIRING');
    assert.deepEqual((await firingState()).off, [true, false, false]);
    // Typing 'o' in a parent input (e.g. Companion search) must not cut an engine.
    await readDesk(`document.querySelector('#search').focus()`);
    await pressO();
    assert.equal((await firingState()).count, '2 FIRING');
    // Focusing a parent stage button (e.g. Catch Rules hotspot) still forwards 'O' to sequential cutoff.
    await readDesk(`document.querySelector('#rules').focus()`);
    await pressO();
    await waitFor(async () => (await firingState())?.count === '1 FIRING');
    assert.deepEqual((await firingState()).off, [true, false, true]);
    await pressO();
    await waitFor(async () => (await firingState())?.count === '0 FIRING');
    assert.deepEqual(await firingState(), { count: '0 FIRING', topDelta: 0, off: [true, true, true], cutDisabled: true });
    // Shortcut 'R' resets/retries the attempt back to 3 firing Raptors from 18 m.
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'r', code: 'KeyR', text: 'r' }, deskSession);
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'r', code: 'KeyR' }, deskSession);
    await waitFor(async () => (await firingState())?.count === '3 FIRING');
    assert.deepEqual(await firingState(), { count: '3 FIRING', topDelta: 0, off: [false, false, false], cutDisabled: false });

    assert.deepEqual(errors, []);
  });

  test('embedded navigation reports source time while scrubber and chapter controls follow cut changes', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 120000,
        chapters: [
          chapter('pre', 0, 2000),
          chapter('intro', 5250, 15250),
          chapter('mid', 20000, 25000),
          chapter('demo', 60000, 90000),
        ],
        cuts: [cut('intro', 'demo'), { ...cut('mid'), id: 'solo' }],
      }),
      embed: 'cut="cut"',
    });
    const result = await run(async ({ host, get, until, share }) => {
      const prev = get('#wv-prev-btn');
      const next = get('#wv-next-btn');
      const initial = host.state.elapsedMs;
      const first = [prev.disabled, next.disabled];

      host.seek(62000);
      await until(() => host.state.elapsedMs === 62000);
      const time = get('#wv-time').textContent;
      const aria = get('.wv-scrub').getAttribute('aria-valuetext');

      host.seek(25000);
      await until(() => host.state.elapsedMs === 60000);
      host.seek(5300);
      await until(() => host.state.elapsedMs === 5300);
      const params = share();

      next.click();
      await until(() => host.state.elapsedMs === 60000);
      const label = get('#wv-chapter-pill').textContent;

      host.setCut('');
      await until(() => !host.state.cutId);
      prev.click();
      await until(() => host.state.elapsedMs === 20000);
      const full = [prev.disabled, next.disabled];

      host.setCut('solo');
      await until(() => host.state.cutId === 'solo');
      const solo = [prev.disabled, next.disabled];

      host.setCut('cut');
      await until(() => host.state.elapsedMs === 60000);
      prev.click();
      await until(() => host.state.elapsedMs === 5250);
      return { initial, time, aria, params, label, full, solo, first, backToFirst: [prev.disabled, next.disabled] };
    });
    assert.equal(result.initial, 5250);
    assert.equal(result.time, '0:12 / 0:40');
    assert.equal(result.aria, '0:12 of 0:40');
    assert.equal(result.params.cut, 'cut');
    assert.equal(result.params.t, '5.3');
    assert.match(result.label, /^04\/04 · demo/);
    assert.deepEqual(result.full, [false, false]);
    assert.deepEqual(result.solo, [true, true]);
    assert.deepEqual(result.first, [true, false]);
    assert.deepEqual(result.backToFirst, [true, false]);
  });

  test('a cut pauses on the last included frame and resumes music at the incoming offset', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 120000, cuts: [cut([5250, 15250], [60000, 90000])],
        interactions: [button('continue', 15000, 15250, undefined, 'end')],
        audio: [music({ duration_ms: 2000 })],
      }),
      audioSeconds: 2, query: 'cut=cut&t=15.2',
    });
    const result = await run(async ({ get, play, playing, advance, share, audio }) => {
      await play();
      advance();
      const hold = { playing: playing(), time: share().t, stops: audio.stops };
      get('[data-interaction-id="continue"] button').click();
      const resumed = { playing: playing(), time: get('#wv-time').textContent, offset: audio.starts.at(-1) };
      get('#wv-play-btn').click();
      return { hold, resumed, audio };
    });
    assert.deepEqual(result.hold, { playing: false, time: '15.249', stops: 0 });
    assert.deepEqual(result.resumed, { playing: true, time: '0:10 / 0:40', offset: 0 });
    assert.deepEqual(result.audio.curves, [0.15, 0.15]);
    assert.ok(result.audio.stops >= 2, 'Manual pause stops both sources during crossfade');
  });

  test('fast playback skips excluded pauses and Companion cues and holds the last included caption', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        cuts: [cut([0, 300], [302, 1000])],
        interactions: [button('excluded', 301, 302, undefined, 'start')],
        companion: { open: false, cues: [{ at_ms: 301, tab: 'notes' }] },
        chapters: [chapter('One', 0, 1000), chapter('Two', 1000, 6000)],
        captions: [{ lang: 'en', label: 'English', default: true, cues: [
          { index: 1, start_ms: 0, end_ms: 1000, text: 'Included' },
          { index: 2, start_ms: 1000, end_ms: 6000, text: 'Excluded' },
        ] }],
      }),
      query: 'cut=cut&t=0.25&rate=4&captions=1&tab=chapters',
    });
    const result = await run(async ({ play, playing, advance, get }) => {
      await play();
      advance();
      const crossed = playing()
        && !get('#wv-workspace').classList.contains('panel-open')
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'chapters';
      advance();
      return { crossed, playing: playing(), caption: get('#wv-captions').textContent.trim(),
        chapter: get('#wv-chapter-pill').textContent, disabled: get('[data-chapter-id="Two"] .wv-chapter-head').disabled };
    });
    assert.ok(result.crossed && !result.playing && result.disabled);
    assert.equal(result.caption, 'Included');
    assert.match(result.chapter, /One/);
  });

  test('reveal clears search and Return restores a consumed pause after a scene jump', async t => {
    const action = { reveal: { note: 'demo' } };
    const run = await openPlayer(t, browser, {
      video: manifest({
        chapters: [chapter('chapter', 0, 6000, { notes: [{ id: 'demo', kind: 'code', text: 'play()' }] })],
        interactions: [
          { id: 'choose', kind: 'choice', start_ms: 1000, end_ms: 2000, pause: 'start',
            choices: [{ id: 'inspect', label: 'Show code', action }] },
          button('revisit', 4000, 5000, action),
        ],
      }),
      embed: 'start="0.95" panel="0"',
    });
    const result = await run(async ({ play, advance, get, until, host, playing }) => {
      const input = get('.wv-search');
      input.value = 'unmatched';
      input.dispatchEvent(new Event('input'));
      await play();
      advance();
      await until(() => host.state.status === 'paused' && host.state.elapsedMs === 1000);
      get('[data-choice-id="inspect"]').click();
      await until(() => window.events.some(e => e.choiceId === 'inspect'));
      const card = get('[data-note-id="demo"].wv-reveal-highlight');
      const visible = get('#wv-workspace').classList.contains('panel-open') && input.value === '';
      const focused = card.ownerDocument.activeElement === card;
      const chips = [...card.querySelectorAll('.wv-scene-chip')];
      chips[1].click();
      await until(() => host.state.elapsedMs === 4000);
      get('.wv-reveal-return').click();
      await until(() => host.state.elapsedMs === 1000);
      await play();
      advance();
      return { visible, focused, playing: playing(), times: chips.map(el => Number(el.dataset.startMs)) };
    });
    assert.deepEqual(result, { visible: true, focused: true, playing: true, times: [1000, 4000] });
  });

  test('nested playback suppresses unusable reveal actions and forwards reachable choices', async t => {
    const reveal = { reveal: { tab: 'notes' } };
    const run = await openPlayer(t, browser, {
      video: manifest({ visuals: [subvideo({ cut: 'cut' })] }),
      child: manifest({
        chapters: [chapter('full', 0, 6000)], cuts: [cut([1500, 3000], [4000, 5000])],
        interactions: [
          button('hidden', 4050, 4300, reveal, 'start'),
          { id: 'choice', kind: 'choice', start_ms: 4000, end_ms: 5000, choices: [
            { id: 'hidden-code', label: 'Code', action: reveal },
            { id: 'jump', label: 'Jump', action: { seek: { chapter: 'full' } } },
          ] },
        ],
      }),
      embed: 'start="1.5"',
    });
    const result = await run(async ({ play, advance, get, until, host, playing }) => {
      await play();
      advance();
      const skipped = playing() && !get('[data-interaction-id="hidden"], [data-choice-id="hidden-code"]');
      get('[data-choice-id="jump"]').click();
      await until(() => window.events.some(e => e.choiceId === 'jump'));
      await until(() => host.state.elapsedMs === 0);
      return skipped;
    });
    assert.ok(result);
  });

  test('self-referential nested webvideo mounts once as a leaf stage and omits interactions bound to omitted sub-videos', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        visuals: [
          { id: 'bg', kind: 'svg', src: 'slide.svg', start_ms: 0, end_ms: 6000 },
          subvideo({
            id: 'self-preview',
            src: 'webvideo.json',
            muted: true,
            box: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
            segments: [{ start_ms: 0, end_ms: 6000, trim_start_ms: 1000, rate: 1 }],
          }),
        ],
        interactions: [
          {
            id: 'on-self',
            kind: 'cta',
            label: 'Nested target CTA',
            visual: 'self-preview',
            start_ms: 1050,
            end_ms: 3000,
            pause: 'start',
            point: { x: 0.5, y: 0.5 },
            action: { seek: { at_ms: 0 } },
          },
        ],
      }),
    });
    const result = await run(async ({ get, until, play, advance, playing }) => {
      await until(() => get('.wv-substage img'));
      await play();
      advance(2); // root t=200ms -> leaf child t=1200ms (crosses 1050ms inside leaf stage)
      return {
        substages: document.querySelectorAll('.wv-substage').length,
        nestedImgs: document.querySelectorAll('.wv-substage img').length,
        leafBoundInteractions: document.querySelectorAll('.wv-substage [data-interaction-id="on-self"]').length,
        stillPlayingAcrossLeafWindow: playing(),
      };
    });
    assert.deepEqual(result, {
      substages: 1,
      nestedImgs: 1,
      leafBoundInteractions: 0,
      stillPlayingAcrossLeafWindow: true,
    });
  });

  test('companion cues synchronize notes, links, chapters, and tabs deterministically across playback and seeks without hijacking open state or focus', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        chapters: [
          {
            ...chapter('One', 0, 3000),
            transcript: [{
              id: 'tr1',
              start_ms: 0,
              end_ms: 3000,
              text: 'Hello world',
              words: [{ text: 'Hello', start_ms: 0, end_ms: 500 }, { text: 'world', start_ms: 500, end_ms: 1000 }],
            }],
            notes: [{ id: 's1', kind: 'code', label: 'Setup', language: 'json', text: '{}' }],
          },
          {
            ...chapter('Two', 3000, 6000),
            links: [{ id: 'l1', label: 'Spec', url: 'https://example.com/spec' }],
          },
        ],
        companion: {
          open: false,
          tab: 'transcript',
          cues: [
            { at_ms: 50, note: 's1' },
            { at_ms: 150, tab: 'transcript' },
            { at_ms: 250, chapter: 'Two' },
            { at_ms: 350, link: 'l1' },
          ],
        },
      }),
      embed: '',
    });
    const result = await run(async ({ get, play, advance, host, until }) => {
      const frameDoc = get('#webvideo-root').ownerDocument;
      const frameWin = frameDoc.defaultView;
      const isOpen = () => get('#wv-workspace').classList.contains('panel-open');
      const press = key => frameWin.dispatchEvent(new frameWin.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await play();
      advance(1); // t=100ms: crosses { at_ms: 50, note: 's1' } -> stays closed, pre-stages s1
      const step1 = {
        open: isOpen(),
        notesSelected: get('.wv-tab[data-tab="notes"]').classList.contains('active'),
        highlighted: Boolean(get('[data-note-id="s1"].wv-reveal-highlight')),
      };
      // Viewer opens Companion manually via T, crosses { at_ms: 150, tab: 'transcript' } -> stays open
      press('t');
      advance(1); // t=200ms
      await new Promise(r => setTimeout(r, 720));
      get('.wv-body').dispatchEvent(new frameWin.WheelEvent('wheel'));
      const followVisibleOnTranscript = !get('.wv-follow-btn').hidden;
      const playBtn = get('#wv-play-btn');
      playBtn.focus();
      advance(1); // t=300ms: crosses { at_ms: 250, chapter: 'Two' }
      const step3 = {
        open: isOpen(),
        followHiddenOnChapters: get('.wv-follow-btn').hidden,
        focusPreserved: frameDoc.activeElement === playBtn,
        chaptersSelected: get('.wv-tab[data-tab="chapters"]').classList.contains('active'),
        chapterHighlighted: Boolean(get('[data-chapter-id="Two"].wv-reveal-highlight')),
      };
      advance(1); // t=400ms: crosses { at_ms: 350, link: 'l1' }
      const step4 = {
        open: isOpen(),
        linksSelected: get('.wv-tab[data-tab="links"]').classList.contains('active'),
        linkHighlighted: Boolean(get('[data-link-id="l1"].wv-reveal-highlight')),
      };
      // External seek rewinds deterministically to the cue active at 270ms (chapter: 'Two') and 10ms (initial tab: 'transcript')
      host.pause();
      await until(() => host.state.status === 'paused');
      host.seek(270);
      await until(() => host.state.elapsedMs === 270);
      const seekTo270 = get('.wv-tab[data-tab="chapters"]').classList.contains('active')
        && Boolean(get('[data-chapter-id="Two"].wv-reveal-highlight'));
      host.seek(10);
      await until(() => host.state.elapsedMs === 10);
      const seekTo10 = get('.wv-tab[data-tab="transcript"]').classList.contains('active');
      return { step1, followVisibleOnAll: followVisibleOnTranscript, step3, step4, seekTo270, seekTo10 };
    });
    assert.deepEqual(result.step1, { open: false, notesSelected: true, highlighted: true });
    assert.equal(result.followVisibleOnAll, true);
    assert.deepEqual(result.step3, {
      open: true,
      followHiddenOnChapters: true,
      focusPreserved: true,
      chaptersSelected: true,
      chapterHighlighted: true,
    });
    assert.deepEqual(result.step4, { open: true, linksSelected: true, linkHighlighted: true });
    assert.equal(result.seekTo270, true);
    assert.equal(result.seekTo10, true);
  });

  test('steady playback writes audio parameters only when controls or segment volume change', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        audio: [
          music(),
          { id: 'voice', kind: 'speech', src: 'bed.wav', start_ms: 0, end_ms: 6000, duration_ms: 6000 },
          { id: 'fx', kind: 'sfx', src: 'bed.wav', start_ms: 0, end_ms: 6000, duration_ms: 6000 },
        ],
        visuals: [subvideo({ segments: [
          { start_ms: 0, end_ms: 1200, volume: 0.8 },
          { start_ms: 1200, end_ms: 6000, trim_start_ms: 1200, volume: 0.4 },
        ] })],
      }),
      child: manifest({ audio: [music()] }),
    });
    const result = await run(async ({ play, advance, get, audio }) => {
      await play();
      const gains = [];
      const writes = [];
      const param = AudioParam.prototype;
      const target = param.setTargetAtTime;
      param.setTargetAtTime = function(value, ...args) {
        gains.push(value);
        return target.call(this, value, ...args);
      };
      const value = Object.getOwnPropertyDescriptor(param, 'value');
      Object.defineProperty(param, 'value', { ...value, set(next) {
        writes.push(next);
        value.set.call(this, next);
      } });
      advance(3);
      const steady = gains.length + writes.length;
      for (const [id, level, event] of [
        ['#wv-volume', '0.6', 'input'], ['#wv-music-vol', '0.5', 'input'], ['#wv-rate-select', '1.5', 'change'],
      ]) {
        get(id).value = level;
        get(id).dispatchEvent(new Event(event));
        get(id).dispatchEvent(new Event(event));
      }
      get('#wv-mute-btn').click();
      get('#wv-mute-btn').click();
      advance(9);
      return { steady, gains, writes, sources: audio.starts.length };
    });
    assert.deepEqual(result, {
      steady: 0, gains: [0.6, 0.5, 0.5, 0, 0.6, 0.4], writes: [1.5, 1.5, 1.5, 1.5], sources: 4,
    });
  });

  test('rapid pause and resume never overlap gain automation on the same audio parameter', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        audio: [music({ ducking: { gain: 0.25 } })],
        interactions: [500, 550].map(ms => button('pause-' + ms, ms, ms + 200, undefined, 'start')),
      }),
      query: 't=0.46',
    });
    const result = await run(async ({ play, advance, get, playing, audio }) => {
      // A running curve can survive cancellation in Chromium.
      const ends = new WeakMap();
      const overlaps = [];
      for (const method of ['setValueCurveAtTime', 'setTargetAtTime']) {
        const native = AudioParam.prototype[method];
        AudioParam.prototype[method] = function(...args) {
          if (args[1] < ends.get(this)) overlaps.push(method);
          if (method === 'setValueCurveAtTime') ends.set(this, args[1] + args[2]);
          return native.apply(this, args);
        };
      }
      await play();
      for (const ms of [500, 550]) {
        advance();
        if (playing()) throw new Error('Missed pause at ' + ms);
        get('[data-interaction-id="pause-' + ms + '"] button').click();
      }
      advance();
      return { playing: playing(), overlaps, audio };
    });
    assert.ok(result.playing);
    assert.deepEqual(result.overlaps, []);
    assert.deepEqual(result.audio.starts, [0.46, 0.5, 0.55]);
    assert.equal(result.audio.curves.length, 4);
  });

  test('repeated and adjacent segments map child pauses and Resume to the current occurrence', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [
          subvideo({
            id: 'sub-rep',
            end_ms: 1500,
            segments: [
              { start_ms: 0, end_ms: 500 },
              { start_ms: 1000, end_ms: 1500 },
            ],
          }),
          subvideo({
            id: 'sub-adj',
            src: 'child-adj.json',
            start_ms: 2000,
            end_ms: 3000,
            segments: [
              { start_ms: 2000, end_ms: 2500 },
              { start_ms: 2500, end_ms: 3000 },
            ],
          }),
        ],
      }),
      child: manifest({
        interactions: [button('hold-end', 200, 500, undefined, 'end')],
      }),
      files: {
        'child-adj.json': JSON.stringify(manifest({
          interactions: [button('hold-start', 10, 200, undefined, 'start')],
        })),
      },
      query: 't=1.49',
    });
    const repeated = await run(async ({ play, advance, playing, get, share }) => {
      await play();
      advance();
      const hold = { playing: playing(), time: Number(share().t) };
      get('[data-interaction-id="hold-end"] button').click();
      return { hold, resumed: Number(share().t), playing: playing() };
    });
    assert.deepEqual(repeated.hold, { playing: false, time: 1.499 });
    assert.ok(repeated.playing);
    assert.equal(repeated.resumed, 1.5);

    await run.reload('t=2.46');
    const adjacent = await run(async ({ play, advance, playing, get, share }) => {
      await play();
      advance();
      const hold = { playing: playing(), time: Number(share().t) };
      get('[data-interaction-id="hold-start"] button').click();
      return { hold, resumed: Number(share().t), playing: playing() };
    });
    assert.deepEqual(adjacent.hold, { playing: false, time: 2.51 });
    assert.ok(adjacent.playing);
    assert.equal(adjacent.resumed, 2.51);
  });

  test('2x child pauses at 499.5 ms before a parent cut while pauses in skipped trims and gap boundaries stay inactive', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        visuals: [subvideo({
          cut: 'cut',
          segments: [
            { start_ms: 0, end_ms: 500, rate: 2 },
            { start_ms: 1000, end_ms: 1300, trim_start_ms: 1700 },
            { start_ms: 1900, end_ms: 2900, trim_start_ms: 2300 },
          ],
        })],
        cuts: [cut([0, 500], [1000, 3500])],
      }),
      child: manifest({
        cuts: [cut([0, 1500], [3000, 5000])],
        interactions: [
          button('hold', 700, 1000, undefined, 'end'),
          button('skip-1100', 1100, 1200, undefined, 'start'),
          button('skip-3500', 3500, 3600, undefined, 'start'),
        ],
      }),
      query: 'cut=cut&t=0.46',
    });
    const result = await run(async ({ play, advance, playing, get, share }) => {
      await play();
      advance();
      const hold = { playing: playing(), time: share().t, active: !!get('[data-interaction-id="hold"]') };
      get('[data-interaction-id="hold"] button').click();
      advance(11);
      return { hold, afterSkipped: { playing: playing(), time: share().t } };
    });
    assert.deepEqual(result.hold, { playing: false, time: '0.499', active: true });
    assert.deepEqual(result.afterSkipped, { playing: true, time: '2.1' });
  });

  test('nested music crosses cuts only after the reading pause and resumes at master time', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({ visuals: [subvideo({ cut: 'cut' })], cuts: [cut([0, 500], [1000, 2500])] }),
      child: manifest({
        cuts: [cut([0, 500], [3000, 6000])], audio: [music()],
        interactions: [button('read', 200, 500, undefined, 'end')],
      }),
      query: 'cut=cut&t=0.46',
    });
    const result = await run(async ({ play, advance, playing, get, audio, share }) => {
      await play();
      advance();
      const hold = { time: share().t, stopped: audio.stops, playing: playing(), sources: audio.starts.length };
      get('[data-interaction-id="read"] button').click();
      return { hold, audio, visible: !get('#wv-music-btn').hidden };
    });
    assert.ok(result.visible);
    assert.deepEqual(result.hold, { time: '0.499', stopped: 0, playing: false, sources: 1 });
    assert.deepEqual(result.audio.starts, [0.46, 3.5]);
    assert.deepEqual(result.audio.curves, [0.15, 0.15]);
  });

  for (const nested of [false, true]) {
    test((nested ? 'nested' : 'root') + ' non-looping music ends before an incoming pause', async t => {
      const score = manifest({
        cuts: [cut([0, 500], [3000, 6000])],
        audio: [music({ duration_ms: 1500, loop: false })],
        interactions: [button('hold', 3000, 3900, undefined, 'start')],
      });
      const run = await openPlayer(t, browser, {
        video: nested ? manifest({ visuals: [subvideo({ cut: 'cut' })] }) : score,
        child: nested ? score : undefined, audioSeconds: 1.5,
        query: nested ? 't=0.46' : 'cut=cut&t=0.46',
      });
      const result = await run(async ({ play, advance, playing, get, audio }) => {
        await play();
        advance();
        return { paused: !playing() && !!get('[data-interaction-id="hold"]'), audio };
      });
      assert.ok(result.paused);
      assert.deepEqual(result.audio.starts, [0.46]);
      assert.equal(result.audio.stops, 1);
    });
  }

  test('seeking between repeated child segments applies ducking from the current occurrence', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        visuals: [subvideo({ cut: 'cut', segments: [
          { start_ms: 0, end_ms: 1500 },
          { start_ms: 1500, end_ms: 3000 },
        ] })],
        audio: [{ id: 'voice', kind: 'speech', src: 'bed.wav', start_ms: 0, end_ms: 1000, duration_ms: 6000 }],
      }),
      child: manifest({ cuts: [cut([1000, 2500])], audio: [music({ ducking: { gain: 0.25 } })] }),
      embed: 'start="0.3"',
    });
    const gains = await run(async ({ host, get, play, until }) => {
      const source = get('#wv-play-btn').ownerDocument.defaultView.AudioBufferSourceNode.prototype;
      const connect = source.connect;
      const levels = [];
      source.connect = function(node, ...args) {
        if (this.loop) levels.push(node.gain.value);
        return connect.call(this, node, ...args);
      };
      await play();
      for (const ms of [1800, 300]) {
        host.seek(ms);
        await until(() => host.state.elapsedMs === ms);
      }
      return levels;
    });
    assert.deepEqual(gains, [0.25, 1, 0.25]);
  });

  test('4x playback restarts nested music only at actual trim changes', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({ visuals: [subvideo({ segments: [
        { start_ms: 0, end_ms: 500 },
        { start_ms: 500, end_ms: 1000, trim_start_ms: 600 },
        { start_ms: 1000, end_ms: 4000, trim_start_ms: 1200 },
      ] })] }),
      child: manifest({ audio: [music()] }),
      query: 't=0.25&rate=4',
    });
    const offsets = await run(async ({ play, advance, audio }) => {
      await play();
      advance(8);
      return audio.starts.map(t => Math.round(t * 1000));
    });
    assert.deepEqual(offsets, [250, 750, 1250]);
  });

  test('seeking across interaction boundaries keeps overlapping controls mounted', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({ interactions: [
        button('first', 0, 1000), button('shared', 0, 2000), button('second', 1200, 2000),
      ] }),
      embed: '',
    });
    const states = await run(async ({ host, get, until }) => {
      const shared = get('[data-interaction-id="shared"] button');
      const states = [];
      for (const ms of [1000, 1200, 1150, 999, 2000]) {
        host.seek(ms);
        await until(() => host.state.elapsedMs === ms);
        const ids = [...get('#wv-interactions').children].map(el => el.dataset.interactionId);
        states.push([ids, shared.isConnected]);
      }
      return states;
    });
    assert.deepEqual(states, [
      [['shared'], true], [['shared', 'second'], true], [['shared'], true], [['first', 'shared'], true], [[], false],
    ]);
  });

  test('boxed hotspot tracks moving, scaled, and rotated visuals during playback and reveal preserves playback unless playback:"pause"', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        visuals: [
          {
            id: 'card',
            kind: 'svg',
            src: 'slide.svg',
            start_ms: 0,
            end_ms: 6000,
            box: { x: 0.1, y: 0.2, width: 0.4, height: 0.3 },
            motion: { keyframes: [{ at_ms: 0, x: 0, y: 0 }, { at_ms: 2000, x: 0.3, y: 0.2 }] },
          },
          {
            id: 'scaled-card',
            kind: 'svg',
            src: 'slide.svg',
            start_ms: 0,
            end_ms: 6000,
            box: { x: 0.35, y: 0.35, width: 0.3, height: 0.3 },
            motion: {
              keyframes: [
                { at_ms: 0, scale: 1, rotation_deg: 0 },
                { at_ms: 1400, scale: 2, rotation_deg: 20 },
              ],
            },
          },
        ],
        chapters: [chapter('ch1', 0, 6000, {
          notes: [
            { id: 'scale-code', kind: 'code', label: 'Scale', text: 'scale(2)' },
            { id: 'pause-code', kind: 'code', label: 'Pause', text: 'pause()' },
          ],
        })],
        interactions: [
          {
            id: 'scale-box',
            kind: 'hotspot',
            label: 'Scale code',
            visual: 'card',
            start_ms: 0,
            end_ms: 3000,
            action: { reveal: { note: 'scale-code' } },
          },
          {
            id: 'whole-card',
            kind: 'hotspot',
            label: 'Scaled card',
            visual: 'scaled-card',
            start_ms: 1200,
            end_ms: 1800,
            action: { reveal: { note: 'scale-code' } },
          },
          {
            id: 'read-break',
            kind: 'cta',
            label: 'Continue',
            start_ms: 1400,
            end_ms: 1700,
            pause: 'start',
            action: { playback: 'resume' },
          },
          {
            id: 'pause-reveal',
            kind: 'hotspot',
            label: 'Pause on inspect',
            start_ms: 2000,
            end_ms: 5000,
            point: { x: 0.65, y: 0.6 },
            action: { playback: 'pause', reveal: { note: 'pause-code' } },
          },
        ],
      }),
      query: 'panel=0',
    });

    const result = await run(async ({ play, advance, playing, get, share }) => {
      const btn = get('[data-interaction-id="scale-box"] button.wv-inter-hotspot-attached');
      const attachedStyle = getComputedStyle(btn);
      const attachedHasNoInnerLabel = btn.querySelector('span') === null;
      const attachedTransparentPointer = attachedStyle.cursor === 'pointer' && attachedStyle.backgroundColor === 'rgba(0, 0, 0, 0)';
      const rect0 = btn.getBoundingClientRect();
      await play();
      advance(5); // 500ms -> visual moved along motion path
      const rect500 = btn.getBoundingClientRect();
      const moved = rect500.left > rect0.left + 10 && rect500.top > rect0.top + 5;

      // Click near top-left corner of the visual-attached hotspot via elementFromPoint
      const cornerEl = document.elementFromPoint(rect500.left + 4, rect500.top + 4);
      const hitBoxAtCorner = cornerEl === btn || btn.contains(cornerEl);
      cornerEl.click();
      const afterRevealPlaying = playing();
      const revealedOpen = get('#wv-workspace').classList.contains('panel-open')
        && Boolean(get('[data-note-id="scale-code"].wv-reveal-highlight'));
      const returnText = get('.wv-reveal-return')?.textContent?.trim() ?? '';

      // Advance to scheduled reading pause at 1400ms and verify scale+rotation hotspot bounds
      advance(10);
      const hitScheduledPause = !playing() && Number(share().t) === 1.4;
      const layers = [...get('#wv-stage-group').querySelectorAll('.wv-layer')];
      const scaledLayer = layers[1];
      const scaledBtn = get('[data-interaction-id="whole-card"] button.wv-inter-hotspot-attached');
      const lr = scaledLayer.getBoundingClientRect();
      const br = scaledBtn.getBoundingClientRect();
      const hitScaledEdge = document.elementFromPoint(br.left + br.width * 0.85, br.top + br.height * 0.5);
      const scaledTransformMatch = Math.abs(br.width - lr.width) < 2
        && Math.abs(br.height - lr.height) < 2
        && Math.abs(br.left - lr.left) < 2
        && Math.abs(br.top - lr.top) < 2
        && (hitScaledEdge === scaledBtn || scaledBtn.contains(hitScaledEdge));

      // Repeat clicking hotspot while paused -> stays paused (never auto-resumes)
      btn.click();
      const stayedPausedOnReveal = !playing();

      // Resume past 2000ms and inspect + click point hotspot with playback:"pause"
      get('[data-interaction-id="read-break"] button').click();
      advance(8);
      const playingBeforeOptIn = playing();
      const pointBtn = get('[data-interaction-id="pause-reveal"] button.wv-inter-hotspot');
      const pointLbl = pointBtn.querySelector('span');
      const pointLabelUnclipped = Boolean(pointLbl)
        && pointLbl.scrollWidth <= pointLbl.clientWidth + 1
        && pointLbl.getBoundingClientRect().width > 70
        && getComputedStyle(pointBtn).cursor === 'pointer';
      pointBtn.click();
      const pausedAfterOptIn = !playing() && Boolean(get('[data-note-id="pause-code"].wv-reveal-highlight'));

      // Empty stage click toggles playback once
      get('#wv-stage').click();
      const playingAfterStageClick = playing();
      get('#wv-stage').click();
      const pausedAfterSecondStageClick = !playing();

      return {
        attachedHasNoInnerLabel,
        attachedTransparentPointer,
        moved,
        hitBoxAtCorner,
        afterRevealPlaying,
        revealedOpen,
        hasReturn: returnText.includes('Return'),
        hitScheduledPause,
        scaledTransformMatch,
        stayedPausedOnReveal,
        playingBeforeOptIn,
        pointLabelUnclipped,
        pausedAfterOptIn,
        playingAfterStageClick,
        pausedAfterSecondStageClick,
      };
    });

    assert.deepEqual(result, {
      attachedHasNoInnerLabel: true,
      attachedTransparentPointer: true,
      moved: true,
      hitBoxAtCorner: true,
      afterRevealPlaying: true,
      revealedOpen: true,
      hasReturn: true,
      hitScheduledPause: true,
      scaledTransformMatch: true,
      stayedPausedOnReveal: true,
      playingBeforeOptIn: true,
      pointLabelUnclipped: true,
      pausedAfterOptIn: true,
      playingAfterStageClick: true,
      pausedAfterSecondStageClick: true,
    });
  });

  test('Space toggles play/pause across focused controls while Enter activates them and inputs stay native', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 15000,
        chapters: [chapter('ch1', 0, 15000, {
          transcript: [
            { id: 't1', start_ms: 4000, end_ms: 6000, text: 'Jump target line', words: [] },
          ],
          notes: [{ id: 's1', kind: 'code', text: 'x = 1' }],
        })],
        interactions: [
          {
            id: 'seek-spot',
            kind: 'hotspot',
            label: 'Jump to 12s',
            start_ms: 0,
            end_ms: 10000,
            point: { x: 0.22, y: 0.2 },
            action: { seek: { at_ms: 12000 } },
          },
        ],
      }),
      query: 'panel=1',
    });

    const result = await run(async ({ play, advance, playing, get, share }) => {
      const dispatchKey = (target, key, opts = {}) => {
        const down = new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...opts });
        const notCanceled = target.dispatchEvent(down);
        const up = new KeyboardEvent('keyup', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...opts });
        target.dispatchEvent(up);
        // Simulate browser synthesized click when Enter is pressed on a native button
        if (key === 'Enter' && notCanceled && target.tagName === 'BUTTON') target.click();
        return { defaultPrevented: down.defaultPrevented };
      };

      await play();
      advance(2); // ~200ms

      // 1. Focus hotspot that seeks to 12s -> Space pauses/resumes once without seeking to 12s
      const hotspotBtn = get('[data-interaction-id="seek-spot"] button');
      hotspotBtn.focus();
      const sp1 = dispatchKey(hotspotBtn, ' ');
      const pausedOnHotspotSpace = !playing() && Number(share().t) < 1;
      // Repeat Space is ignored
      dispatchKey(hotspotBtn, ' ', { repeat: true });
      const repeatIgnored = !playing();
      dispatchKey(hotspotBtn, ' ');
      const resumedOnHotspotSpace = playing() && Number(share().t) < 1;

      // 2. Focus transcript entry -> Space toggles play/pause without seeking to 4s; Enter seeks to 4s
      const para = get('.wv-para');
      para.focus();
      dispatchKey(para, ' ');
      const pausedOnTranscriptSpace = !playing() && Number(share().t) < 1;
      dispatchKey(para, 'Enter');
      const seekedOnTranscriptEnter = Number(share().t) === 4;

      // 3. Focus Companion tab button -> Space toggles play/pause without switching tab
      const notesTab = get('.wv-tab[data-tab="notes"]');
      notesTab.focus();
      dispatchKey(notesTab, ' ');
      const playingOnTabSpace = playing() && notesTab.getAttribute('aria-selected') === 'false';

      // 4. Focus search input -> Space does NOT toggle playback
      const search = get('.wv-search');
      search.focus();
      const spSearch = dispatchKey(search, ' ');
      const searchPreserved = playing() && !spSearch.defaultPrevented;

      // 5. Focused scrubber and panel divider retain ArrowLeft/ArrowRight precedence
      const scrub = get('.wv-scrub');
      scrub.focus();
      dispatchKey(scrub, 'ArrowRight');
      const scrubStep1s = Number(share().t) === 5;
      const divider = get('#wv-divider');
      divider.focus();
      dispatchKey(divider, 'ArrowLeft');
      const dividerResizedWithoutSeek = Number(share().t) === 5
        && get('#wv-workspace').style.getPropertyValue('--wv-panel-width') !== '';

      // 6. Enter on focused hotspot activates seek to 12s
      hotspotBtn.focus();
      dispatchKey(hotspotBtn, 'Enter');
      const seekedOnHotspotEnter = Number(share().t) === 12;

      return {
        spacePrevented: sp1.defaultPrevented,
        pausedOnHotspotSpace,
        repeatIgnored,
        resumedOnHotspotSpace,
        pausedOnTranscriptSpace,
        seekedOnTranscriptEnter,
        playingOnTabSpace,
        searchPreserved,
        scrubStep1s,
        dividerResizedWithoutSeek,
        seekedOnHotspotEnter,
      };
    });

    assert.deepEqual(result, {
      spacePrevented: true,
      pausedOnHotspotSpace: true,
      repeatIgnored: true,
      resumedOnHotspotSpace: true,
      pausedOnTranscriptSpace: true,
      seekedOnTranscriptEnter: true,
      playingOnTabSpace: true,
      searchPreserved: true,
      scrubStep1s: true,
      dividerResizedWithoutSeek: true,
      seekedOnHotspotEnter: true,
    });
  });

  test('fullscreen waits for slow native transitions, honors webkitFullscreenEnabled, and falls back on rejection', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({ duration_ms: 5000 }),
    });

    const result = await run(async ({ get }) => {
      const rawTimeout = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...args) => rawTimeout(fn, typeof ms === 'number' ? Math.max(1, Math.round(ms / 5)) : ms, ...args);
      const root = get('#webvideo-root');
      const fsBtn = get('#wv-fs-btn');
      const wait = ms => new Promise(r => setTimeout(r, ms));

      let fsEl = null;
      let mode = 'slow-promise';
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => false });
      Object.defineProperty(document, 'webkitFullscreenEnabled', { configurable: true, get: () => true });
      Object.defineProperty(document, 'exitFullscreen', {
        configurable: true,
        value: () => new Promise(resolve => {
          fsEl = null;
          document.dispatchEvent(new Event('fullscreenchange'));
          resolve();
        }),
      });
      Object.defineProperty(root, 'requestFullscreen', {
        configurable: true,
        value: () => {
          if (mode === 'early-resolve') {
            setTimeout(() => {
              fsEl = root;
              document.dispatchEvent(new Event('fullscreenchange'));
            }, 350);
            return Promise.resolve();
          }
          return new Promise((resolve, reject) => {
            setTimeout(() => {
              if (mode === 'reject') {
                reject(new Error('denied'));
                return;
              }
              fsEl = root;
              document.dispatchEvent(new Event('fullscreenchange'));
              resolve();
            }, 420);
          });
        },
      });

      // 1. Slow native fullscreen (>300ms) with fullscreenEnabled=false & webkitFullscreenEnabled=true
      fsBtn.click();
      await wait(340);
      const pseudoMidTransition = root.classList.contains('wv-pseudo-fullscreen');
      await wait(160);
      const nativeEntered = fsEl === root && !root.classList.contains('wv-pseudo-fullscreen') && fsBtn.classList.contains('alt');

      // Exit native fullscreen
      fsBtn.click();
      await wait(50);
      const nativeExited = fsEl === null && !fsBtn.classList.contains('alt');

      // 2. Promise resolves immediately while WebKit/iPadOS updates fullscreenElement later (>150ms)
      mode = 'early-resolve';
      fsBtn.click();
      await wait(220);
      const pseudoAfterEarlyResolve = root.classList.contains('wv-pseudo-fullscreen');
      await wait(200);
      const nativeAfterEarlyResolve = fsEl === root && !root.classList.contains('wv-pseudo-fullscreen') && fsBtn.classList.contains('alt');

      // Exit native fullscreen: #wv-footer still overlays the full-height stage with transparent scrim
      fsBtn.click();
      await wait(50);
      const normalFooterStyle = getComputedStyle(get('#wv-footer'));
      const stageWrapRect = get('#wv-stage-wrap').getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const dockedFooterTransparent = normalFooterStyle.position === 'absolute'
        && Math.abs(stageWrapRect.height - rootRect.height) < 1
        && normalFooterStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
        && normalFooterStyle.backgroundImage.includes('linear-gradient')
        && normalFooterStyle.borderTopWidth === '0px';

      // 3. Rejected native fullscreen falls back to pseudo-fullscreen with edge-to-edge root bounds
      mode = 'reject';
      fsBtn.click();
      await wait(500);
      const rootStyle = getComputedStyle(root);
      const overlayFooterStyle = getComputedStyle(get('#wv-footer'));
      const pseudoOnReject = root.classList.contains('wv-pseudo-fullscreen')
        && fsBtn.classList.contains('alt')
        && rootStyle.paddingTop === '0px'
        && rootStyle.paddingLeft === '0px'
        && overlayFooterStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
        && overlayFooterStyle.backgroundImage.includes('linear-gradient')
        && overlayFooterStyle.borderTopWidth === '0px';

      const viewportMeta = document.querySelector('meta[name="viewport"]')?.content ?? '';
      const webAppCapable = document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content;
      const darkThemeColor = document.querySelector('meta[name="theme-color"]')?.content;
      const themeSelect = get('#wv-theme-select');
      themeSelect.value = 'light';
      themeSelect.dispatchEvent(new Event('change'));
      const lightThemeColor = document.querySelector('meta[name="theme-color"]')?.content;
      themeSelect.value = 'dark';
      themeSelect.dispatchEvent(new Event('change'));

      return {
        pseudoMidTransition,
        nativeEntered,
        nativeExited,
        pseudoAfterEarlyResolve,
        nativeAfterEarlyResolve,
        dockedFooterTransparent,
        pseudoOnReject,
        viewportFitCover: viewportMeta.includes('viewport-fit=cover'),
        webAppCapable,
        darkThemeColor,
        lightThemeColor,
      };
    });

    assert.deepEqual(result, {
      pseudoMidTransition: false,
      nativeEntered: true,
      nativeExited: true,
      pseudoAfterEarlyResolve: false,
      nativeAfterEarlyResolve: true,
      dockedFooterTransparent: true,
      pseudoOnReject: true,
      viewportFitCover: true,
      webAppCapable: 'yes',
      darkThemeColor: '#0b0f19',
      lightThemeColor: '#0b0f19',
    });
  });

  test('mobile Safari without native fullscreen keeps 64px scroll runway and shows auto-dismissing swipe hint when toolbar is expanded', async t => {
    const cli = await startPlayCli('examples/basic');
    const errors = [];
    const tab = await browser.openTab('about:blank', errors);
    t.after(async () => {
      try {
        await browser.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
      } finally {
        await cli.stop();
        assert.deepEqual(errors, [], 'Browser or HTTP failures');
      }
    });

    await browser.send('Page.enable', {}, tab.sessionId);
    await browser.send('Emulation.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
    }, tab.sessionId);
    await browser.send('Emulation.setTouchEmulationEnabled', { enabled: true }, tab.sessionId);
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 844,
      height: 340,
      deviceScaleFactor: 2,
      mobile: true,
    }, tab.sessionId);
    await browser.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        delete Element.prototype.requestFullscreen;
        delete Element.prototype.webkitRequestFullscreen;
        delete Element.prototype.webkitRequestFullScreen;
        window.__simVisibleH = 290;
        if (window.visualViewport) {
          Object.defineProperty(window.visualViewport, 'height', {
            configurable: true,
            get: () => window.__simVisibleH,
          });
        }
      })();`,
    }, tab.sessionId);

    await browser.send('Page.navigate', { url: cli.url }, tab.sessionId);
    await waitFor(() => browser.evaluate(tab.sessionId, "!!document.querySelector('#wv-fs-btn')"));

    const result = await browser.evaluate(tab.sessionId, `((async () => {
      const root = document.getElementById('webvideo-root');
      const fsBtn = document.getElementById('wv-fs-btn');
      const fsExitBtn = document.getElementById('wv-fs-exit');
      const hint = document.getElementById('wv-fs-swipe-hint');
      const wait = ms => new Promise(r => setTimeout(r, ms));

      const hasMobileClass = document.documentElement.classList.contains('wv-mobile-browser');
      const scrollRunwayPx = Math.round(document.body.getBoundingClientRect().height - 340);
      const hiddenInitially = hint.hidden;

      // Enter fullscreen while Safari toolbar is expanded (lvh 340 - visible 290 = 50px >= 24px)
      fsBtn.click();
      await wait(30);
      const shownOnExpandedToolbar = root.classList.contains('wv-pseudo-fullscreen')
        && !hint.hidden
        && hint.classList.contains('wv-visible')
        && hint.textContent.includes('Swipe up to hide address bar');

      // Simulate user swipe collapsing Safari toolbar (visible height reaches lvh = 340px)
      window.__simVisibleH = 340;
      window.visualViewport?.dispatchEvent(new Event('resize'));
      const fadesOnCollapse = !hint.classList.contains('wv-visible');
      await wait(280);
      const hiddenAfterCollapse = hint.hidden;

      // Exit and re-enter fullscreen when toolbar is already collapsed -> must not nag
      fsExitBtn.click();
      await wait(20);
      fsBtn.click();
      await wait(30);
      const staysHiddenWhenAlreadyCollapsed = root.classList.contains('wv-pseudo-fullscreen') && hint.hidden;

      return {
        hasMobileClass,
        has64pxRunway: scrollRunwayPx >= 64,
        hiddenInitially,
        shownOnExpandedToolbar,
        fadesOnCollapse,
        hiddenAfterCollapse,
        staysHiddenWhenAlreadyCollapsed,
      };
    })())`, true);

    assert.deepEqual(result, {
      hasMobileClass: true,
      has64pxRunway: true,
      hiddenInitially: true,
      shownOnExpandedToolbar: true,
      fadesOnCollapse: true,
      hiddenAfterCollapse: true,
      staysHiddenWhenAlreadyCollapsed: true,
    });
  });

  test('performance HUD is off by default, shows live and final-frame metrics, and resets on locale switch', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const fx = [{ id: 'fx-1', kind: 'spotlight', start_ms: 0, end_ms: 1200, opacity: 0.6, targets: [{ box: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 } }] }];
    const run = await openPlayer(t, browser, {
      video: manifest({ duration_ms: 1200, lang: 'en', locales, effects: fx }),
    });
    const result = await run(async ({ get, play, advance, playing, until }) => {
      const settingsBtn = get('#wv-settings-btn');
      const perfCheck = get('#wv-perf-check');
      const beforeHud = get('#wv-perf-hud');
      const initialChecked = perfCheck.checked;

      settingsBtn.click();
      perfCheck.click();
      const pausedHud = get('#wv-perf-hud');
      const pausedHidden = pausedHud.hidden;
      const pausedText = pausedHud.textContent;

      // Advance frames while paused to verify live idle FPS/frame-time/jank telemetry
      advance(4);
      const pausedLiveText = pausedHud.textContent;

      const session = { type: 'auto' };
      Object.defineProperty(navigator, 'audioSession', { configurable: true, value: session });

      await play();
      const audioSessionType = session.type;
      advance(6);
      const playingText = pausedHud.textContent;

      // Advance past duration_ms so playback ends and holds the final frame
      advance(10);
      await until(() => !playing());
      const endedText = pausedHud.textContent;

      // Switch locale (replaceManifest) and verify jank counter resets
      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => get('#wv-time').textContent.startsWith('0:00'));
      await play();
      advance(3);
      const afterSwitchText = pausedHud.textContent;

      perfCheck.click();
      const hiddenAfterDisable = pausedHud.hidden;

      return {
        beforeHudExists: Boolean(beforeHud),
        initialChecked,
        pausedHidden,
        pausedText,
        pausedLiveText,
        playingText,
        endedText,
        afterSwitchText,
        hiddenAfterDisable,
        audioSessionType,
      };
    });

    assert.equal(result.audioSessionType, 'playback');
    assert.equal(result.beforeHudExists, false);
    assert.equal(result.initialChecked, false);
    assert.equal(result.pausedHidden, false);
    assert.match(result.pausedText, /paused/);
    assert.match(result.pausedText, /1280×720/);
    assert.match(result.pausedText, /1 fx/);
    assert.match(result.pausedLiveText, /paused · 10 fps · 100\.0 ms \(100\.0 max\) · 2 jank/);
    assert.match(result.playingText, /\d+ fps · \d+\.\d ms \(\d+\.\d max\) · 5 jank/);
    assert.match(result.endedText, /paused/);
    assert.match(result.endedText, /1 fx/);
    assert.match(result.afterSwitchText, /\d+ fps · \d+\.\d ms \(\d+\.\d max\) · 2 jank/);
    assert.equal(result.hiddenAfterDisable, true);
  });

  test('play starts without waiting for deferred clips or slow music and late-decoded continue_on_pause music joins during pause', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 20000,
        lang: 'en',
        locales,
        interactions: [button('hold', 300, 1200, undefined, 'start')],
        audio: [
          { id: 'open', kind: 'sfx', src: 'bed.wav?part=open', start_ms: 0, end_ms: 2000, duration_ms: 2000 },
          music({ src: 'bed.wav?part=score' }),
          { id: 'later', kind: 'speech', src: 'bed.wav?part=later', start_ms: 12000, end_ms: 15000, duration_ms: 3000 },
        ],
      }),
    });

    const result = await run(async ({ get, until, playing, advance, audio }) => {
      const realFetch = window.fetch.bind(window);
      let releaseScore;
      let releaseLater;
      const scoreGate = new Promise(resolve => { releaseScore = resolve; });
      const laterGate = new Promise(resolve => { releaseLater = resolve; });
      let sawOpenFetch = false;
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('part=open')) sawOpenFetch = true;
        if (url.includes('part=score')) await scoreGate;
        if (url.includes('part=later')) await laterGate;
        return realFetch(input, init);
      };

      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => sawOpenFetch);

      const t0 = performance.now();
      get('#wv-play-btn').click();
      await until(() => playing() && audio.starts.length === 1);
      const startDelayMs = performance.now() - t0;
      const startsBeforeScore = audio.starts.length;

      // Advance into the scheduled interaction pause before continue_on_pause music finishes decoding
      advance(4);
      await until(() => !playing() && !!get('[data-interaction-id="hold"]'));
      const startsAtPause = audio.starts.length;

      releaseScore();
      await until(() => audio.starts.length === 2);
      const startsAfterScore = audio.starts.length;
      const stillPaused = !playing();
      const joinedOffset = audio.starts[1];

      releaseLater();
      return { startDelayMs, startsBeforeScore, startsAtPause, startsAfterScore, stillPaused, joinedOffset };
    });

    assert.equal(result.startsBeforeScore, 1);
    assert.equal(result.startsAtPause, 1);
    assert.equal(result.startsAfterScore, 2);
    assert.equal(result.stillPaused, true);
    assert.ok(result.joinedOffset >= 0.29 && result.joinedOffset <= 0.35, `unexpected offset ${result.joinedOffset}`);
    assert.ok(result.startDelayMs < 1000, `expected play to start promptly, got ${result.startDelayMs}ms`);
  });

  test('rolling audio window warms deep links, defers distant clips and paused music, reprioritizes on seek, and evicts active/paused buffers', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const run = await openPlayer(t, browser, {
      query: 't=45',
      video: manifest({
        duration_ms: 120000,
        lang: 'en',
        locales,
        interactions: [button('hold', 45300, 46200, undefined, 'start')],
        audio: [
          { id: 'c0', kind: 'speech', src: 'bed.wav?part=c0', start_ms: 0, end_ms: 4000, duration_ms: 4000 },
          { id: 'c45', kind: 'speech', src: 'bed.wav?part=c45', start_ms: 45000, end_ms: 49000, duration_ms: 4000 },
          music({ id: 'bed45', src: 'bed.wav?part=score', start_ms: 45000, end_ms: 52000, duration_ms: 6000 }),
          { id: 'c55', kind: 'speech', src: 'bed.wav?part=c55', start_ms: 55000, end_ms: 59000, duration_ms: 4000 },
          { id: 'c90', kind: 'speech', src: 'bed.wav?part=c90', start_ms: 90000, end_ms: 94000, duration_ms: 4000 },
        ],
      }),
    });

    const result = await run(async ({ get, until, play, advance, playing, audio }) => {
      // Initial paused deep link (?t=45) warms c45 without warming t=0 (c0)
      const initialAudioUrls = () => performance.getEntriesByType('resource')
        .map(e => e.name)
        .filter(name => name.includes('bed.wav?part='));
      await until(() => initialAudioUrls().some(u => u.includes('part=c45')));
      await new Promise(r => setTimeout(r, 40));
      const initialUrls = initialAudioUrls();
      const warmedDeep = initialUrls.some(u => u.includes('part=c45'));
      const warmedStart = initialUrls.some(u => u.includes('part=c0'));

      const realFetch = window.fetch.bind(window);
      const fetched = [];
      const counts = { c0: 0, c45: 0, score: 0, c55: 0, c90: 0 };
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const m = url.match(/part=(c0|c45|c55|c90|score)/);
        if (m) {
          fetched.push(m[1]);
          counts[m[1]]++;
        }
        return realFetch(input, init);
      };

      const seekTo = ms => {
        const scrub = get('.wv-scrub');
        const rect = scrub.getBoundingClientRect();
        const x = rect.left + (ms / 120000) * rect.width;
        scrub.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
        scrub.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
      };

      // Locale switch resets to t=0 paused: warms only c0 (defers c45, c90, and paused music)
      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => counts.c0 === 1);
      await new Promise(r => setTimeout(r, 40));
      const pausedFetched = [...fetched];

      // Seek to 45s and play: warms c45, c55, and score; then single seek to 90s evicts active c45
      const startsBeforePlay = audio.starts.length;
      seekTo(45000);
      await play();
      await until(() => counts.c45 >= 1 && counts.c55 >= 1 && counts.score >= 1 && audio.starts.length >= startsBeforePlay + 2);
      const playingWindowFetched = [...new Set(fetched.filter(x => x !== 'c0'))].sort();
      const c45BeforePlayingSeek = counts.c45;
      const scoreBeforePlayingSeek = counts.score;
      seekTo(90000);
      await until(() => counts.c90 >= 1);
      const startsBeforeReturn = audio.starts.length;
      seekTo(45000);
      await until(() => counts.c45 > c45BeforePlayingSeek && counts.score > scoreBeforePlayingSeek && audio.starts.length >= startsBeforeReturn + 2);
      const evictedOnPlayingSeek = counts.c45 > c45BeforePlayingSeek;

      // Advance into interaction pause at 45.3s (score continues on pause), then single paused seek to 90s evicts score
      advance(4);
      await until(() => !playing() && !!get('[data-interaction-id="hold"]'));
      const scoreBeforePausedSeek = counts.score;
      seekTo(90000);
      await new Promise(r => setTimeout(r, 40));
      seekTo(45000);
      await play();
      await until(() => counts.score > scoreBeforePausedSeek);
      const evictedOnPausedSeek = counts.score > scoreBeforePausedSeek;

      return {
        warmedDeep,
        warmedStart,
        pausedFetched,
        playingWindowFetched,
        fetchedC90: counts.c90 >= 1,
        evictedOnPlayingSeek,
        evictedOnPausedSeek,
      };
    });

    assert.equal(result.warmedDeep, true);
    assert.equal(result.warmedStart, false);
    assert.deepEqual(result.pausedFetched, ['c0']);
    assert.deepEqual(result.playingWindowFetched, ['c45', 'c55', 'score']);
    assert.equal(result.fetchedC90, true);
    assert.equal(result.evictedOnPlayingSeek, true);
    assert.equal(result.evictedOnPausedSeek, true);
  });

  test('nested stage window uses effective child rate without thrashing high-rate child buffers', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 25000,
        visuals: [
          subvideo({
            end_ms: 25000,
            segments: [{ at_ms: 0, start_ms: 0, end_ms: 25000, rate: 4 }],
          }),
        ],
      }),
      child: manifest({
        duration_ms: 100000,
        audio: [
          { id: 'early', kind: 'speech', src: 'bed.wav?part=early', start_ms: 0, end_ms: 4000, duration_ms: 4000 },
          { id: 'ahead', kind: 'speech', src: 'bed.wav?part=ahead', start_ms: 60000, end_ms: 64000, duration_ms: 4000 },
        ],
      }),
    });

    const result = await run(async ({ until, play, advance }) => {
      const realFetch = window.fetch.bind(window);
      const counts = { early: 0, ahead: 0 };
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const m = url.match(/part=(early|ahead)/);
        if (m) counts[m[1]]++;
        return realFetch(input, init);
      };

      await play();
      await until(() => counts.ahead >= 1);
      // Advance >1s in parent time so parent maintainAudioWindow ticks repeatedly while child plays at 4x.
      for (let i = 0; i < 12; i++) {
        advance(1);
        await new Promise(r => setTimeout(r, 10));
      }
      return { counts };
    });

    assert.equal(result.counts.ahead, 1, `4x child clip should not be evicted and re-fetched: ${JSON.stringify(result.counts)}`);
  });

  test('rolling look-ahead projects across non-contiguous active cut intervals', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const run = await openPlayer(t, browser, {
      query: 'cut=cut',
      video: manifest({
        duration_ms: 100000,
        lang: 'en',
        locales,
        cuts: [cut([0, 5000], [90000, 95000])],
        audio: [
          { id: 'seg1', kind: 'speech', src: 'bed.wav?part=seg1', start_ms: 0, end_ms: 4000, duration_ms: 4000 },
          { id: 'skipped', kind: 'speech', src: 'bed.wav?part=skipped', start_ms: 40000, end_ms: 44000, duration_ms: 4000 },
          { id: 'seg2', kind: 'speech', src: 'bed.wav?part=seg2', start_ms: 90000, end_ms: 94000, duration_ms: 4000 },
        ],
      }),
    });

    const result = await run(async ({ get, until, play }) => {
      const realFetch = window.fetch.bind(window);
      const fetched = new Set();
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const m = url.match(/part=(seg1|skipped|seg2)/);
        if (m) fetched.add(m[1]);
        return realFetch(input, init);
      };

      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => fetched.has('seg1'));

      await play();
      await until(() => fetched.has('seg2'));
      await new Promise(r => setTimeout(r, 40));
      return { fetched: [...fetched].sort() };
    });

    assert.deepEqual(result.fetched, ['seg1', 'seg2']);
  });

  test('built-in stage interactions inherit Companion theme tokens, allow overrides, and clamp inside compact stages', async t => {
    const run = await openPlayer(t, browser, {
      query: 't=0.5&panel=1',
      video: manifest({
        accent: '#ffc978',
        duration_ms: 4000,
        interactions: [
          {
            id: 'q1',
            kind: 'choice',
            label: 'Choose your broth',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.85, y: 0.5 },
            choices: [
              { id: 'c1', label: 'Tonkotsu', action: { playback: 'resume' } },
              { id: 'c2', label: 'Yuzu Shio', action: { playback: 'resume' } },
              { id: 'c3', label: 'Spicy Miso', action: { playback: 'resume' } },
            ],
          },
          {
            id: 'cta1',
            kind: 'cta',
            label: 'Done playing →',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.875, y: 0.9 },
            action: { playback: 'resume' },
          },
          {
            id: 'hs1',
            kind: 'hotspot',
            label: 'Inspect right-bottom edge',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.92, y: 0.92 },
            action: { playback: 'resume' },
          },
        ],
      }),
    });

    const result = await run(async ({ get, until, advance }) => {
      await until(() => !!get('.wv-inter-choice-title') && !!get('.wv-inter-cta') && !!get('.wv-inter-hotspot span') && !!get('.wv-panel'));
      const readColors = () => {
        const cs = el => getComputedStyle(el);
        return {
          bodyBg: cs(document.body).backgroundColor,
          stageWrapBg: cs(get('#wv-stage-wrap')).backgroundColor,
          footerInk: cs(get('#wv-footer')).color,
          footerScrim: cs(get('#wv-footer')).backgroundImage,
          menuBg: cs(get('#wv-settings-menu')).backgroundColor,
          menuInk: cs(get('#wv-settings-menu')).color,
          panelBg: cs(get('.wv-panel')).backgroundColor,
          panelInk: cs(get('.wv-panel')).color,
          choiceBg: cs(get('.wv-inter-choice')).backgroundColor,
          choiceInk: cs(get('.wv-inter-choice')).color,
          btnBg: cs(get('.wv-inter-choice-btn')).backgroundColor,
          btnInk: cs(get('.wv-inter-choice-btn')).color,
          ctaBg: cs(get('.wv-inter-cta')).backgroundColor,
          ctaInk: cs(get('.wv-inter-cta')).color,
          hotspotLabelBg: cs(get('.wv-inter-hotspot span')).backgroundColor,
          hotspotLabelInk: cs(get('.wv-inter-hotspot span')).color,
        };
      };

      const dark = readColors();

      // Switch to light theme via the theme selector
      const themeSelect = get('#wv-theme-select');
      themeSelect.value = 'light';
      themeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => getComputedStyle(get('.wv-inter-choice-btn')).color === getComputedStyle(get('.wv-panel')).color);
      const light = readColors();

      // Override --wv-interaction-* tokens independently without altering Companion
      document.documentElement.style.setProperty('--wv-interaction-surface', 'rgb(18, 52, 86)');
      document.documentElement.style.setProperty('--wv-interaction-ink', 'rgb(250, 240, 230)');
      document.documentElement.style.setProperty('--wv-interaction-accent', 'rgb(220, 38, 38)');
      await until(() => getComputedStyle(get('.wv-inter-choice')).backgroundColor === 'rgb(18, 52, 86)');
      const overridden = readColors();

      // Close Companion and simulate compact mobile stage width (390px wide)
      get('#wv-panel-btn').click();
      const root = get('#webvideo-root');
      root.style.width = '390px';
      root.style.height = '560px';
      await until(() => {
        advance(1);
        const r = get('#wv-stage').getBoundingClientRect();
        return Math.round(r.width) <= 390 && Math.round(r.height) <= 230;
      });
      advance(1);

      const stage = get('#wv-stage').getBoundingClientRect();
      const choice = get('.wv-inter-choice').getBoundingClientRect();
      const titleEl = get('.wv-inter-choice-title');
      const title = titleEl.getBoundingClientRect();
      const cta = get('.wv-inter-cta').getBoundingClientRect();
      const labelEl = get('.wv-inter-hotspot span');
      const label = labelEl.getBoundingClientRect();
      const within = r =>
        r.left >= stage.left - 1 &&
        r.right <= stage.right + 1 &&
        r.top >= stage.top - 1 &&
        r.bottom <= stage.bottom + 1;

      return {
        dark,
        light,
        overridden,
        stageW: Math.round(stage.width),
        stageRect: { l: Math.round(stage.left), r: Math.round(stage.right), t: Math.round(stage.top), b: Math.round(stage.bottom) },
        choiceRect: { l: Math.round(choice.left), r: Math.round(choice.right), t: Math.round(choice.top), b: Math.round(choice.bottom) },
        titleDisplay: getComputedStyle(titleEl).display,
        titleH: Math.round(title.height),
        choiceWithin: within(choice),
        ctaWithin: within(cta),
        labelWithin: within(label),
        labelPlacement: labelEl.dataset.placement ?? 'bottom',
      };
    });

    assert.equal(result.dark.choiceInk, result.dark.panelInk);
    assert.equal(result.dark.btnInk, result.dark.panelInk);
    assert.equal(result.dark.hotspotLabelInk, result.dark.panelInk);
    assert.equal(result.dark.ctaBg, 'rgb(255, 201, 120)');
    assert.equal(result.dark.ctaInk, 'rgb(11, 15, 25)');

    assert.equal(result.dark.stageWrapBg, 'rgb(11, 15, 25)');
    assert.equal(result.light.bodyBg, 'rgb(11, 15, 25)', 'light theme keeps outer shell matte dark');
    assert.equal(result.light.stageWrapBg, 'rgb(11, 15, 25)', 'light theme keeps letterbox/pillarbox stage matte dark');
    assert.equal(result.light.footerInk, 'rgb(241, 245, 249)', 'light theme keeps overlaid transport bar ink light');
    assert.equal(result.light.footerScrim, result.dark.footerScrim, 'light theme keeps dark overlaid transport scrim');
    assert.equal(result.light.menuBg, 'rgb(255, 255, 255)', 'light theme switches popover menus to light surface');
    assert.equal(result.light.menuInk, result.light.panelInk, 'light theme switches popover menus to dark ink');
    assert.notEqual(result.light.panelBg, result.dark.panelBg);
    assert.notEqual(result.light.choiceBg, result.dark.choiceBg);
    assert.notEqual(result.light.btnBg, result.dark.btnBg);
    assert.notEqual(result.light.hotspotLabelBg, result.dark.hotspotLabelBg);
    assert.equal(result.light.choiceInk, result.light.panelInk);
    assert.equal(result.light.btnInk, result.light.panelInk);
    assert.equal(result.light.hotspotLabelInk, result.light.panelInk);

    assert.equal(result.overridden.panelBg, result.light.panelBg);
    assert.equal(result.overridden.panelInk, result.light.panelInk);
    assert.equal(result.overridden.choiceBg, 'rgb(18, 52, 86)');
    assert.equal(result.overridden.choiceInk, 'rgb(250, 240, 230)');
    assert.equal(result.overridden.hotspotLabelBg, 'rgb(18, 52, 86)');
    assert.equal(result.overridden.ctaBg, 'rgb(220, 38, 38)');

    assert.ok(result.stageW <= 390, `expected compact stage width, got ${result.stageW}`);
    assert.notEqual(result.titleDisplay, 'none');
    assert.ok(result.titleH > 0, 'question title must remain visible at compact width');
    assert.equal(result.choiceWithin, true, `edge choice card must stay inside stage bounds: stage=${JSON.stringify(result.stageRect)} choice=${JSON.stringify(result.choiceRect)}`);
    assert.equal(result.ctaWithin, true, 'edge CTA button must stay inside stage bounds');
    assert.equal(result.labelWithin, true, 'edge hotspot label must stay inside stage bounds');
    assert.equal(result.labelPlacement, 'top', 'bottom-edge hotspot label should flip above marker');
  });

  test('paused HTML views resume on plain background clicks and Space while preserving drags, selection, controls, and interaction pauses', async t => {
    const plainHtmlView = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 100%; height: 100%; background: #0f172a; color: #f8fafc; font: 20px/1.4 sans-serif; }
  #bg { position: absolute; inset: 0; }
  #copy-line { position: absolute; left: 40px; top: 40px; user-select: text; }
  #action-btn { position: absolute; left: 40px; top: 120px; width: 140px; height: 40px; }
  #text-in { position: absolute; left: 40px; top: 180px; width: 160px; height: 34px; }
  #chip { position: absolute; left: 40px; top: 240px; width: 140px; height: 36px; cursor: pointer; background: #334155; }
  shadow-controls { position: absolute; left: 40px; top: 300px; display: block; }
</style></head><body>
  <div id="bg"></div>
  <p id="copy-line">Selectable live stage copy</p>
  <button id="action-btn" type="button">Toggle mode</button>
  <input id="text-in" type="text" value="">
  <div id="chip">Custom chip</div>
  <shadow-controls id="shadow-host"></shadow-controls>
  <script>
    window.__counts = { btn: 0, chip: 0, shadowBtn: 0 };
    document.getElementById('action-btn').addEventListener('click', () => { window.__counts.btn++; });
    document.getElementById('chip').addEventListener('click', () => { window.__counts.chip++; });
    class ShadowControls extends HTMLElement {
      constructor() {
        super();
        const sr = this.attachShadow({ mode: 'open' });
        sr.innerHTML = '<button id="s-btn" type="button" style="width:120px;height:34px">Shadow</button><input id="s-in" type="text" style="width:120px;height:30px;margin-left:8px">';
        sr.getElementById('s-btn').addEventListener('click', () => { window.__counts.shadowBtn++; });
      }
    }
    customElements.define('shadow-controls', ShadowControls);
    window.addEventListener('message', e => {
      if (e.data && e.data.type === 'webvideo:step') {
        window.parent.postMessage({ type: 'webvideo:applied', view: e.data.view, step: e.data.step }, '*');
      }
    });
    window.parent.postMessage({ type: 'webvideo:applied' }, '*');
  </script>
</body></html>`;

    const legacyBridgeHtmlView = `<!doctype html>
<html><body style="margin:0;width:100%;height:100%;background:#111827">
  <script>
    window.addEventListener('keydown', e => {
      if (e.key === ' ') window.parent.postMessage({ type: 'webvideo:key', key: ' ', code: 'Space' }, '*');
    });
    document.addEventListener('click', () => {
      window.parent.postMessage({ type: 'webvideo:key', key: ' ', code: 'Space' }, '*');
    });
    window.addEventListener('message', e => {
      if (e.data && e.data.type === 'webvideo:step') {
        window.parent.postMessage({ type: 'webvideo:applied', view: e.data.view, step: e.data.step }, '*');
      }
    });
    window.parent.postMessage({ type: 'webvideo:applied' }, '*');
  </script>
</body></html>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 8000,
        visuals: [
          { id: 'plain', kind: 'html', src: 'views/plain/index.html', start_ms: 0, end_ms: 5000 },
          { id: 'legacy', kind: 'html', src: 'views/legacy/index.html', start_ms: 5000, end_ms: 8000 },
        ],
        interactions: [
          {
            id: 'prompt-pause',
            kind: 'cta',
            start_ms: 3000,
            end_ms: 3500,
            pause: 'start',
            label: 'Continue',
            point: { x: 0.85, y: 0.85 },
            action: { playback: 'resume' },
          },
        ],
      }),
      files: {
        'views/plain/index.html': plainHtmlView,
        'views/legacy/index.html': legacyHtmlView(),
      },
    });

    function legacyHtmlView() {
      return legacyBridgeHtmlView;
    }

    const coords = await run(async ({ get, until }) => {
      await until(() => {
        const f = get('.wv-layer iframe');
        return Boolean(f?.contentDocument?.getElementById('action-btn'));
      });
      const stage = get('#wv-stage').getBoundingClientRect();
      const frame = get('.wv-layer iframe');
      const fRect = frame.getBoundingClientRect();
      const doc = frame.contentDocument;
      const centerOf = el => {
        const r = el.getBoundingClientRect();
        return { x: fRect.left + r.left + r.width / 2, y: fRect.top + r.top + r.height / 2 };
      };
      const textRect = doc.getElementById('copy-line').getBoundingClientRect();
      const shadowRoot = doc.getElementById('shadow-host').shadowRoot;
      return {
        bg: { x: stage.left + stage.width * 0.65, y: stage.top + stage.height * 0.55 },
        btn: centerOf(doc.getElementById('action-btn')),
        input: centerOf(doc.getElementById('text-in')),
        chip: centerOf(doc.getElementById('chip')),
        shadowBtn: centerOf(shadowRoot.getElementById('s-btn')),
        shadowInput: centerOf(shadowRoot.getElementById('s-in')),
        textStart: { x: fRect.left + textRect.left + 4, y: fRect.top + textRect.top + textRect.height / 2 },
        textEnd: { x: fRect.left + textRect.left + Math.min(120, textRect.width - 4), y: fRect.top + textRect.top + textRect.height / 2 },
      };
    });

    // 1. Click hero to start, click playing HTML scene to pause, click paused HTML scene to resume
    await run.click(coords.bg.x, coords.bg.y);
    assert.equal(await run(({ playing }) => playing()), true, 'hero click starts playback');

    await run.click(coords.bg.x, coords.bg.y);
    assert.equal(await run(({ playing }) => playing()), false, 'first scene click pauses playback');

    await run.click(coords.bg.x, coords.bg.y);
    const afterResumeClick = await run(({ playing, get }) => ({
      playing: playing(),
      activeIsIframe: get('#wv-stage').ownerDocument.activeElement?.tagName === 'IFRAME',
    }));
    assert.deepEqual(afterResumeClick, { playing: true, activeIsIframe: false }, 'second scene click resumes and releases iframe focus');

    // 2. Pause, drag across HTML view (>6px): stays paused & focuses iframe; Space resumes cleanly
    await run.click(coords.bg.x, coords.bg.y);
    assert.equal(await run(({ playing }) => playing()), false);
    await run.drag(coords.bg.x, coords.bg.y, coords.bg.x + 60, coords.bg.y + 30);
    assert.equal(await run(({ playing }) => playing()), false, 'canvas/background drag does not resume');
    await run.key(' ');
    assert.equal(await run(({ playing }) => playing()), true, 'Space resumes even after pointer focus entered HTML iframe without webvideo:key');

    // 3. Pause, drag-select text inside HTML view: stays paused; first background click deselects, second resumes
    await run.click(coords.bg.x, coords.bg.y);
    await run.drag(coords.textStart.x, coords.textStart.y, coords.textEnd.x, coords.textEnd.y);
    const afterSelect = await run(({ playing, get }) => ({
      playing: playing(),
      selected: (get('.wv-layer iframe').contentWindow.getSelection()?.toString() ?? '').length > 0,
    }));
    assert.deepEqual(afterSelect, { playing: false, selected: true }, 'text selection inside paused HTML view stays paused');
    await run.click(coords.bg.x, coords.bg.y);
    const afterDeselectClick = await run(({ playing, get }) => ({
      playing: playing(),
      selected: (get('.wv-layer iframe').contentWindow.getSelection()?.toString() ?? '').length > 0,
    }));
    assert.deepEqual(afterDeselectClick, { playing: false, selected: false }, 'first background click clears text selection without resuming');
    await run.click(coords.bg.x, coords.bg.y);
    assert.equal(await run(({ playing }) => playing()), true, 'next background click after clearing selection resumes');
    await run.click(coords.bg.x, coords.bg.y);
    assert.equal(await run(({ playing }) => playing()), false);

    // 4. Interactive controls inside paused HTML view (<button>, custom cursor:pointer chip, <input>, Shadow DOM controls) stay paused;
    //    Space on focused <button> resumes without re-clicking button; Space in light/shadow <input> types a space without resuming
    await run.click(coords.btn.x, coords.btn.y);
    await run.click(coords.chip.x, coords.chip.y);
    await run.click(coords.shadowBtn.x, coords.shadowBtn.y);
    const afterControls = await run(({ playing, get }) => ({
      playing: playing(),
      counts: get('.wv-layer iframe').contentWindow.__counts,
    }));
    assert.deepEqual(afterControls, { playing: false, counts: { btn: 1, chip: 1, shadowBtn: 1 } });

    await run.click(coords.btn.x, coords.btn.y); // focus <button> inside iframe (btn count -> 2)
    await run.key(' ');
    const afterBtnSpace = await run(({ playing, get }) => ({
      playing: playing(),
      counts: get('.wv-layer iframe').contentWindow.__counts,
    }));
    assert.deepEqual(afterBtnSpace, { playing: true, counts: { btn: 2, chip: 1, shadowBtn: 1 } }, 'Space resumes without synthesizing extra button click');

    await run.click(coords.bg.x, coords.bg.y); // pause again
    await run.click(coords.input.x, coords.input.y);
    await run.key(' ');
    await run.click(coords.shadowInput.x, coords.shadowInput.y);
    await run.key(' ');
    const afterInputSpace = await run(({ playing, get }) => {
      const doc = get('.wv-layer iframe').contentDocument;
      return {
        playing: playing(),
        val: doc.getElementById('text-in').value,
        shadowVal: doc.getElementById('shadow-host').shadowRoot.getElementById('s-in').value,
      };
    });
    assert.deepEqual(afterInputSpace, { playing: false, val: ' ', shadowVal: ' ' }, 'Space inside light or Shadow DOM HTML input types space without resuming');

    // 5. Scheduled interaction pause (3000ms): background click in HTML playground does NOT dismiss pause, while Space resumes
    await run(async ({ play, advance, playing }) => {
      await play();
      advance(31); // crosses 3000ms scheduled pause
      if (playing()) throw new Error('Expected scheduled interaction pause at 3000ms');
    });
    await run.click(coords.bg.x, coords.bg.y);
    assert.equal(await run(({ playing }) => playing()), false, 'background click does not dismiss scheduled interaction pause');
    await run.key(' ');
    assert.equal(await run(({ playing }) => playing()), true, 'Space resumes from scheduled interaction pause');

    // 6. Legacy HTML view that also posts webvideo:key Space on click & keydown toggles once (no double-toggle)
    await run(async ({ advance, until, get }) => {
      advance(25); // -> 5500ms ('legacy' HTML visual)
      await until(() => {
        const frames = [...get('#wv-stage-group').querySelectorAll('.wv-layer')];
        return frames.some(el => el.style.display !== 'none' && el.querySelector('iframe')?.src.includes('/views/legacy/'));
      });
    });
    await run.click(coords.bg.x, coords.bg.y); // pause on legacy scene
    assert.equal(await run(({ playing }) => playing()), false);
    await run.click(coords.bg.x, coords.bg.y); // click paused legacy scene -> must resume once, not double-toggle
    await new Promise(r => setTimeout(r, 60));
    assert.equal(await run(({ playing }) => playing()), true, 'legacy click webvideo:key is deduplicated');
    await run.click(coords.bg.x, coords.bg.y); // pause again
    await run.click(coords.bg.x, coords.bg.y); // resume
    await run.click(coords.bg.x, coords.bg.y); // pause
    await run(async ({ get }) => {
      const f = [...get('#wv-stage-group').querySelectorAll('iframe')].find(el => el.src.includes('/views/legacy/'));
      f.focus();
    });
    await run.key(' ');
    await new Promise(r => setTimeout(r, 60));
    assert.equal(await run(({ playing }) => playing()), true, 'legacy keydown webvideo:key is deduplicated');

    // 7. Focused outer #wv-volume (<input type="range">) still allows Space to toggle playback
    await run(({ get }) => get('#wv-volume').focus());
    await run.key(' ');
    assert.equal(await run(({ playing }) => playing()), false, 'Space pauses even when range slider has focus');

    // 8. Clicking letterbox/pillarbox borders around #wv-stage (#wv-stage-wrap) also toggles play/pause
    const borderPt = await run(async ({ get, until, advance }) => {
      const root = get('#webvideo-root');
      root.style.width = '520px';
      root.style.height = '560px';
      await until(() => {
        advance(1);
        const wrap = get('#wv-stage-wrap').getBoundingClientRect();
        const stage = get('#wv-stage').getBoundingClientRect();
        return stage.top - wrap.top >= 24;
      });
      const wrap = get('#wv-stage-wrap').getBoundingClientRect();
      const stage = get('#wv-stage').getBoundingClientRect();
      return { x: wrap.left + wrap.width / 2, y: wrap.top + (stage.top - wrap.top) / 2 };
    });
    await run.click(borderPt.x, borderPt.y);
    assert.equal(await run(({ playing }) => playing()), true, 'clicking letterbox border resumes playback');
    await run.click(borderPt.x, borderPt.y);
    assert.equal(await run(({ playing }) => playing()), false, 'clicking letterbox border pauses playback');

    // 9. Clicking stage or border while a footer popover (Settings) is open light-dismisses the menu without toggling playback
    await run(({ get }) => get('#wv-settings-btn').click());
    assert.equal(await run(({ get }) => !get('#wv-settings-menu').hidden), true);
    await run.click(borderPt.x, borderPt.y);
    assert.deepEqual(
      await run(({ playing, get }) => ({ playing: playing(), menuOpen: !get('#wv-settings-menu').hidden })),
      { playing: false, menuOpen: false },
      'border click light-dismisses open menu without resuming',
    );
    const stageCorner = await run(({ get }) => {
      const r = get('#wv-stage').getBoundingClientRect();
      return { x: r.left + 24, y: r.top + 24 };
    });
    await run(({ get }) => get('#wv-settings-btn').click());
    await run.click(stageCorner.x, stageCorner.y);
    assert.deepEqual(
      await run(({ playing, get }) => ({ playing: playing(), menuOpen: !get('#wv-settings-menu').hidden })),
      { playing: false, menuOpen: false },
      'HTML scene click light-dismisses open menu without resuming',
    );
    await run.click(stageCorner.x, stageCorner.y);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(await run(({ playing }) => playing()), true, 'subsequent scene click resumes after menu dismissal');
  });

  test('HTML views receive webvideo:context on mount, reuse, nesting, and live state updates without per-frame chatter', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><body><script>
      window.__log = [];
      window.__contexts = [];
      window.addEventListener('message', e => {
        const msg = e.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'webvideo:context') {
          window.__log.push('context');
          window.__contexts.push(msg);
        } else if (msg.type === 'webvideo:step') {
          window.__log.push('step');
        }
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'v1', step: 0 }, '*');
    </script></body>`;

    const childManifest = manifest({
      lang: 'fr',
      duration_ms: 4000,
      chapters: [
        chapter('child-a', 0, 2000),
        chapter('child-b', 2000, 4000),
      ],
      cuts: [cut('child-a')],
      visuals: [
        { id: 'cv1', kind: 'html', src: 'views/child/index.html', view: 'cv1', start_ms: 0, end_ms: 4000 },
      ],
    });

    const deManifest = manifest({
      lang: 'de',
      accent: '#22c55e',
      duration_ms: 6000,
      chapters: [
        chapter('intro', 0, 3000),
        chapter('outro', 3000, 6000),
      ],
      locales: [
        { lang: 'en', label: 'English', src: 'webvideo.json' },
        { lang: 'de', label: 'Deutsch', src: 'webvideo.de.json' },
      ],
      visuals: [
        { id: 'v1', kind: 'html', src: 'views/main/index.html', view: 'v1', start_ms: 0, end_ms: 6000 },
      ],
    });

    const run = await openPlayer(t, browser, {
      video: manifest({
        lang: 'en',
        accent: '#f97316',
        duration_ms: 6000,
        chapters: [
          chapter('intro', 0, 3000),
          chapter('outro', 3000, 6000),
        ],
        cuts: [cut('intro')],
        captions: [
          { lang: 'en', label: 'English', default: true, cues: [{ start_ms: 0, end_ms: 6000, text: 'Hello' }] },
        ],
        locales: [
          { lang: 'en', label: 'English', src: 'webvideo.json' },
          { lang: 'de', label: 'Deutsch', src: 'webvideo.de.json' },
        ],
        visuals: [
          { id: 'v1', kind: 'html', src: 'views/main/index.html', view: 'v1', start_ms: 0, end_ms: 3000 },
          { id: 'v2', kind: 'html', src: 'views/main/index.html', view: 'v2', start_ms: 3000, end_ms: 6000, interactive_on_pause: false },
          { id: 'nested-child', kind: 'webvideo', src: 'child.json', cut: 'cut', start_ms: 0, end_ms: 3000, box: { x: 0.6, y: 0.1, width: 0.35, height: 0.35 } },
        ],
      }),
      child: childManifest,
      files: {
        'views/main/index.html': viewHtml,
        'views/child/index.html': viewHtml,
        'webvideo.de.json': JSON.stringify(deManifest),
      },
      query: 'token=SECRET_Q&utm_source=test&embed=1&controls=hidden&panel=0',
    });

    // 1. Initial mount: root & nested views receive webvideo:context with sanitized shareUrl
    const initial = await run(async ({ get, until }) => {
      const findFrame = needle => [...get('#wv-stage').querySelectorAll('iframe')]
        .find(f => f.src.includes(needle));
      await until(() => {
        const main = findFrame('/views/main/')?.contentWindow;
        const child = findFrame('/views/child/')?.contentWindow;
        return main?.__contexts?.length > 0 && child?.__contexts?.length > 0;
      });
      const mainWin = findFrame('/views/main/').contentWindow;
      const childWin = findFrame('/views/child/').contentWindow;
      return {
        origin: location.origin,
        pathname: location.pathname,
        mainLogFirst: mainWin.__log[0],
        mainCount: mainWin.__contexts.length,
        main: mainWin.__contexts[mainWin.__contexts.length - 1],
        child: childWin.__contexts[childWin.__contexts.length - 1],
      };
    });

    assert.equal(initial.mainLogFirst, 'context', 'webvideo:context arrives before first webvideo:step');
    assert.deepEqual(initial.main, {
      type: 'webvideo:context',
      lang: 'en',
      durationMs: 6000,
      chapterId: 'intro',
      theme: 'dark',
      accent: '#f97316',
      captionsEnabled: false,
      reducedMotion: false,
      interactive: true,
      nested: false,
      manifestUrl: `${initial.origin}/webvideo.json`,
      shareUrl: `${initial.origin}${initial.pathname}?lang=en`,
    });
    assert.deepEqual(initial.child, {
      type: 'webvideo:context',
      lang: 'fr',
      durationMs: 4000,
      cutDurationMs: 2000,
      chapterId: 'child-a',
      cutId: 'cut',
      theme: 'dark',
      accent: '#f97316',
      captionsEnabled: false,
      reducedMotion: false,
      interactive: true,
      nested: true,
      manifestUrl: `${initial.origin}/child.json`,
      shareUrl: `${initial.origin}${initial.pathname}?lang=en`,
    });

    // 2. Play flips interactive -> false; steady frames emit zero duplicate context messages; pause flips interactive -> true
    const playback = await run(async ({ get, play, advance, until }) => {
      const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/')).contentWindow;
      await play();
      await until(() => mainWin.__contexts[mainWin.__contexts.length - 1].interactive === false);
      const countAfterPlay = mainWin.__contexts.length;
      advance(5);
      await new Promise(r => setTimeout(r, 30));
      const countAfterSteady = mainWin.__contexts.length;
      get('#wv-play-btn').click();
      await until(() => mainWin.__contexts[mainWin.__contexts.length - 1].interactive === true);
      return {
        countAfterPlay,
        countAfterSteady,
        afterPauseInteractive: mainWin.__contexts[mainWin.__contexts.length - 1].interactive,
      };
    });
    assert.equal(playback.countAfterSteady, playback.countAfterPlay, 'steady playback emits zero duplicate webvideo:context messages');
    assert.equal(playback.afterPauseInteractive, true);

    // 3. Live UI state changes: theme, captions, and prefers-reduced-motion (viewer Settings has no accent override)
    const afterUi = await run(async ({ get, until }) => {
      const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/')).contentWindow;
      const childWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/child/')).contentWindow;
      const hasAccentInput = Boolean(get('#wv-accent-input'));
      const themeSel = get('#wv-theme-select');
      themeSel.value = 'light';
      themeSel.dispatchEvent(new Event('change'));
      get('#wv-cc-btn').click();
      await until(() => {
        const m = mainWin.__contexts[mainWin.__contexts.length - 1];
        const c = childWin.__contexts[childWin.__contexts.length - 1];
        return m.theme === 'light' && m.captionsEnabled === true && c.theme === 'light' && c.captionsEnabled === true;
      });
      return {
        hasAccentInput,
        main: mainWin.__contexts[mainWin.__contexts.length - 1],
        child: childWin.__contexts[childWin.__contexts.length - 1],
      };
    });
    assert.equal(afterUi.hasAccentInput, false, 'viewer Settings menu must not expose a localStorage accent picker');
    assert.equal(afterUi.main.theme, 'light');
    assert.equal(afterUi.main.accent, '#f97316');
    assert.equal(afterUi.main.captionsEnabled, true);
    assert.equal(afterUi.child.theme, 'light');
    assert.equal(afterUi.child.accent, '#f97316');
    assert.equal(afterUi.child.captionsEnabled, true);

    await run.emulateReducedMotion(true);
    const afterRm = await run(async ({ get, until }) => {
      const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/')).contentWindow;
      await until(() => mainWin.__contexts[mainWin.__contexts.length - 1].reducedMotion === true);
      return mainWin.__contexts[mainWin.__contexts.length - 1].reducedMotion;
    });
    assert.equal(afterRm, true);
    await run.emulateReducedMotion(false);

    // 4. Pooled iframe reuse + chapter change + interactive_on_pause: false on v2 (3000ms..6000ms)
    const afterReuse = await run(async ({ get, until }) => {
      const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/')).contentWindow;
      const before = mainWin.__contexts.length;
      get('#wv-next-btn').click();
      await until(() => mainWin.__contexts.length > before && mainWin.__contexts[mainWin.__contexts.length - 1].chapterId === 'outro');
      return mainWin.__contexts[mainWin.__contexts.length - 1];
    });
    assert.equal(afterReuse.chapterId, 'outro');
    assert.equal(afterReuse.interactive, false, 'v2 with interactive_on_pause: false reports interactive: false');

    // 5. Cut selection updates cutId, durationMs, and shareUrl
    const afterCut = await run(async ({ get, until }) => {
      const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/')).contentWindow;
      get('#wv-chapter-pill').click();
      await until(() => Boolean(get('.wv-cut-pill[data-cut-id="cut"]')));
      get('.wv-cut-pill[data-cut-id="cut"]').click();
      await until(() => mainWin.__contexts[mainWin.__contexts.length - 1].cutId === 'cut');
      return {
        origin: location.origin,
        pathname: location.pathname,
        ctx: mainWin.__contexts[mainWin.__contexts.length - 1],
      };
    });
    assert.equal(afterCut.ctx.cutId, 'cut');
    assert.equal(afterCut.ctx.durationMs, 6000);
    assert.equal(afterCut.ctx.cutDurationMs, 3000);
    assert.equal(afterCut.ctx.shareUrl, `${afterCut.origin}${afterCut.pathname}?cut=cut&lang=en`);

    // 6. Locale switch delivers updated lang, manifestUrl, and shareUrl on the reloaded stage
    const afterLocale = await run(async ({ get, until }) => {
      const langSel = get('#wv-lang-select');
      langSel.value = 'de';
      langSel.dispatchEvent(new Event('change'));
      await until(() => {
        const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/'))?.contentWindow;
        return mainWin?.__contexts?.some(c => c.lang === 'de');
      });
      const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/')).contentWindow;
      return {
        origin: location.origin,
        pathname: location.pathname,
        ctx: mainWin.__contexts[mainWin.__contexts.length - 1],
      };
    });
    assert.equal(afterLocale.ctx.lang, 'de');
    assert.equal(afterLocale.ctx.manifestUrl, `${afterLocale.origin}/webvideo.de.json`);
    assert.equal(afterLocale.ctx.shareUrl, `${afterLocale.origin}${afterLocale.pathname}?lang=de`);
  });

  test('chapter gaps clear active chapter pill, host state, and webvideo:context chapterId without premature events', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><body><script>
      window.__contexts = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:context') window.__contexts.push(e.data);
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'gap', step: 0 }, '*');
    </script></body>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        chapters: [
          chapter('first', 1000, 2000),
          chapter('second', 3000, 4000),
        ],
        visuals: [
          { id: 'v1', kind: 'html', src: 'views/gap/index.html', view: 'gap', start_ms: 0, end_ms: 4000 },
        ],
      }),
      files: { 'views/gap/index.html': viewHtml },
      embed: '',
    });

    const result = await run(async ({ host, get, until, play, advance }) => {
      await until(() => get('.wv-layer iframe')?.contentWindow?.__contexts?.length > 0);
      const win = get('.wv-layer iframe').contentWindow;
      const latestCtx = () => {
        const c = win.__contexts[win.__contexts.length - 1];
        return { hasChapterId: 'chapterId' in c, chapterId: c.chapterId };
      };
      const chapterEvents = [];
      host.addEventListener('webvideo:chapter', ev => chapterEvents.push(ev.detail.chapterId));

      const at0 = latestCtx();
      const seekAndRead = async (ms, expectChapterId) => {
        host.seek(ms);
        await until(() => host.state.elapsedMs === ms && win.__contexts[win.__contexts.length - 1].chapterId === expectChapterId);
        return latestCtx();
      };

      const at1500 = await seekAndRead(1500, 'first');
      const pillAtFirst = get('#wv-chapter-pill').textContent;
      chapterEvents.length = 0;

      // Play across 2000ms into gap [2000, 3000): clears pill, host.state.chapterId, and context chapterId without emitting 'second'
      await play();
      advance(7); // 1500 -> 2200ms
      host.pause();
      await until(() => host.state.status === 'paused' && win.__contexts[win.__contexts.length - 1].chapterId === undefined);
      const pillInGap = get('#wv-chapter-pill').textContent;
      const gapStateChapter = host.state.chapterId;
      const at2200 = latestCtx();
      const chaptersInGap = [...chapterEvents];

      // Check exact half-open boundary at 2000ms, then re-enter 'first' and play 'second' through completion (4000ms)
      const at2000 = await seekAndRead(2000, undefined);
      await seekAndRead(1500, 'first');
      const at3500 = await seekAndRead(3500, 'second');
      host.play();
      await until(() => host.state.status === 'playing');
      advance(8);
      await until(() => window.events.some(ev => ev.name === 'ended'));
      const pillAtEnd = get('#wv-chapter-pill').textContent;

      return {
        at0,
        at1500,
        at2000,
        at2200,
        at3500,
        pillAtFirst,
        pillInGap,
        gapStateChapter,
        chaptersInGap,
        pillAtEnd,
        endChapterId: host.state.chapterId,
        allChapters: [...chapterEvents],
      };
    });

    assert.deepEqual(result.at0, { hasChapterId: false });
    assert.deepEqual(result.at1500, { hasChapterId: true, chapterId: 'first' });
    assert.deepEqual(result.at2000, { hasChapterId: false });
    assert.deepEqual(result.at2200, { hasChapterId: false });
    assert.deepEqual(result.at3500, { hasChapterId: true, chapterId: 'second' });
    assert.match(result.pillAtFirst, /01\/02/);
    assert.equal(result.pillInGap, 'Chapters');
    assert.equal(result.gapStateChapter, undefined);
    assert.deepEqual(result.chaptersInGap, []);
    assert.deepEqual(result.allChapters, ['first', 'second']);
    assert.equal(result.endChapterId, 'second');
    assert.match(result.pillAtEnd, /02\/02/);
  });

  test('share menu renders a live local SVG QR code, strips embed params, shows loopback hint, and hides on compact viewports', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 30000,
        chapters: [chapter('intro', 0, 15000), chapter('deep-dive', 15000, 30000)],
        cuts: [cut('intro'), { ...cut('intro', 'deep-dive'), id: 'full' }],
        captions: [{
          lang: 'en',
          label: 'English',
          cues: [{ start_ms: 0, end_ms: 5000, text: 'Hello' }],
        }],
      }),
      embed: 'background="transparent"',
    });

    const result = await run(async ({ host, get, until }) => {
      host.seek(5300);
      await until(() => host.state.elapsedMs === 5300);

      const perfBefore = performance.getEntriesByType('resource').length;
      get('#wv-share-btn').click();
      await until(() => !get('#wv-share-menu').hidden);

      const readState = () => {
        const svg = get('#wv-share-qr-svg');
        const path = svg.querySelector('path')?.getAttribute('d') ?? '';
        const block = get('#wv-share-qr-block');
        return {
          url: get('#wv-share-url').value,
          viewBox: svg.getAttribute('viewBox'),
          path,
          qrVisible: getComputedStyle(block).display !== 'none' && !block.hidden,
          hintVisible: !get('#wv-share-qr-hint').hidden,
        };
      };

      const initial = readState();

      const timeCheck = get('#wv-share-time');
      timeCheck.checked = false;
      timeCheck.dispatchEvent(new Event('change'));
      const withoutTime = readState();

      const chapterSelect = get('#wv-share-chapter');
      chapterSelect.value = 'deep-dive';
      chapterSelect.dispatchEvent(new Event('change'));
      const withChapter = readState();

      const panelCheck = get('#wv-share-panel');
      panelCheck.checked = true;
      panelCheck.dispatchEvent(new Event('change'));
      const withPanel = readState();

      const captionsCheck = get('#wv-share-captions');
      captionsCheck.checked = true;
      captionsCheck.dispatchEvent(new Event('change'));
      const withCaptions = readState();

      const cutSelect = get('#wv-share-cut');
      cutSelect.value = 'cut';
      cutSelect.dispatchEvent(new Event('change'));
      const withCut = readState();

      const perfAfter = performance.getEntriesByType('resource').length;

      // Verify short desktop embed (640x360) keeps controls un-squashed with flex-shrink: 0 while scrolling
      const iframe = host.shadowRoot.querySelector('iframe');
      iframe.style.width = '640px';
      iframe.style.height = '360px';
      await until(() => get('#wv-share-menu').scrollHeight > get('#wv-share-menu').clientHeight);
      const shortDesktop = {
        urlHeight: get('#wv-share-url').getBoundingClientRect().height,
        urlShrink: getComputedStyle(get('#wv-share-url')).flexShrink,
        copyHeight: get('#wv-share-copy').getBoundingClientRect().height,
        qrVisible: getComputedStyle(get('#wv-share-qr-block')).display !== 'none',
      };

      // Verify compact viewport hides the QR block via CSS media query
      iframe.style.width = '480px';
      await until(() => getComputedStyle(get('#wv-share-qr-block')).display === 'none');
      const compactHidden = getComputedStyle(get('#wv-share-qr-block')).display === 'none';

      return { initial, withoutTime, withChapter, withPanel, withCaptions, withCut, perfDelta: perfAfter - perfBefore, shortDesktop, compactHidden };
    });

    assert.equal(result.initial.qrVisible, true);
    assert.equal(result.initial.hintVisible, true, 'loopback host shows phone handoff hint');
    assert.match(result.initial.viewBox, /^0 0 \d+ \d+$/);
    assert.ok(result.initial.path.startsWith('M'));
    const initialUrl = new URL(result.initial.url);
    assert.equal(initialUrl.searchParams.has('embed'), false, 'embed param stripped from share URL');
    assert.equal(initialUrl.searchParams.has('controls'), false, 'controls param stripped from share URL');
    assert.equal(initialUrl.searchParams.has('background'), false, 'background param stripped from share URL');
    assert.equal(initialUrl.searchParams.get('t'), '5.3');

    assert.equal(new URL(result.withoutTime.url).searchParams.has('t'), false);
    assert.notEqual(result.withoutTime.path, result.initial.path, 'toggling time updates QR path');

    assert.equal(new URL(result.withChapter.url).searchParams.get('chapter'), 'deep-dive');
    assert.notEqual(result.withChapter.path, result.withoutTime.path, 'changing chapter updates QR path');

    assert.equal(new URL(result.withPanel.url).searchParams.get('panel'), '1');
    assert.notEqual(result.withPanel.path, result.withChapter.path, 'toggling companion updates QR path');

    assert.equal(new URL(result.withCaptions.url).searchParams.get('captions'), '1');
    assert.notEqual(result.withCaptions.path, result.withPanel.path, 'toggling captions updates QR path');

    assert.equal(new URL(result.withCut.url).searchParams.get('cut'), 'cut');
    assert.notEqual(result.withCut.path, result.withCaptions.path, 'changing cut updates QR path');

    assert.equal(result.perfDelta, 0, 'QR generation makes zero network requests');
    assert.equal(result.shortDesktop.urlShrink, '0', 'share menu children do not flex-shrink on vertical overflow');
    assert.ok(result.shortDesktop.urlHeight >= 24, 'share URL input keeps full height at 640x360');
    assert.ok(result.shortDesktop.copyHeight >= 24, 'copy button keeps full height at 640x360');
    assert.equal(result.shortDesktop.qrVisible, true, 'QR block stays available in scrollable 640x360 desktop embed');
    assert.equal(result.compactHidden, true, 'compact viewport hides QR block');
  });

  test('remote video buffering pauses master clock, audio, nested videos, and HTML views until canplay resumes playback', async t => {
    const webm = makeTestWebm();
    const mediaServer = createServer((req, res) => {
      if (req.url !== '/clip.webm') {
        res.writeHead(404).end();
        return;
      }
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(Number(match[2]), webm.length - 1) : webm.length - 1;
          res.writeHead(206, {
            'Content-Type': 'video/webm',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${webm.length}`,
            'Content-Length': String(end - start + 1),
          });
          res.end(webm.subarray(start, end + 1));
          return;
        }
      }
      res.writeHead(200, {
        'Content-Type': 'video/webm',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(webm.length),
      });
      res.end(webm);
    });
    await new Promise(resolve => mediaServer.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => mediaServer.close(resolve)));
    const { port } = mediaServer.address();
    const remoteVideoUrl = `http://127.0.0.1:${port}/clip.webm`;

    const viewHtml = `<!doctype html><meta charset="utf-8"><body><script>
      window.__steps = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:step') window.__steps.push({ playing: e.data.playing, elapsedMs: e.data.elapsedMs });
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'hud', step: 0 }, '*');
    </script></body>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        meta: { offline: false },
        visuals: [
          { id: 'remote-vid', kind: 'video', src: remoteVideoUrl, muted: true, start_ms: 0, end_ms: 6000, z: 1 },
          { id: 'hud', kind: 'html', src: 'views/hud/index.html', view: 'hud', start_ms: 0, end_ms: 6000, z: 2 },
          subvideo({ id: 'nested-vid', src: 'child.json', muted: true, music: false, start_ms: 0, end_ms: 6000, z: 3 }),
        ],
        audio: [music({ duration_ms: 4000 })],
      }),
      child: manifest({
        duration_ms: 6000,
        meta: { offline: false },
        visuals: [
          { id: 'child-vid', kind: 'video', src: remoteVideoUrl, muted: true, start_ms: 0, end_ms: 6000 },
        ],
      }),
      files: { 'views/hud/index.html': viewHtml },
      audioSeconds: 4,
      embed: '',
    });

    const result = await run(async ({ host, get, until, play, advance, audio }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const childVid = get('.wv-substage video');
      const hudWin = () => get('.wv-layer iframe')?.contentWindow;
      const nowMs = () => Number(get('.wv-scrub').getAttribute('aria-valuenow'));
      await until(() => vid && childVid && vid.readyState >= 3 && childVid.readyState >= 3 && hudWin()?.__steps?.length > 0);
      let nativePlayingCount = 0;
      vid.addEventListener('playing', () => { nativePlayingCount++; }, { once: true });
      childVid.addEventListener('playing', () => { nativePlayingCount++; }, { once: true });
      await play();
      await until(() => nativePlayingCount >= 2);
      advance(2);
      const beforeWaitMs = nowMs();
      const stopsBeforeWait = audio.stops;
      const htmlPlayingBeforeWait = hudWin().__steps.at(-1)?.playing;

      vid.dispatchEvent(new Event('waiting'));
      await until(() => host.state.status === 'buffering');
      const bufferingRootAttr = get('#webvideo-root').dataset.buffering;
      const bufferingHiddenImmediately = get('#wv-buffering').hidden;
      const stopsDuringWait = audio.stops;
      const childPausedWhileWaiting = childVid.paused;
      await until(() => hudWin().__steps.at(-1)?.playing === false);
      const htmlPlayingWhileWaiting = hudWin().__steps.at(-1)?.playing;

      // setRate / setMuted while buffering must not clobber status back to 'playing'
      host.setRate(1.25);
      await until(() => host.state.rate === 1.25);
      const statusAfterRate = host.state.status;
      host.setMuted(true);
      await until(() => host.state.muted === true);
      const statusAfterMute = host.state.status;

      // Once buffering persists past the visual delay, #wv-buffering unhides
      await until(() => !get('#wv-buffering').hidden);
      const bufferingHiddenWhileWaiting = get('#wv-buffering').hidden;

      advance(4);
      const duringWaitMs = nowMs();

      vid.dispatchEvent(new Event('canplay'));
      await until(() => host.state.status === 'playing');
      const bufferingHiddenAfterResume = get('#wv-buffering').hidden;
      await until(() => hudWin().__steps.at(-1)?.playing === true);
      const htmlPlayingAfterResume = hudWin().__steps.at(-1)?.playing;
      advance(2);
      const afterResumeMs = nowMs();

      return {
        src: vid.src,
        beforeWaitMs,
        duringWaitMs,
        afterResumeMs,
        bufferingRootAttr,
        bufferingHiddenImmediately,
        bufferingHiddenWhileWaiting,
        bufferingHiddenAfterResume,
        audioStoppedOnWait: stopsDuringWait > stopsBeforeWait,
        childPausedWhileWaiting,
        htmlPlayingBeforeWait,
        htmlPlayingWhileWaiting,
        htmlPlayingAfterResume,
        statusAfterRate,
        statusAfterMute,
      };
    });

    assert.equal(result.src, remoteVideoUrl);
    assert.ok(result.beforeWaitMs > 0);
    assert.equal(result.duringWaitMs, result.beforeWaitMs, 'master clock must not drift while video is buffering');
    assert.ok(result.afterResumeMs > result.duringWaitMs, 'master clock must resume after canplay');
    assert.equal(result.bufferingRootAttr, 'true');
    assert.equal(result.bufferingHiddenImmediately, true, 'buffering pill should stay hidden briefly so short seeks do not flash');
    assert.equal(result.bufferingHiddenWhileWaiting, false, 'buffering pill must unhide when stall persists past the visual delay');
    assert.equal(result.bufferingHiddenAfterResume, true);
    assert.equal(result.audioStoppedOnWait, true);
    assert.equal(result.childPausedWhileWaiting, true, 'nested child video must pause while parent buffers');
    assert.equal(result.htmlPlayingBeforeWait, true);
    assert.equal(result.htmlPlayingWhileWaiting, false, 'active HTML view must receive playing: false while buffering');
    assert.equal(result.htmlPlayingAfterResume, true, 'active HTML view must resume playing: true after canplay');
    assert.equal(result.statusAfterRate, 'buffering', 'setRate while buffering must preserve buffering status');
    assert.equal(result.statusAfterMute, 'buffering', 'setMuted while buffering must preserve buffering status');
  });

  test('video ending slightly before composition ends cleanly without stalling in buffering when loop is off', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6150,
        chapters: [
          chapter('part-one', 0, 3000),
          chapter('part-two', 3000, 6150),
        ],
        visuals: [
          { id: 'clip', kind: 'video', src: 'clip.webm', muted: true, start_ms: 0, end_ms: 6150 },
        ],
      }),
      files: { 'clip.webm': makeTestWebm() },
      embed: 'muted',
    });

    const result = await run(async ({ host, get, until, play, advance }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 6150);
      const seekAndSettle = async targetMs => {
        host.seek(targetMs);
        await until(() => Math.abs(host.state.elapsedMs - targetMs) < 50 && !vid.seeking && host.state.status === 'playing');
      };
      const stepUntil = (predicate, maxSteps = 20) => {
        for (let i = 0; i < maxSteps && !predicate(); i++) advance(1);
      };
      await until(() => vid && vid.readyState >= 3);

      await play();
      stepUntil(() => nowMs() >= 200);
      host.pause();
      await until(() => host.state.status === 'paused');
      host.play();
      await until(() => host.state.status === 'playing');

      // Explicit mid-video seek must settle via seeked (even without waiting) and resume playback
      await seekAndSettle(3000);
      const timeAfterMidSeek = vid.currentTime;
      stepUntil(() => nowMs() >= 3100);
      const elapsedAfterMidSeek = nowMs();

      // Advance near the end of the 6.0s video and let the media element finish naturally
      await seekAndSettle(5920);
      await until(() => vid.ended);

      let rewoundToZeroInTail = false;
      let playCallsInTail = 0;
      const origPlay = vid.play.bind(vid);
      vid.play = (...args) => {
        playCallsInTail++;
        return origPlay(...args);
      };
      const onSeekingInTail = () => {
        if (vid.currentTime < 0.5) rewoundToZeroInTail = true;
      };
      vid.addEventListener('seeking', onSeekingInTail);

      // Step through the 150 ms tail after the video ended without freezing in buffering
      stepUntil(() => nowMs() >= 6020);
      const statusInTail = host.state.status;
      const elapsedInTail = nowMs();
      stepUntil(() => window.events.some(ev => ev.name === 'ended'));
      await until(() => window.events.some(ev => ev.name === 'ended'));

      vid.removeEventListener('seeking', onSeekingInTail);
      const endedEvent = window.events.find(ev => ev.name === 'ended');

      return {
        timeAfterMidSeek,
        elapsedAfterMidSeek,
        playCallsInTail,
        rewoundToZeroInTail,
        statusInTail,
        elapsedInTail,
        finalStatus: host.state.status,
        finalElapsedMs: nowMs(),
        finalVideoTime: vid.currentTime,
        endedEventMs: endedEvent?.elapsedMs,
        bufferingHidden: get('#wv-buffering').hidden,
      };
    });

    assert.ok(result.timeAfterMidSeek >= 2.8 && result.timeAfterMidSeek <= 3.5, 'explicit seek must position video');
    assert.ok(result.elapsedAfterMidSeek >= 3100, 'master clock must advance after explicit seek');
    assert.equal(result.playCallsInTail, 0, 'ended video must not have play() called during composition tail');
    assert.equal(result.rewoundToZeroInTail, false, 'ended video must not rewind to 0 during composition tail');
    assert.equal(result.statusInTail, 'playing');
    assert.ok(result.elapsedInTail >= 6020 && result.elapsedInTail < 6150);
    assert.equal(result.finalStatus, 'paused');
    assert.equal(result.finalElapsedMs, 6150);
    assert.equal(result.endedEventMs, 6150);
    assert.ok(result.finalVideoTime >= 5.9, 'video should remain on its final frame instead of resetting to 0');
    assert.equal(result.bufferingHidden, true);
  });

  test('video ending slightly before composition loops cleanly across repeated passes and recovers from explicit seeks', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6150,
        visuals: [
          { id: 'clip', kind: 'video', src: 'clip.webm', muted: true, start_ms: 0, end_ms: 6150 },
        ],
      }),
      files: { 'clip.webm': makeTestWebm() },
      embed: 'loop muted',
    });

    const result = await run(async ({ host, get, until, play, advance }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 6150);
      const seekAndSettle = async targetMs => {
        host.seek(targetMs);
        await until(() => Math.abs(host.state.elapsedMs - targetMs) < 50 && !vid.seeking && host.state.status === 'playing');
      };
      const stepUntil = (predicate, maxSteps = 20) => {
        for (let i = 0; i < maxSteps && !predicate(); i++) advance(1);
      };
      await until(() => vid && vid.readyState >= 3);
      await play();

      const passResults = [];
      for (let pass = 0; pass < 2; pass++) {
        await seekAndSettle(5920);
        await until(() => vid.ended);

        // Advance into the tail (6000..6150) and verify playback does not stall
        stepUntil(() => nowMs() >= 6020);
        const tailStatus = host.state.status;

        // Advance past 6150 so the loop wraps back to 0 and restarts the video
        stepUntil(() => nowMs() < 500);
        await until(() => !vid.seeking && host.state.status === 'playing');
        const afterWrapElapsed = nowMs();
        const afterWrapVideoTime = vid.currentTime;
        stepUntil(() => nowMs() >= 200);
        const afterWrapAdvanceElapsed = nowMs();
        passResults.push({
          tailStatus,
          afterWrapElapsed,
          afterWrapVideoTime,
          afterWrapAdvanceElapsed,
          statusAfterWrapAdvance: host.state.status,
          pausedAfterWrap: vid.paused,
        });
      }

      // Explicit seek back from an ended tail must also resume cleanly
      await seekAndSettle(5920);
      await until(() => vid.ended);
      stepUntil(() => nowMs() >= 6020);
      await seekAndSettle(2000);
      const videoTimeAfterSeekBack = vid.currentTime;
      stepUntil(() => nowMs() >= 2200);
      const elapsedAfterSeekBack = nowMs();

      return {
        passResults,
        videoTimeAfterSeekBack,
        elapsedAfterSeekBack,
        statusAfterSeekBack: host.state.status,
        endedCount: window.events.filter(ev => ev.name === 'ended').length,
        bufferingHidden: get('#wv-buffering').hidden,
      };
    });

    for (const [i, pass] of result.passResults.entries()) {
      assert.equal(pass.tailStatus, 'playing', `pass ${i + 1}: must stay playing in tail`);
      assert.equal(pass.afterWrapElapsed, 0, `pass ${i + 1}: loop must wrap master clock to 0`);
      assert.ok(pass.afterWrapVideoTime < 1, `pass ${i + 1}: video must seek back to start on loop wrap`);
      assert.ok(pass.afterWrapAdvanceElapsed >= 200, `pass ${i + 1}: master clock must continue advancing after wrap`);
      assert.equal(pass.statusAfterWrapAdvance, 'playing', `pass ${i + 1}: status must remain playing after wrap`);
      assert.equal(pass.pausedAfterWrap, false, `pass ${i + 1}: video element must resume playing after wrap`);
    }
    assert.ok(result.videoTimeAfterSeekBack >= 1.8 && result.videoTimeAfterSeekBack <= 2.5);
    assert.ok(result.elapsedAfterSeekBack >= 2200);
    assert.equal(result.statusAfterSeekBack, 'playing');
    assert.equal(result.endedCount, 0);
    assert.equal(result.bufferingHidden, true);
  });

  test('buffered internal rewind of a muted video keeps clock and audio continuous without buffering flash', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [
          {
            id: 'bg',
            kind: 'video',
            src: 'clip.webm',
            muted: true,
            start_ms: 0,
            end_ms: 4000,
            segments: [
              { start_ms: 0, end_ms: 1000, trim_start_ms: 0, rate: 1 },
              { start_ms: 1000, end_ms: 2200, trim_start_ms: 0, rate: 1 },
              { start_ms: 2200, end_ms: 4000, trim_start_ms: 0, rate: 1 },
            ],
          },
        ],
        audio: [music({ duration_ms: 4000 })],
      }),
      files: { 'clip.webm': makeTestWebm() },
      audioSeconds: 4,
      embed: '',
    });

    const result = await run(async ({ host, get, until, play, advance, audio }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const pill = get('#wv-buffering');
      const rootEl = get('#webvideo-root');
      const win = vid.ownerDocument.defaultView;
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 4000);
      const stepUntil = (predicate, maxSteps = 40) => {
        for (let i = 0; i < maxSteps && !predicate(); i++) advance(1);
      };
      await until(() => vid && vid.readyState >= 3);

      // Track active AudioBufferSourceNode identity
      const startedNodes = [];
      const proto = win.AudioBufferSourceNode.prototype;
      const origStart = proto.start;
      proto.start = function(...args) {
        startedNodes.push(this);
        return origStart.apply(this, args);
      };

      let pillShownCount = 0;
      const obs = new MutationObserver(() => {
        if (!pill.hidden) pillShownCount++;
      });
      obs.observe(pill, { attributes: true, attributeFilter: ['hidden'] });

      await play();
      await until(() => startedNodes.length >= 1 && host.state.status === 'playing');
      const initialSource = startedNodes[0];
      // Advance to 900 ms in segment 1 and let any initial drift seek settle before observing segment rewinds
      stepUntil(() => nowMs() >= 900);
      await until(() => !vid.seeking && vid.readyState >= 3 && host.state.status === 'playing');
      await new Promise(resolve => setTimeout(resolve, 20));
      pillShownCount = 0;
      const bufferingEventsBefore = window.events.filter(ev => ev.name === 'state' && ev.status === 'buffering').length;
      const startsBefore = startedNodes.length;
      const stopsBefore = audio.stops;
      let simTime = 0.9;
      let simSeeking = false;
      const rewindTargets = [];
      Object.defineProperty(vid, 'currentTime', {
        configurable: true,
        get: () => simTime,
        set: value => {
          rewindTargets.push(value);
          simTime = value;
          simSeeking = true;
        },
      });
      Object.defineProperty(vid, 'seeking', { configurable: true, get: () => simSeeking });
      Object.defineProperty(vid, 'readyState', { configurable: true, get: () => 4 });
      Object.defineProperty(vid, 'buffered', {
        configurable: true,
        get: () => ({ length: 1, start: () => 0, end: () => 6 }),
      });

      // Cross segment boundary at 1000 ms: triggers simulated WebKit-style buffered rewind (readyState stays 4)
      stepUntil(() => nowMs() >= 1000);
      const elapsedAtRewind = nowMs();
      const seekingAtRewind = vid.seeking;
      const bufferingAttrAtRewind = rootEl.dataset.buffering;
      const pillHiddenDuringSeek = pill.hidden;

      // Keep advancing the master clock while the short buffered seek is still in progress
      await new Promise(resolve => setTimeout(resolve, 25));
      const statusDuringSeek = host.state.status;
      advance(2);
      const elapsedDuringSeek = nowMs();

      // Complete the short internal seek well inside the grace window
      simSeeking = false;
      vid.dispatchEvent(new win.Event('seeked'));
      advance(2);
      const elapsedAfterSimSeek = nowMs();

      // Restore native properties and cross the second segment boundary (2200 ms) using Chromium's real seek pipeline
      delete vid.currentTime;
      delete vid.seeking;
      delete vid.readyState;
      delete vid.buffered;
      stepUntil(() => nowMs() >= 2300);
      await until(() => !vid.seeking && vid.readyState >= 3);
      advance(2);
      const elapsedAfterRealSeek = nowMs();

      obs.disconnect();
      proto.start = origStart;
      const bufferingEvents = window.events.filter(ev => ev.name === 'state' && ev.status === 'buffering').length - bufferingEventsBefore;

      return {
        rewindTargets,
        elapsedAtRewind,
        seekingAtRewind,
        bufferingAttrAtRewind,
        statusDuringSeek,
        pillHiddenDuringSeek,
        elapsedDuringSeek,
        elapsedAfterSimSeek,
        elapsedAfterRealSeek,
        pillShownCount,
        bufferingEvents,
        audioStartsDelta: startedNodes.length - startsBefore,
        audioStopsDelta: audio.stops - stopsBefore,
        sameSourceIdentity: startedNodes.length === 1 && startedNodes[0] === initialSource,
        finalStatus: host.state.status,
      };
    });

    assert.ok(result.rewindTargets.length >= 1 && result.rewindTargets[0] < 0.25, 'internal segment rewind must target media time near 0');
    assert.equal(result.seekingAtRewind, true);
    assert.equal(result.bufferingAttrAtRewind, undefined);
    assert.equal(result.statusDuringSeek, 'playing', 'buffered muted rewind must not enter buffering');
    assert.equal(result.pillHiddenDuringSeek, true);
    assert.ok(result.elapsedDuringSeek > result.elapsedAtRewind, 'master clock must keep advancing during buffered rewind');
    assert.ok(result.elapsedAfterSimSeek > result.elapsedDuringSeek);
    assert.ok(result.elapsedAfterRealSeek > 2300, 'real Chromium segment rewind must also stay continuous');
    assert.equal(result.pillShownCount, 0, '#wv-buffering must never unhide during buffered rewinds');
    assert.equal(result.bufferingEvents, 0, 'no buffering state event should fire during buffered rewinds');
    assert.equal(result.audioStartsDelta, 0, 'continuous audio clip must not restart');
    assert.equal(result.audioStopsDelta, 0, 'continuous audio clip must not stop');
    assert.equal(result.sameSourceIdentity, true, 'active AudioBufferSourceNode must keep its identity');
    assert.equal(result.finalStatus, 'playing');
  });

  test('unbuffered rewind, real waiting, stuck seek, and explicit seek still synchronize buffering across nested stages', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        visuals: [
          {
            id: 'root-bg',
            kind: 'video',
            src: 'clip.webm',
            muted: true,
            start_ms: 0,
            end_ms: 6000,
            z: 1,
            segments: [
              { start_ms: 0, end_ms: 1000, trim_start_ms: 0, rate: 1 },
              { start_ms: 1000, end_ms: 2500, trim_start_ms: 0, rate: 1 },
              { start_ms: 2500, end_ms: 6000, trim_start_ms: 0, rate: 1 },
            ],
          },
          subvideo({ id: 'nested', src: 'child.json', muted: true, music: false, start_ms: 0, end_ms: 6000, z: 2 }),
        ],
        audio: [music({ duration_ms: 6000 })],
      }),
      child: manifest({
        duration_ms: 6000,
        visuals: [
          {
            id: 'child-bg',
            kind: 'video',
            src: 'clip.webm',
            muted: true,
            start_ms: 0,
            end_ms: 6000,
            segments: [
              { start_ms: 0, end_ms: 3500, trim_start_ms: 0, rate: 1 },
              { start_ms: 3500, end_ms: 6000, trim_start_ms: 0, rate: 1 },
            ],
          },
        ],
      }),
      files: { 'clip.webm': makeTestWebm() },
      audioSeconds: 6,
      embed: '',
    });

    const result = await run(async ({ host, get, until, play, advance, audio }) => {
      const rootVid = get('#wv-stage-group > .wv-layer video');
      const childVid = get('.wv-substage video');
      const pill = get('#wv-buffering');
      const rootEl = get('#webvideo-root');
      const win = rootVid.ownerDocument.defaultView;
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 6000);
      const stepUntil = (predicate, maxSteps = 50) => {
        for (let i = 0; i < maxSteps && !predicate(); i++) advance(1);
      };
      await until(() => rootVid && childVid && rootVid.readyState >= 3 && childVid.readyState >= 3);

      const mockVideo = (vid, initialTime, initialRanges) => {
        const state = { time: initialTime, seeking: false, readyState: 4, ranges: initialRanges };
        Object.defineProperty(vid, 'currentTime', {
          configurable: true,
          get: () => state.time,
          set: value => {
            state.time = value;
            state.seeking = true;
          },
        });
        Object.defineProperty(vid, 'seeking', { configurable: true, get: () => state.seeking });
        Object.defineProperty(vid, 'readyState', { configurable: true, get: () => state.readyState });
        Object.defineProperty(vid, 'buffered', {
          configurable: true,
          get: () => ({
            length: state.ranges.length,
            start: i => state.ranges[i][0],
            end: i => state.ranges[i][1],
          }),
        });
        return state;
      };

      await play();
      await until(() => host.state.status === 'playing');
      stepUntil(() => nowMs() >= 900);

      const rootMock = mockVideo(rootVid, 0.9, [[2, 6]]);
      const childMock = mockVideo(childVid, 0.9, [[0, 6]]);

      // 1. Unbuffered target at 1000 ms boundary -> must buffer immediately
      const stopsBeforeUnbuffered = audio.stops;
      stepUntil(() => nowMs() >= 1000);
      await until(() => host.state.status === 'buffering');
      const unbufferedStatus = host.state.status;
      const unbufferedRootAttr = rootEl.dataset.buffering;
      const unbufferedAudioStopped = audio.stops > stopsBeforeUnbuffered;
      const unbufferedChildPaused = childVid.paused;
      rootMock.ranges = [[0, 6]];
      rootMock.seeking = false;
      rootVid.dispatchEvent(new win.Event('seeked'));
      await until(() => host.state.status === 'playing');

      // 2. Real waiting during a buffered rewind at 2500 ms -> must immediately break out of grace and buffer
      stepUntil(() => nowMs() >= 2400);
      rootMock.time = 1.4;
      rootMock.seeking = false;
      childMock.time = 2.4;
      childMock.seeking = false;
      const stopsBeforeWaiting = audio.stops;
      stepUntil(() => nowMs() >= 2500); // buffered rewind starts under grace
      const bufferingAttrBeforeWaiting = rootEl.dataset.buffering;
      const statusBeforeRealWaiting = host.state.status;
      rootVid.dispatchEvent(new win.Event('waiting'));
      await until(() => host.state.status === 'buffering');
      const waitingStatus = host.state.status;
      const waitingAudioStopped = audio.stops > stopsBeforeWaiting;
      rootMock.seeking = false;
      rootVid.dispatchEvent(new win.Event('seeked'));
      rootVid.dispatchEvent(new win.Event('canplay'));
      await until(() => host.state.status === 'playing');

      // 3. Stuck seek on nested stage at 3500 ms -> starts under grace, then buffers when grace expires and shows pill after visual delay
      stepUntil(() => nowMs() >= 3400);
      rootMock.time = 0.9;
      rootMock.seeking = false;
      childMock.time = 3.4;
      childMock.seeking = false;
      const stopsBeforeStuck = audio.stops;
      stepUntil(() => nowMs() >= 3500); // childVid rewinds to ~0 under grace, stays seeking
      const childBufferingAttrImmediately = rootEl.dataset.buffering;
      const childStatusImmediately = host.state.status;
      await until(() => host.state.status === 'buffering');
      const stuckStatus = host.state.status;
      const stuckAudioStopped = audio.stops > stopsBeforeStuck;
      const stuckRootPaused = rootVid.paused;
      await until(() => !pill.hidden);
      const stuckPillHiddenAfterDelay = pill.hidden;
      childMock.seeking = false;
      childVid.dispatchEvent(new win.Event('seeked'));
      await until(() => host.state.status === 'playing');

      // 4. Explicit user seek into a buffered range -> synchronizes immediately without flashing the pill if it settles quickly
      const stopsBeforeExplicit = audio.stops;
      host.seek(500);
      await until(() => host.state.status === 'buffering');
      const explicitStatus = host.state.status;
      const explicitRootAttr = rootEl.dataset.buffering;
      const explicitPillHiddenImmediately = pill.hidden;
      const explicitAudioStopped = audio.stops > stopsBeforeExplicit;
      rootMock.seeking = false;
      childMock.seeking = false;
      rootVid.dispatchEvent(new win.Event('seeked'));
      childVid.dispatchEvent(new win.Event('seeked'));
      await until(() => host.state.status === 'playing');
      advance(2);

      return {
        unbufferedStatus,
        unbufferedRootAttr,
        unbufferedAudioStopped,
        unbufferedChildPaused,
        bufferingAttrBeforeWaiting,
        statusBeforeRealWaiting,
        waitingStatus,
        waitingAudioStopped,
        childBufferingAttrImmediately,
        childStatusImmediately,
        stuckStatus,
        stuckPillHiddenAfterDelay,
        stuckAudioStopped,
        stuckRootPaused,
        explicitStatus,
        explicitRootAttr,
        explicitPillHiddenImmediately,
        explicitAudioStopped,
        finalStatus: host.state.status,
        finalElapsedMs: nowMs(),
        finalPillHidden: pill.hidden,
      };
    });

    assert.equal(result.unbufferedStatus, 'buffering');
    assert.equal(result.unbufferedRootAttr, 'true');
    assert.equal(result.unbufferedAudioStopped, true);
    assert.equal(result.unbufferedChildPaused, true);
    assert.equal(result.bufferingAttrBeforeWaiting, undefined);
    assert.equal(result.statusBeforeRealWaiting, 'playing');
    assert.equal(result.waitingStatus, 'buffering');
    assert.equal(result.waitingAudioStopped, true);
    assert.equal(result.childBufferingAttrImmediately, undefined);
    assert.equal(result.childStatusImmediately, 'playing');
    assert.equal(result.stuckStatus, 'buffering');
    assert.equal(result.stuckPillHiddenAfterDelay, false);
    assert.equal(result.stuckAudioStopped, true);
    assert.equal(result.stuckRootPaused, true);
    assert.equal(result.explicitStatus, 'buffering');
    assert.equal(result.explicitRootAttr, 'true');
    assert.equal(result.explicitPillHiddenImmediately, true);
    assert.equal(result.explicitAudioStopped, true);
    assert.equal(result.finalStatus, 'playing');
    assert.ok(result.finalElapsedMs >= 600);
    assert.equal(result.finalPillHidden, true);
  });

  test('dragging the scrubber suspends playback without buffering flashes and resumes cleanly on release', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        visuals: [
          { id: 'clip', kind: 'video', src: 'clip.webm', muted: true, start_ms: 0, end_ms: 6000 },
        ],
        audio: [music({ duration_ms: 6000 })],
      }),
      files: { 'clip.webm': makeTestWebm() },
      audioSeconds: 6,
      embed: '',
    });

    const result = await run(async ({ host, get, until, play, advance, audio }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const scrub = get('.wv-scrub');
      const pill = get('#wv-buffering');
      const rootEl = get('#webvideo-root');
      const playBtn = get('#wv-play-btn');
      const win = vid.ownerDocument.defaultView;
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 6000);
      await until(() => vid && vid.readyState >= 3);

      await play();
      await until(() => host.state.status === 'playing' && audio.starts.length >= 1);
      advance(3);

      let pillShownCount = 0;
      const obs = new MutationObserver(() => {
        if (!pill.hidden) pillShownCount++;
      });
      obs.observe(pill, { attributes: true, attributeFilter: ['hidden'] });

      const rect = scrub.getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      const xForMs = ms => rect.left + (ms / 6000) * rect.width;

      const startsBeforeDrag = audio.starts.length;
      const stopsBeforeDrag = audio.stops;
      scrub.dispatchEvent(new win.PointerEvent('pointerdown', { clientX: xForMs(1500), clientY: y, bubbles: true, pointerId: 1 }));
      const pausedOnDragStart = vid.paused;
      const playLabelDuringDrag = playBtn.getAttribute('aria-label');

      // Drag across multiple points for > 250 ms (longer than the 200 ms buffering pill delay)
      for (const targetMs of [2200, 3000, 3800, 4200]) {
        await new Promise(resolve => setTimeout(resolve, 65));
        scrub.dispatchEvent(new win.PointerEvent('pointermove', { clientX: xForMs(targetMs), clientY: y, bubbles: true, pointerId: 1 }));
      }
      const elapsedDuringDrag = nowMs();
      const startsDuringDrag = audio.starts.length - startsBeforeDrag;
      const pausedDuringDrag = vid.paused;
      const bufferingAttrDuringDrag = rootEl.dataset.buffering;

      // Release scrubber: playback and audio should resume cleanly from 4200 ms
      scrub.dispatchEvent(new win.PointerEvent('pointerup', { clientX: xForMs(4200), clientY: y, bubbles: true, pointerId: 1 }));
      await until(() => !vid.seeking && host.state.status === 'playing' && audio.starts.length > startsBeforeDrag);
      advance(3);
      const elapsedAfterRelease = nowMs();

      obs.disconnect();

      return {
        pausedOnDragStart,
        playLabelDuringDrag,
        stoppedOnDragStart: audio.stops > stopsBeforeDrag,
        elapsedDuringDrag,
        startsDuringDrag,
        pausedDuringDrag,
        bufferingAttrDuringDrag,
        pillShownCount,
        elapsedAfterRelease,
        pausedAfterRelease: vid.paused,
        finalStatus: host.state.status,
      };
    });

    assert.equal(result.pausedOnDragStart, true, 'video must pause while dragging the scrubber');
    assert.equal(result.playLabelDuringDrag, 'Pause', 'play button should keep playing appearance during drag');
    assert.equal(result.stoppedOnDragStart, true, 'audio must stop while dragging the scrubber');
    assert.ok(result.elapsedDuringDrag >= 4000 && result.elapsedDuringDrag <= 4400, 'scrubber drag must update preview time live');
    assert.equal(result.startsDuringDrag, 0, 'audio must not restart repeatedly during drag');
    assert.equal(result.pausedDuringDrag, true);
    assert.equal(result.bufferingAttrDuringDrag, undefined, 'dragging must not trigger buffering state');
    assert.equal(result.pillShownCount, 0, 'buffering pill must never appear during scrubber drag or quick release');
    assert.ok(result.elapsedAfterRelease > result.elapsedDuringDrag, 'master clock must resume advancing on release');
    assert.equal(result.pausedAfterRelease, false, 'video must resume playing on release');
    assert.equal(result.finalStatus, 'playing');
  });

  test('remote video load errors surface a dismissible notice and emit webvideo:error without stalling playback', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 5000,
        meta: { offline: false },
        visuals: [
          { id: 'bad-vid', kind: 'video', src: 'ftp://cdn.example.com/missing.mp4', muted: true, start_ms: 0, end_ms: 5000 },
        ],
      }),
      embed: '',
    });

    const result = await run(async ({ get, until, play, advance }) => {
      await until(() => !get('#wv-media-error').hidden);
      const bannerText = get('#wv-media-error-text').textContent;
      const errorEvents = window.events.filter(ev => ev.name === 'error');
      await play();
      advance(2);
      const elapsedAfterPlay = Number(get('.wv-scrub').getAttribute('aria-valuenow'));
      const bufferingHidden = get('#wv-buffering').hidden;
      get('#wv-media-error-close').click();
      return {
        bannerText,
        errorCount: errorEvents.length,
        errorVisualId: errorEvents[0]?.visualId,
        elapsedAfterPlay,
        bufferingHidden,
        dismissedHidden: get('#wv-media-error').hidden,
      };
    });

    assert.match(result.bannerText, /Invalid video URL for "bad-vid"/);
    assert.equal(result.errorCount, 1);
    assert.equal(result.errorVisualId, 'bad-vid');
    assert.ok(result.elapsedAfterPlay > 0, 'failed video must not hang the master clock in buffering');
    assert.equal(result.bufferingHidden, true);
    assert.equal(result.dismissedHidden, true);
  });

  test('animated layers route fractional motion offsets through GPU translate3d instead of pixel-snapped CSS left/top', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [
          {
            id: 'static-card',
            kind: 'svg',
            src: 'a.svg',
            start_ms: 0,
            end_ms: 4000,
            box: { x: 0.25, y: 0.1, width: 0.5, height: 0.5 },
          },
          {
            id: 'pan-zoom',
            kind: 'svg',
            src: 'b.svg',
            start_ms: 0,
            end_ms: 4000,
            motion: {
              keyframes: [
                { at_ms: 0, scale: 1.04, x: 0 },
                { at_ms: 4000, scale: 1.16, x: -0.03, easing: 'linear' },
              ],
            },
          },
        ],
      }),
      files: {
        'a.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#2563eb"/></svg>',
        'b.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#10b981"/></svg>',
      },
      embed: '',
    });

    const result = await run(async ({ host, get, until }) => {
      host.seek(1000);
      await until(() => host.state.elapsedMs === 1000);
      const layers = [...get('#wv-stage-group').querySelectorAll('.wv-layer')];
      const [staticEl, animatedEl] = layers;
      return {
        staticLeft: staticEl.style.left,
        staticTransform: staticEl.style.transform,
        animatedLeft: animatedEl.style.left,
        animatedTop: animatedEl.style.top,
        animatedTransform: animatedEl.style.transform,
      };
    });

    assert.notEqual(result.staticLeft, '0px', 'static layer keeps CSS left offset');
    assert.equal(result.staticTransform, '');
    assert.equal(result.animatedLeft, '0px', 'animated layer anchors CSS left at 0px to avoid layout pixel snapping');
    assert.equal(result.animatedTop, '0px');
    assert.match(result.animatedTransform, /^translate3d\(-?\d+(?:\.\d+)?px, 0px, 0(?:px)?\) scale\(1\.07\)/);
  });

  test('Companion search highlights matches across transcript, titles, snippets, and links with match navigation', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 8000,
        chapters: [
          chapter('ch-video', 0, 8000, {
            title: 'Intro to Video',
            transcript: [{
              id: 'tr1',
              start_ms: 0,
              end_ms: 6000,
              text: 'Producing this entire video took one hour.',
              words: [
                { text: 'Producing', start_ms: 0, end_ms: 1000 },
                { text: 'this', start_ms: 1000, end_ms: 1500 },
                { text: 'entire', start_ms: 1500, end_ms: 2500 },
                { text: 'video', start_ms: 2500, end_ms: 3500 },
                { text: 'took', start_ms: 3500, end_ms: 4200 },
                { text: 'one', start_ms: 4200, end_ms: 4800 },
                { text: 'hour.', start_ms: 4800, end_ms: 6000 },
              ],
            }],
            notes: [{
              id: 'sn1',
              kind: 'code',
              label: 'Video helper',
              text: 'const tag = "<video>";',
            }],
            links: [{
              id: 'ln1',
              label: 'Video docs',
              url: 'https://example.com/video-guide',
            }],
          }),
        ],
      }),
      embed: 'panel="1"',
    });

    const result = await run(async ({ host, get, until }) => {
      const input = get('.wv-search');
      const nav = get('.wv-search-nav');
      const count = get('.wv-search-count');
      const nextBtn = get('.wv-search-step[data-dir="1"]');
      const prevBtn = get('.wv-search-step[data-dir="-1"]');

      const navHiddenInitially = nav.hidden;

      // 1. Single-word search matching title + transcript word + snippet label + snippet code + link label + link host (6 hits)
      input.value = 'video';
      input.dispatchEvent(new Event('input'));
      const singleMarks = [...get('.wv-body').querySelectorAll('mark.wv-search-hit')].map(m => m.textContent);
      const countInitial = count.textContent;
      const navVisibleWithQuery = !nav.hidden;
      const firstCurrentText = [...get('.wv-body').querySelectorAll('mark.wv-search-hit-current')].map(m => m.textContent);

      // Step forward via button and Enter, then wrap backward via Shift+Enter
      nextBtn.click();
      const countAfterNextBtn = count.textContent;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const countAfterEnter = count.textContent;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
      const countAfterShiftEnter = count.textContent;
      prevBtn.click();
      const countBackToFirst = count.textContent;

      // 2. Multi-word phrase search across adjacent word spans counts as 1 hit and preserves click-to-seek
      input.value = 'entire video';
      input.dispatchEvent(new Event('input'));
      const phraseMarks = [...get('.wv-body').querySelectorAll('mark.wv-search-hit')].map(m => m.textContent);
      const phraseCurrentMarks = [...get('.wv-body').querySelectorAll('mark.wv-search-hit-current')].map(m => m.textContent);
      const phraseCount = count.textContent;
      // Clicking the highlighted "video" word seeks to 2500ms
      const videoWord = get('.wv-word[data-start-ms="2500"]');
      videoWord.click();
      await until(() => host.state.elapsedMs === 2500);
      const soughtMs = host.state.elapsedMs;

      // 3. Literal HTML characters are safely highlighted without injection
      input.value = '<video>';
      input.dispatchEvent(new Event('input'));
      const htmlMarkTexts = [...get('.wv-body').querySelectorAll('mark.wv-search-hit')].map(m => m.textContent);
      const injectedVideoTags = get('.wv-body').querySelectorAll('video').length;

      // 4. Escape clears query, removes marks, and hides match nav
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      const clearedValue = input.value;
      const clearedMarkCount = get('.wv-body').querySelectorAll('mark.wv-search-hit').length;
      const navHiddenAfterClear = nav.hidden;

      return {
        navHiddenInitially,
        singleMarks,
        countInitial,
        navVisibleWithQuery,
        firstCurrentText,
        countAfterNextBtn,
        countAfterEnter,
        countAfterShiftEnter,
        countBackToFirst,
        phraseMarks,
        phraseCurrentMarks,
        phraseCount,
        soughtMs,
        htmlMarkTexts,
        injectedVideoTags,
        clearedValue,
        clearedMarkCount,
        navHiddenAfterClear,
      };
    });

    assert.equal(result.navHiddenInitially, true);
    assert.equal(result.navVisibleWithQuery, true);
    assert.deepEqual(result.singleMarks, ['Video', 'video', 'Video', 'video', 'Video', 'video']);
    assert.equal(result.countInitial, '1/6');
    assert.deepEqual(result.firstCurrentText, ['Video']);
    assert.equal(result.countAfterNextBtn, '2/6');
    assert.equal(result.countAfterEnter, '3/6');
    assert.equal(result.countAfterShiftEnter, '2/6');
    assert.equal(result.countBackToFirst, '1/6');
    assert.deepEqual(result.phraseMarks, ['entire', 'video']);
    assert.deepEqual(result.phraseCurrentMarks, ['entire', 'video']);
    assert.equal(result.phraseCount, '1/1');
    assert.equal(result.soughtMs, 2500);
    assert.deepEqual(result.htmlMarkTexts, ['<video>']);
    assert.equal(result.injectedVideoTags, 0);
    assert.equal(result.clearedValue, '');
    assert.equal(result.clearedMarkCount, 0);
    assert.equal(result.navHiddenAfterClear, true);
  });

  test('initial deep-link seek settles and advances frames and audio across both metadata-vs-play orderings and iframe load', async t => {
    const webm = makeTestWebm();
    let releaseDelayedVideo;
    let delayedGate = new Promise(resolve => { releaseDelayedVideo = resolve; });
    const serveWebm = (req, res) => {
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(Number(match[2]), webm.length - 1) : webm.length - 1;
          res.writeHead(206, {
            'Content-Type': 'video/webm',
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${webm.length}`,
            'Content-Length': String(end - start + 1),
          });
          res.end(webm.subarray(start, end + 1));
          return;
        }
      }
      res.writeHead(200, {
        'Content-Type': 'video/webm',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(webm.length),
      });
      res.end(webm);
    };
    const mediaServer = createServer((req, res) => {
      if (req.url === '/fast.webm') {
        serveWebm(req, res);
        return;
      }
      if (req.url === '/delayed.webm') {
        void delayedGate.then(() => {
          if (!res.writableEnded) serveWebm(req, res);
        });
        return;
      }
      if (req.url === '/release') {
        releaseDelayedVideo();
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }).end('ok');
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise(resolve => mediaServer.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      releaseDelayedVideo();
      return new Promise(resolve => mediaServer.close(resolve));
    });
    const { port } = mediaServer.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const overlayHtml = `<!doctype html><meta charset="utf-8"><body><script>
      window.__steps = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:step') window.__steps.push({ seek: e.data.seek, playing: e.data.playing, elapsedMs: e.data.elapsedMs });
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'overlay', step: 0 }, '*');
    </script></body>`;

    // Ordering A: loadedmetadata arrives BEFORE Play, and an HTML overlay iframe fires load while mounted at t=3.0
    const runMetaFirst = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        meta: { offline: false },
        visuals: [
          { id: 'main', kind: 'video', src: `${baseUrl}/fast.webm`, muted: false, volume: 1, start_ms: 0, end_ms: 6000, z: 1 },
          { id: 'overlay', kind: 'html', src: 'views/overlay/index.html', view: 'overlay', start_ms: 0, end_ms: 6000, z: 2 },
        ],
        audio: [music({ duration_ms: 6000 })],
      }),
      files: { 'views/overlay/index.html': overlayHtml },
      audioSeconds: 6,
      embed: 'start="3.0"',
    });

    const metaFirst = await runMetaFirst(async ({ host, get, until, advance, audio }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const iframe = get('.wv-layer iframe');
      const win = vid.ownerDocument.defaultView;
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 6000);
      await until(() => vid && vid.readyState >= 1 && Math.abs(vid.currentTime - 3) < 0.05 && iframe?.contentWindow?.__steps?.length > 0);

      // Spy on currentTime writes and pause calls to verify a late HTML iframe load never re-seeks or pauses the video
      const protoDesc = Object.getOwnPropertyDescriptor(win.HTMLMediaElement.prototype, 'currentTime');
      const seekWritesOnIframeLoad = [];
      let pausesOnIframeLoad = 0;
      const origPause = vid.pause.bind(vid);
      Object.defineProperty(vid, 'currentTime', {
        configurable: true,
        get: () => protoDesc.get.call(vid),
        set: value => {
          seekWritesOnIframeLoad.push(value);
          protoDesc.set.call(vid, value);
        },
      });
      vid.pause = () => {
        pausesOnIframeLoad++;
        return origPause();
      };
      iframe.dispatchEvent(new win.Event('load'));
      delete vid.currentTime;
      vid.pause = origPause;

      let videoFrames = 0;
      const onFrame = () => {
        videoFrames++;
        if (videoFrames < 4) vid.requestVideoFrameCallback(onFrame);
      };
      vid.requestVideoFrameCallback(onFrame);

      host.play();
      await until(() => host.state.status === 'playing' && audio.starts.length >= 1 && videoFrames >= 2);
      const startAudioOffset = audio.starts[0];
      advance(2);
      await until(() => !vid.seeking && vid.currentTime > 3.05);
      return {
        seekWritesOnIframeLoad,
        pausesOnIframeLoad,
        videoFrames,
        muted: vid.muted,
        paused: vid.paused,
        seeking: vid.seeking,
        videoCurrentTime: vid.currentTime,
        sourceMs: nowMs(),
        startAudioOffset,
        bufferingHidden: get('#wv-buffering').hidden,
        status: host.state.status,
      };
    });

    assert.deepEqual(metaFirst.seekWritesOnIframeLoad, [], 'HTML iframe load must not issue redundant seeks on active video');
    assert.equal(metaFirst.pausesOnIframeLoad, 0, 'HTML iframe load must not pause the video');
    assert.ok(metaFirst.videoFrames >= 2, 'actual video frames must advance after initial seek');
    assert.equal(metaFirst.muted, false);
    assert.equal(metaFirst.paused, false);
    assert.equal(metaFirst.seeking, false);
    assert.ok(metaFirst.videoCurrentTime > 3.05, 'video media time must advance past 3.0 s');
    assert.ok(metaFirst.sourceMs > 3000, 'master source clock must advance past 3000 ms');
    assert.ok(Math.abs(metaFirst.startAudioOffset - 3) < 0.25, 'audio must start in sync near 3.0 s');
    assert.equal(metaFirst.bufferingHidden, true);
    assert.equal(metaFirst.status, 'playing');

    // Ordering B: Play arrives BEFORE loadedmetadata (media response held until after Play enters buffering)
    const runPlayFirst = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        meta: { offline: false },
        visuals: [
          { id: 'main', kind: 'video', src: `${baseUrl}/delayed.webm`, muted: false, volume: 1, start_ms: 0, end_ms: 6000, z: 1 },
          { id: 'overlay', kind: 'html', src: 'views/overlay/index.html', view: 'overlay', start_ms: 0, end_ms: 6000, z: 2 },
        ],
        audio: [music({ duration_ms: 6000 })],
      }),
      files: { 'views/overlay/index.html': overlayHtml },
      audioSeconds: 6,
      embed: 'start="3.0"',
    });

    const playFirst = await runPlayFirst(async ({ host, get, until, advance, audio }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 6000);
      const readyStateBeforePlay = vid.readyState;
      let videoFrames = 0;
      const onFrame = () => {
        videoFrames++;
        if (videoFrames < 4) vid.requestVideoFrameCallback(onFrame);
      };
      vid.requestVideoFrameCallback(onFrame);

      host.play();
      await until(() => host.state.status === 'buffering');
      const audioStartsWhilePending = audio.starts.length;
      const elapsedWhilePending = nowMs();

      // Release the delayed video response so loadedmetadata arrives after Play
      await fetch(`${vid.src.replace('/delayed.webm', '/release')}`);
      await until(() => host.state.status === 'playing' && audio.starts.length >= 1 && videoFrames >= 2);
      const startAudioOffset = audio.starts[0];
      advance(2);
      await until(() => !vid.seeking && vid.currentTime > 3.05);
      return {
        readyStateBeforePlay,
        audioStartsWhilePending,
        elapsedWhilePending,
        videoFrames,
        muted: vid.muted,
        paused: vid.paused,
        seeking: vid.seeking,
        videoCurrentTime: vid.currentTime,
        sourceMs: nowMs(),
        startAudioOffset,
        bufferingHidden: get('#wv-buffering').hidden,
        status: host.state.status,
      };
    });

    assert.equal(playFirst.readyStateBeforePlay, 0, 'Play must be issued before loadedmetadata arrives');
    assert.equal(playFirst.audioStartsWhilePending, 0, 'audio must stay held while initial video metadata and seek are pending');
    assert.equal(playFirst.elapsedWhilePending, 3000, 'master clock must hold at 3000 ms while pending');
    assert.ok(playFirst.videoFrames >= 2, 'actual video frames must advance once delayed metadata and initial seek settle');
    assert.equal(playFirst.muted, false);
    assert.equal(playFirst.paused, false);
    assert.equal(playFirst.seeking, false);
    assert.ok(playFirst.videoCurrentTime > 3.05);
    assert.ok(playFirst.sourceMs > 3000);
    assert.ok(Math.abs(playFirst.startAudioOffset - 3) < 0.25, 'audio must start in sync near 3.0 s after delayed metadata');
    assert.equal(playFirst.bufferingHidden, true);
    assert.equal(playFirst.status, 'playing');
  });

  test('stuck initial seek at HAVE_ENOUGH_DATA recovers automatically and advances video frames, source time, and audio', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        visuals: [
          { id: 'elk', kind: 'video', src: 'clip.webm', muted: false, volume: 1, start_ms: 0, end_ms: 6000 },
        ],
        audio: [music({ duration_ms: 6000 })],
      }),
      files: { 'clip.webm': makeTestWebm() },
      audioSeconds: 6,
      embed: 'start="3.0"',
    });

    const result = await run(async ({ host, get, until, advance, audio }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const win = vid.ownerDocument.defaultView;
      const proto = win.HTMLMediaElement.prototype;
      const ctDesc = Object.getOwnPropertyDescriptor(proto, 'currentTime');
      const nowMs = () => Math.round(parseFloat(get('.wv-scrub-thumb').style.left || '0') / 100 * 6000);
      await until(() => vid && vid.readyState >= 3);

      // Reproduce WebKit reaching HAVE_ENOUGH_DATA (readyState === 4) while initial seek stays pending (seeking === true)
      let stuck = true;
      let recoverySeekTarget = null;
      let pausedBeforeRecoverySeek = false;
      const origPause = vid.pause.bind(vid);
      Object.defineProperty(vid, 'seeking', {
        configurable: true,
        get: () => (stuck ? true : Object.getOwnPropertyDescriptor(proto, 'seeking').get.call(vid)),
      });
      Object.defineProperty(vid, 'readyState', {
        configurable: true,
        get: () => (stuck ? 4 : Object.getOwnPropertyDescriptor(proto, 'readyState').get.call(vid)),
      });
      Object.defineProperty(vid, 'buffered', {
        configurable: true,
        get: () => (stuck
          ? { length: 1, start: () => 0, end: () => 6 }
          : Object.getOwnPropertyDescriptor(proto, 'buffered').get.call(vid)),
      });
      Object.defineProperty(vid, 'currentTime', {
        configurable: true,
        get: () => (stuck ? 3 : ctDesc.get.call(vid)),
        set: value => {
          if (stuck && Math.abs(value - 3) > 0.005) {
            recoverySeekTarget = value;
            pausedBeforeRecoverySeek = vid.paused;
            // Release the simulated WebKit deadlock on recovery nudge so Chromium runs the real seek + decode + frames
            stuck = false;
            delete vid.seeking;
            delete vid.readyState;
            delete vid.buffered;
            delete vid.currentTime;
            ctDesc.set.call(vid, value);
            return;
          }
          ctDesc.set.call(vid, value);
        },
      });
      vid.pause = () => origPause();

      let videoFrames = 0;
      const onFrame = () => {
        videoFrames++;
        if (videoFrames < 4) vid.requestVideoFrameCallback(onFrame);
      };
      vid.requestVideoFrameCallback(onFrame);

      host.play();
      // Mirror WebKit's instrumented sequence: waiting -> canplay with readyState === 4 and seeking === true, no seeked/playing
      vid.dispatchEvent(new win.Event('waiting'));
      vid.dispatchEvent(new win.Event('canplay'));
      await until(() => host.state.status === 'buffering');
      const audioStartsWhileStuck = audio.starts.length;
      const elapsedWhileStuck = nowMs();

      // Bounded recovery should automatically nudge the stuck seek and resume real playback
      await until(() => recoverySeekTarget !== null && host.state.status === 'playing' && audio.starts.length >= 1 && videoFrames >= 2);
      const startAudioOffset = audio.starts[0];
      advance(2);
      await until(() => !vid.seeking && vid.currentTime > 3.05);

      return {
        audioStartsWhileStuck,
        elapsedWhileStuck,
        recoverySeekTarget,
        pausedBeforeRecoverySeek,
        videoFrames,
        muted: vid.muted,
        paused: vid.paused,
        seeking: vid.seeking,
        videoCurrentTime: vid.currentTime,
        sourceMs: nowMs(),
        startAudioOffset,
        bufferingHidden: get('#wv-buffering').hidden,
        bufferingAttr: get('#webvideo-root').dataset.buffering,
        errorHidden: get('#wv-media-error').hidden,
        errorEvents: window.events.filter(ev => ev.name === 'error'),
        status: host.state.status,
      };
    });

    assert.equal(result.audioStartsWhileStuck, 0, 'audio must not start while initial seek is stuck');
    assert.equal(result.elapsedWhileStuck, 3000, 'master clock must hold at 3000 ms while stuck');
    assert.ok(result.recoverySeekTarget !== null && Math.abs(result.recoverySeekTarget - 3.02) < 0.01, 'recovery must nudge to a distinct CMTime near 3.02 s');
    assert.equal(result.pausedBeforeRecoverySeek, true, 'Attempt 1 must pause before nudging seek to avoid seek-vs-play race');
    assert.ok(result.videoFrames >= 2, 'real video frames must advance after recovery');
    assert.equal(result.muted, false);
    assert.equal(result.paused, false);
    assert.equal(result.seeking, false);
    assert.ok(result.videoCurrentTime > 3.05);
    assert.ok(result.sourceMs > 3000);
    assert.ok(Math.abs(result.startAudioOffset - 3) < 0.25, 'audio must start in sync near 3.0 s after recovery');
    assert.equal(result.bufferingHidden, true);
    assert.equal(result.bufferingAttr, undefined);
    assert.equal(result.errorHidden, true);
    assert.deepEqual(result.errorEvents, []);
    assert.equal(result.status, 'playing');
  });

  test('unrecoverable stuck seek stops after bounded retries, exits buffering with an actionable error, and recovers on a later seek', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        visuals: [
          { id: 'elk', kind: 'video', src: 'clip.webm', muted: false, volume: 1, start_ms: 0, end_ms: 6000 },
        ],
        audio: [music({ duration_ms: 6000 })],
      }),
      files: { 'clip.webm': makeTestWebm() },
      audioSeconds: 6,
      embed: 'start="3.0"',
    });

    const result = await run(async ({ host, get, until, advance }) => {
      const vid = get('#wv-stage-group > .wv-layer video');
      const win = vid.ownerDocument.defaultView;
      const proto = win.HTMLMediaElement.prototype;
      const ctDesc = Object.getOwnPropertyDescriptor(proto, 'currentTime');
      const origLoad = vid.load.bind(vid);
      await until(() => vid && vid.readyState >= 3);

      let permanentlyStuck = true;
      const seekAttempts = [];
      let loadAttempts = 0;
      Object.defineProperty(vid, 'seeking', {
        configurable: true,
        get: () => (permanentlyStuck ? true : Object.getOwnPropertyDescriptor(proto, 'seeking').get.call(vid)),
      });
      Object.defineProperty(vid, 'readyState', {
        configurable: true,
        get: () => (permanentlyStuck ? 4 : Object.getOwnPropertyDescriptor(proto, 'readyState').get.call(vid)),
      });
      Object.defineProperty(vid, 'buffered', {
        configurable: true,
        get: () => (permanentlyStuck
          ? { length: 1, start: () => 0, end: () => 6 }
          : Object.getOwnPropertyDescriptor(proto, 'buffered').get.call(vid)),
      });
      Object.defineProperty(vid, 'currentTime', {
        configurable: true,
        get: () => (permanentlyStuck ? 3 : ctDesc.get.call(vid)),
        set: value => {
          if (permanentlyStuck) {
            seekAttempts.push(value);
            return;
          }
          ctDesc.set.call(vid, value);
        },
      });
      vid.load = () => {
        if (permanentlyStuck) {
          loadAttempts++;
          return;
        }
        return origLoad();
      };

      const origWinSetTimeout = win.setTimeout.bind(win);
      win.setTimeout = (fn, ms, ...args) => origWinSetTimeout(
        fn,
        typeof ms === 'number' && ms >= 400 ? Math.round(ms / 10) : ms,
        ...args,
      );

      host.play();
      vid.dispatchEvent(new win.Event('waiting'));
      vid.dispatchEvent(new win.Event('canplay'));

      // Wait for bounded recovery (3 attempts + final timeout) to surface an actionable error and clear buffering
      await until(() => !get('#wv-media-error').hidden);
      const errorText = get('#wv-media-error-text').textContent;
      const errorEventsAfterFail = window.events.filter(ev => ev.name === 'error');
      const bufferingHiddenAfterFail = get('#wv-buffering').hidden;
      const bufferingAttrAfterFail = get('#webvideo-root').dataset.buffering;
      const pausedAfterFail = vid.paused;
      const seekCountAtFail = seekAttempts.length;
      const loadCountAtFail = loadAttempts;

      // Verify retries stopped (no unbounded loop)
      await new Promise(resolve => setTimeout(resolve, 80));
      const seekCountAfterWait = seekAttempts.length;
      const loadCountAfterWait = loadAttempts;

      // Once healthy again, an explicit user seek clears the recoverable seek-stall error and resumes real playback
      win.setTimeout = origWinSetTimeout;
      permanentlyStuck = false;
      delete vid.seeking;
      delete vid.readyState;
      delete vid.buffered;
      delete vid.currentTime;
      vid.load = origLoad;

      host.seek(1500);
      await until(() => !vid.seeking && !vid.paused && host.state.status === 'playing' && vid.currentTime >= 1.45);
      advance(2);

      return {
        errorText,
        errorEventsAfterFail,
        bufferingHiddenAfterFail,
        bufferingAttrAfterFail,
        pausedAfterFail,
        seekCountAtFail,
        loadCountAtFail,
        seekCountAfterWait,
        loadCountAfterWait,
        recoveredPaused: vid.paused,
        recoveredCurrentTime: vid.currentTime,
        finalStatus: host.state.status,
      };
    });

    assert.match(result.errorText, /Video "elk".*stalled while seeking to 0:03.*Seek again or reload/i);
    assert.equal(result.errorEventsAfterFail.length, 1);
    assert.equal(result.errorEventsAfterFail[0].visualId, 'elk');
    assert.equal(result.bufferingHiddenAfterFail, true, 'buffering pill must hide after bounded recovery fails');
    assert.equal(result.bufferingAttrAfterFail, undefined);
    assert.equal(result.pausedAfterFail, true, 'stalled video must pause after terminal failure');
    assert.equal(result.seekCountAtFail, 2, 'must issue 2 bounded seek retries before reload');
    assert.equal(result.loadCountAtFail, 1, 'must issue 1 bounded load() reset as the final attempt');
    assert.equal(result.seekCountAfterWait, result.seekCountAtFail, 'retries must stay bounded after failure');
    assert.equal(result.loadCountAfterWait, result.loadCountAtFail, 'load() retries must stay bounded after failure');
    assert.equal(result.recoveredPaused, false, 'subsequent explicit seek must clear recoverable error and resume video');
    assert.ok(result.recoveredCurrentTime >= 1.45);
    assert.equal(result.finalStatus, 'playing');
  });

  test('fullscreen (F), stage fullscreen (S), cinema mode, and Auto-open companion work cleanly without overlapping Companion or flashing transport chrome on scene interactions', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><body style="margin:0;width:100vw;height:100vh"><button id="in-stage-btn" style="position:absolute;left:20%;top:35%;width:180px;height:48px">Interact</button><script>
      window.parent.postMessage({ type: 'webvideo:applied', view: 'scene', step: 0 }, '*');
    </script></body>`;
    const run = await openPlayer(t, browser, {
      files: { 'views/scene/index.html': viewHtml },
      video: manifest({
        duration_ms: 8000,
        visuals: [
          {
            id: 'v-html',
            kind: 'html',
            src: 'views/scene/index.html',
            view: 'scene',
            interactive: true,
            start_ms: 0,
            end_ms: 8000,
          },
        ],
        chapters: [
          chapter('One', 0, 4000, {
            id: 'ch-1',
            notes: [{ id: 's1', kind: 'code', label: 'Config', language: 'json', text: '{"ok":true}' }],
          }),
          chapter('Two', 4000, 8000, {
            id: 'ch-2',
            links: [{ id: 'l1', label: 'Docs', url: 'https://example.com/docs' }],
          }),
        ],
        interactions: [
          {
            id: 'reveal-chapter-spot',
            kind: 'hotspot',
            label: 'Inspect chapter two',
            start_ms: 0,
            end_ms: 8000,
            point: { x: 0.5, y: 0.5 },
            action: { reveal: { chapter: 'ch-2' } },
          },
          {
            id: 'scene-pause',
            kind: 'cta',
            label: 'Continue scene',
            start_ms: 600,
            end_ms: 1000,
            pause: 'start',
            point: { x: 0.5, y: 0.88 },
            action: { playback: 'resume' },
          },
        ],
        companion: {
          open: true,
          cues: [
            { at_ms: 150, open: true, note: 's1' },
            { at_ms: 700, open: true, link: 'l1' },
          ],
        },
      }),
    });

    const result = await run(async ({ get, play, advance, playing }) => {
      const root = get('#webvideo-root');
      const workspace = get('#wv-workspace');
      const stageCol = get('#wv-stage-col');
      const stageWrap = get('#wv-stage-wrap');
      const footer = get('#wv-footer');
      const divider = get('#wv-divider');
      const companionHost = get('#wv-companion-host');
      const fsExit = get('#wv-fs-exit');
      const closeBtn = get('.wv-close');
      const searchInput = get('.wv-search');
      const cinemaCheck = get('#wv-cinema-check');
      const autoOpenCheck = get('#wv-auto-open-companion-check');
      const isOpen = () => workspace.classList.contains('panel-open');
      const isShown = el => getComputedStyle(el).display !== 'none';
      const press = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      const overlaps = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);

      const controlsPresent = Boolean(get('#wv-fs-stage-btn')) && autoOpenCheck?.checked === true;

      // 1. Overlaid control bar (Auto-hide controls on by default) preserves open Companion without overlapping #wv-footer over #wv-companion-host
      const defaultCinemaOn = cinemaCheck.checked && root.classList.contains('wv-cinema');
      const cinemaNoOverlap = defaultCinemaOn
        && isOpen()
        && stageCol.contains(footer)
        && !overlaps(footer.getBoundingClientRect(), companionHost.getBoundingClientRect());
      cinemaCheck.click();
      advance(1);
      const canDisableAutoHide = !cinemaCheck.checked && !root.classList.contains('wv-cinema');
      cinemaCheck.click();
      advance(1);

      // Force pseudo-fullscreen fallback first so #wv-fs-exit and stage bounds are exercised
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => false });
      Object.defineProperty(document, 'webkitFullscreenEnabled', { configurable: true, get: () => false });

      // 2. Stage fullscreen (S) hides #wv-footer from 0:00 (even while paused), preserves current Companion state,
      //    and honors T / / / × / reveal and timed cues[].open when Auto-open companion is ON
      press('s');
      advance(1);
      const stageFsPreservedOpenAtZero = root.classList.contains('wv-stage-fullscreen')
        && !isShown(footer)
        && isOpen();

      // Close Companion via T while in S, then play across { at_ms: 150, open: true, snippet: 's1' } -> auto-opens Companion beside stage while #wv-footer stays hidden
      press('t');
      advance(1);
      const closedInS = !isOpen() && !isShown(footer);
      await play();
      advance(2); // t=200ms crosses 150ms
      const compRectOpen = companionHost.getBoundingClientRect();
      const autoOpenedInS = isOpen()
        && !isShown(footer)
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'notes'
        && Boolean(get('[data-note-id="s1"].wv-reveal-highlight'))
        && stageWrap.getBoundingClientRect().right <= compRectOpen.left + 8;

      divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      const resizedWiderInS = companionHost.getBoundingClientRect().width > compRectOpen.width;

      // Switch S -> F in place, close Companion manually via ×, and advance to scene-pause interaction pause at 600ms
      press('f');
      advance(1);
      closeBtn.click();
      advance(1);
      const closedManually = !isOpen();

      advance(3); // t=600ms -> hits scene-pause interaction pause at 600ms!
      const stayedIdleOnInteractionPause = !playing()
        && !isOpen()
        && root.classList.contains('wv-idle')
        && getComputedStyle(footer).pointerEvents === 'none';

      // Pointer move in the upper/middle interactive HTML iframe or on the interaction CTA does NOT wake #wv-footer
      const colRect = stageCol.getBoundingClientRect();
      const ctaRect = get('[data-interaction-id="scene-pause"] button').getBoundingClientRect();
      return {
        controlsPresent,
        cinemaNoOverlap: cinemaNoOverlap && canDisableAutoHide,
        stageFsPreservedOpenAtZero,
        closedInS,
        autoOpenedInS,
        resizedWiderInS,
        closedManually,
        stayedIdleOnInteractionPause,
        colRect: { left: colRect.left, top: colRect.top, right: colRect.right, bottom: colRect.bottom, width: colRect.width, height: colRect.height },
        ctaPoint: { x: ctaRect.left + ctaRect.width / 2, y: ctaRect.top + ctaRect.height / 2 },
      };
    });

    // Real Chromium mouse movement over interactive HTML iframe and stage CTA must NOT wake #wv-footer,
    // while moving into the bottom 64px reveal strip over the 16:9 interactive iframe MUST wake #wv-footer
    await run.move(result.colRect.left + result.colRect.width * 0.25, result.colRect.top + result.colRect.height * 0.38);
    await run.move(result.ctaPoint.x, result.ctaPoint.y);
    const stillIdleDuringSceneInteraction = await run(({ get }) => get('#webvideo-root').classList.contains('wv-idle'));

    await run.move(result.colRect.left + result.colRect.width * 0.5, result.colRect.bottom - 16);
    const afterWake = await run(async ({ get, advance }) => {
      const root = get('#webvideo-root');
      const workspace = get('#wv-workspace');
      const footer = get('#wv-footer');
      const fsExit = get('#wv-fs-exit');
      const closeBtn = get('.wv-close');
      const autoOpenCheck = get('#wv-auto-open-companion-check');
      const isOpen = () => workspace.classList.contains('panel-open');
      const press = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

      const wokeOnBottomHover = !root.classList.contains('wv-idle')
        && getComputedStyle(footer).pointerEvents !== 'none';

      // Resume past the 600ms interaction pause via Space (without clicking the CTA) -> crossing { at_ms: 700, open: true, link: 'l1' } auto-opens Companion!
      press(' ');
      advance(2); // 600ms -> 800ms crosses 700ms
      const autoOpenedAfterSpaceResume = isOpen()
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'links'
        && Boolean(get('[data-link-id="l1"].wv-reveal-highlight'));

      // Close and verify explicit stage reveal hotspot ({ kind: 'reveal', chapter: 'ch-2' }) opens Companion to ch-2
      closeBtn.click();
      get('[data-interaction-id="reveal-chapter-spot"] button').click();
      advance(1);
      const revealedChapterCard = isOpen()
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'chapters'
        && Boolean(get('[data-chapter-id="ch-2"].wv-reveal-highlight'));

      // Uncheck Auto-open companion -> persists false to webvideo:prefs
      autoOpenCheck.click();
      const storedAutoOpen = JSON.parse(localStorage.getItem('webvideo:prefs') || '{}').autoOpenCompanion;
      fsExit.click();

      return {
        wokeOnBottomHover,
        autoOpenedAfterSpaceResume,
        revealedChapterCard,
        storedAutoOpen,
      };
    });

    const { colRect: _colRect, ctaPoint: _ctaPoint, ...initialChecks } = result;
    assert.deepEqual({ ...initialChecks, stillIdleDuringSceneInteraction, ...afterWake }, {
      controlsPresent: true,
      cinemaNoOverlap: true,
      stageFsPreservedOpenAtZero: true,
      closedInS: true,
      autoOpenedInS: true,
      resizedWiderInS: true,
      closedManually: true,
      stayedIdleOnInteractionPause: true,
      stillIdleDuringSceneInteraction: true,
      wokeOnBottomHover: true,
      autoOpenedAfterSpaceResume: true,
      revealedChapterCard: true,
      storedAutoOpen: false,
    });

    // Reload at exact cue boundary (?panel=0&t=0.15 -> initialMs=150ms matching { at_ms: 150, open: true, snippet: 's1' }):
    // initial render keeps Companion closed while pre-staging s1, and starting first playback fires the boundary cue at 150ms!
    await run.reload('panel=0&t=0.15');
    const boundaryAutoOpen = await run(async ({ get, play }) => {
      const workspace = get('#wv-workspace');
      const autoOpenCheck = get('#wv-auto-open-companion-check');
      autoOpenCheck.click(); // re-enable Auto-open companion (true)
      const closedAndStagedBeforePlay = !workspace.classList.contains('panel-open')
        && Boolean(get('[data-note-id="s1"].wv-reveal-highlight'));
      await play();
      const openedAtInitialBoundaryOnPlay = workspace.classList.contains('panel-open')
        && Boolean(get('[data-note-id="s1"].wv-reveal-highlight'));
      autoOpenCheck.click(); // disable again for next reload check
      return { closedAndStagedBeforePlay, openedAtInitialBoundaryOnPlay };
    });
    assert.deepEqual(boundaryAutoOpen, {
      closedAndStagedBeforePlay: true,
      openedAtInitialBoundaryOnPlay: true,
    });

    // Reload with Auto-open companion persisted as false -> suppresses manifest.companion.open: true and cues[].open: true while explicit reveal works
    await run.reload('');
    const afterReload = await run(async ({ get, play, advance }) => {
      const workspace = get('#wv-workspace');
      const autoOpenUnchecked = !get('#wv-auto-open-companion-check').checked;
      const suppressedInitialOpen = !workspace.classList.contains('panel-open');
      await play();
      advance(2); // crosses { at_ms: 150, open: true, note: 's1' }
      const suppressedCueOpen = !workspace.classList.contains('panel-open')
        && Boolean(get('[data-note-id="s1"].wv-reveal-highlight'));
      get('[data-interaction-id="reveal-chapter-spot"] button').click();
      const explicitRevealOpened = workspace.classList.contains('panel-open');
      return { autoOpenUnchecked, suppressedInitialOpen, suppressedCueOpen, explicitRevealOpened };
    });
    assert.deepEqual(afterReload, {
      autoOpenUnchecked: true,
      suppressedInitialOpen: true,
      suppressedCueOpen: true,
      explicitRevealOpened: true,
    });
  });

  test('Companion surface modes (controls=hidden / panel=none), card deep-links, host setPanel/reveal API, and interaction-pause music stop work end-to-end', async t => {
    const video = manifest({
      duration_ms: 5000,
      audio: [music({ duration_ms: 2000, continue_on_pause: true })],
      chapters: [
        chapter('One', 0, 2500, {
          id: 'ch-1',
          notes: [{ id: 's1', kind: 'code', label: 'Config', language: 'json', text: '{"env":"prod"}' }],
        }),
        chapter('Two', 2500, 5000, {
          id: 'ch-2',
          links: [{ id: 'l1', label: 'Docs', url: 'https://example.com/docs' }],
        }),
      ],
      interactions: [
        {
          id: 'pure-reveal',
          kind: 'hotspot',
          label: 'Inspect link',
          start_ms: 0,
          end_ms: 5000,
          point: { x: 0.3, y: 0.4 },
          action: { reveal: { link: 'l1' } },
        },
        {
          id: 'mixed-cta',
          kind: 'cta',
          label: 'Jump & inspect',
          start_ms: 400,
          end_ms: 700,
          pause: 'end',
          point: { x: 0.5, y: 0.8 },
          action: { seek: { at_ms: 900 }, reveal: { note: 's1' } },
        },
        {
          id: 'stop-music-cta',
          kind: 'cta',
          label: 'Hold silently',
          start_ms: 1000,
          end_ms: 1400,
          pause: 'start',
          point: { x: 0.7, y: 0.8 },
          action: { playback: 'pause' },
        },
      ],
      companion: {
        open: true,
        note: 's1',
        cues: [{ at_ms: 150, link: 'l1' }],
      },
    });
    const run = await openPlayer(t, browser, {
      video,
      audioSeconds: 2,
      embed: 'controls="hidden"',
    });

    // 1. controls="hidden" defaults panel to none: suppresses pure reveal hotspot, strips reveal from mixed CTA while keeping seek, and ignores T/host.setPanel/host.reveal
    const chromeless = await run(async ({ get, play, advance, host, until }) => {
      const workspace = get('#wv-workspace');
      const press = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      const pureSuppressed = get('[data-interaction-id="pure-reveal"]') === null;
      const closedOnLoad = !workspace.classList.contains('panel-open') && get('#wv-footer').hidden;
      press('t');
      press('/');
      host.setPanel(true);
      host.reveal({ note: 's1' });
      await play();
      advance(8); // pauses at mixed-cta end (699ms)
      await until(() => host.state.status === 'paused');
      const stayedClosedBeforeClick = !workspace.classList.contains('panel-open');
      get('[data-interaction-id="mixed-cta"] button').click();
      await until(() => host.state.elapsedMs >= 900);
      const soughtWithoutCompanion = !workspace.classList.contains('panel-open');
      return { pureSuppressed, closedOnLoad, stayedClosedBeforeClick, soughtWithoutCompanion };
    });
    assert.deepEqual(chromeless, {
      pureSuppressed: true,
      closedOnLoad: true,
      stayedClosedBeforeClick: true,
      soughtWithoutCompanion: true,
    });

    // 2. Deep-linking via note="s1" attribute opens Companion directly to s1 (and Share URL preserves note=s1), host.reveal/setPanel control it, and pause action stops continue_on_pause music from an interaction pause
    const interactive = await run(async ({ get, play, advance, host, until, audio }) => {
      window.events.length = 0;
      host.removeAttribute('controls');
      host.setAttribute('note', 's1');
      await until(() => window.events.some(e => e.name === 'ready'));
      const frameWin = host.shadowRoot.querySelector('iframe').contentWindow;
      const q = sel => frameWin.document.querySelector(sel);
      const workspace = q('#wv-workspace');
      const openedToSnippet = workspace.classList.contains('panel-open')
        && q('.wv-tab[aria-selected="true"]')?.dataset.tab === 'notes'
        && Boolean(q('[data-note-id="s1"].wv-reveal-highlight'));

      q('#wv-share-btn').click();
      const sharedUrl = new URL(q('#wv-share-url').value);
      const shareIncludesSnippet = sharedUrl.searchParams.get('panel') === '1'
        && sharedUrl.searchParams.get('note') === 's1';
      q('#wv-share-btn').click();

      host.setPanel(false);
      await until(() => !workspace.classList.contains('panel-open'));
      host.reveal({ chapter: 'ch-2' });
      await until(() => workspace.classList.contains('panel-open') && Boolean(q('[data-chapter-id="ch-2"].wv-reveal-highlight')));
      const hostRevealedChapter = q('.wv-tab[aria-selected="true"]')?.dataset.tab === 'chapters';
      return {
        openedToSnippet,
        shareIncludesSnippet,
        hostRevealedChapter,
      };
    });
    assert.deepEqual(interactive, {
      openedToSnippet: true,
      shareIncludesSnippet: true,
      hostRevealedChapter: true,
    });

    // 3. Standalone reload with ?link=l1 opens Companion to Links, and activating { kind: 'pause' } from an interaction pause stops continue_on_pause music
    const runStandalone = await openPlayer(t, browser, {
      video,
      audioSeconds: 2,
      query: 'link=l1&t=0.95',
    });
    const pauseMusicResult = await runStandalone(async ({ get, play, advance, playing, audio }) => {
      const openedToLink = get('#wv-workspace').classList.contains('panel-open')
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'links'
        && Boolean(get('[data-link-id="l1"].wv-reveal-highlight'));
      await play();
      advance(2); // pauses at stop-music-cta start (1000ms)
      const pausedAtInteraction = !playing();
      const stopsDuringInteractionPause = audio.stops;
      get('[data-interaction-id="stop-music-cta"] button').click();
      const stopsAfterUserPauseAction = audio.stops;
      return {
        openedToLink,
        pausedAtInteraction,
        musicContinuedOnInteractionPause: stopsDuringInteractionPause === 0 && audio.starts.length >= 1,
        musicStoppedOnPauseAction: stopsAfterUserPauseAction > stopsDuringInteractionPause,
      };
    });
    assert.deepEqual(pauseMusicResult, {
      openedToLink: true,
      pausedAtInteraction: true,
      musicContinuedOnInteractionPause: true,
      musicStoppedOnPauseAction: true,
    });
  });

  test('direct-mount controller API, stage <a target=_blank> link handoff, cue boundary target separation, and contained Companion scrolling work end-to-end', async t => {
    const video = manifest({
      duration_ms: 6000,
      chapters: [
        chapter('Intro', 0, 2400, {
          id: 'ch-1',
          transcript: [{
            id: 'tr-1',
            start_ms: 100,
            end_ms: 900,
            text: 'searchable alpha beta gamma',
            words: [{ text: 'searchable', start_ms: 100, end_ms: 400 }],
          }],
          notes: [
            { id: 's-top', kind: 'code', label: 'Top note', language: 'json', text: '{\n  "line": 1\n}\n'.repeat(18) },
            { id: 's-bottom', kind: 'code', label: 'Bottom note', language: 'json', text: '{\n  "bottom": true\n}\n'.repeat(18) },
          ],
        }),
        chapter('Docs', 2400, 6000, {
          id: 'ch-2',
          links: [{ id: 'doc', label: 'Specification', url: 'https://example.com/spec' }],
        }),
      ],
      interactions: [
        {
          id: 'active-seek-to-cue',
          kind: 'hotspot',
          label: 'Jump to cue while playing',
          start_ms: 0,
          end_ms: 2000,
          point: { x: 0.3, y: 0.4 },
          action: { seek: { at_ms: 2400 } },
        },
        {
          id: 'stage-link-cta',
          kind: 'cta',
          label: 'Open external spec',
          start_ms: 3000,
          end_ms: 4000,
          pause: 'start',
          point: { x: 0.5, y: 0.8 },
          action: { url: 'https://example.com/stage-link' },
        },
      ],
      companion: {
        open: false,
        cues: [
          { at_ms: 500, note: 's-top' },
          { at_ms: 2400, open: true, link: 'doc' },
          { at_ms: 4500, note: 's-bottom' },
        ],
      },
    });

    // 1. Load at boundary with explicit ?t=2.4&tab=notes: keeps tab=notes & closed before play, and opens on first play without overwriting tab=notes
    const run = await openPlayer(t, browser, {
      video,
      query: 't=2.4&tab=notes',
    });
    const boundaryTabResult = await run(async ({ get, play }) => {
      const root = get('#webvideo-root');
      const ctrl = await window.__webvideoReady;
      const stateEvents = [];
      const linkEvents = [];
      let allEventsBubblingComposed = true;
      root.addEventListener('webvideo:state', e => {
        if (!e.bubbles || !e.composed) allEventsBubblingComposed = false;
        stateEvents.push(e.detail);
      });
      root.addEventListener('webvideo:link', e => {
        if (!e.bubbles || !e.composed) allEventsBubblingComposed = false;
        linkEvents.push(e.detail);
        e.preventDefault();
      });

      const closedOnLoadWithExplicitTab = !ctrl.getState().panelOpen
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'notes';
      await play();
      const openedAtBoundaryKeepingExplicitTab = ctrl.getState().panelOpen
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'notes'
        && stateEvents.some(s => s.panelOpen === true)
        && allEventsBubblingComposed;

      return { closedOnLoadWithExplicitTab, openedAtBoundaryKeepingExplicitTab };
    });
    assert.deepEqual(boundaryTabResult, {
      closedOnLoadWithExplicitTab: true,
      openedAtBoundaryKeepingExplicitTab: true,
    });

    // 2. Load at boundary with explicit ?t=2.4&panel=0&note=s-top: stays closed with s-top selected, and opens on play keeping s-top
    await run.reload('t=2.4&panel=0&note=s-top');
    const boundarySnippetResult = await run(async ({ get, play }) => {
      const ctrl = await window.__webvideoReady;
      const closedBeforePlay = !ctrl.getState().panelOpen
        && Boolean(get('[data-note-id="s-top"].wv-reveal-highlight'));
      await play();
      const openedKeepingSnippet = ctrl.getState().panelOpen
        && Boolean(get('[data-note-id="s-top"].wv-reveal-highlight'));
      return { closedBeforePlay, openedKeepingSnippet };
    });
    assert.deepEqual(boundarySnippetResult, {
      closedBeforePlay: true,
      openedKeepingSnippet: true,
    });

    // 3. Active stage seek to exact cue stays closed; manual tab + active search do not block seek target sync;
    //    Companion chapter jump preserves boundary open eligibility; stage link renders <a target="_blank"> & emits cancelable webvideo:link;
    //    direct-mount pauseReason, setAutoOpenCompanion, getShareUrl, and container-scoped .wv-body scrolling all work
    await run.reload('');
    const fullParityResult = await run(async ({ get, play, advance, until }) => {
      const root = get('#webvideo-root');
      const workspace = get('#wv-workspace');
      const body = get('.wv-body');
      const searchInput = get('.wv-search');
      const ctrl = await window.__webvideoReady;
      const stateEvents = [];
      const linkEvents = [];
      root.addEventListener('webvideo:state', e => stateEvents.push(e.detail));
      root.addEventListener('webvideo:link', e => {
        linkEvents.push(e.detail);
        e.preventDefault();
      });

      // Programmatic fallback tab adjustment (userInitiated: false, open: false) + manual tab click + active search query
      ctrl.reveal({ tab: 'chapters' }, { open: false, userInitiated: false });
      get('.wv-tab[data-tab="chapters"]').click();
      searchInput.value = 'Specification';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));

      // Timeline seek while paused to 2400ms resolves target (links / doc) in background while preserving active search query!
      ctrl.seek(2400);
      const resolvedAfterManualTabAndSearch = !ctrl.getState().panelOpen
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'links'
        && Boolean(get('[data-link-id="doc"].wv-reveal-highlight'))
        && searchInput.value === 'Specification';

      // Clear search, seek back to 100ms, start playing, and trigger active stage seek hotspot to 2400ms -> stays closed!
      searchInput.value = '';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      ctrl.seek(100);
      await play();
      advance(1);
      get('[data-interaction-id="active-seek-to-cue"] button').click();
      const stayedClosedOnActiveStageSeek = ctrl.isPlaying()
        && !ctrl.getState().panelOpen
        && get('.wv-tab[aria-selected="true"]')?.dataset.tab === 'links'
        && Boolean(get('[data-link-id="doc"].wv-reveal-highlight'));

      // Advance into 3000ms interaction pause -> pauseReason === 'interaction'; stage link is a real <a target="_blank" rel="noopener noreferrer">
      advance(7); // 2400 -> 3000ms pauses at stage-link-cta
      const pausedForInteraction = ctrl.getState().status === 'paused'
        && ctrl.getState().pauseReason === 'interaction'
        && ctrl.getPauseReason() === 'interaction';
      const linkTrigger = get('[data-interaction-id="stage-link-cta"] .wv-inter-cta');
      const stageLinkIsAnchor = linkTrigger?.tagName === 'A'
        && linkTrigger.getAttribute('target') === '_blank'
        && linkTrigger.getAttribute('rel') === 'noopener noreferrer'
        && linkTrigger.getAttribute('href') === 'https://example.com/stage-link';

      // Click stage link -> transitions pauseReason to 'user' and fires cancelable webvideo:link on #webvideo-root
      linkTrigger.click();
      const transitionedToUserPause = ctrl.getState().pauseReason === 'user'
        && linkEvents.length === 1
        && linkEvents[0].source === 'stage'
        && linkEvents[0].url === 'https://example.com/stage-link';

      // Companion-originated chapter jump to ch-2 (2400ms) while paused -> close Companion -> play() still fires 2400ms boundary open!
      ctrl.setPanel(true);
      get('.wv-tab[data-tab="chapters"]').click();
      get('[data-chapter-id="ch-2"] .wv-chapter-head').click();
      ctrl.setPanel(false);
      await play();
      const openedAfterCompanionChapterJump = ctrl.getState().panelOpen;

      // Container-scoped scrolling on reveal('s-bottom') scrolls .wv-body without displacing #wv-workspace or window
      ctrl.pause();
      ctrl.reveal({ note: 's-bottom' });
      await until(() => body.scrollTop > 0);
      const bodyScrolledWithoutOuterShift = body.scrollTop > 0
        && workspace.scrollTop === 0
        && window.scrollY === 0;

      // Contextual getShareUrl() & setAutoOpenCompanion() sync
      const sharedHref = ctrl.getShareUrl();
      const sharedParams = new URL(sharedHref).searchParams;
      const sharePreservedContext = sharedParams.get('panel') === '1'
        && sharedParams.get('note') === 's-bottom'
        && sharedParams.get('t') === '2.4';
      ctrl.setAutoOpenCompanion(false);
      const syncedAutoOpenOff = !ctrl.getState().autoOpenCompanion
        && !get('#wv-auto-open-companion-check').checked
        && stateEvents.some(s => s.autoOpenCompanion === false);

      return {
        resolvedAfterManualTabAndSearch,
        stayedClosedOnActiveStageSeek,
        pausedForInteraction,
        stageLinkIsAnchor,
        transitionedToUserPause,
        openedAfterCompanionChapterJump,
        bodyScrolledWithoutOuterShift,
        sharePreservedContext,
        syncedAutoOpenOff,
      };
    });
    assert.deepEqual(fullParityResult, {
      resolvedAfterManualTabAndSearch: true,
      stayedClosedOnActiveStageSeek: true,
      pausedForInteraction: true,
      stageLinkIsAnchor: true,
      transitionedToUserPause: true,
      openedAfterCompanionChapterJump: true,
      bodyScrolledWithoutOuterShift: true,
      sharePreservedContext: true,
      syncedAutoOpenOff: true,
    });

    // 4. ?panel=none hides the "Open companion" row in the Share popover
    await run.reload('panel=none');
    const panelNoneShareRowHidden = await run(({ get }) => Boolean(get('#wv-share-panel')?.closest('label')?.hidden));
    assert.equal(panelNoneShareRowHidden, true);
  });

  test('rAF stalls during embedded video + Web Audio playback stay monotonic without backward seeks or audio restarts', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [{ id: 'v', kind: 'video', src: 'clip.webm', start_ms: 0, end_ms: 4000, muted: true }],
        audio: [
          { id: 'speech', kind: 'speech', src: 'bed.wav', start_ms: 0, end_ms: 900, duration_ms: 900 },
          music({ id: 'bgm', duration_ms: 4000 }),
        ],
      }),
      files: { 'clip.webm': makeTestWebm(4) },
      embed: '',
      audioSeconds: 2,
      realClock: true,
    });
    const result = await run(async ({ host, win, get, until, play, audio }) => {
      const ctrl = await win.__webvideoReady;
      const vid = get('video');
      await play();
      await until(() => !vid.paused && vid.readyState >= 3 && vid.currentTime > 0.05 && audio.starts.length >= 2);

      const startsBeforeStall = audio.starts.length;
      const stopsBeforeStall = audio.stops;
      const seekingTimes = [];
      vid.addEventListener('seeking', () => seekingTimes.push(vid.currentTime));

      const elapsedSamples = [ctrl.getElapsedMs()];
      const origRaf = win.requestAnimationFrame.bind(win);
      const origCancel = win.cancelAnimationFrame.bind(win);
      let stalled = true;
      let queued = new Map();
      let nextId = 1;
      win.requestAnimationFrame = fn => {
        if (!stalled) return origRaf(fn);
        const id = nextId++;
        queued.set(id, fn);
        return id;
      };
      win.cancelAnimationFrame = id => {
        queued.delete(id);
        origCancel(id);
      };

      const flushQueuedRaf = () => {
        const batch = [...queued.values()];
        queued.clear();
        const now = win.performance.now();
        for (const fn of batch) fn(now);
        elapsedSamples.push(ctrl.getElapsedMs());
      };

      // Stall rAF for 600ms, deliver one throttled rAF, then stall another 700ms across speech end (900ms)
      await new Promise(r => setTimeout(r, 600));
      flushQueuedRaf();
      await new Promise(r => setTimeout(r, 700));
      stalled = false;
      flushQueuedRaf();
      await new Promise(r => setTimeout(r, 150));
      elapsedSamples.push(ctrl.getElapsedMs());

      const finalElapsedMs = ctrl.getElapsedMs();
      const finalVideoMs = vid.currentTime * 1000;
      const monotonic = elapsedSamples.every((v, i) => i === 0 || v >= elapsedSamples[i - 1]);
      return {
        monotonic,
        finalElapsedMs,
        finalVideoMs,
        driftMs: Math.abs(finalElapsedMs - finalVideoMs),
        seekingTimes,
        newAudioStarts: audio.starts.length - startsBeforeStall,
        newAudioStops: audio.stops - stopsBeforeStall,
        status: host.state.status,
      };
    });
    assert.equal(result.monotonic, true, 'elapsedMs must advance monotonically across rAF stalls');
    assert.equal(result.status, 'playing');
    assert.deepEqual(result.seekingTimes, [], 'rAF stalls must not trigger backward <video> seeks');
    assert.equal(result.newAudioStops, 0, 'Active Web Audio clips must not stop mid-clip');
    assert.equal(result.newAudioStarts, 0, 'Finished speech clip must not replay its tail');
    assert.ok(result.finalElapsedMs >= 1200, `Expected elapsedMs >= 1200, got ${result.finalElapsedMs}`);
    assert.ok(result.driftMs < 350, `Expected elapsedMs in lockstep with video, drift=${result.driftMs}ms`);
  });

  test('multi-second rAF suspension in a hidden standalone player advances pure Web Audio without tail replays', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        audio: [
          { id: 'speech-1', kind: 'speech', src: 'bed.wav', start_ms: 0, end_ms: 600, duration_ms: 600 },
          { id: 'speech-2', kind: 'speech', src: 'bed.wav', start_ms: 1000, end_ms: 2400, duration_ms: 1400 },
        ],
      }),
      audioSeconds: 2,
      realClock: true,
    });
    const result = await run(async ({ win, until, play, audio }) => {
      const ctrl = await win.__webvideoReady;
      await play();
      await until(() => audio.starts.length === 1);

      // Simulate backgrounded / occluded tab: document.hidden = true and 0 Hz rAF
      let hidden = true;
      Object.defineProperty(win.document, 'hidden', { configurable: true, get: () => hidden });
      Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
      win.document.dispatchEvent(new win.Event('visibilitychange'));

      const origRaf = win.requestAnimationFrame.bind(win);
      const origCancel = win.cancelAnimationFrame.bind(win);
      const queued = new Map();
      let nextId = 1;
      let suspended = true;
      win.requestAnimationFrame = fn => {
        if (!suspended) return origRaf(fn);
        const id = nextId++;
        queued.set(id, fn);
        return id;
      };
      win.cancelAnimationFrame = id => {
        queued.delete(id);
        origCancel(id);
      };

      // While rAF is completely suspended, fallback timer must keep playback advancing and start speech-2 on time
      await until(() => audio.starts.length >= 2 && ctrl.getElapsedMs() >= 1250);
      const midElapsedMs = ctrl.getElapsedMs();
      const midStarts = audio.starts.length;

      // Return to foreground: release rAF and verify elapsedMs never jumps backwards
      hidden = false;
      suspended = false;
      win.document.dispatchEvent(new win.Event('visibilitychange'));
      const batch = [...queued.values()];
      queued.clear();
      const now = win.performance.now();
      for (const fn of batch) fn(now);
      await new Promise(r => setTimeout(r, 150));

      const afterResumeElapsedMs = ctrl.getElapsedMs();
      return {
        midElapsedMs,
        afterResumeElapsedMs,
        midStarts,
        finalStarts: audio.starts.length,
        stops: audio.stops,
        playing: ctrl.isPlaying(),
      };
    });
    assert.equal(result.playing, true);
    assert.ok(result.midElapsedMs >= 1250, `Expected fallback timer to advance elapsedMs >= 1250, got ${result.midElapsedMs}`);
    assert.ok(result.afterResumeElapsedMs >= result.midElapsedMs, 'Returning to tab must not seek elapsedMs backwards');
    assert.equal(result.midStarts, 2, 'speech-1 must not replay its tail and speech-2 must start on time');
    assert.equal(result.finalStarts, 2, 'Returning to tab must not restart speech-2');
    assert.equal(result.stops, 0, 'Active Web Audio clips must not be stopped during rAF suspension');
  });

  test('cut jumps, Companion cues, auto-pausing interactions, rate changes, and end boundary remain deterministic under suspended rAF', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        chapters: [
          chapter('One', 0, 1000, { notes: [{ id: 's1', kind: 'code', text: 'demo()' }] }),
          chapter('Two', 2000, 3000),
        ],
        cuts: [cut([0, 450], [2000, 2700])],
        companion: { open: false, cues: [{ at_ms: 200, open: true, note: 's1' }] },
        interactions: [button('gate', 2200, 2400, { playback: 'resume' }, 'start')],
      }),
      embed: 'cut="cut"',
      realClock: true,
    });
    const result = await run(async ({ host, win, get, until, play }) => {
      const ctrl = await win.__webvideoReady;
      await play();

      // Suspend rAF completely (0 Hz) right after playback begins
      win.requestAnimationFrame = () => 1;
      win.cancelAnimationFrame = () => {};

      // Change rate to 1.5x mid-playback before cut jump, then let fallback timer cross cue (200ms), cut (450->2000ms), and interaction pause (2200ms)
      ctrl.setRate(1.5);
      await until(() => host.state.status === 'paused' && host.state.pauseReason === 'interaction');
      const atPause = {
        elapsedMs: host.state.elapsedMs,
        panelOpen: get('#wv-workspace').classList.contains('panel-open'),
        snippetHighlighted: Boolean(get('[data-note-id="s1"].wv-reveal-highlight')),
      };

      // Resume from interaction while rAF remains suspended -> reaches cut end (2700ms) cleanly
      get('[data-interaction-id="gate"] button').click();
      await until(() => window.events.some(e => e.name === 'ended'));
      const endedEvent = window.events.find(e => e.name === 'ended');
      return {
        atPause,
        endedElapsedMs: endedEvent?.elapsedMs,
        finalStatus: host.state.status,
      };
    });
    assert.deepEqual(result.atPause, {
      elapsedMs: 2200,
      panelOpen: true,
      snippetHighlighted: true,
    });
    assert.equal(result.endedElapsedMs, 2700);
    assert.equal(result.finalStatus, 'paused');
  });

  test('DOM-targeted cursor waypoints and arrow draw_ms/flow render deterministically in Chromium', async t => {
    const appHtml = `<!doctype html><meta charset="utf-8"><style>
      html,body{margin:0;width:100%;height:100%;background:#0f172a;position:relative;overflow:hidden}
      #deploy-btn{position:absolute;left:70%;top:60%;width:16%;height:10%;background:#1e293b}
      #api-gateway{position:absolute;left:12%;top:25%;width:12%;height:12%;background:#1e293b}
      #db-primary{position:absolute;left:76%;top:25%;width:12%;height:12%;background:#1e293b}
    </style><body>
      <button id="deploy-btn">Deploy</button>
      <div id="api-gateway">API</div>
      <div id="db-primary">DB</div>
      <script>
        window.addEventListener('message', e => {
          const msg = e.data;
          if (!msg) return;
          if (msg.type === 'webvideo:step') {
            window.parent.postMessage({ type: 'webvideo:applied', view: msg.view, step: msg.step }, '*');
          } else if (msg.type === 'webvideo:measure') {
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 720;
            const geometry = {};
            for (const item of msg.targets || []) {
              const el = item.target.selector ? document.querySelector(item.target.selector) : null;
              if (!el) continue;
              const r = el.getBoundingClientRect();
              geometry[item.id] = {
                box: { x: r.left / vw, y: r.top / vh, width: r.width / vw, height: r.height / vh },
              };
            }
            window.parent.postMessage({
              type: 'webvideo:geometry',
              requestId: msg.requestId,
              view: msg.view,
              step: msg.step,
              geometry,
            }, '*');
          }
        });
      </script>
    </body>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [
          { id: 'app', kind: 'html', src: 'views/app/index.html', view: 'app', start_ms: 0, end_ms: 4000 },
        ],
        effects: [
          {
            id: 'cur',
            kind: 'cursor',
            visual: 'app',
            start_ms: 0,
            end_ms: 1500,
            in_ms: 0,
            out_ms: 0,
            color: '#38bdf8',
            samples: [
              { at_ms: 0, x: 0.1, y: 0.8 },
              {
                at_ms: 800,
                target: {
                  selector: '#deploy-btn',
                  box: { x: 0.15, y: 0.15, width: 0.1, height: 0.1 },
                },
                anchor: 'center',
                click: true,
                click_duration_ms: 400,
              },
            ],
          },
          {
            id: 'flow-arrow',
            kind: 'arrow',
            visual: 'app',
            start_ms: 1500,
            end_ms: 4000,
            in_ms: 0,
            out_ms: 0,
            from: { target: { selector: '#api-gateway' }, anchor: 'right' },
            to: { target: { selector: '#db-primary' }, anchor: 'left' },
            color: '#38bdf8',
            opacity: 1,
            width: 4,
            draw_ms: 600,
            flow: { style: 'dots', speed: 1, count: 3, color: '#ffffff' },
          },
        ],
      }),
      files: { 'views/app/index.html': appHtml },
    });

    const result = await run(async ({ win, get, until }) => {
      const ctrl = await win.__webvideoReady;
      const getEffectCanvas = () => get('#wv-stage-group > canvas.wv-effect-canvas');
      const alphaSum = (canvas, nx, ny, radius = 14) => {
        const ctx = canvas.getContext('2d');
        const cx = Math.round(nx * canvas.width);
        const cy = Math.round(ny * canvas.height);
        const x0 = Math.max(0, cx - radius);
        const y0 = Math.max(0, cy - radius);
        const w = Math.min(canvas.width - x0, radius * 2);
        const h = Math.min(canvas.height - y0, radius * 2);
        const data = ctx.getImageData(x0, y0, w, h).data;
        let sum = 0;
        for (let i = 3; i < data.length; i += 4) sum += data[i];
        return sum;
      };
      const canvasHash = canvas => {
        const ctx = canvas.getContext('2d');
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let h = 2166136261;
        for (let i = 0; i < data.length; i += 16) {
          h = Math.imul(h ^ data[i], 16777619);
        }
        return h >>> 0;
      };

      // Seek to cursor click on measured #deploy-btn (center at 0.78, 0.65), far from fallback box (0.20, 0.20)
      ctrl.seek(900);
      await until(() => {
        const c = getEffectCanvas();
        return c && c.width > 0 && alphaSum(c, 0.78, 0.65, 24) > 0;
      });
      const canvas = getEffectCanvas();
      const cursorAtMeasured = alphaSum(canvas, 0.78, 0.65, 24);
      const cursorAtFallback = alphaSum(canvas, 0.2, 0.2, 16);

      // Seek into arrow progressive draw (start=1500, draw_ms=600 -> at 1600ms, tip is near start, not at destination 0.76)
      ctrl.seek(1600);
      await until(() => alphaSum(canvas, 0.28, 0.31, 18) > 0);
      const arrowEarlyStart = alphaSum(canvas, 0.28, 0.31, 18);
      const arrowEarlyEnd = alphaSum(canvas, 0.74, 0.31, 12);

      // Seek after draw_ms completes: flow packets animate between 2200ms and 2500ms and are deterministic on re-seek
      ctrl.seek(2200);
      await until(() => alphaSum(canvas, 0.74, 0.31, 18) > 0);
      const hashAt2200a = canvasHash(canvas);
      const arrowFullEnd = alphaSum(canvas, 0.74, 0.31, 18);

      ctrl.seek(2500);
      await until(() => canvasHash(canvas) !== hashAt2200a);
      const hashAt2500 = canvasHash(canvas);

      ctrl.seek(2200);
      await until(() => canvasHash(canvas) === hashAt2200a);
      const hashAt2200b = canvasHash(canvas);

      return {
        cursorAtMeasured,
        cursorAtFallback,
        arrowEarlyStart,
        arrowEarlyEnd,
        arrowFullEnd,
        hashAt2200a,
        hashAt2500,
        hashAt2200b,
      };
    });

    assert.ok(result.cursorAtMeasured > 0, 'Cursor and click ripple should render at measured #deploy-btn center');
    assert.equal(result.cursorAtFallback, 0, 'Cursor should use live measured DOM geometry instead of fallback box');
    assert.ok(result.arrowEarlyStart > 0, 'Arrow shaft should begin drawing near #api-gateway during draw_ms');
    assert.equal(result.arrowEarlyEnd, 0, 'Arrow tip should not reach #db-primary early in draw_ms');
    assert.ok(result.arrowFullEnd > 0, 'Arrow should reach #db-primary after draw_ms completes');
    assert.notEqual(result.hashAt2200a, result.hashAt2500, 'Arrow flow packets should advance across master clock');
    assert.equal(result.hashAt2200a, result.hashAt2200b, 'Seeking back to the same timestamp must reproduce identical flow pixels');
  });

  test('outline, callout, and live DOM redact render deterministically with zero-flash masking in Chromium', async t => {
    const consoleHtml = `<!doctype html><meta charset="utf-8"><style>
      html,body{margin:0;width:100%;height:100%;background:#0f172a;position:relative;overflow:hidden}
      #region-box{position:absolute;left:20%;top:30%;width:24%;height:24%;background:#1e293b}
      #edge-btn{position:absolute;left:86%;top:6%;width:10%;height:8%;background:#334155}
      .api-key{position:absolute;left:52%;top:70%;width:30%;height:8%;background:#475569;color:#fff}
    </style><body>
      <div id="region-box">Region</div>
      <button id="edge-btn">Edge</button>
      <div class="api-key">sk_live_secret_12345</div>
      <script>
        window.addEventListener('message', e => {
          const msg = e.data;
          if (!msg) return;
          if (msg.type === 'webvideo:step') {
            window.parent.postMessage({ type: 'webvideo:applied', view: msg.view, step: msg.step }, '*');
          } else if (msg.type === 'webvideo:measure') {
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 720;
            const geometry = {};
            for (const item of msg.targets || []) {
              const el = item.target.selector ? document.querySelector(item.target.selector) : null;
              if (!el) continue;
              const r = el.getBoundingClientRect();
              geometry[item.id] = {
                box: { x: r.left / vw, y: r.top / vh, width: r.width / vw, height: r.height / vh },
              };
            }
            window.parent.postMessage({
              type: 'webvideo:geometry',
              requestId: msg.requestId,
              view: msg.view,
              step: msg.step,
              geometry,
            }, '*');
          }
        });
      </script>
    </body>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [
          { id: 'console', kind: 'html', src: 'views/console/index.html', view: 'console', start_ms: 0, end_ms: 4000 },
        ],
        effects: [
          {
            id: 'ol-brackets',
            kind: 'outline',
            visual: 'console',
            start_ms: 0,
            end_ms: 2000,
            in_ms: 0,
            out_ms: 0,
            target: { selector: '#region-box' },
            color: '#38bdf8',
            opacity: 1,
            width: 4,
            style: 'brackets',
            draw_ms: 500,
          },
          {
            id: 'co-edge',
            kind: 'callout',
            visual: 'console',
            start_ms: 2000,
            end_ms: 4000,
            in_ms: 0,
            out_ms: 0,
            target: { selector: '#edge-btn' },
            anchor: 'bottom',
            badge: '1',
            title: 'Edge action',
            text: 'Clamped cleanly inside the stage.',
            placement: 'auto',
          },
          {
            id: 'rd-live',
            kind: 'redact',
            visual: 'console',
            start_ms: 0,
            end_ms: 2500,
            targets: [
              {
                selector: '.api-key',
                box: { x: 0.05, y: 0.05, width: 0.2, height: 0.08 },
              },
            ],
            mode: 'blur',
            blur: 14,
            label: 'REDACTED',
          },
          {
            id: 'rd-pix-black',
            kind: 'redact',
            visual: 'console',
            start_ms: 0,
            end_ms: 2500,
            targets: [{ box: { x: 0.05, y: 0.85, width: 0.15, height: 0.06 } }],
            mode: 'pattern',
            color: '#000000',
          },
        ],
      }),
      files: { 'views/console/index.html': consoleHtml },
    });

    const result = await run(async ({ win, get, until }) => {
      const ctrl = await win.__webvideoReady;
      const getEffectCanvas = () => get('#wv-stage-group > canvas.wv-effect-canvas');
      const alphaSum = (canvas, nx, ny, radius = 14) => {
        const ctx = canvas.getContext('2d');
        const cx = Math.round(nx * canvas.width);
        const cy = Math.round(ny * canvas.height);
        const x0 = Math.max(0, cx - radius);
        const y0 = Math.max(0, cy - radius);
        const w = Math.min(canvas.width - x0, radius * 2);
        const h = Math.min(canvas.height - y0, radius * 2);
        const data = ctx.getImageData(x0, y0, w, h).data;
        let sum = 0;
        for (let i = 3; i < data.length; i += 4) sum += data[i];
        return sum;
      };

      // 1. Seek to 600ms (after outline draw_ms=500) -> outline brackets around #region-box (0.20..0.44, 0.30..0.54) with undimmed interior
      ctrl.seek(600);
      await until(() => {
        const c = getEffectCanvas();
        const rb = get('.wv-redact-box[data-effect-id="rd-live"]');
        return c && c.width > 0 && alphaSum(c, 0.2, 0.3, 20) > 0 && rb && parseFloat(rb.style.left) > 40;
      });
      const canvas = getEffectCanvas();
      const outlineCornerAlpha = alphaSum(canvas, 0.2, 0.3, 20);
      const outlineInteriorAlpha = alphaSum(canvas, 0.32, 0.42, 16);

      // 2. Verify live DOM redact box tracks .api-key (left ~51.6%, top ~69.6%), uses backdrop-filter blur, and pointer-events: none
      const rb = get('.wv-redact-box[data-effect-id="rd-live"]');
      const rbStyle = getComputedStyle(rb);
      const pix = get('.wv-redact-box[data-effect-id="rd-pix-black"]');
      const redactInfo = {
        leftPct: parseFloat(rb.style.left),
        topPct: parseFloat(rb.style.top),
        mode: rb.dataset.redactMode,
        label: rb.textContent,
        pointerEvents: rbStyle.pointerEvents,
        hasBackdropBlur: (rbStyle.backdropFilter || '').includes('blur('),
        pixelateHasBlackChannel: decodeURIComponent(pix?.style.backgroundImage || '').includes('rgb(0,0,0)'),
      };

      // 3. Seek to 2600ms -> redact is hidden (end_ms=2500), callout is visible near #edge-btn (0.91, 0.14) and clamped inside canvas
      const hashRegion = (c, nx, ny, radius = 40) => {
        const ctx = c.getContext('2d');
        const cx = Math.round(nx * c.width);
        const cy = Math.round(ny * c.height);
        const x0 = Math.max(0, cx - radius);
        const y0 = Math.max(0, cy - radius);
        const w = Math.min(c.width - x0, radius * 2);
        const h = Math.min(c.height - y0, radius * 2);
        const data = ctx.getImageData(x0, y0, w, h).data;
        let hash = 2166136261;
        for (let i = 0; i < data.length; i += 4) {
          hash = Math.imul(hash ^ data[i] ^ (data[i + 1] << 8) ^ (data[i + 2] << 16), 16777619);
        }
        return hash >>> 0;
      };
      ctrl.seek(2600);
      await until(() => {
        const layer = get('.wv-redact-layer');
        return layer && layer.style.display === 'none' && alphaSum(canvas, 0.85, 0.24, 40) > 0;
      });
      const calloutPainted = alphaSum(canvas, 0.85, 0.24, 40);
      const calloutDarkHash = hashRegion(canvas, 0.85, 0.24, 40);
      const redactHiddenAfterEnd = get('.wv-redact-layer')?.style.display === 'none';

      // 4. Switch theme while paused -> callout must repaint immediately without seeking or playing
      const themeSel = get('#wv-theme-select');
      themeSel.value = 'light';
      themeSel.dispatchEvent(new win.Event('change', { bubbles: true }));
      const calloutLightHash = hashRegion(canvas, 0.85, 0.24, 40);

      return {
        outlineCornerAlpha,
        outlineInteriorAlpha,
        redactInfo,
        calloutPainted,
        calloutDarkHash,
        calloutLightHash,
        redactHiddenAfterEnd,
      };
    });

    assert.ok(result.outlineCornerAlpha > 0, 'Outline corner brackets should paint around #region-box');
    assert.equal(result.outlineInteriorAlpha, 0, 'Outline must leave target interior 100% undimmed');
    assert.equal(result.redactInfo.mode, 'blur');
    assert.equal(result.redactInfo.label, 'REDACTED');
    assert.equal(result.redactInfo.pointerEvents, 'none');
    assert.equal(result.redactInfo.hasBackdropBlur, true);
    assert.equal(result.redactInfo.pixelateHasBlackChannel, true, 'Pixelate #000000 must preserve zero RGB channels');
    assert.ok(result.redactInfo.leftPct > 50 && result.redactInfo.leftPct < 54, `Expected measured left ~51.6%, got ${result.redactInfo.leftPct}`);
    assert.ok(result.redactInfo.topPct > 68 && result.redactInfo.topPct < 72, `Expected measured top ~69.6%, got ${result.redactInfo.topPct}`);
    assert.ok(result.calloutPainted > 0, 'Callout card and leader line should render clamped inside stage');
    assert.notEqual(result.calloutDarkHash, result.calloutLightHash, 'Switching theme while paused must repaint callout colors immediately');
    assert.equal(result.redactHiddenAfterEnd, true, 'Redact layer should hide once end_ms is reached');
  });

  test('keys HUD, dimension guides, and SVG-sampling loupe render deterministically in Chromium', async t => {
    const svgDiagram = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
      <rect width="1280" height="720" fill="#0f172a"/>
      <rect x="256" y="252" width="160" height="160" fill="#ef4444"/>
      <rect x="864" y="252" width="160" height="160" fill="#22c55e"/>
    </svg>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [
          { id: 'diag', kind: 'svg', src: 'assets/diag.svg', start_ms: 0, end_ms: 4000 },
        ],
        effects: [
          {
            id: 'hud-keys',
            kind: 'keys',
            start_ms: 0,
            end_ms: 2000,
            in_ms: 0,
            out_ms: 0,
            steps: [
              { at_ms: 0, keys: ['Cmd', 'K'], label: 'Search' },
              { at_ms: 1000, keys: ['Enter'], label: 'Confirm' },
            ],
            position: 'bottom-center',
          },
          {
            id: 'dim-box',
            kind: 'dimension',
            visual: 'diag',
            start_ms: 0,
            end_ms: 2000,
            in_ms: 0,
            out_ms: 0,
            target: { box: { x: 0.2, y: 0.35, width: 0.2, height: 0.2 } },
            axis: 'x',
            side: 'top',
            color: '#38bdf8',
            unit: 'px',
          },
          {
            id: 'svg-loupe',
            kind: 'loupe',
            visual: 'diag',
            start_ms: 2000,
            end_ms: 4000,
            in_ms: 0,
            out_ms: 0,
            points: [
              { x: 0.26, y: 0.46, dwell_ms: 500 },
              { x: 0.74, y: 0.46, dwell_ms: 500 },
            ],
            zoom: 2.5,
            shape: 'circle',
            radius: 75,
            lens_offset: { x: 0.0, y: -0.22 },
            border_color: '#38bdf8',
          },
          {
            id: 'redact-green',
            kind: 'redact',
            visual: 'diag',
            start_ms: 3800,
            end_ms: 4000,
            targets: [{ box: { x: 0.65, y: 0.32, width: 0.2, height: 0.28 } }],
            mode: 'solid',
            color: '#0f172a',
          },
        ],
      }),
      files: { 'assets/diag.svg': svgDiagram },
    });

    const result = await run(async ({ win, get, until }) => {
      const ctrl = await win.__webvideoReady;
      const getStageCanvas = () => get('#wv-stage-effects');
      const getVisualCanvas = () => get('#wv-stage-group > canvas.wv-effect-canvas');
      const samplePixel = (canvas, nx, ny) => {
        const ctx = canvas.getContext('2d');
        const x = Math.round(nx * canvas.width);
        const y = Math.round(ny * canvas.height);
        const d = ctx.getImageData(x, y, 1, 1).data;
        return { r: d[0], g: d[1], b: d[2], a: d[3] };
      };
      const alphaSum = (canvas, nx, ny, radius = 24) => {
        const ctx = canvas.getContext('2d');
        const cx = Math.round(nx * canvas.width);
        const cy = Math.round(ny * canvas.height);
        const x0 = Math.max(0, cx - radius);
        const y0 = Math.max(0, cy - radius);
        const w = Math.min(canvas.width - x0, radius * 2);
        const h = Math.min(canvas.height - y0, radius * 2);
        const data = ctx.getImageData(x0, y0, w, h).data;
        let sum = 0;
        for (let i = 3; i < data.length; i += 4) sum += data[i];
        return sum;
      };
      const hashRegion = (c, nx, ny, radius = 40) => {
        const ctx = c.getContext('2d');
        const cx = Math.round(nx * c.width);
        const cy = Math.round(ny * c.height);
        const x0 = Math.max(0, cx - radius);
        const y0 = Math.max(0, cy - radius);
        const w = Math.min(c.width - x0, radius * 2);
        const h = Math.min(c.height - y0, radius * 2);
        const data = ctx.getImageData(x0, y0, w, h).data;
        let hash = 2166136261;
        for (let i = 0; i < data.length; i += 4) {
          hash = Math.imul(hash ^ data[i] ^ (data[i + 1] << 8) ^ (data[i + 2] << 16), 16777619);
        }
        return hash >>> 0;
      };

      // 1. Seek to 300ms: keys HUD at bottom-center (~0.5, 0.90) and dimension bar above box (~0.3, 0.32)
      ctrl.seek(300);
      await until(() => {
        const sc = getStageCanvas();
        const vc = getVisualCanvas();
        return sc && vc && alphaSum(sc, 0.5, 0.9, 36) > 0 && alphaSum(vc, 0.3, 0.32, 24) > 0;
      });
      const sc = getStageCanvas();
      const vc = getVisualCanvas();
      const keysStep0Hash = hashRegion(sc, 0.5, 0.9, 48);
      const dimPainted = alphaSum(vc, 0.3, 0.32, 24);

      // 2. Switch theme while paused -> keys HUD repaints immediately
      const themeSel = get('#wv-theme-select');
      themeSel.value = 'light';
      themeSel.dispatchEvent(new win.Event('change', { bubbles: true }));
      const keysLightHash = hashRegion(sc, 0.5, 0.9, 48);
      themeSel.value = 'dark';
      themeSel.dispatchEvent(new win.Event('change', { bubbles: true }));

      // 3. Seek to 1300ms: second chord step ("Enter") updates HUD deterministically
      ctrl.seek(1300);
      await until(() => hashRegion(sc, 0.5, 0.9, 48) !== keysStep0Hash);
      const keysStep1Hash = hashRegion(sc, 0.5, 0.9, 48);

      // 4. Seek to 2200ms: loupe dwells over red square (0.26, 0.46) -> offset lens at (0.26, 0.24) samples red pixels!
      ctrl.seek(2200);
      await until(() => samplePixel(vc, 0.26, 0.24).r > 180);
      const loupeRedPx = samplePixel(vc, 0.26, 0.24);

      // 5. Seek to 3700ms: loupe dwells over green square (0.74, 0.46) -> offset lens at (0.74, 0.24) samples green pixels!
      ctrl.seek(3700);
      await until(() => samplePixel(vc, 0.74, 0.24).g > 150);
      const loupeGreenPx = samplePixel(vc, 0.74, 0.24);

      // 6. Seek to 3850ms: active redact over green square must prevent green pixels from leaking into the loupe!
      ctrl.seek(3850);
      await until(() => samplePixel(vc, 0.74, 0.24).g < 80);
      const loupeRedactedPx = samplePixel(vc, 0.74, 0.24);

      return {
        keysStep0Hash,
        keysLightHash,
        keysStep1Hash,
        dimPainted,
        loupeRedPx,
        loupeGreenPx,
        loupeRedactedPx,
      };
    });

    assert.ok(result.dimPainted > 0, 'Dimension bar and label pill should render above target box');
    assert.notEqual(result.keysStep0Hash, result.keysLightHash, 'Switching theme while paused must repaint keys HUD');
    assert.notEqual(result.keysStep0Hash, result.keysStep1Hash, 'Keys HUD should update between sequential steps');
    assert.ok(result.loupeRedPx.r > 180 && result.loupeRedPx.g < 100, `Expected magnified red pixels in offset loupe, got ${JSON.stringify(result.loupeRedPx)}`);
    assert.ok(result.loupeGreenPx.g > 150 && result.loupeGreenPx.r < 100, `Expected magnified green pixels in panned loupe, got ${JSON.stringify(result.loupeGreenPx)}`);
    assert.ok(result.loupeRedactedPx.g < 80, `Active redact must mask pixels inside loupe, got ${JSON.stringify(result.loupeRedactedPx)}`);
  });

  test('control bar shows "Paused for interaction" pill only during interaction pauses, resumes on click, collapses on compact viewports, and marks pause points on scrubber', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        chapters: [chapter('intro', 0, 2000), chapter('explore', 2000, 4000)],
        cuts: [cut([1000, 3500])],
        interactions: [
          button('pause-start', 500, 900, undefined, 'start'),
          button('pause-end', 1500, 2000, undefined, 'end'),
          button('no-pause', 2500, 2800),
        ],
      }),
      embed: '',
    });

    const result = await run(async ({ host, win, get, play, playing, advance, until }) => {
      const iframe = host.shadowRoot.querySelector('iframe');
      const pill = get('#wv-interaction-pill');
      const label = pill.querySelector('.wv-interaction-label');
      const markers = () => [...get('#wv-scrub-host').querySelectorAll('.wv-scrub-marker')].map(el => ({
        ms: Number(el.dataset.ms),
        left: el.style.left,
      }));
      const pressSpace = () => win.dispatchEvent(new win.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));

      // 1. Initial state: pill hidden; scrub bar has markers for pause:start (500ms) and pause:end (1999ms) only
      const initialHidden = pill.hidden;
      const fullMarkers = markers();

      // 2. Start playback and advance into pause-start (500ms)
      await play();
      const hiddenWhilePlaying = pill.hidden;
      advance(6); // 0 -> 600ms crosses 500ms interaction pause
      await until(() => !playing() && !pill.hidden && host.state.pauseReason === 'interaction');
      const onInteractionPause = {
        hidden: pill.hidden,
        text: pill.textContent?.trim(),
        title: pill.title,
        pauseReason: host.state.pauseReason,
      };

      // 3. Compact viewport (< 560px) collapses text label while keeping pill visible without bar overflow
      iframe.style.width = '480px';
      await until(() => win.getComputedStyle(label).display === 'none');
      const bar = get('#wv-bar');
      const compactState = {
        pillHidden: pill.hidden,
        labelDisplay: win.getComputedStyle(label).display,
        pillWidth: Math.round(pill.getBoundingClientRect().width),
        noOverflow: bar.scrollWidth <= bar.clientWidth + 1,
      };

      // 4. Click pill to resume playback -> immediately hides pill
      pill.click();
      await until(() => playing() && pill.hidden);
      const afterPillClick = { playing: playing(), hidden: pill.hidden };

      // Restore desktop width
      iframe.style.width = '';
      await until(() => win.getComputedStyle(label).display !== 'none');

      // 5. Manual Space pause (pauseReason === 'user') must NOT show the pill
      pressSpace();
      await until(() => !playing() && host.state.pauseReason === 'user');
      const onManualPause = {
        playing: playing(),
        pauseReason: host.state.pauseReason,
        hidden: pill.hidden,
      };

      // 6. Resume into pause-end (1999ms), then seek away -> seek dismisses the pill
      pressSpace();
      await until(() => playing());
      advance(16); // 500 -> 2100ms crosses 1999ms
      await until(() => !playing() && !pill.hidden && host.state.pauseReason === 'interaction');
      const onSecondInteractionPause = !pill.hidden && host.state.pauseReason === 'interaction';
      host.seek(2600);
      await until(() => pill.hidden && host.state.elapsedMs === 2600);
      const afterSeek = { hidden: pill.hidden, pauseReason: host.state.pauseReason };

      // 7. Play to ended (pauseReason === 'ended') -> pill stays hidden
      await play();
      advance(15); // 2600 -> 4100ms ended
      await until(() => !playing() && host.state.pauseReason === 'ended');
      const onEnded = { hidden: pill.hidden, pauseReason: host.state.pauseReason };

      // 8. Switching to a cut [1000, 3500] filters out 500ms and projects 1999ms to 999ms
      host.setCut('cut');
      await until(() => host.state.cutId === 'cut');
      const cutMarkers = markers();

      // 9. Clicking a scrubber pause marker jumps straight to the exact interactive pause and resumes cleanly
      const markerBtn = get('#wv-scrub-host .wv-scrub-marker');
      markerBtn.click();
      await until(() => !playing() && !pill.hidden && host.state.pauseReason === 'interaction' && host.state.elapsedMs === 1999);
      const afterMarkerClick = {
        playing: playing(),
        pillHidden: pill.hidden,
        pauseReason: host.state.pauseReason,
        elapsedMs: host.state.elapsedMs,
      };
      pill.click();
      await until(() => playing() && pill.hidden);
      advance(3); // 1999 -> 2299ms (cut display 999 -> 1299ms: 0:01 / 0:02) without re-triggering the same pause
      const afterMarkerResume = {
        playing: playing(),
        pillHidden: pill.hidden,
        timeText: get('#wv-time').textContent,
      };

      return {
        initialHidden,
        fullMarkers,
        hiddenWhilePlaying,
        onInteractionPause,
        compactState,
        afterPillClick,
        onManualPause,
        onSecondInteractionPause,
        afterSeek,
        onEnded,
        cutMarkers,
        afterMarkerClick,
        afterMarkerResume,
      };
    });

    assert.equal(result.initialHidden, true, 'pill starts hidden');
    assert.equal(result.hiddenWhilePlaying, true, 'pill stays hidden while playing');
    assert.deepEqual(result.fullMarkers, [
      { ms: 500, left: '12.5%' },
      { ms: 1999, left: '49.98%' },
    ], 'scrubber renders markers only for interactions with pause');
    assert.deepEqual(result.onInteractionPause, {
      hidden: false,
      text: 'Paused · Interact',
      title: 'Resume playback (Space)',
      pauseReason: 'interaction',
    });
    assert.equal(result.compactState.pillHidden, false, 'pill stays visible on compact viewport');
    assert.equal(result.compactState.labelDisplay, 'none', 'label collapses on <560px viewport');
    assert.ok(result.compactState.pillWidth <= 30, `compact pill should collapse to icon/dot width, got ${result.compactState.pillWidth}`);
    assert.equal(result.compactState.noOverflow, true, 'control bar does not overflow on compact viewport');
    assert.deepEqual(result.afterPillClick, { playing: true, hidden: true });
    assert.deepEqual(result.onManualPause, { playing: false, pauseReason: 'user', hidden: true });
    assert.equal(result.onSecondInteractionPause, true, 'pill appears on pause:end interaction');
    assert.deepEqual(result.afterSeek, { hidden: true, pauseReason: 'user' });
    assert.deepEqual(result.onEnded, { hidden: true, pauseReason: 'ended' });
    assert.deepEqual(result.cutMarkers, [
      { ms: 999, left: '39.96%' },
    ], 'cut filters excluded pauses and projects included pause timestamps');
    assert.deepEqual(result.afterMarkerClick, {
      playing: false,
      pillHidden: false,
      pauseReason: 'interaction',
      elapsedMs: 1999,
    });
    assert.deepEqual(result.afterMarkerResume, {
      playing: true,
      pillHidden: true,
      timeText: '0:01 / 0:02',
    });
  });

  test('scrubber pause markers include nested kind:webvideo interaction pauses across cuts, playback rates, and repeated segments', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        visuals: [
          subvideo({
            id: 'nested',
            src: 'child.json',
            start_ms: 0,
            end_ms: 6000,
            cut: 'child-cut',
            segments: [
              { start_ms: 1000, end_ms: 2500, trim_start_ms: 0, rate: 2 },
              { start_ms: 3500, end_ms: 5000, trim_start_ms: 0, rate: 2 },
            ],
          }),
        ],
      }),
      files: {
        'child.json': JSON.stringify(manifest({
          duration_ms: 4000,
          cuts: [{ ...cut([1000, 3000]), id: 'child-cut' }],
          interactions: [
            button('excluded-child', 200, 500, undefined, 'start'),
            button('nested-pause', 1800, 2200, undefined, 'start'),
          ],
        })),
      },
      embed: '',
    });

    const result = await run(async ({ host, get, playing, advance, until }) => {
      const pill = get('#wv-interaction-pill');
      // Child cut [1000, 3000] maps child 1800ms -> cut time 800ms -> at 2x rate = 400ms into each segment:
      // Segment 1 [1000, 2500] -> parent 1400ms; Segment 2 [3500, 5000] -> parent 3900ms
      await until(() => get('#wv-scrub-host').querySelectorAll('.wv-scrub-marker').length === 2);
      const markers = [...get('#wv-scrub-host').querySelectorAll('.wv-scrub-marker')].map(el => ({
        ms: Number(el.dataset.ms),
        left: el.style.left,
      }));

      // Click second nested marker (3900ms) -> lands in interactive pause at 3900ms and resumes cleanly forward
      get('#wv-scrub-host').querySelectorAll('.wv-scrub-marker')[1].click();
      await until(() => !playing() && !pill.hidden && host.state.pauseReason === 'interaction' && host.state.elapsedMs === 3900);
      const onMarkerClick = {
        playing: playing(),
        pillHidden: pill.hidden,
        pauseReason: host.state.pauseReason,
        elapsedMs: host.state.elapsedMs,
      };

      pill.click();
      await until(() => playing() && pill.hidden);
      advance(3); // 3900 -> 4200ms without re-triggering the nested pause
      const afterResume = {
        playing: playing(),
        pillHidden: pill.hidden,
        timeText: get('#wv-time').textContent,
      };
      return { markers, onMarkerClick, afterResume };
    });

    assert.deepEqual(result.markers, [
      { ms: 1400, left: '23.33%' },
      { ms: 3900, left: '65%' },
    ]);
    assert.deepEqual(result.onMarkerClick, {
      playing: false,
      pillHidden: false,
      pauseReason: 'interaction',
      elapsedMs: 3900,
    });
    assert.deepEqual(result.afterResume, {
      playing: true,
      pillHidden: true,
      timeText: '0:04 / 0:06',
    });
  });

  test('Notes tab renders prose note cards alongside code blocks, and Chapters tab marks interactive chapters with nested jump chips', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 8000,
        visuals: [
          ...manifest().visuals,
          { id: 'probe', kind: 'html', src: 'probe.html', title: 'Wind Tunnel Probe', start_ms: 1500, end_ms: 3500 },
          { id: 'locked-hud', kind: 'html', src: 'probe.html', title: 'Locked HUD', start_ms: 4000, end_ms: 6000, interactive_on_pause: false },
          { id: 'default-html', kind: 'html', src: 'probe.html', title: 'Default Interactive Stage', start_ms: 6000, end_ms: 8000 },
        ],
        chapters: [
          chapter('intro', 0, 1500, {
            title: 'Cold Open',
            notes: [{ id: 'note-1', kind: 'note', label: 'Field note', text: 'Autumn rut observation\nLine two' }],
          }),
          chapter('lab', 1500, 4000, {
            title: 'Aerodynamics Lab',
            notes: [{ id: 'code-1', kind: 'code', label: 'Flow grid', language: 'json', text: '{"mach":2}' }],
          }),
          chapter('outro', 4000, 6000, { title: 'Outro' }),
          chapter('sandbox', 6000, 8000, { title: 'Sandbox' }),
        ],
        cuts: [{ id: 'mid-hotspot', label: 'Mid Hotspot', segments: [{ start_ms: 3300, end_ms: 5000 }] }],
        companion: {
          open: true,
          tab: 'notes',
          cues: [{ at_ms: 1800, tab: 'notes' }],
        },
        interactions: [
          { id: 'done-probe', kind: 'cta', label: 'Done playing →', start_ms: 2200, end_ms: 2600, pause: 'start', action: { playback: 'resume' } },
          { id: 'pause-self-reveal', kind: 'hotspot', label: 'Lab overview', point: { x: 0.2, y: 0.2 }, start_ms: 2800, end_ms: 3000, pause: 'start', action: { reveal: { chapter: 'lab' } } },
          { id: 'hs-tip', kind: 'hotspot', label: 'Inspect shockcone', point: { x: 0.5, y: 0.5 }, start_ms: 3100, end_ms: 3700, action: { reveal: { note: 'note-1' } } },
          { id: 'passive-link', kind: 'cta', label: 'Read docs ↗', start_ms: 4500, end_ms: 5500, action: { url: 'https://example.com' } },
        ],
      }),
      files: {
        'probe.html': '<!doctype html><script>addEventListener("message",e=>{if(e.data?.type==="webvideo:step")parent.postMessage({type:"webvideo:applied"},"*")})</script>',
      },
      embed: 'panel="1" tab="notes"',
    });

    const result = await run(async ({ host, get, playing, until }) => {
      const notesTabBtn = get('.wv-tab[data-tab="notes"]');
      const notesTabText = notesTabBtn?.textContent;
      const noteText = get('[data-note-id="note-1"] .wv-note-text')?.textContent;
      const codeText = get('[data-note-id="code-1"] .wv-note-code')?.textContent;

      // Switch to Chapters tab and inspect interactive badges + nested jump chips (and zero duplicate reveal chip for pause-self-reveal)
      get('.wv-tab[data-tab="chapters"]').click();
      const chapterSummary = [...get('.wv-body').querySelectorAll('.wv-chapter')].map(el => ({
        id: el.dataset.chapterId,
        badge: el.querySelector('.wv-chapter-interactive-badge')?.textContent ?? null,
        chips: [...el.querySelectorAll('.wv-interaction-chip')].map(c => ({
          label: c.querySelector('.wv-interaction-chip-label')?.textContent,
          time: c.querySelector('.wv-interaction-chip-time')?.textContent,
          kind: c.dataset.interactionKind,
        })),
        revealSceneChips: [...el.querySelectorAll('.wv-scene-chip')].length,
      }));

      // Clicking the scheduled pause chip jumps directly into interactive pause at 2200ms WITHOUT kicking Companion off the Chapters tab
      const pauseChip = get('[data-chapter-id="lab"] .wv-interaction-chip[data-interaction-kind="pause"]');
      pauseChip.click();
      await until(() => !playing() && host.state.pauseReason === 'interaction' && host.state.elapsedMs === 2200);
      const pausedAtChip = {
        elapsedMs: host.state.elapsedMs,
        pauseReason: host.state.pauseReason,
        pillHidden: get('#wv-interaction-pill').hidden,
        activeTab: get('.wv-tab[aria-selected="true"]')?.dataset.tab,
      };

      // Cut starting mid-hotspot ([3300, 5000)) keeps hs-tip ([3100, 3700)) as an interactive chip clamped to 3300ms
      host.setCut('mid-hotspot');
      await until(() => host.state.cutId === 'mid-hotspot');
      get('.wv-tab[data-tab="chapters"]').click();
      const cutLabChips = [...get('[data-chapter-id="lab"]').querySelectorAll('.wv-interaction-chip')].map(c => ({
        label: c.querySelector('.wv-interaction-chip-label')?.textContent,
        startMs: Number(c.dataset.startMs),
      }));

      return {
        notesTabText,
        noteText,
        codeText,
        chapterSummary,
        pausedAtChip,
        cutLabChips,
      };
    });

    assert.equal(result.notesTabText, 'Notes (2)');
    assert.equal(result.noteText, 'Autumn rut observation\nLine two');
    assert.equal(result.codeText, '{"mach":2}');
    assert.deepEqual(result.chapterSummary, [
      { id: 'intro', badge: null, chips: [], revealSceneChips: 0 },
      {
        id: 'lab',
        badge: '✦ Interactive',
        chips: [
          { label: 'Wind Tunnel Probe', time: '0:02', kind: 'pause' },
          { label: 'Lab overview', time: '0:02', kind: 'pause' },
          { label: 'Inspect shockcone', time: '0:03', kind: 'hotspot' },
        ],
        revealSceneChips: 0,
      },
      { id: 'outro', badge: null, chips: [], revealSceneChips: 0 },
      { id: 'sandbox', badge: '✦ Interactive', chips: [], revealSceneChips: 0 },
    ]);
    assert.deepEqual(result.pausedAtChip, {
      elapsedMs: 2200,
      pauseReason: 'interaction',
      pillHidden: false,
      activeTab: 'chapters',
    });
    assert.deepEqual(result.cutLabChips, [
      { label: 'Inspect shockcone', startMs: 3300 },
    ]);
  });

  test('deep links landing on a scheduled interaction pause open directly in interactive pause without hero overlay', async t => {
    const run = await openPlayer(t, browser, {
      query: 'chapter=catch',
      video: manifest({
        duration_ms: 10000,
        chapters: [
          chapter('intro', 0, 4000),
          chapter('catch', 4000, 10000),
        ],
        visuals: [
          {
            id: 'sim',
            kind: 'html',
            src: 'sim.html',
            view: 'sim',
            start_ms: 4000,
            end_ms: 10000,
            interactive_on_pause: true,
            steps: [{ at_ms: 4200, step: 'inspect' }],
          },
        ],
        interactions: [button('handoff', 4000, 4100, undefined, 'start')],
      }),
      files: {
        'sim.html': '<!doctype html><button id="steer" onclick="parent.postMessage({type:\'webvideo:navigate\',view:\'sim\',step:\'inspect\'},\'*\')">Steer</button>',
      },
    });

    const result = await run(async ({ get, play, advance, playing, until, share }) => {
      const heroHidden = get('#wv-hero').hidden;
      const pillHidden = get('#wv-interaction-pill').hidden;
      const wrapperInteractive = get('.wv-layer.wv-interactive') !== null;
      await until(() => Boolean(get('.wv-layer.wv-interactive iframe')?.contentDocument?.querySelector('#steer')));
      get('.wv-layer.wv-interactive iframe').contentDocument.querySelector('#steer').click();
      await until(() => share().t === '4.2');
      const pillStillVisibleAfterStepNav = !get('#wv-interaction-pill').hidden && !playing();
      await play();
      advance(2);
      const resumedPastPause = playing();
      return { heroHidden, pillHidden, wrapperInteractive, pillStillVisibleAfterStepNav, resumedPastPause };
    });

    assert.equal(result.heroHidden, true);
    assert.equal(result.pillHidden, false);
    assert.equal(result.wrapperInteractive, true);
    assert.equal(result.pillStillVisibleAfterStepNav, true);
    assert.equal(result.resumedPastPause, true);
  });

  test('intrinsic UV crop under fit:contain fits cropped aspect ratio without letterboxing', async t => {
    const squareSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000">
      <rect width="1000" height="1000" fill="#ef4444"/>
      <rect x="0" y="250" width="1000" height="500" fill="#22c55e"/>
    </svg>`;
    const run = await openPlayer(t, browser, {
      video: manifest({
        viewport: { width: 1920, height: 1080 },
        duration_ms: 2000,
        visuals: [
          {
            id: 'cropped',
            kind: 'svg',
            src: 'assets/square.svg',
            start_ms: 0,
            end_ms: 2000,
            fit: 'contain',
            crop: { x: 0, y: 0.25, width: 1, height: 0.5 },
          },
        ],
      }),
      files: { 'assets/square.svg': squareSvg },
    });

    const result = await run(async ({ win, get, until }) => {
      await win.__webvideoReady;
      await until(() => {
        const img = get('.wv-layer-crop > img');
        return img && img.complete && img.naturalWidth > 0 && img.style.position === 'absolute';
      });
      const layer = get('.wv-layer').getBoundingClientRect();
      const cropEl = get('.wv-layer-crop').getBoundingClientRect();
      const img = get('.wv-layer-crop > img');
      return {
        layerW: layer.width,
        layerH: layer.height,
        cropW: cropEl.width,
        cropH: cropEl.height,
        cropTopOffset: cropEl.top - layer.top,
        imgTopPx: parseFloat(img.style.top),
        imgHeightPx: parseFloat(img.style.height),
      };
    });

    // 2:1 cropped sub-region of a 1:1 asset inside a 16:9 stage fills the full width (no horizontal letterbox!)
    assert.ok(Math.abs(result.cropW - result.layerW) < 1.5, `Expected full width ${result.layerW}, got ${result.cropW}`);
    assert.ok(Math.abs(result.cropW / result.cropH - 2) < 0.05, `Expected 2:1 cropped aspect, got ${result.cropW / result.cropH}`);
    assert.ok(result.cropTopOffset > 0, 'Expected vertical centering margin above 2:1 crop in 16:9 box');
    assert.ok(Math.abs(result.imgTopPx - (-result.imgHeightPx * 0.25)) < 1.5, 'Media offset must match -crop.y * mediaH');
  });

  test('1080p-reference scaling scales visual blurs, corner_radius, and PiP visual effects consistently across 1080p and 9:16 portrait', async t => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><rect width="100" height="100" fill="#1e293b"/></svg>';
    const inspectViewport = async (vp) => {
      const run = await openPlayer(t, browser, {
        video: manifest({
          viewport: vp,
          duration_ms: 2000,
          visuals: [
            {
              id: 'pip',
              kind: 'svg',
              src: 'assets/box.svg',
              start_ms: 0,
              end_ms: 2000,
              box: { x: 0.5, y: 0.5, width: 0.25, height: 0.25 },
              corner_radius: 24,
              filter: { blur: 12 },
              backdrop_blur: 18,
              enter: { kind: 'blur', duration_ms: 400 },
            },
          ],
          effects: [
            {
              id: 'pip-redact',
              kind: 'redact',
              visual: 'pip',
              start_ms: 0,
              end_ms: 2000,
              targets: [{ box: { x: 0.1, y: 0.1, width: 0.8, height: 0.4 } }],
              mode: 'blur',
              blur: 18,
              corner_radius: 12,
            },
          ],
        }),
        files: { 'assets/box.svg': svg },
      });
      return run(async ({ win, get, until }) => {
        const ctrl = await win.__webvideoReady;
        await until(() => Boolean(get('.wv-layer')) && Boolean(get('.wv-redact-box')));
        const stage = get('#wv-stage').getBoundingClientRect();
        const refScale = Math.min(stage.width, stage.height) / 1080;
        // At t=0: enter blur adds 24 ref px on top of filter.blur 12 => 36 * refScale
        const layerStart = get('.wv-layer');
        const blurStart = parseFloat(/blur\(([\d.]+)px\)/.exec(layerStart.style.filter || '')?.[1] || '0');
        const backdropBlur = parseFloat(/blur\(([\d.]+)px\)/.exec(layerStart.style.backdropFilter || '')?.[1] || '0');
        const cornerRadius = parseFloat(layerStart.style.borderRadius || '0');
        const rb = get('.wv-redact-box');
        const redactBlur = parseFloat(/blur\(([\d.]+)px\)/.exec(rb.style.backdropFilter || '')?.[1] || '0');
        const redactRadius = parseFloat(rb.style.borderRadius || '0');
        ctrl.seek(500);
        const blurSettled = parseFloat(/blur\(([\d.]+)px\)/.exec(layerStart.style.filter || '')?.[1] || '0');
        return { refScale, blurStart, blurSettled, backdropBlur, cornerRadius, redactBlur, redactRadius };
      });
    };

    for (const vp of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }]) {
      const m = await inspectViewport(vp);
      assert.ok(Math.abs(m.blurStart - 36 * m.refScale) < 0.2, `${vp.width}x${vp.height} start blur mismatch: ${m.blurStart} vs ${36 * m.refScale}`);
      assert.ok(Math.abs(m.blurSettled - 12 * m.refScale) < 0.2, `${vp.width}x${vp.height} settled blur mismatch`);
      assert.ok(Math.abs(m.backdropBlur - 18 * m.refScale) < 0.2, `${vp.width}x${vp.height} backdrop_blur mismatch`);
      assert.ok(Math.abs(m.cornerRadius - 24 * m.refScale) < 0.2, `${vp.width}x${vp.height} corner_radius mismatch`);
      // PiP visual-bound redact uses full-stage refScale (NOT shrunk by PiP's 0.25x box height!)
      assert.ok(Math.abs(m.redactBlur - 18 * m.refScale) < 0.2, `${vp.width}x${vp.height} PiP redact blur mismatch: ${m.redactBlur} vs ${18 * m.refScale}`);
      assert.ok(Math.abs(m.redactRadius - 12 * m.refScale) < 0.2, `${vp.width}x${vp.height} PiP redact radius mismatch`);
    }
  });

  test('terminal hold at exact t = duration_ms reaches 100% keyframe, exit transition, and webvideo:step.elapsedMs completion', async t => {
    const viewHtml = `<!doctype html><html><body><script>
      window.__lastElapsedMs = -1;
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:step') {
          window.__lastElapsedMs = e.data.elapsedMs;
          parent.postMessage({ type: 'webvideo:applied', view: e.data.view, step: e.data.step }, '*');
        }
      });
    </script></body></html>`;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#38bdf8"/></svg>';
    const run = await openPlayer(t, browser, {
      video: manifest({
        viewport: { width: 1920, height: 1080 },
        duration_ms: 2000,
        visuals: [
          { id: 'v-html', kind: 'html', src: 'views/step.html', start_ms: 0, end_ms: 2000, z: 1 },
          {
            id: 'v-kf',
            kind: 'svg',
            src: 'assets/dot.svg',
            start_ms: 0,
            end_ms: 2000,
            z: 2,
            box: { x: 0, y: 0.4, width: 0.1, height: 0.1 },
            motion: {
              keyframes: [
                { at_ms: 0, x: 0, opacity: 1 },
                { at_ms: 2000, x: 0.5, opacity: 0.25 },
              ],
            },
          },
          {
            id: 'v-exit',
            kind: 'svg',
            src: 'assets/dot.svg',
            start_ms: 0,
            end_ms: 2000,
            z: 3,
            exit: { kind: 'fade', duration_ms: 400 },
          },
        ],
      }),
      files: { 'views/step.html': viewHtml, 'assets/dot.svg': svg },
    });

    const result = await run(async ({ win, get, until }) => {
      const ctrl = await win.__webvideoReady;
      await until(() => Boolean(get('.wv-layer iframe')?.contentWindow?.__lastElapsedMs >= 0));
      ctrl.seek(2000);
      await until(() => get('.wv-layer iframe')?.contentWindow?.__lastElapsedMs === 2000);
      const layers = [...win.document.querySelectorAll('#wv-stage-group > .wv-layer')];
      const kfLayer = layers[1];
      const exitLayer = layers[2];
      return {
        htmlElapsedMs: get('.wv-layer iframe').contentWindow.__lastElapsedMs,
        kfDisplay: kfLayer.style.display,
        kfOpacity: parseFloat(kfLayer.style.opacity),
        exitOpacity: parseFloat(exitLayer.style.opacity),
      };
    });

    assert.equal(result.htmlElapsedMs, 2000, 'webvideo:step must receive exact elapsedMs === duration_ms');
    assert.equal(result.kfDisplay, 'block', 'Terminal visual ending at duration_ms must stay visible');
    assert.ok(Math.abs(result.kfOpacity - 0.25) < 1e-4, `Keyframe at at_ms === duration_ms must reach 100%, got ${result.kfOpacity}`);
    assert.equal(result.exitOpacity, 0, 'Exit transition ending at duration_ms must reach 0 opacity (100% complete)');
  });

  test('redact mode pattern and sibling effects[] z-order are respected while loupe still masks redactions', async t => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="1920" height="1080">
      <rect width="1920" height="1080" fill="#0f172a"/>
      <rect x="384" y="216" width="384" height="216" fill="#22c55e"/>
    </svg>`;
    const run = await openPlayer(t, browser, {
      video: manifest({
        viewport: { width: 1920, height: 1080 },
        duration_ms: 2000,
        visuals: [{ id: 'bg', kind: 'svg', src: 'assets/bg.svg', start_ms: 0, end_ms: 2000 }],
        effects: [
          {
            id: 'hl-before',
            kind: 'highlight',
            visual: 'bg',
            start_ms: 0,
            end_ms: 2000,
            in_ms: 0,
            out_ms: 0,
            target: { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
            color: '#ef4444',
            opacity: 0.8,
          },
          {
            id: 'rd-mid',
            kind: 'redact',
            visual: 'bg',
            start_ms: 0,
            end_ms: 2000,
            targets: [{ box: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 } }],
            mode: 'pattern',
            color: '#0f172a',
          },
          {
            id: 'ol-after',
            kind: 'outline',
            visual: 'bg',
            start_ms: 0,
            end_ms: 2000,
            in_ms: 0,
            out_ms: 0,
            target: { box: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 } },
            color: '#38bdf8',
            opacity: 1,
            width: 4.5,
          },
          {
            id: 'loupe-after',
            kind: 'loupe',
            visual: 'bg',
            start_ms: 0,
            end_ms: 2000,
            in_ms: 0,
            out_ms: 0,
            target: { box: { x: 0.25, y: 0.25, width: 0.1, height: 0.1 } },
            zoom: 2,
            radius: 120,
            lens_offset: { x: 0.35, y: 0 },
          },
        ],
      }),
      files: { 'assets/bg.svg': svg },
    });

    const result = await run(async ({ win, get, until }) => {
      await win.__webvideoReady;
      await until(() => {
        const nodes = [...win.document.querySelectorAll('#wv-stage-group > .wv-effect-canvas, #wv-stage-group > .wv-redact-layer')];
        return nodes.length === 3 && nodes.every(n => n.style.display === 'block');
      });
      const children = [...win.document.querySelectorAll('#wv-stage-group > *')].filter(
        el => el.classList.contains('wv-effect-canvas') || el.classList.contains('wv-redact-layer'),
      );
      const box = get('.wv-redact-box[data-effect-id="rd-mid"]');
      const auxCanvas = children[2];
      const ctx = auxCanvas.getContext('2d');
      // Loupe lens sits at focal (0.3, 0.3) + offset (0.35, 0) = (0.65, 0.3); green target must be masked dark!
      const lx = Math.round(0.65 * auxCanvas.width);
      const ly = Math.round(0.3 * auxCanvas.height);
      const px = ctx.getImageData(lx, ly, 1, 1).data;
      return {
        order: children.map(el => `${el.tagName}:${el.className}:${el.style.zIndex}`),
        redactMode: box?.dataset.redactMode,
        hasPatternSvg: decodeURIComponent(box?.style.backgroundImage || '').includes('<svg'),
        loupeCenterGreen: px[1],
      };
    });

    assert.equal(result.order.length, 3);
    assert.ok(result.order[0].startsWith('CANVAS:wv-effect-canvas:'), `Expected primary canvas first, got ${result.order}`);
    assert.ok(result.order[1].startsWith('DIV:wv-redact-layer:'), `Expected redact layer second, got ${result.order}`);
    assert.ok(result.order[2].startsWith('CANVAS:wv-effect-canvas:'), `Expected aux canvas third, got ${result.order}`);
    // All three share the exact same z-index so DOM order strictly determines paint z-order
    const zs = result.order.map(s => s.split(':')[2]);
    assert.equal(zs[0], zs[1]);
    assert.equal(zs[1], zs[2]);
    assert.equal(result.redactMode, 'pattern');
    assert.equal(result.hasPatternSvg, true);
    assert.ok(result.loupeCenterGreen < 80, `Loupe must mask active redact region even across split runs (green=${result.loupeCenterGreen})`);
  });

  test('parent terminal hold propagates mapped holdEndMs into nested kind:webvideo interior boundaries', async t => {
    const svgA = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#22c55e"/></svg>';
    const svgB = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#ef4444"/></svg>';
    const childManifest = manifest({
      viewport: { width: 1920, height: 1080 },
      duration_ms: 2000,
      visuals: [
        { id: 'child-a', kind: 'svg', src: 'a.svg', start_ms: 0, end_ms: 1000, z: 1 },
        { id: 'child-b', kind: 'svg', src: 'b.svg', start_ms: 1000, end_ms: 2000, z: 2 },
      ],
    });
    const run = await openPlayer(t, browser, {
      video: manifest({
        viewport: { width: 1920, height: 1080 },
        duration_ms: 2000,
        visuals: [
          { id: 'nested', kind: 'webvideo', src: 'child/webvideo.json', start_ms: 0, end_ms: 2000 },
        ],
        cuts: [
          { id: 'first-half', label: 'First half', segments: [{ start_ms: 0, end_ms: 1000 }] },
        ],
      }),
      query: 'cut=first-half',
      files: {
        'child/webvideo.json': JSON.stringify(childManifest),
        'child/a.svg': svgA,
        'child/b.svg': svgB,
      },
    });

    const result = await run(async ({ win, until }) => {
      const ctrl = await win.__webvideoReady;
      await until(() => win.document.querySelectorAll('.wv-substage .wv-layer').length === 2);
      ctrl.seek(1000);
      await until(() => {
        const layers = [...win.document.querySelectorAll('.wv-substage .wv-layer')];
        return layers.length === 2;
      });
      const layers = [...win.document.querySelectorAll('.wv-substage .wv-layer')];
      return {
        childADisplay: layers[0].style.display,
        childBDisplay: layers[1].style.display,
      };
    });

    assert.equal(result.childADisplay, 'block', 'Nested visual [0, 1000) must remain held at parent cut endBoundary 1000ms');
    assert.equal(result.childBDisplay, 'none', 'Nested visual [1000, 2000) must stay excluded at parent cut endBoundary 1000ms');
  });

  test('webvideo:applied forces fresh webvideo:measure superseding premature pre-apply requests', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><style>
      html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; }
      #target { position: absolute; left: 10%; top: 10%; width: 10%; height: 10%; }
    </style><div id="target">Box</div><script>
      window.__step1MeasureIds = [];
      let currentStep = 0;
      const step1Pending = [];
      function measureBox() {
        const rect = document.getElementById('target').getBoundingClientRect();
        const w = window.innerWidth || 1;
        const h = window.innerHeight || 1;
        return { x: rect.left / w, y: rect.top / h, width: rect.width / w, height: rect.height / h };
      }
      function reply(reqId, box) {
        window.parent.postMessage({
          type: 'webvideo:geometry',
          requestId: reqId,
          geometry: { 'wv-inter:hs1': { box, boxes: [box] } },
        }, '*');
      }
      window.addEventListener('message', e => {
        const msg = e.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'webvideo:step') {
          currentStep = msg.step;
        } else if (msg.type === 'webvideo:measure') {
          if (msg.step === 0) {
            reply(msg.requestId, measureBox());
            return;
          }
          window.__step1MeasureIds.push(msg.requestId);
          step1Pending.push(msg);
          if (step1Pending.length === 1) {
            // Keep pre-apply request in-flight while async layout mutates before webvideo:applied
            setTimeout(() => {
              const el = document.getElementById('target');
              el.style.left = '60%';
              el.style.top = '55%';
              el.style.width = '20%';
              el.style.height = '12%';
              window.parent.postMessage({ type: 'webvideo:applied', view: 'async-view', step: 1 }, '*');
            }, 30);
          } else if (step1Pending.length === 2) {
            // Intentionally reply to the superseded pre-apply request FIRST with stale coords,
            // then reply to the post-apply request with updated coords.
            const firstId = step1Pending[0].requestId;
            const secondId = step1Pending[1].requestId;
            const postBox = measureBox();
            reply(firstId, { x: 0.1, y: 0.1, width: 0.1, height: 0.1 });
            setTimeout(() => reply(secondId, postBox), 10);
          }
        }
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'async-view', step: 0 }, '*');
    </script>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        viewport: { width: 1280, height: 720 },
        duration_ms: 4000,
        visuals: [
          {
            id: 'v1',
            kind: 'html',
            src: 'views/async/index.html',
            view: 'async-view',
            start_ms: 0,
            end_ms: 4000,
            steps: [{ step: 0, at_ms: 0 }, { step: 1, at_ms: 2000 }],
          },
        ],
        interactions: [
          {
            id: 'hs1',
            kind: 'hotspot',
            visual: 'v1',
            start_ms: 0,
            end_ms: 4000,
            label: 'Async box',
            target: { selector: '#target', box: { x: 0.05, y: 0.05, width: 0.05, height: 0.05 } },
            action: { playback: 'pause' },
          },
        ],
      }),
      files: { 'views/async/index.html': viewHtml },
    });

    const result = await run(async ({ win, until }) => {
      const ctrl = await win.__webvideoReady;
      const frame = win.document.querySelector('.wv-layer iframe');
      // Wait for initial step 0 mount and measurement
      await until(() => {
        const hs = win.document.querySelector('.wv-inter-item-attached');
        return hs && Math.abs(parseFloat(hs.style.left) - 10) < 2;
      });
      // Transition to step 1: triggers pre-apply measure, async layout mutation, webvideo:applied, and post-apply measure
      ctrl.seek(2000);
      await until(() => (frame?.contentWindow?.__step1MeasureIds?.length ?? 0) >= 2);
      await until(() => {
        const hs = win.document.querySelector('.wv-inter-item-attached');
        return hs && parseFloat(hs.style.left) > 50;
      });
      const hs = win.document.querySelector('.wv-inter-item-attached');
      return {
        measureCount: frame.contentWindow.__step1MeasureIds.length,
        uniqueIds: new Set(frame.contentWindow.__step1MeasureIds).size,
        leftPct: parseFloat(hs.style.left),
        topPct: parseFloat(hs.style.top),
        widthPct: parseFloat(hs.style.width),
      };
    });

    assert.ok(result.measureCount >= 2, `Expected post-apply re-measurement, got ${result.measureCount}`);
    assert.equal(result.uniqueIds, result.measureCount, 'Each measurement request must mint a unique requestId');
    assert.ok(Math.abs(result.leftPct - 60) < 2, `Expected post-apply left ~60%, got ${result.leftPct}`);
    assert.ok(Math.abs(result.topPct - 55) < 2, `Expected post-apply top ~55%, got ${result.topPct}`);
    assert.ok(Math.abs(result.widthPct - 20) < 2, `Expected post-apply width ~20%, got ${result.widthPct}`);
  });

  test('webvideo:navigate targets active visual across shared src and matches strict step before string fallback', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><script>
      window.__sendNav = (view, step) => {
        window.parent.postMessage({ type: 'webvideo:navigate', view, step }, '*');
      };
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:step') {
          window.__lastStep = e.data;
        }
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'deck', step: 0 }, '*');
    </script>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        viewport: { width: 1280, height: 720 },
        duration_ms: 14000,
        visuals: [
          {
            id: 'v1', kind: 'html', src: 'views/shared/index.html', view: 'deck',
            start_ms: 0, end_ms: 4000,
            steps: [{ step: 0, at_ms: 0 }, { step: 1, at_ms: 1500 }],
          },
          {
            id: 'v2', kind: 'html', src: 'views/shared/index.html', view: 'deck',
            start_ms: 6000, end_ms: 10000,
            steps: [{ step: 0, at_ms: 6000 }, { step: '1', at_ms: 7200 }, { step: 1, at_ms: 8500 }],
          },
          {
            id: 'v3', kind: 'html', src: 'views/shared/index.html', view: 'appendix',
            start_ms: 10000, end_ms: 14000,
            steps: [{ step: 0, at_ms: 10000 }, { step: 'notes', at_ms: 12000 }],
          },
        ],
      }),
      files: { 'views/shared/index.html': viewHtml },
    });

    const result = await run(async ({ win, until }) => {
      const ctrl = await win.__webvideoReady;
      const frame = win.document.querySelector('.wv-layer iframe');
      await until(() => frame?.contentWindow?.__lastStep !== undefined);

      // Activate v2 on the pooled iframe
      ctrl.seek(6500);
      await until(() => frame.contentWindow.__lastStep?.elapsedMs === 6500);

      // Strict numeric step 1 on active v2 -> 8500 (not v1's 1500 and not string '1' at 7200)
      frame.contentWindow.__sendNav('deck', 1);
      await until(() => Math.round(ctrl.getElapsedMs()) === 8500);
      const afterNum = Math.round(ctrl.getElapsedMs());

      // Strict string step '1' on active v2 -> 7200
      frame.contentWindow.__sendNav('deck', '1');
      await until(() => Math.round(ctrl.getElapsedMs()) === 7200);
      const afterStr = Math.round(ctrl.getElapsedMs());

      // Different view ('appendix') searches sibling visual sharing src -> v3's 12000
      frame.contentWindow.__sendNav('appendix', 'notes');
      await until(() => Math.round(ctrl.getElapsedMs()) === 12000);
      const afterOtherView = Math.round(ctrl.getElapsedMs());

      return { afterNum, afterStr, afterOtherView };
    });

    assert.equal(result.afterNum, 8500);
    assert.equal(result.afterStr, 7200);
    assert.equal(result.afterOtherView, 12000);
  });

  test('media[].timeMs, settleFrame two-level playing contract, player.state.rate, and start/start-ms parity', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><script>
      window.__steps = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:step') {
          window.__steps.push(e.data);
        }
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'media', step: 0 }, '*');
    </script>`;

    const baseManifest = manifest({
      viewport: { width: 1280, height: 720 },
      duration_ms: 10000,
      visuals: [
        {
          id: 'v1',
          kind: 'html',
          src: 'views/media/index.html',
          view: 'media',
          start_ms: 0,
          end_ms: 10000,
          media: [
            { target: '#clip', segments: [{ start_ms: 0, end_ms: 10000, trim_start_ms: 500, rate: 2 }] },
          ],
        },
      ],
    });

    // 1. Direct player with ?t=2500ms, media[].timeMs, and settleFrame two-level playing contract
    const run = await openPlayer(t, browser, {
      video: baseManifest,
      query: 't=2500ms',
      realClock: true,
      files: { 'views/media/index.html': viewHtml },
    });

    const direct = await run(async ({ win, until }) => {
      const ctrl = await win.__webvideoReady;
      const frame = win.document.querySelector('.wv-layer iframe');
      await until(() => (frame?.contentWindow?.__steps?.length ?? 0) >= 1);
      const initialElapsed = ctrl.getElapsedMs();
      const initialState = ctrl.getState();

      ctrl.setRate(1.5);
      const afterRateState = ctrl.getState();

      const stepsBeforeSettle = frame.contentWindow.__steps.length;
      await ctrl.settleFrame(1000);
      await until(() => frame.contentWindow.__steps.length > stepsBeforeSettle);
      const settleStep = frame.contentWindow.__steps[frame.contentWindow.__steps.length - 1];

      return {
        initialElapsed,
        initialHasPlaybackRate: 'playbackRate' in initialState,
        initialRate: initialState.rate,
        afterRate: afterRateState.rate,
        settleStepPlaying: settleStep.playing,
        settleMedia: settleStep.media?.[0],
      };
    });

    assert.equal(direct.initialElapsed, 2500, '?t=2500ms must seek to 2500ms');
    assert.equal(direct.initialHasPlaybackRate, false, 'player state must not expose legacy playbackRate');
    assert.equal(direct.initialRate, 1);
    assert.equal(direct.afterRate, 1.5);
    assert.equal(direct.settleStepPlaying, true, 'settleFrame must send webvideo:step.playing = true');
    assert.equal(direct.settleMedia?.playing, false, 'settleFrame must hold media[].playing = false');
    assert.equal(direct.settleMedia?.timeMs, 2500, 'media[].timeMs = trim_start_ms (500) + 1000 * 2');
    assert.equal('timeSec' in (direct.settleMedia ?? {}), false, 'media[] must not expose legacy timeSec');

    // 2. <webvideo-player> start="7000ms" and start-ms="3250" attributes + player.state.rate
    const runStartSuffix = await openPlayer(t, browser, {
      video: baseManifest,
      embed: 'start="7000ms" theme="light"',
      files: { 'views/media/index.html': viewHtml },
    });
    const embeddedSuffix = await runStartSuffix(async ({ host, until }) => {
      await until(() => host.state.status !== 'loading');
      host.setRate(1.25);
      await until(() => host.state.rate === 1.25);
      return {
        elapsedMs: host.state.elapsedMs,
        rate: host.state.rate,
        hasPlaybackRate: 'playbackRate' in host.state,
        hostBg: getComputedStyle(host).backgroundColor,
      };
    });
    assert.equal(embeddedSuffix.elapsedMs, 7000, 'start="7000ms" must start at 7000ms');
    assert.equal(embeddedSuffix.rate, 1.25, 'player.state.rate must reflect setRate(1.25)');
    assert.equal(embeddedSuffix.hasPlaybackRate, false, '<webvideo-player>.state must not expose legacy playbackRate');
    assert.equal(embeddedSuffix.hostBg, 'rgb(11, 15, 25)', '<webvideo-player theme="light"> must keep dark #0b0f19 stage matte');

    const runStartMs = await openPlayer(t, browser, {
      video: baseManifest,
      embed: 'start-ms="3250"',
      files: { 'views/media/index.html': viewHtml },
    });
    const embeddedStartMs = await runStartMs(async ({ host, until }) => {
      await until(() => host.state.status !== 'loading');
      return { elapsedMs: host.state.elapsedMs };
    });
    assert.equal(embeddedStartMs.elapsedMs, 3250, 'start-ms="3250" must start at 3250ms');
  });

  test('active cut keeps webvideo:context.durationMs on source clock with cutDurationMs and skips excluded speech ducking in offline bounce', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><body><script>
      window.__contexts = [];
      window.__steps = [];
      window.addEventListener('message', e => {
        const msg = e.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'webvideo:context') window.__contexts.push(msg);
        if (msg.type === 'webvideo:step') window.__steps.push(msg);
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'main', step: 0 }, '*');
    </script></body>`;

    // Constant-amplitude 440Hz WAV for music so ducking vs full-gain is unambiguous in PCM samples
    const sampleRate = 8000;
    const numSamples = sampleRate * 2;
    const wavBuf = Buffer.alloc(44 + numSamples * 2);
    wavBuf.write('RIFF', 0);
    wavBuf.writeUInt32LE(36 + numSamples * 2, 4);
    wavBuf.write('WAVEfmt ', 8);
    wavBuf.writeUInt32LE(16, 16);
    wavBuf.writeUInt16LE(1, 20);
    wavBuf.writeUInt16LE(1, 22);
    wavBuf.writeUInt32LE(sampleRate, 24);
    wavBuf.writeUInt32LE(sampleRate * 2, 28);
    wavBuf.writeUInt16LE(2, 32);
    wavBuf.writeUInt16LE(16, 34);
    wavBuf.write('data', 36);
    wavBuf.writeUInt32LE(numSamples * 2, 40);
    for (let i = 0; i < numSamples; i++) {
      const s = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0x5000);
      wavBuf.writeInt16LE(s, 44 + i * 2);
    }

    const run = await openPlayer(t, browser, {
      query: 'cut=late',
      video: manifest({
        duration_ms: 6000,
        chapters: [
          chapter('early', 0, 4000),
          chapter('late', 4000, 6000),
        ],
        cuts: [{ id: 'late', label: 'Late segment', segments: [{ start_ms: 4000, end_ms: 6000 }] }],
        visuals: [
          { id: 'v1', kind: 'html', src: 'views/cut/index.html', view: 'main', start_ms: 0, end_ms: 6000 },
        ],
        audio: [
          {
            id: 'bed',
            kind: 'music',
            src: 'tone.wav',
            duration_ms: 2000,
            volume: 1,
            loop: true,
            ducking: { gain: 0.15, attack_ms: 300, release_ms: 600 },
          },
          // Speech clip sits strictly inside the excluded [0, 4000) interval right up to the cut boundary
          {
            id: 'excluded-sp',
            kind: 'speech',
            src: 'tone.wav',
            start_ms: 2000,
            end_ms: 4000,
            duration_ms: 2000,
          },
        ],
      }),
      files: {
        'views/cut/index.html': viewHtml,
        'tone.wav': wavBuf,
      },
    });

    const result = await run(async ({ win, get, until }) => {
      const ctrl = await win.__webvideoReady;
      const findWin = () => [...get('#wv-stage').querySelectorAll('iframe')]
        .find(f => f.src.includes('/views/cut/'))?.contentWindow;
      await until(() => (findWin()?.__contexts?.length ?? 0) > 0 && (findWin()?.__steps?.length ?? 0) > 0);
      const iframeWin = findWin();
      const ctx = iframeWin.__contexts[iframeWin.__contexts.length - 1];
      const step = iframeWin.__steps[iframeWin.__steps.length - 1];

      // Render offline audio mix for the active cut [4000, 6000) and inspect peak PCM in first 200ms
      const wavBytes = await ctrl.renderOfflineAudio(
        [{ startMs: 4000, endMs: 6000 }],
        { sampleRate: 8000 },
      );
      const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
      const ch = view.getUint16(22, true);
      const sr = view.getUint32(24, true);
      const startSample = Math.floor(sr * 0.05);
      const endSample = Math.floor(sr * 0.25);
      let peak = 0;
      for (let i = startSample; i < endSample; i++) {
        const val = Math.abs(view.getInt16(44 + i * ch * 2, true)) / 0x8000;
        if (val > peak) peak = val;
      }
      return { ctx, step, peak };
    });

    assert.equal(result.ctx.cutId, 'late');
    assert.equal(result.ctx.durationMs, 6000, 'durationMs must remain manifest.duration_ms on source clock');
    assert.equal(result.ctx.cutDurationMs, 2000, 'cutDurationMs must report projected cut duration');
    assert.ok(result.step.elapsedMs >= 4000 && result.step.elapsedMs <= result.ctx.durationMs,
      `expected 4000 <= elapsedMs (${result.step.elapsedMs}) <= durationMs (${result.ctx.durationMs})`);
    // Unducked peak is ~0.625 (0x5000/0x8000); ghost-ducked peak near 4000ms would be <= 0.25
    assert.ok(result.peak > 0.5, `expected unducked offline audio peak > 0.5, got ${result.peak}`);
  });

  test('asymmetric locales[] switch retains all languages and preserves relative intra-chapter offset and interaction pause', async t => {
    const nestedQuizManifest = manifest({
      duration_ms: 2000,
      interactions: [
        button('nested-check', 500, 1200, undefined, 'start'),
      ],
    });
    const enManifest = manifest({
      lang: 'en',
      duration_ms: 8000,
      chapters: [
        chapter('intro', 0, 2000),
        chapter('main', 2000, 6000),
        chapter('outro', 6000, 8000),
      ],
      visuals: [
        { id: 'bg', kind: 'svg', src: 'slide.svg', start_ms: 0, end_ms: 8000 },
        {
          id: 'sub-quiz',
          kind: 'webvideo',
          src: 'nested.json',
          start_ms: 3000,
          end_ms: 5500,
          segments: [
            { start_ms: 3000, end_ms: 4000, trim_start_ms: 0 },
            { start_ms: 4200, end_ms: 5200, trim_start_ms: 0 },
          ],
        },
      ],
      interactions: [
        button('mid-check', 2500, 3200, undefined, 'start'),
      ],
      locales: [
        { lang: 'en', label: 'English', src: 'webvideo.json' },
        { lang: 'de', label: 'Deutsch', src: 'webvideo.de.json' },
      ],
    });
    // Asymmetric DE manifest: omits locales[] completely and shifts chapters & repeated nested pauses to different fractions
    const deManifest = manifest({
      lang: 'de',
      duration_ms: 14000,
      chapters: [
        chapter('intro', 0, 3000),
        chapter('main', 3000, 11000),
        chapter('outro', 11000, 14000),
      ],
      visuals: [
        { id: 'bg', kind: 'svg', src: 'slide.svg', start_ms: 0, end_ms: 14000 },
        {
          id: 'sub-quiz',
          kind: 'webvideo',
          src: 'nested.json',
          start_ms: 7000,
          end_ms: 10500,
          segments: [
            { start_ms: 7000, end_ms: 8000, trim_start_ms: 0 },
            { start_ms: 9000, end_ms: 10000, trim_start_ms: 0 },
          ],
        },
      ],
      interactions: [
        button('mid-check', 5500, 6200, undefined, 'start'),
      ],
    });

    const run = await openPlayer(t, browser, {
      query: 't=4', // 50% through EN 'main' [2000, 6000)
      video: enManifest,
      files: {
        'webvideo.de.json': JSON.stringify(deManifest),
        'nested.json': JSON.stringify(nestedQuizManifest),
      },
    });

    const result = await run(async ({ win, get, play, advance, until }) => {
      const ctrl = await win.__webvideoReady;
      const langSel = get('#wv-lang-select');

      // 1. Switch EN -> DE from 4000ms (50% of EN main [2000, 6000)) -> expect 7000ms (50% of DE main [3000, 11000))
      await ctrl.setLang('de');
      await until(() => ctrl.getState().lang === 'de' && langSel.value === 'de');
      const deHidden = langSel.hidden;
      const deOptions = [...langSel.options].map(o => o.value);
      const deSelected = langSel.value;
      const deElapsedMs = ctrl.getElapsedMs();

      // 2. Switch back DE -> EN (only possible because merged locale catalog retained 'en') -> expect 4000ms
      await ctrl.setLang('en');
      await until(() => ctrl.getState().lang === 'en' && langSel.value === 'en');
      const enElapsedMs = ctrl.getElapsedMs();
      const enOptions = [...langSel.options].map(o => o.value);

      // 3. Pause at root interaction pause 'mid-check' (2500ms in EN) and switch to DE -> lands on DE 'mid-check' (5500ms) paused
      ctrl.seek(2400);
      await play();
      advance(3);
      await until(() => ctrl.getPauseReason() === 'interaction' && Math.abs(ctrl.getElapsedMs() - 2500) < 50);
      await ctrl.setLang('de');
      await until(() => ctrl.getState().lang === 'de' && langSel.value === 'de');
      const pauseLandingMs = ctrl.getElapsedMs();
      const pauseReasonAfterSwitch = ctrl.getPauseReason();

      // 4. Pause at 2nd repeated occurrence of nested interaction 'sub-quiz/nested-check' (4700ms in EN) and switch to DE -> restores 2nd occurrence (9500ms, not 1st at 7500ms)
      await ctrl.setLang('en');
      await until(() => ctrl.getState().lang === 'en' && langSel.value === 'en');
      await until(() => Boolean(get('.wv-scrub-marker[data-ms="4700"]')));
      ctrl.seek(4600);
      await play();
      advance(3);
      await until(() => ctrl.getPauseReason() === 'interaction' && Math.abs(ctrl.getElapsedMs() - 4700) < 50);
      await ctrl.setLang('de');
      await until(() => ctrl.getState().lang === 'de' && ctrl.getPauseReason() === 'interaction' && Math.abs(ctrl.getElapsedMs() - 9500) < 50);
      const nestedPauseLandingMs = ctrl.getElapsedMs();
      const nestedPauseReasonAfterSwitch = ctrl.getPauseReason();

      // 5. Independent reload() resets knownLocales so removed locales are dropped (unlike switchLocale())
      await ctrl.setLang('en');
      await until(() => ctrl.getState().lang === 'en' && langSel.value === 'en');
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (href.includes('_wv_rev=')) {
          const res = await origFetch(input, init);
          const data = await res.json();
          delete data.locales;
          return new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return origFetch(input, init);
      };
      try {
        await ctrl.reload();
      } finally {
        window.fetch = origFetch;
      }
      const afterReloadHidden = langSel.hidden;
      const afterReloadOptions = [...langSel.options].map(o => o.value);

      return {
        deHidden,
        deOptions,
        deSelected,
        deElapsedMs,
        enElapsedMs,
        enOptions,
        pauseLandingMs,
        pauseReasonAfterSwitch,
        nestedPauseLandingMs,
        nestedPauseReasonAfterSwitch,
        afterReloadHidden,
        afterReloadOptions,
      };
    });

    assert.equal(result.deHidden, false, 'language selector must remain visible after switching to asymmetric locale');
    assert.deepEqual(result.deOptions, ['en', 'de']);
    assert.equal(result.deSelected, 'de');
    assert.ok(Math.abs(result.deElapsedMs - 7000) < 20, `expected 50% of DE main (7000ms), got ${result.deElapsedMs}`);
    assert.ok(Math.abs(result.enElapsedMs - 4000) < 20, `expected 50% back in EN main (4000ms), got ${result.enElapsedMs}`);
    assert.deepEqual(result.enOptions, ['en', 'de']);
    assert.ok(Math.abs(result.pauseLandingMs - 5500) < 20, `expected DE interaction pause landing at 5500ms, got ${result.pauseLandingMs}`);
    assert.equal(result.pauseReasonAfterSwitch, 'interaction');
    assert.ok(Math.abs(result.nestedPauseLandingMs - 9500) < 20, `expected DE 2nd nested interaction pause landing at 9500ms, got ${result.nestedPauseLandingMs}`);
    assert.equal(result.nestedPauseReasonAfterSwitch, 'interaction');
    assert.equal(result.afterReloadHidden, true, 'reload() dropping locales[] must hide #wv-lang-select');
    assert.deepEqual(result.afterReloadOptions, [], 'reload() dropping locales[] must clear removed locales');
  });

  test('info button displays video poster, description, composition specs, and Create your WebVideo teaser while respecting branding="off"', async t => {
    const baseManifest = manifest({
      title: 'Acme Cloud Walkthrough',
      description: 'Interactive product tour with vector zooms and copyable commands.',
      viewport: { width: 1920, height: 1080 },
      poster: 'slide.svg',
      duration_ms: 4000,
      generated_at: '2026-12-27T12:00:00Z',
      chapters: [
        chapter('c1', 0, 2000, { notes: [{ id: 'n1', kind: 'code', text: 'npm i @webvideo/player' }] }),
        chapter('c2', 2000, 4000),
      ],
      cuts: [cut([0, 2000])],
      interactions: [button('cta1', 500, 1500, { playback: 'resume' }, 'start')],
      files: [{ path: 'slide.svg', bytes: 28672, sha256: 'a'.repeat(64) }],
    });

    const runDefault = await openPlayer(t, browser, { video: baseManifest, embed: '' });
    const defaultState = await runDefault(async ({ get, host, win, play, playing, until }) => {
      const infoBtn = get('#wv-info-btn');
      const infoMenu = get('#wv-info-menu');
      const infoMedia = get('#wv-info-media');
      const infoPoster = get('#wv-info-poster');
      const infoDuration = get('#wv-info-duration');
      const infoTitle = get('#wv-info-title');
      const infoDesc = get('#wv-info-desc');
      const infoSpecs = get('#wv-info-specs');
      const infoCta = get('#wv-info-cta');

      // Lazy load: poster img src is unset until user opens Info
      const initialHidden = infoMenu.hidden;
      const initialPosterAttr = infoPoster.getAttribute('src');

      infoBtn.click();
      await until(() => !infoMenu.hidden);
      const readSpecs = () => {
        const out = {};
        const dts = [...infoSpecs.querySelectorAll('dt')];
        const dds = [...infoSpecs.querySelectorAll('dd')];
        dts.forEach((dt, i) => { out[dt.textContent] = dds[i]?.textContent; });
        return out;
      };
      const opened = {
        expanded: infoBtn.getAttribute('aria-expanded'),
        mediaHidden: infoMedia.hidden,
        posterEndsWithSvg: (infoPoster.getAttribute('src') ?? '').endsWith('/slide.svg'),
        durationBadge: infoDuration.textContent,
        title: infoTitle.textContent,
        desc: infoDesc.textContent,
        specs: readSpecs(),
        ctaHidden: infoCta.hidden,
        ctaHref: infoCta.getAttribute('href'),
        ctaText: infoCta.querySelector('.wv-info-cta-title')?.textContent,
      };

      // Switching to a cut updates the live Info card automatically
      host.setCut('cut');
      await until(() => readSpecs().Cut === 'Highlights');
      const cutBadge = infoDuration.textContent;

      // Clicking the teaser while playing pauses playback
      await play();
      infoCta.addEventListener('click', e => e.preventDefault(), { once: true });
      infoCta.click();
      await until(() => !playing() && host.state.pauseReason === 'user');
      const pausedOnCtaClick = !playing() && host.state.pauseReason === 'user';

      // Opening Settings closes Info
      get('#wv-settings-btn').click();
      await until(() => infoMenu.hidden && infoBtn.getAttribute('aria-expanded') === 'false');
      const closedBySiblingMenu = infoMenu.hidden;

      // Failed poster stays hidden across cut changes and menu reopens while restoring Duration fallback row
      infoBtn.click();
      await until(() => !infoMenu.hidden);
      infoPoster.dispatchEvent(new win.Event('error'));
      await until(() => infoMedia.hidden && readSpecs().Duration === '0:02 (Highlights)');
      infoBtn.click();
      await until(() => infoMenu.hidden);
      host.setCut('');
      infoBtn.click();
      await until(() => !infoMenu.hidden && readSpecs().Duration === '0:04');
      const staysHiddenAfterReopen = infoMedia.hidden;

      return { initialHidden, initialPosterAttr, opened, cutBadge, pausedOnCtaClick, closedBySiblingMenu, staysHiddenAfterReopen };
    });

    assert.equal(defaultState.initialHidden, true);
    assert.equal(defaultState.initialPosterAttr, null);
    assert.equal(defaultState.opened.expanded, 'true');
    assert.equal(defaultState.opened.mediaHidden, false);
    assert.equal(defaultState.opened.posterEndsWithSvg, true);
    assert.equal(defaultState.opened.durationBadge, '0:04');
    assert.equal(defaultState.opened.title, 'Acme Cloud Walkthrough');
    assert.equal(defaultState.opened.desc, 'Interactive product tour with vector zooms and copyable commands.');
    assert.equal(defaultState.opened.specs.Format, 'WebVideo 1.0 · Vector & DOM');
    assert.equal(defaultState.opened.specs.Bundle, '28 KB · 1920×1080');
    assert.equal(defaultState.opened.specs.Layers, '1 SVG');
    assert.equal(defaultState.opened.specs.Interactive, '2 chapters · 1 interaction · 1 note');
    assert.equal(defaultState.opened.specs.Updated, '2026-12-27');
    assert.equal(defaultState.opened.ctaHidden, false);
    assert.equal(defaultState.opened.ctaHref, 'https://webvideo.dev/');
    assert.equal(defaultState.opened.ctaText, 'Create your WebVideo');
    assert.equal(defaultState.cutBadge, '0:02 / 0:04');
    assert.equal(defaultState.pausedOnCtaClick, true);
    assert.equal(defaultState.closedBySiblingMenu, true);
    assert.equal(defaultState.staysHiddenAfterReopen, true);

    const runUnbranded = await openPlayer(t, browser, {
      video: baseManifest,
      embed: 'branding="off"',
    });
    const unbranded = await runUnbranded(async ({ get, win, until }) => {
      const infoBtn = get('#wv-info-btn');
      const infoMenu = get('#wv-info-menu');
      const infoCta = get('#wv-info-cta');
      const menuBrand = get('.wv-menu-brand');
      infoBtn.click();
      await until(() => !infoMenu.hidden);
      return {
        infoVisible: !infoMenu.hidden,
        title: get('#wv-info-title').textContent,
        ctaHidden: infoCta.hidden,
        ctaDisplay: win.getComputedStyle(infoCta).display,
        menuHidden: menuBrand.hidden,
        menuDisplay: win.getComputedStyle(menuBrand).display,
      };
    });

    assert.deepEqual(unbranded, {
      infoVisible: true,
      title: 'Acme Cloud Walkthrough',
      ctaHidden: true,
      ctaDisplay: 'none',
      menuHidden: true,
      menuDisplay: 'none',
    });
  });

  test('seeking back to an interaction pause via scrubber marker delivers single paused seek step and reopens HTML prompt', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><body>
      <div id="prompt" hidden>Prompt</div>
      <button id="submit" type="button">Submit</button>
      <script>
        let submitted = false;
        let playing = false;
        let elapsedMs = 0;
        window.__steps = [];
        const prompt = document.getElementById('prompt');
        function render() {
          if (playing || elapsedMs < 900 || elapsedMs > 1250) submitted = false;
          prompt.hidden = !(!playing && elapsedMs >= 900 && elapsedMs <= 1250 && !submitted);
        }
        document.getElementById('submit').addEventListener('click', () => {
          submitted = true;
          render();
          parent.postMessage({ type: 'webvideo:key', key: ' ', code: 'Space' }, '*');
        });
        window.addEventListener('message', e => {
          const msg = e.data;
          if (msg && msg.type === 'webvideo:step') {
            window.__steps.push({ elapsedMs: msg.elapsedMs, playing: msg.playing, seek: Boolean(msg.seek) });
            elapsedMs = msg.elapsedMs;
            playing = Boolean(msg.playing);
            if (msg.seek) submitted = false;
            render();
            parent.postMessage({ type: 'webvideo:applied', view: msg.view, step: msg.step }, '*');
          }
        });
        parent.postMessage({ type: 'webvideo:applied', view: 'v', step: 0 }, '*');
      </script></body>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [{ id: 'v', kind: 'html', src: 'views/v/index.html', start_ms: 0, end_ms: 4000, interactive_on_pause: true }],
        interactions: [button('p1', 1000, 1200, { playback: 'resume' }, 'start')],
      }),
      files: { 'views/v/index.html': viewHtml },
      embed: '',
    });

    const result = await run(async ({ get, host, play, playing, advance, until }) => {
      const htmlWin = () => get('.wv-layer iframe')?.contentWindow;
      const scrubPct = () => parseFloat(get('.wv-scrub-thumb').style.left || '0');
      await until(() => Boolean(htmlWin()?.__steps));

      // 1. Play across 1000ms -> pauses at 1000ms and shows prompt
      await play();
      advance(12);
      await until(() => !playing() && host.state.pauseReason === 'interaction' && !htmlWin().document.getElementById('prompt').hidden);

      // 2. Submit answer -> hides prompt and resumes playback past 1000ms to ~2500ms
      htmlWin().document.getElementById('submit').click();
      await until(() => playing() && host.state.status === 'playing');
      advance(15);
      await until(() => scrubPct() >= 55);

      // 3. While playing past the prompt (~2500ms), click the 1000ms scrubber marker -> single paused seek step + prompt reopens
      htmlWin().__steps.length = 0;
      get('#wv-scrub-host .wv-scrub-marker').click();
      await until(() => !playing() && host.state.pauseReason === 'interaction' && host.state.elapsedMs === 1000);
      const markerJumpSteps = [...htmlWin().__steps];
      const reopenedFromPlaying = !htmlWin().document.getElementById('prompt').hidden;

      // 4. Submit again, play to end (paused at 4000ms), then click the 1000ms scrubber marker from paused state -> reopens prompt
      htmlWin().document.getElementById('submit').click();
      await until(() => playing() && host.state.status === 'playing');
      advance(35);
      await until(() => !playing() && host.state.pauseReason === 'ended');
      get('#wv-scrub-host .wv-scrub-marker').click();
      await until(() => !playing() && host.state.pauseReason === 'interaction' && host.state.elapsedMs === 1000);
      const reopenedFromEnded = !htmlWin().document.getElementById('prompt').hidden;

      return { markerJumpSteps, reopenedFromPlaying, reopenedFromEnded };
    });

    assert.equal(result.reopenedFromPlaying, true, 'clicking scrubber marker while playing past interaction must reopen prompt');
    assert.equal(result.markerJumpSteps.some(s => s.playing === true && s.seek === true), false, 'marker jump must not emit transient playing:true seek step');
    assert.equal(result.markerJumpSteps.some(s => s.playing === false && s.seek === true && s.elapsedMs === 1000), true, 'marker jump must emit playing:false, seek:true');
    assert.equal(result.reopenedFromEnded, true, 'clicking scrubber marker from ended state must reopen prompt');
  });

  test('ignores legacy localStorage accent prefs while keeping host accent overrides reactive', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><script>
      window.__contexts = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:context') window.__contexts.push(e.data);
      });
    </script>`;

    // 1. Standalone player ignores any legacy webvideo:prefs.accent in localStorage and strips it on next save
    const standalone = await openPlayer(t, browser, {
      video: manifest({ accent: '#ffb457' }),
    });
    await standalone(async () => {
      localStorage.setItem('webvideo:prefs', JSON.stringify({ theme: 'light', accent: '#ff0000' }));
      location.reload();
      return null;
    }).catch(() => null);
    const afterReload = await standalone(async () => {
      const deadline = Date.now() + 5000;
      while (!document.querySelector('#wv-theme-select') && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 25));
      }
      const inlineAccent = document.documentElement.style.getPropertyValue('--wv-accent');
      const theme = document.documentElement.dataset.theme;
      const themeSel = document.querySelector('#wv-theme-select');
      themeSel.value = 'dark';
      themeSel.dispatchEvent(new Event('change'));
      const savedPrefs = JSON.parse(localStorage.getItem('webvideo:prefs') || '{}');
      return { inlineAccent, theme, savedPrefs };
    });
    assert.equal(afterReload.theme, 'light', 'valid theme preference still loads from localStorage');
    assert.equal(afterReload.inlineAccent, '#ffb457', 'legacy localStorage accent must never override manifest.accent');
    assert.equal('accent' in afterReload.savedPrefs, false, 'saving prefs strips obsolete accent key');

    // 2. Embedded <webvideo-player accent="..."> setAppearance still updates and clears accent reactively
    const embedded = await openPlayer(t, browser, {
      video: manifest({
        accent: '#ffb457',
        visuals: [{ id: 'v', kind: 'html', src: 'views/v/index.html', start_ms: 0, end_ms: 4000 }],
      }),
      files: { 'views/v/index.html': viewHtml },
      embed: '',
    });
    const embedRes = await embedded(async ({ get, host, until }) => {
      const playerRoot = get('#wv-play-btn').ownerDocument.documentElement;
      const htmlWin = () => get('#wv-stage iframe')?.contentWindow;
      await until(() => htmlWin()?.__contexts?.length > 0);
      const initialAccent = htmlWin().__contexts[htmlWin().__contexts.length - 1].accent;

      host.setAttribute('accent', '#10b981');
      await until(() => htmlWin().__contexts[htmlWin().__contexts.length - 1].accent === '#10b981');
      const overriddenInline = playerRoot.style.getPropertyValue('--wv-accent');

      host.removeAttribute('accent');
      await until(() => htmlWin().__contexts[htmlWin().__contexts.length - 1].accent === '#ffb457');
      const restoredInline = playerRoot.style.getPropertyValue('--wv-accent');

      return { initialAccent, overriddenInline, restoredInline };
    });
    assert.equal(embedRes.initialAccent, '#ffb457');
    assert.equal(embedRes.overriddenInline, '#10b981');
    assert.equal(embedRes.restoredInline, '#ffb457');
  });
});
