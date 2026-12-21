import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { findBrowser, launchCdp } from './helpers/chromium.mjs';
import { button, chapter, cut, makeTestWebm, manifest, music } from './helpers/fixtures.mjs';
import { openPlayer } from './helpers/player.mjs';

const chromium = findBrowser();
const subvideo = options => ({
  id: 'child', kind: 'webvideo', src: 'child.json', start_ms: 0, end_ms: 6000, music: true, ...options,
});

describe('player', { skip: chromium ? false : 'Chromium unavailable', timeout: 60000 }, () => {
  let browser;
  before(async () => { browser = await launchCdp(chromium); });
  after(async () => { await browser?.close(); });

  test('embedded navigation reports source time while the scrubber shows cut time', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 120000,
        chapters: [chapter('intro', 5250, 15250), chapter('demo', 60000, 90000)],
        cuts: [cut('intro', 'demo')],
      }),
      embed: 'cut="cut"',
    });
    const result = await run(async ({ host, get, until, share }) => {
      const initial = host.state.elapsedMs;
      host.seek(62000);
      await until(() => host.state.elapsedMs === 62000);
      const time = get('#wv-time').textContent;
      const aria = get('.wv-scrub').getAttribute('aria-valuetext');
      host.seek(25000);
      await until(() => host.state.elapsedMs === 60000);
      host.seek(5300);
      await until(() => host.state.elapsedMs === 5300);
      return { initial, time, aria, params: share() };
    });
    assert.equal(result.initial, 5250);
    assert.equal(result.time, '0:12 / 0:40');
    assert.equal(result.aria, '0:12 of 0:40');
    assert.equal(result.params.cut, 'cut');
    assert.equal(result.params.t, '5.3');
  });

  test('chapter controls update on cut changes and retain the original chapter numbers', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        chapters: [chapter('A', 0, 2000), chapter('B', 2000, 4000), chapter('C', 4000, 6000)],
        cuts: [cut([500, 1500], [4500, 5500]), { ...cut('B'), id: 'solo' }],
      }),
      embed: 'cut="cut"',
    });
    const result = await run(async ({ host, get, until }) => {
      const prev = get('#wv-prev-btn');
      const next = get('#wv-next-btn');
      next.click();
      await until(() => host.state.elapsedMs === 4500);
      const label = get('#wv-chapter-pill').textContent;
      host.setCut('');
      await until(() => !host.state.cutId);
      prev.click();
      await until(() => host.state.elapsedMs === 2000);
      const full = [prev.disabled, next.disabled];
      host.setCut('solo');
      await until(() => host.state.cutId === 'solo');
      const solo = [prev.disabled, next.disabled];
      host.setCut('cut');
      await until(() => host.state.elapsedMs === 4500);
      prev.click();
      await until(() => host.state.elapsedMs === 500);
      return { label, full, solo, first: [prev.disabled, next.disabled] };
    });
    assert.match(result.label, /^03\/03 · C/);
    assert.deepEqual(result.full, [false, false]);
    assert.deepEqual(result.solo, [true, true]);
    assert.deepEqual(result.first, [true, false]);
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
        companion: { open: false, cues: [{ at_ms: 301, open: true }] },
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
      const crossed = playing() && !get('#wv-workspace').classList.contains('panel-open');
      advance();
      return { crossed, playing: playing(), caption: get('#wv-captions').textContent.trim(),
        chapter: get('#wv-chapter-pill').textContent, disabled: get('[data-chapter-id="Two"] .wv-chapter-head').disabled };
    });
    assert.ok(result.crossed && !result.playing && result.disabled);
    assert.equal(result.caption, 'Included');
    assert.match(result.chapter, /One/);
  });

  test('reveal clears search and Return restores a consumed pause after a scene jump', async t => {
    const action = { kind: 'reveal', snippet: 'demo' };
    const run = await openPlayer(t, browser, {
      video: manifest({
        chapters: [chapter('chapter', 0, 6000, { snippets: [{ id: 'demo', kind: 'code', code: 'play()' }] })],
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
      const card = get('[data-snippet-id="demo"].wv-reveal-highlight');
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
    const reveal = { kind: 'reveal', tab: 'code' };
    const run = await openPlayer(t, browser, {
      video: manifest({ visuals: [subvideo({ cut: 'cut' })] }),
      child: manifest({
        chapters: [chapter('full', 0, 6000)], cuts: [cut([1500, 3000], [4000, 5000])],
        interactions: [
          button('hidden', 4050, 4300, reveal, 'start'),
          { id: 'choice', kind: 'choice', start_ms: 4000, end_ms: 5000, choices: [
            { id: 'hidden-code', label: 'Code', action: reveal },
            { id: 'jump', label: 'Jump', action: { kind: 'seek', chapter: 'full' } },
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
            action: { kind: 'seek', at_ms: 0 },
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

  test('companion cues reveal snippets and links without stealing focus, respect omitted or false open, and hide follow narrator', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        chapters: [{
          ...chapter('One', 0, 6000),
          transcript: [{
            id: 'tr1',
            start_ms: 0,
            end_ms: 6000,
            text: 'Hello world',
            words: [{ text: 'Hello', start_ms: 0, end_ms: 500 }, { text: 'world', start_ms: 500, end_ms: 1000 }],
          }],
          snippets: [{ id: 's1', kind: 'code', label: 'Setup', language: 'json', code: '{}' }],
          links: [{ id: 'l1', label: 'Spec', url: 'https://example.com/spec' }],
        }],
        companion: {
          open: false,
          tab: 'all',
          cues: [
            { at_ms: 50, snippet: 's1' },
            { at_ms: 150, open: true, tab: 'all' },
            { at_ms: 250, open: true, snippet: 's1' },
            { at_ms: 350, open: false, link: 'l1' },
          ],
        },
      }),
    });
    const result = await run(async ({ get, play, advance }) => {
      const isOpen = () => get('#wv-workspace').classList.contains('panel-open');
      await play();
      advance(1); // t=100ms: crosses { at_ms: 50, snippet: 's1' } with open omitted
      const step1 = {
        open: isOpen(),
        codeSelected: get('.wv-tab[data-tab="code"]').classList.contains('active'),
        highlighted: Boolean(get('[data-snippet-id="s1"].wv-reveal-highlight')),
      };
      advance(1); // t=200ms: crosses { at_ms: 150, open: true, tab: 'all' }
      await new Promise(r => setTimeout(r, 720));
      get('.wv-body').dispatchEvent(new WheelEvent('wheel'));
      const followVisibleOnAll = !get('.wv-follow-btn').hidden;
      const playBtn = get('#wv-play-btn');
      playBtn.focus();
      advance(1); // t=300ms: crosses { at_ms: 250, open: true, snippet: 's1' }
      const step3 = {
        open: isOpen(),
        followHiddenOnCode: get('.wv-follow-btn').hidden,
        focusPreserved: document.activeElement === playBtn,
        highlighted: Boolean(get('[data-snippet-id="s1"].wv-reveal-highlight')),
      };
      advance(1); // t=400ms: crosses { at_ms: 350, open: false, link: 'l1' }
      const step4 = {
        open: isOpen(),
        linksSelected: get('.wv-tab[data-tab="links"]').classList.contains('active'),
        highlighted: Boolean(get('[data-link-id="l1"].wv-reveal-highlight')),
      };
      return { step1, followVisibleOnAll, step3, step4 };
    });
    assert.deepEqual(result.step1, { open: false, codeSelected: true, highlighted: true });
    assert.equal(result.followVisibleOnAll, true);
    assert.deepEqual(result.step3, {
      open: true,
      followHiddenOnCode: true,
      focusPreserved: true,
      highlighted: true,
    });
    assert.deepEqual(result.step4, { open: false, linksSelected: true, highlighted: true });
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

  for (const [name, segments, start, pause, expected] of [
    ['repeated', [[0, 500], [1000, 1500]], 1.49, [200, 500, 'end'], 1.499],
    ['adjacent', [[0, 500], [500, 1000]], 0.46, [10, 200, 'start'], 0.51],
  ]) {
    test(name + ' segments map child pauses and Resume to the current occurrence', async t => {
      const run = await openPlayer(t, browser, {
        video: manifest({ visuals: [subvideo({ segments: segments.map(([start_ms, end_ms]) => ({ start_ms, end_ms })) })] }),
        child: manifest({ interactions: [button('hold', pause[0], pause[1], undefined, pause[2])] }),
        query: 't=' + start,
      });
      const result = await run(async ({ play, advance, playing, get, share }) => {
        await play();
        advance();
        const hold = { playing: playing(), time: Number(share().t) };
        get('[data-interaction-id="hold"] button').click();
        return { hold, resumed: Number(share().t), playing: playing() };
      });
      assert.deepEqual(result.hold, { playing: false, time: expected });
      assert.ok(result.playing);
      assert.equal(result.resumed, pause[2] === 'end' ? 1.5 : expected);
    });
  }

  test('a 2x child pauses at 499.5 ms before the parent jumps across a cut', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        visuals: [subvideo({ segments: [{ start_ms: 0, end_ms: 500, rate: 2 }] })],
        cuts: [cut([0, 500], [1000, 2500])],
      }),
      child: manifest({ interactions: [button('hold', 700, 1000, undefined, 'end')] }),
      query: 'cut=cut&t=0.46',
    });
    const result = await run(async ({ play, advance, playing, get, share }) => {
      await play();
      advance();
      return { playing: playing(), time: share().t, active: !!get('[data-interaction-id="hold"]') };
    });
    assert.deepEqual(result, { playing: false, time: '0.499', active: true });
  });

  test('child pauses inside skipped trims and at the excluded gap boundary stay inactive', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({ visuals: [subvideo({ cut: 'cut', segments: [
        { start_ms: 0, end_ms: 500 },
        { start_ms: 500, end_ms: 800, trim_start_ms: 1700 },
        { start_ms: 1400, end_ms: 2400, trim_start_ms: 2300 },
      ] })] }),
      child: manifest({
        cuts: [cut([0, 1500], [3000, 5000])],
        interactions: [1000, 3500].map(ms => button('skip-' + ms, ms, ms + 100, undefined, 'start')),
      }),
      query: 't=0.25',
    });
    const result = await run(async ({ play, advance, playing, share }) => {
      await play();
      advance(8);
      return { playing: playing(), time: share().t };
    });
    assert.deepEqual(result, { playing: true, time: '1.05' });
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

  test('boxed hotspot tracks moving visual during playback and reveal preserves playback unless playback:"pause"', async t => {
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
        ],
        chapters: [chapter('ch1', 0, 6000, {
          snippets: [
            { id: 'scale-code', kind: 'code', label: 'Scale', code: 'scale(2)' },
            { id: 'pause-code', kind: 'code', label: 'Pause', code: 'pause()' },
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
            action: { kind: 'reveal', snippet: 'scale-code' },
          },
          {
            id: 'read-break',
            kind: 'cta',
            label: 'Continue',
            start_ms: 1400,
            end_ms: 1700,
            pause: 'start',
            action: { kind: 'resume' },
          },
          {
            id: 'pause-reveal',
            kind: 'hotspot',
            label: 'Pause on inspect',
            start_ms: 2000,
            end_ms: 5000,
            point: { x: 0.65, y: 0.6 },
            action: { kind: 'reveal', snippet: 'pause-code', playback: 'pause' },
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
        && Boolean(get('[data-snippet-id="scale-code"].wv-reveal-highlight'));
      const returnText = get('.wv-reveal-return')?.textContent?.trim() ?? '';

      // Advance to scheduled reading pause at 1400ms
      advance(10);
      const hitScheduledPause = !playing() && Number(share().t) === 1.4;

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
      const pausedAfterOptIn = !playing() && Boolean(get('[data-snippet-id="pause-code"].wv-reveal-highlight'));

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
      stayedPausedOnReveal: true,
      playingBeforeOptIn: true,
      pointLabelUnclipped: true,
      pausedAfterOptIn: true,
      playingAfterStageClick: true,
      pausedAfterSecondStageClick: true,
    });
  });

  test('visual-attached hotspot follows visual scale and rotation transforms without drawing a box', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        visuals: [
          {
            id: 'scaled-card',
            kind: 'svg',
            src: 'slide.svg',
            start_ms: 0,
            end_ms: 4000,
            box: { x: 0.35, y: 0.35, width: 0.3, height: 0.3 },
            motion: {
              keyframes: [
                { at_ms: 0, scale: 1, rotation_deg: 0 },
                { at_ms: 1000, scale: 2, rotation_deg: 20 },
              ],
            },
          },
        ],
        chapters: [chapter('ch1', 0, 4000, { snippets: [{ id: 's1', kind: 'code', code: 'scale(2)' }] })],
        interactions: [
          {
            id: 'whole-card',
            kind: 'hotspot',
            label: 'Scaled card',
            visual: 'scaled-card',
            start_ms: 0,
            end_ms: 4000,
            action: { kind: 'reveal', snippet: 's1' },
          },
        ],
      }),
      query: 't=1&panel=0',
    });

    const result = await run(async ({ play, get }) => {
      await play();
      const layer = get('#wv-stage-group .wv-layer');
      const btn = get('[data-interaction-id="whole-card"] button.wv-inter-hotspot-attached');
      const lr = layer.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      // Click near the scaled outer right edge (well outside the unscaled 0.3-wide box)
      const hitEl = document.elementFromPoint(br.left + br.width * 0.85, br.top + br.height * 0.5);
      return {
        widthMatch: Math.abs(br.width - lr.width) < 2,
        heightMatch: Math.abs(br.height - lr.height) < 2,
        leftMatch: Math.abs(br.left - lr.left) < 2,
        topMatch: Math.abs(br.top - lr.top) < 2,
        edgeHitsHotspot: hitEl === btn || btn.contains(hitEl),
      };
    });

    assert.deepEqual(result, {
      widthMatch: true,
      heightMatch: true,
      leftMatch: true,
      topMatch: true,
      edgeHitsHotspot: true,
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
          snippets: [{ id: 's1', kind: 'code', code: 'x = 1' }],
        })],
        interactions: [
          {
            id: 'seek-spot',
            kind: 'hotspot',
            label: 'Jump to 12s',
            start_ms: 0,
            end_ms: 10000,
            point: { x: 0.22, y: 0.2 },
            action: { kind: 'seek', at_ms: 12000 },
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
      const codeTab = get('.wv-tab[data-tab="code"]');
      codeTab.focus();
      dispatchKey(codeTab, ' ');
      const playingOnTabSpace = playing() && codeTab.getAttribute('aria-selected') === 'false';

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

      // Exit native fullscreen
      fsBtn.click();
      await wait(50);

      // 3. Rejected native fullscreen falls back to pseudo-fullscreen
      mode = 'reject';
      fsBtn.click();
      await wait(500);
      const pseudoOnReject = root.classList.contains('wv-pseudo-fullscreen') && fsBtn.classList.contains('alt');

      return {
        pseudoMidTransition,
        nativeEntered,
        nativeExited,
        pseudoAfterEarlyResolve,
        nativeAfterEarlyResolve,
        pseudoOnReject,
      };
    });

    assert.deepEqual(result, {
      pseudoMidTransition: false,
      nativeEntered: true,
      nativeExited: true,
      pseudoAfterEarlyResolve: false,
      nativeAfterEarlyResolve: true,
      pseudoOnReject: true,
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

      await play();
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
      };
    });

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

  test('playback switches navigator.audioSession.type to playback when supported', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({ audio: [music()] }),
    });
    const sessionType = await run(async ({ play }) => {
      const session = { type: 'auto' };
      Object.defineProperty(navigator, 'audioSession', { configurable: true, value: session });
      await play();
      return session.type;
    });
    assert.equal(sessionType, 'playback');
  });

  test('play starts without waiting for deferred clips or slow music and joins music once decoded', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 20000,
        lang: 'en',
        locales,
        audio: [
          { id: 'open', kind: 'sfx', src: 'bed.wav?part=open', start_ms: 0, end_ms: 2000, duration_ms: 2000 },
          { id: 'score', kind: 'music', src: 'bed.wav?part=score', duration_ms: 6000 },
          { id: 'later', kind: 'speech', src: 'bed.wav?part=later', start_ms: 12000, end_ms: 15000, duration_ms: 3000 },
        ],
      }),
    });

    const result = await run(async ({ get, until, playing, audio }) => {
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

      releaseScore();
      await until(() => audio.starts.length === 2);
      const startsAfterScore = audio.starts.length;

      releaseLater();
      return { startDelayMs, startsBeforeScore, startsAfterScore };
    });

    assert.equal(result.startsBeforeScore, 1);
    assert.equal(result.startsAfterScore, 2);
    assert.ok(result.startDelayMs < 1000, `expected play to start promptly, got ${result.startDelayMs}ms`);
  });

  test('late-decoded continue_on_pause music starts during an active interaction pause', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        lang: 'en',
        locales,
        interactions: [button('hold', 200, 1200, undefined, 'start')],
        audio: [
          { id: 'open', kind: 'sfx', src: 'bed.wav?part=open', start_ms: 0, end_ms: 2000, duration_ms: 2000 },
          music({ src: 'bed.wav?part=score' }),
        ],
      }),
    });

    const result = await run(async ({ get, until, play, playing, advance, audio }) => {
      const realFetch = window.fetch.bind(window);
      let releaseScore;
      const scoreGate = new Promise(resolve => { releaseScore = resolve; });
      let sawOpenFetch = false;
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('part=open')) sawOpenFetch = true;
        if (url.includes('part=score')) await scoreGate;
        return realFetch(input, init);
      };

      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => sawOpenFetch);

      await play();
      // Advance into the scheduled interaction pause before score finishes decoding.
      advance(3);
      await until(() => !playing() && !!get('[data-interaction-id="hold"]'));
      const startsAtPause = audio.starts.length;

      releaseScore();
      await until(() => audio.starts.length === 2);
      return {
        startsAtPause,
        startsAfterDecode: audio.starts.length,
        stillPaused: !playing(),
        joinedOffset: audio.starts[1],
      };
    });

    assert.equal(result.startsAtPause, 1);
    assert.equal(result.startsAfterDecode, 2);
    assert.equal(result.stillPaused, true);
    assert.ok(result.joinedOffset >= 0.19 && result.joinedOffset <= 0.25, `unexpected offset ${result.joinedOffset}`);
  });

  test('rolling audio window defers distant clips and paused music, reprioritizes on seek, and evicts out-of-window buffers', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 120000,
        lang: 'en',
        locales,
        audio: [
          { id: 'c0', kind: 'speech', src: 'bed.wav?part=c0', start_ms: 0, end_ms: 4000, duration_ms: 4000 },
          music({ src: 'bed.wav?part=score' }),
          { id: 'c1', kind: 'speech', src: 'bed.wav?part=c1', start_ms: 10000, end_ms: 14000, duration_ms: 4000 },
          { id: 'c2', kind: 'speech', src: 'bed.wav?part=c2', start_ms: 90000, end_ms: 94000, duration_ms: 4000 },
        ],
      }),
    });

    const result = await run(async ({ get, until, play, audio }) => {
      const realFetch = window.fetch.bind(window);
      const fetched = [];
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const m = url.match(/part=(c\d|score)/);
        if (m) fetched.push(m[1]);
        return realFetch(input, init);
      };

      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => fetched.includes('c0'));
      await new Promise(r => setTimeout(r, 80));
      const pausedFetched = [...fetched];

      await play();
      await until(() => fetched.includes('c1') && fetched.includes('score'));
      await new Promise(r => setTimeout(r, 80));
      const playingEarlyFetched = [...fetched];

      // Seek to 90s: c2 is prioritized immediately and c0/c1 are evicted outside the retention window.
      const scrub = get('.wv-scrub');
      const rect = scrub.getBoundingClientRect();
      const x90 = rect.left + (90000 / 120000) * rect.width;
      scrub.dispatchEvent(new PointerEvent('pointerdown', { clientX: x90, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
      scrub.dispatchEvent(new PointerEvent('pointerup', { clientX: x90, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
      await until(() => fetched.includes('c2') && audio.starts.length >= 3);
      const afterSeek90CountC0 = fetched.filter(x => x === 'c0').length;

      // Seek back to 0s: evicted c0 must be re-fetched and played cleanly.
      const x0 = rect.left + 1;
      scrub.dispatchEvent(new PointerEvent('pointerdown', { clientX: x0, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
      scrub.dispatchEvent(new PointerEvent('pointerup', { clientX: x0, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
      await until(() => fetched.filter(x => x === 'c0').length > afterSeek90CountC0);

      return {
        pausedFetched,
        playingEarlyFetched,
        fetchedC2: fetched.includes('c2'),
        refetchedC0AfterEviction: fetched.filter(x => x === 'c0').length > afterSeek90CountC0,
      };
    });

    assert.deepEqual(result.pausedFetched, ['c0']);
    assert.deepEqual([...new Set(result.playingEarlyFetched)].sort(), ['c0', 'c1', 'score']);
    assert.equal(result.fetchedC2, true);
    assert.equal(result.refetchedC0AfterEviction, true);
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
        await new Promise(r => setTimeout(r, 15));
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
      await new Promise(r => setTimeout(r, 60));
      return { fetched: [...fetched].sort() };
    });

    assert.deepEqual(result.fetched, ['seg1', 'seg2']);
  });

  test('paused deep link warms the resolved initial timestamp instead of t=0', async t => {
    const run = await openPlayer(t, browser, {
      query: 't=67',
      video: manifest({
        duration_ms: 100000,
        audio: [
          { id: 'start', kind: 'speech', src: 'bed.wav?part=start', start_ms: 0, end_ms: 4000, duration_ms: 4000 },
          { id: 'deep', kind: 'speech', src: 'bed.wav?part=deep', start_ms: 66000, end_ms: 70000, duration_ms: 4000 },
        ],
      }),
    });

    const result = await run(async ({ until }) => {
      const audioUrls = () => performance.getEntriesByType('resource')
        .map(e => e.name)
        .filter(name => name.includes('bed.wav?part='));
      await until(() => audioUrls().some(u => u.includes('part=deep')));
      await new Promise(r => setTimeout(r, 80));
      const urls = audioUrls();
      return {
        warmedDeep: urls.some(u => u.includes('part=deep')),
        warmedStart: urls.some(u => u.includes('part=start')),
      };
    });

    assert.equal(result.warmedDeep, true);
    assert.equal(result.warmedStart, false);
  });

  test('single seek evicts pre-seek active audio buffers immediately while playing or interaction-paused', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.json?locale=de' },
    ];
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 120000,
        lang: 'en',
        locales,
        interactions: [button('hold', 300, 1200, undefined, 'start')],
        audio: [
          { id: 'c0', kind: 'speech', src: 'bed.wav?part=c0', start_ms: 0, end_ms: 4000, duration_ms: 4000 },
          music({ id: 'bed0', src: 'bed.wav?part=bed0', start_ms: 0, end_ms: 5000, duration_ms: 5000 }),
          { id: 'c90', kind: 'speech', src: 'bed.wav?part=c90', start_ms: 90000, end_ms: 94000, duration_ms: 4000 },
        ],
      }),
    });

    const result = await run(async ({ get, until, play, advance, playing }) => {
      const realFetch = window.fetch.bind(window);
      const counts = { c0: 0, bed0: 0, c90: 0 };
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const m = url.match(/part=(c0|bed0|c90)/);
        if (m) counts[m[1]]++;
        return realFetch(input, init);
      };

      const seekTo = ms => {
        const scrub = get('.wv-scrub');
        const rect = scrub.getBoundingClientRect();
        const x = rect.left + (ms / 120000) * rect.width;
        scrub.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
        scrub.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: rect.top + rect.height / 2, bubbles: true, pointerId: 1 }));
      };

      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => counts.c0 === 1);

      // 1. Playing: c0 is actively playing -> single seek to 90s must evict c0 immediately.
      await play();
      await until(() => counts.bed0 === 1);
      const c0BeforePlayingSeek = counts.c0;
      seekTo(90000);
      await until(() => counts.c90 >= 1);
      seekTo(0);
      await until(() => counts.c0 > c0BeforePlayingSeek);
      const evictedOnPlayingSeek = counts.c0 > c0BeforePlayingSeek;

      // 2. Interaction pause: bed0 is actively continuing on pause -> single paused seek to 90s must evict bed0.
      advance(3);
      await until(() => !playing() && !!get('[data-interaction-id="hold"]'));
      const bed0BeforePausedSeek = counts.bed0;
      seekTo(90000);
      await new Promise(r => setTimeout(r, 60));
      seekTo(0);
      await play();
      await until(() => counts.bed0 > bed0BeforePausedSeek);
      const evictedOnPausedSeek = counts.bed0 > bed0BeforePausedSeek;

      return { evictedOnPlayingSeek, evictedOnPausedSeek };
    });

    assert.equal(result.evictedOnPlayingSeek, true);
    assert.equal(result.evictedOnPausedSeek, true);
  });

  test('built-in stage interactions inherit Companion theme tokens and allow independent overrides', async t => {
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
            point: { x: 0.5, y: 0.5 },
            choices: [
              { id: 'c1', label: 'Tonkotsu', action: { kind: 'resume' } },
              { id: 'c2', label: 'Yuzu Shio', action: { kind: 'resume' } },
            ],
          },
          {
            id: 'cta1',
            kind: 'cta',
            label: 'Done playing',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.2, y: 0.8 },
            action: { kind: 'resume' },
          },
          {
            id: 'hs1',
            kind: 'hotspot',
            label: 'Inspect garnish',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.8, y: 0.3 },
            action: { kind: 'resume' },
          },
        ],
      }),
    });

    const result = await run(async ({ get, until }) => {
      await until(() => !!get('.wv-inter-choice') && !!get('.wv-inter-cta') && !!get('.wv-inter-hotspot span') && !!get('.wv-panel'));
      const readColors = () => {
        const cs = el => getComputedStyle(el);
        return {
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

      return { dark, light, overridden };
    });

    // Dark theme: interactions inherit Companion ink and accent
    assert.equal(result.dark.choiceInk, result.dark.panelInk);
    assert.equal(result.dark.btnInk, result.dark.panelInk);
    assert.equal(result.dark.hotspotLabelInk, result.dark.panelInk);
    assert.equal(result.dark.ctaBg, 'rgb(255, 201, 120)');
    assert.equal(result.dark.ctaInk, 'rgb(11, 15, 25)');

    // Light theme: surface and ink flip together with Companion (not stuck dark)
    assert.notEqual(result.light.panelBg, result.dark.panelBg);
    assert.notEqual(result.light.choiceBg, result.dark.choiceBg);
    assert.notEqual(result.light.btnBg, result.dark.btnBg);
    assert.notEqual(result.light.hotspotLabelBg, result.dark.hotspotLabelBg);
    assert.equal(result.light.choiceInk, result.light.panelInk);
    assert.equal(result.light.btnInk, result.light.panelInk);
    assert.equal(result.light.hotspotLabelInk, result.light.panelInk);

    // Independent interaction token overrides affect stage interactions only, not Companion
    assert.equal(result.overridden.panelBg, result.light.panelBg);
    assert.equal(result.overridden.panelInk, result.light.panelInk);
    assert.equal(result.overridden.choiceBg, 'rgb(18, 52, 86)');
    assert.equal(result.overridden.choiceInk, 'rgb(250, 240, 230)');
    assert.equal(result.overridden.hotspotLabelBg, 'rgb(18, 52, 86)');
    assert.equal(result.overridden.ctaBg, 'rgb(220, 38, 38)');
  });

  test('compact stages keep question titles visible and clamp edge-placed interactions inside stage bounds', async t => {
    const run = await openPlayer(t, browser, {
      query: 't=0.5&panel=0',
      video: manifest({
        duration_ms: 4000,
        interactions: [
          {
            id: 'edge-choice',
            kind: 'choice',
            label: 'Choose your broth',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.85, y: 0.5 },
            choices: [
              { id: 'c1', label: 'Tonkotsu', action: { kind: 'resume' } },
              { id: 'c2', label: 'Yuzu Shio', action: { kind: 'resume' } },
              { id: 'c3', label: 'Spicy Miso', action: { kind: 'resume' } },
            ],
          },
          {
            id: 'edge-cta',
            kind: 'cta',
            label: 'Done playing →',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.875, y: 0.9 },
            action: { kind: 'resume' },
          },
          {
            id: 'edge-hotspot',
            kind: 'hotspot',
            label: 'Inspect right-bottom edge',
            start_ms: 0,
            end_ms: 2000,
            point: { x: 0.92, y: 0.92 },
            action: { kind: 'resume' },
          },
        ],
      }),
    });

    const result = await run(async ({ get, until, advance }) => {
      await until(() => !!get('.wv-inter-choice-title') && !!get('.wv-inter-cta') && !!get('.wv-inter-hotspot span'));
      // Simulate compact mobile stage width (390px wide) and flush ResizeObserver's rAF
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
            action: { kind: 'resume' },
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
          { lang: 'en', label: 'English', default: true, cues: [{ index: 0, start_ms: 0, end_ms: 6000, text: 'Hello' }] },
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
      query: 'token=SECRET_Q&utm_source=test&embed=1&controls=hidden',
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
      durationMs: 2000,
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

    // 3. Live UI state changes: theme, accent, captions, and prefers-reduced-motion
    const afterUi = await run(async ({ get, until }) => {
      const mainWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/main/')).contentWindow;
      const childWin = [...get('#wv-stage').querySelectorAll('iframe')].find(f => f.src.includes('/views/child/')).contentWindow;
      const themeSel = get('#wv-theme-select');
      themeSel.value = 'light';
      themeSel.dispatchEvent(new Event('change'));
      const accentIn = get('#wv-accent-input');
      accentIn.value = '#10b981';
      accentIn.dispatchEvent(new Event('input'));
      get('#wv-cc-btn').click();
      await until(() => {
        const m = mainWin.__contexts[mainWin.__contexts.length - 1];
        const c = childWin.__contexts[childWin.__contexts.length - 1];
        return m.theme === 'light' && m.accent === '#10b981' && m.captionsEnabled === true && c.theme === 'light' && c.captionsEnabled === true;
      });
      return {
        main: mainWin.__contexts[mainWin.__contexts.length - 1],
        child: childWin.__contexts[childWin.__contexts.length - 1],
      };
    });
    assert.equal(afterUi.main.theme, 'light');
    assert.equal(afterUi.main.accent, '#10b981');
    assert.equal(afterUi.main.captionsEnabled, true);
    assert.equal(afterUi.child.theme, 'light');
    assert.equal(afterUi.child.accent, '#10b981');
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
    assert.equal(afterCut.ctx.durationMs, 3000);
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

  test('webvideo:context omits chapterId outside half-open [start_ms, end_ms) chapter intervals', async t => {
    const viewHtml = `<!doctype html><meta charset="utf-8"><body><script>
      window.__contexts = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:context') window.__contexts.push(e.data);
      });
      window.parent.postMessage({ type: 'webvideo:applied', view: 'gap', step: 0 }, '*');
    </script></body>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 5000,
        chapters: [
          chapter('first', 1000, 2000),
          chapter('second', 3000, 4000),
        ],
        visuals: [
          { id: 'v1', kind: 'html', src: 'views/gap/index.html', view: 'gap', start_ms: 0, end_ms: 5000 },
        ],
      }),
      files: { 'views/gap/index.html': viewHtml },
      embed: '',
    });

    const sampled = await run(async ({ host, get, until }) => {
      await until(() => get('.wv-layer iframe')?.contentWindow?.__contexts?.length > 0);
      const win = get('.wv-layer iframe').contentWindow;
      const latest = () => {
        const c = win.__contexts[win.__contexts.length - 1];
        return { hasChapterId: 'chapterId' in c, chapterId: c.chapterId };
      };
      const results = { at0: latest() };

      const seekAndRead = async (ms, expectChapterId) => {
        host.seek(ms);
        await until(() => host.state.elapsedMs === ms && win.__contexts[win.__contexts.length - 1].chapterId === expectChapterId);
        return latest();
      };

      results.at1500 = await seekAndRead(1500, 'first');
      results.at2000 = await seekAndRead(2000, undefined);
      results.at2500 = await seekAndRead(2500, undefined);
      results.at3500 = await seekAndRead(3500, 'second');
      results.at4500 = await seekAndRead(4500, undefined);
      return results;
    });

    assert.deepEqual(sampled, {
      at0: { hasChapterId: false },
      at1500: { hasChapterId: true, chapterId: 'first' },
      at2000: { hasChapterId: false },
      at2500: { hasChapterId: false },
      at3500: { hasChapterId: true, chapterId: 'second' },
      at4500: { hasChapterId: false },
    });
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
      await until(() => host.state.playbackRate === 1.25);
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

  test('chapter gaps clear active chapter state without prematurely emitting final webvideo:chapter', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 3000,
        chapters: [
          chapter('first', 0, 1000),
          chapter('second', 2000, 3000),
        ],
      }),
      embed: '',
    });

    const result = await run(async ({ host, get, until, play, advance }) => {
      const chapterEvents = [];
      host.addEventListener('webvideo:chapter', ev => chapterEvents.push(ev.detail.chapterId));
      const pillAtStart = get('#wv-chapter-pill').textContent;
      await play();
      advance(12); // 1200ms -> inside gap [1000, 2000)
      host.pause();
      await until(() => host.state.status === 'paused');
      const pillInGap = get('#wv-chapter-pill').textContent;
      const gapStateChapter = host.state.chapterId;
      const chaptersBeforeEntry = [...chapterEvents];

      // Re-enter 'first', then advance into 'second' and to completion (3000ms)
      host.seek(500);
      await until(() => host.state.elapsedMs === 500);
      host.seek(2200);
      await until(() => host.state.elapsedMs === 2200);
      host.play();
      await until(() => host.state.status === 'playing');
      advance(12);
      await until(() => window.events.some(ev => ev.name === 'ended'));
      const pillAtEnd = get('#wv-chapter-pill').textContent;
      return {
        pillAtStart,
        pillInGap,
        gapStateChapter,
        chaptersBeforeEntry,
        pillAtEnd,
        endChapterId: host.state.chapterId,
        allChapters: [...chapterEvents],
      };
    });

    assert.match(result.pillAtStart, /01\/02/);
    assert.equal(result.pillInGap, 'Chapters');
    assert.equal(result.gapStateChapter, undefined, 'chapterId must clear to undefined inside a chapter gap');
    assert.deepEqual(result.chaptersBeforeEntry, [], 'gap must not prematurely emit final chapter');
    assert.deepEqual(result.allChapters, ['first', 'second'], 're-entering first and entering second must each emit webvideo:chapter');
    assert.equal(result.endChapterId, 'second', 'holding final visual frame at end keeps final chapter active');
    assert.match(result.pillAtEnd, /02\/02/);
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
            snippets: [{
              id: 'sn1',
              kind: 'code',
              label: 'Video helper',
              code: 'const tag = "<video>";',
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
      await new Promise(resolve => setTimeout(resolve, 400));
      const seekCountAfterWait = seekAttempts.length;
      const loadCountAfterWait = loadAttempts;

      // Once healthy again, an explicit user seek clears the recoverable seek-stall error and resumes real playback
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

  test('stage fullscreen hides footer, starts with Companion closed, allows manual/reveal/cue toggles, and restores prior Companion state', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 5000,
        chapters: [chapter('One', 0, 5000, {
          snippets: [{ id: 's1', kind: 'code', label: 'Config', language: 'json', code: '{"ok":true}' }],
        })],
        interactions: [
          {
            id: 'reveal-spot',
            kind: 'hotspot',
            label: 'Inspect config',
            start_ms: 0,
            end_ms: 5000,
            point: { x: 0.5, y: 0.5 },
            action: { kind: 'reveal', snippet: 's1' },
          },
        ],
        companion: {
          open: true,
          cues: [
            { at_ms: 150, open: true, snippet: 's1' },
            { at_ms: 450, open: false },
          ],
        },
      }),
    });

    const result = await run(async ({ get, play, advance, playing }) => {
      const root = get('#webvideo-root');
      const workspace = get('#wv-workspace');
      const stageWrap = get('#wv-stage-wrap');
      const footer = get('#wv-footer');
      const divider = get('#wv-divider');
      const companionHost = get('#wv-companion-host');
      const fsExit = get('#wv-fs-exit');
      const closeBtn = get('.wv-close');
      const searchInput = get('.wv-search');
      const isOpen = () => workspace.classList.contains('panel-open');
      const isShown = el => getComputedStyle(el).display !== 'none';
      const press = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      const overlaps = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);

      // Force pseudo-fullscreen fallback first so #wv-fs-exit layout and click behavior are exercised
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => false });
      Object.defineProperty(document, 'webkitFullscreenEnabled', { configurable: true, get: () => false });

      const initiallyOpen = isOpen();
      press('s');
      advance(1);
      const entryState = {
        inStageFs: root.classList.contains('wv-stage-fullscreen') && root.classList.contains('wv-pseudo-fullscreen'),
        footerHidden: !isShown(footer),
        panelClosed: !isOpen() && !isShown(companionHost) && !isShown(divider),
        fsExitVisibleInStageWrap: stageWrap.contains(fsExit) && isShown(fsExit),
      };

      // Authored cue with open: true opens Companion in stage fullscreen while #wv-footer stays hidden
      await play();
      advance(2); // t=200ms crosses { at_ms: 150, open: true, snippet: 's1' }
      const openedByCue = isOpen() && isShown(companionHost) && !isShown(footer);

      // Pressing T closes Companion, and pressing T again opens it in resizable split alongside stage
      press('t');
      advance(1); // t=300ms
      const closedBeforeReopen = !isOpen() && !isShown(companionHost);
      press('t');
      advance(1); // t=400ms
      const stageRectOpen = stageWrap.getBoundingClientRect();
      const compRectOpen = companionHost.getBoundingClientRect();
      const fsExitRect = fsExit.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      const openedWithT = {
        open: isOpen() && isShown(companionHost) && isShown(divider),
        footerHidden: !isShown(footer),
        splitSideBySide: stageRectOpen.width > 0 && compRectOpen.width > 0 && stageRectOpen.right <= compRectOpen.left + 8,
        fsExitInsideStage: fsExitRect.right <= stageRectOpen.right + 1,
        noExitCloseOverlap: !overlaps(fsExitRect, closeRect),
      };

      // Resizing divider adjusts split width cleanly in stage fullscreen
      divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      const resizedWider = companionHost.getBoundingClientRect().width > compRectOpen.width && !isShown(footer);

      // Authored cue with open: false closes Companion back to pure stage fullscreen
      advance(1); // t=500ms crosses { at_ms: 450, open: false }
      const closedByCue = !isOpen() && !isShown(companionHost) && !isShown(divider) && !isShown(footer);

      // Pressing T opens and closes Companion back to pure stage fullscreen
      press('t');
      advance(1);
      press('t');
      advance(1);
      const closedWithT = !isOpen() && !isShown(companionHost) && !isShown(divider) && !isShown(footer);

      // Pressing / opens Companion and focuses search; clicking Companion × closes it
      press('/');
      advance(1);
      const openedWithSlash = isOpen() && document.activeElement === searchInput && !isShown(footer);
      closeBtn.click();
      advance(1);
      const closedWithX = !isOpen() && !isShown(companionHost) && !companionHost.contains(document.activeElement);

      // On-stage reveal interaction remains rendered and opens Companion in stage fullscreen
      const spot = get('[data-interaction-id="reveal-spot"] button');
      spot.click();
      advance(1);
      const openedWithReveal = isOpen()
        && Boolean(get('[data-snippet-id="s1"].wv-reveal-highlight'))
        && !isShown(footer);

      // Close in stage fullscreen, then exit via #wv-fs-exit while playing: restores prior open=true without pausing
      press('t');
      advance(1);
      const playingBeforeExitClick = playing();
      fsExit.click();
      advance(1);
      const restoredOpenAfterFsExit = {
        exitedFs: !root.classList.contains('wv-stage-fullscreen') && !root.classList.contains('wv-pseudo-fullscreen'),
        footerShown: isShown(footer),
        restoredOpen: isOpen(),
        stillPlaying: playingBeforeExitClick && playing(),
      };

      // Now close Companion in normal mode (prior state = closed), enter stage fullscreen, open Companion, and switch to F
      press('t');
      advance(1);
      const closedBeforeStageFs = !isOpen();
      press('s');
      advance(1);
      press('t');
      advance(1);
      const openDuringStageFs = isOpen();
      press('f');
      advance(1);
      const restoredClosedOnSwitchToF = {
        inFullPlayerFs: root.classList.contains('wv-pseudo-fullscreen') && !root.classList.contains('wv-stage-fullscreen'),
        footerShown: isShown(footer),
        restoredClosed: !isOpen(),
      };

      // Open Companion in full-player fullscreen (F), switch to stage fullscreen (S), then exit via Escape
      press('t');
      advance(1);
      press('s');
      advance(1);
      const closedOnSwitchFromFToS = root.classList.contains('wv-stage-fullscreen') && !isOpen() && !isShown(footer);
      press('Escape');
      advance(1);
      const restoredOpenAfterEscape = !root.classList.contains('wv-pseudo-fullscreen')
        && !root.classList.contains('wv-stage-fullscreen')
        && isOpen()
        && isShown(footer);

      // Also verify native Fullscreen API entry/exit via S restores prior open state
      let fsEl = null;
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });
      Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => true });
      Object.defineProperty(root, 'requestFullscreen', {
        configurable: true,
        value: () => {
          fsEl = root;
          document.dispatchEvent(new Event('fullscreenchange'));
          return Promise.resolve();
        },
      });
      Object.defineProperty(document, 'exitFullscreen', {
        configurable: true,
        value: () => {
          fsEl = null;
          document.dispatchEvent(new Event('fullscreenchange'));
          return Promise.resolve();
        },
      });
      press('s');
      advance(1);
      const nativeStageEnteredClosed = fsEl === root && root.classList.contains('wv-stage-fullscreen') && !isOpen();
      press('s');
      advance(1);
      const nativeStageExitedRestoredOpen = fsEl === null && !root.classList.contains('wv-stage-fullscreen') && isOpen();

      return {
        initiallyOpen,
        entryState,
        openedByCue,
        closedBeforeReopen,
        openedWithT,
        resizedWider,
        closedByCue,
        closedWithT,
        openedWithSlash,
        closedWithX,
        openedWithReveal,
        restoredOpenAfterFsExit,
        closedBeforeStageFs,
        openDuringStageFs,
        restoredClosedOnSwitchToF,
        closedOnSwitchFromFToS,
        restoredOpenAfterEscape,
        nativeStageEnteredClosed,
        nativeStageExitedRestoredOpen,
      };
    });

    assert.equal(result.initiallyOpen, true);
    assert.deepEqual(result.entryState, {
      inStageFs: true,
      footerHidden: true,
      panelClosed: true,
      fsExitVisibleInStageWrap: true,
    });
    assert.equal(result.openedByCue, true);
    assert.equal(result.closedBeforeReopen, true);
    assert.deepEqual(result.openedWithT, {
      open: true,
      footerHidden: true,
      splitSideBySide: true,
      fsExitInsideStage: true,
      noExitCloseOverlap: true,
    });
    assert.equal(result.resizedWider, true);
    assert.equal(result.closedByCue, true);
    assert.equal(result.closedWithT, true);
    assert.equal(result.openedWithSlash, true);
    assert.equal(result.closedWithX, true);
    assert.equal(result.openedWithReveal, true);
    assert.deepEqual(result.restoredOpenAfterFsExit, {
      exitedFs: true,
      footerShown: true,
      restoredOpen: true,
      stillPlaying: true,
    });
    assert.equal(result.closedBeforeStageFs, true);
    assert.equal(result.openDuringStageFs, true);
    assert.deepEqual(result.restoredClosedOnSwitchToF, {
      inFullPlayerFs: true,
      footerShown: true,
      restoredClosed: true,
    });
    assert.equal(result.closedOnSwitchFromFToS, true);
    assert.equal(result.restoredOpenAfterEscape, true);
    assert.equal(result.nativeStageEnteredClosed, true);
    assert.equal(result.nativeStageExitedRestoredOpen, true);
  });

  test('Auto-open companion setting suppresses automatic companion open/close while preserving background cue sync and explicit viewer controls', async t => {
    const locales = [
      { lang: 'en', label: 'English', src: 'webvideo.json' },
      { lang: 'de', label: 'Deutsch', src: 'webvideo.de.json' },
    ];
    const baseVideo = (lang, chapterTitle, snippetCode) => manifest({
      duration_ms: 5000,
      lang,
      locales,
      chapters: [chapter(chapterTitle, 0, 5000, {
        id: 'ch-1',
        snippets: [{ id: 's1', kind: 'code', label: 'Config', language: 'json', code: snippetCode }],
        links: [{ id: 'l1', label: 'Docs', url: 'https://example.com/docs' }],
      })],
      interactions: [
        {
          id: 'reveal-spot',
          kind: 'hotspot',
          label: 'Inspect link',
          start_ms: 0,
          end_ms: 5000,
          point: { x: 0.5, y: 0.5 },
          action: { kind: 'reveal', link: 'l1' },
        },
      ],
      companion: {
        open: true,
        cues: [
          { at_ms: 150, open: true, snippet: 's1' },
          { at_ms: 450, open: false },
          { at_ms: 750, open: true, tab: 'links' },
        ],
      },
    });
    const run = await openPlayer(t, browser, {
      video: baseVideo('en', 'One', '{"lang":"en"}'),
      files: { 'webvideo.de.json': JSON.stringify(baseVideo('de', 'Eins', '{"lang":"de"}')) },
    });

    // 1. Default state: checked, manifest.companion.open=true opens Companion; unchecking persists to localStorage
    const initial = await run(({ get }) => {
      const check = get('#wv-auto-open-companion-check');
      const workspace = get('#wv-workspace');
      const defaultChecked = check.checked;
      const openedByDefault = workspace.classList.contains('panel-open');
      get('#wv-settings-btn').click();
      check.click();
      const stored = JSON.parse(localStorage.getItem('webvideo:prefs') || '{}');
      return { defaultChecked, openedByDefault, uncheckedAfterClick: !check.checked, storedAutoOpen: stored.autoOpenCompanion };
    });
    assert.deepEqual(initial, {
      defaultChecked: true,
      openedByDefault: true,
      uncheckedAfterClick: true,
      storedAutoOpen: false,
    });

    // 2. Reload without ?panel=1: preference persists, manifest.companion.open=true is suppressed,
    //    companion.cues open:true/false are suppressed while background tab/snippet sync and explicit controls work.
    await run.reload('');
    const afterReload = await run(async ({ get, play, advance, until }) => {
      const check = get('#wv-auto-open-companion-check');
      const workspace = get('#wv-workspace');
      const panelBtn = get('#wv-panel-btn');
      const searchInput = get('.wv-search');
      const isOpen = () => workspace.classList.contains('panel-open');
      const press = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

      const persistedUnchecked = !check.checked;
      const suppressedOnLoad = !isOpen();

      // Cross { at_ms: 150, open: true, snippet: 's1' } -> panel stays closed, snippet revealed in background
      await play();
      advance(2); // t=200ms
      const stayedClosedOnOpenCue = !isOpen();
      const activeTabAfterCue = get('.wv-tab[aria-selected="true"]')?.dataset.tab;
      const snippetHighlightedInBg = Boolean(get('[data-snippet-id="s1"].wv-reveal-highlight'));

      // Explicit T opens Companion (already on Code tab with snippet s1 highlighted), and crossing open: false does not auto-close it
      press('t');
      advance(1); // t=300ms
      const openedWithT = isOpen();
      advance(2); // t=500ms crosses { at_ms: 450, open: false }
      const stayedOpenOnCloseCue = isOpen();

      // Close via #wv-panel-btn, then cross { at_ms: 750, open: true, tab: 'links' } -> stays closed, tab updated in background
      panelBtn.click();
      advance(1); // t=600ms
      const closedWithBtn = !isOpen();
      advance(2); // t=800ms crosses { at_ms: 750, open: true, tab: 'links' }
      const stayedClosedOnTabCue = !isOpen();
      const tabUpdatedInBg = get('.wv-tab[aria-selected="true"]')?.dataset.tab;

      // Explicit #wv-panel-btn, /, and on-stage reveal interaction all open Companion
      panelBtn.click();
      const openedWithBtn = isOpen();
      panelBtn.click();
      press('/');
      const openedWithSlash = isOpen() && document.activeElement === searchInput;
      press('t');
      get('[data-interaction-id="reveal-spot"] button').click();
      const openedWithReveal = isOpen() && Boolean(get('[data-link-id="l1"].wv-reveal-highlight'));

      // Close Companion, switch locale -> preference stays unchecked and new manifest's companion.open: true is suppressed
      press('t');
      const langSelect = get('#wv-lang-select');
      langSelect.value = 'de';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => get('#wv-chapter-pill').textContent.includes('Eins'));
      const retainedAcrossLocale = !check.checked && !isOpen();

      return {
        persistedUnchecked,
        suppressedOnLoad,
        stayedClosedOnOpenCue,
        activeTabAfterCue,
        snippetHighlightedInBg,
        openedWithT,
        stayedOpenOnCloseCue,
        closedWithBtn,
        stayedClosedOnTabCue,
        tabUpdatedInBg,
        openedWithBtn,
        openedWithSlash,
        openedWithReveal,
        retainedAcrossLocale,
      };
    });
    assert.deepEqual(afterReload, {
      persistedUnchecked: true,
      suppressedOnLoad: true,
      stayedClosedOnOpenCue: true,
      activeTabAfterCue: 'code',
      snippetHighlightedInBg: true,
      openedWithT: true,
      stayedOpenOnCloseCue: true,
      closedWithBtn: true,
      stayedClosedOnTabCue: true,
      tabUpdatedInBg: 'links',
      openedWithBtn: true,
      openedWithSlash: true,
      openedWithReveal: true,
      retainedAcrossLocale: true,
    });

    // 3. Explicit ?panel=1 still opens Companion even when Auto-open companion is unchecked in webvideo:prefs
    await run.reload('panel=1');
    const explicitQuery = await run(({ get }) => ({
      persistedUnchecked: !get('#wv-auto-open-companion-check').checked,
      openedByQuery: get('#wv-workspace').classList.contains('panel-open'),
    }));
    assert.deepEqual(explicitQuery, { persistedUnchecked: true, openedByQuery: true });
  });
});
