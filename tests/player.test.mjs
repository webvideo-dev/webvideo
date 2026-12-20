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
      const bufferingHiddenWhileWaiting = get('#wv-buffering').hidden;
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
    assert.equal(result.bufferingHiddenWhileWaiting, false);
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

  test('hidden controls skip per-frame footer DOM updates, preserve chapter events, and refresh immediately on restore', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        chapters: [
          chapter('intro', 0, 2000),
          chapter('middle', 2000, 4000),
          chapter('outro', 4000, 6000),
        ],
      }),
      embed: 'controls="hidden"',
    });

    const result = await run(async ({ host, get, until, advance }) => {
      const iframeWin = host.shadowRoot.querySelector('iframe').contentWindow;
      const ctrl = await iframeWin.__webvideoReady;
      const footer = get('#wv-footer');
      const chapterEvents = [];
      host.addEventListener('webvideo:chapter', e => chapterEvents.push(e.detail.chapterId));

      let footerMutations = 0;
      const mo = new iframeWin.MutationObserver(recs => { footerMutations += recs.length; });
      mo.observe(footer, { subtree: true, attributes: true, characterData: true, childList: true });

      const initialHidden = footer.hidden;
      const initialAriaNow = get('.wv-scrub').getAttribute('aria-valuenow');
      const initialTimeText = get('#wv-time').textContent;

      // Play across chapter boundary (0 -> 2500ms) while controls are hidden
      ctrl.play();
      await new Promise(r => setTimeout(r, 10));
      // Discrete play() updates #wv-play-btn accessibility state once; frames must emit 0 mutations
      footerMutations = 0;
      advance(25);
      await new Promise(r => setTimeout(r, 20));
      const mutationsWhileHidden = footerMutations;
      const ariaWhileHidden = get('.wv-scrub').getAttribute('aria-valuenow');
      const timeWhileHidden = get('#wv-time').textContent;
      const stateWhileHidden = ctrl.getState();

      // Restore controls live via <webvideo-player> attribute (must not reload iframe)
      const frameBeforeToggle = host.shadowRoot.querySelector('iframe').contentWindow;
      host.removeAttribute('controls');
      await until(() => !footer.hidden);
      const sameWindow = host.shadowRoot.querySelector('iframe').contentWindow === frameBeforeToggle;
      const ariaAfterRestore = Number(get('.wv-scrub').getAttribute('aria-valuenow'));
      const timeAfterRestore = get('#wv-time').textContent;
      const pillAfterRestore = get('#wv-chapter-pill').textContent;
      const prevDisabledAfterRestore = get('#wv-prev-btn').disabled;
      const nextDisabledAfterRestore = get('#wv-next-btn').disabled;

      // Hide again via controller API while paused and seek to outro (4500ms)
      ctrl.pause();
      ctrl.setControlsVisible(false);
      await new Promise(r => setTimeout(r, 20));
      footerMutations = 0;
      ctrl.seek(4500);
      await new Promise(r => setTimeout(r, 20));
      const mutationsOnHiddenSeek = footerMutations;

      // Restore via controller API while paused -> must refresh synchronously
      ctrl.setControlsVisible(true);
      const timeAfterSecondRestore = get('#wv-time').textContent;
      const pillAfterSecondRestore = get('#wv-chapter-pill').textContent;
      const nextDisabledAtOutro = get('#wv-next-btn').disabled;

      mo.disconnect();
      return {
        initialHidden,
        initialAriaNow,
        initialTimeText,
        mutationsWhileHidden,
        ariaWhileHidden,
        timeWhileHidden,
        stateWhileHidden,
        chapterEvents,
        sameWindow,
        ariaAfterRestore,
        timeAfterRestore,
        pillAfterRestore,
        prevDisabledAfterRestore,
        nextDisabledAfterRestore,
        mutationsOnHiddenSeek,
        timeAfterSecondRestore,
        pillAfterSecondRestore,
        nextDisabledAtOutro,
      };
    });

    assert.equal(result.initialHidden, true);
    assert.equal(result.mutationsWhileHidden, 0, 'hidden footer must receive zero DOM mutations during playback');
    assert.equal(result.ariaWhileHidden, result.initialAriaNow);
    assert.equal(result.timeWhileHidden, result.initialTimeText);
    assert.equal(result.stateWhileHidden.chapterId, 'middle');
    assert.equal(result.stateWhileHidden.controlsVisible, false);
    assert.ok(result.chapterEvents.includes('middle'), 'chapter events must still fire while controls are hidden');
    assert.equal(result.sameWindow, true, 'toggling controls attribute must not reload the iframe');
    assert.ok(result.ariaAfterRestore >= 35 && result.ariaAfterRestore <= 50);
    assert.equal(result.timeAfterRestore, '0:02 / 0:06');
    assert.match(result.pillAfterRestore, /02\/03 · middle/);
    assert.equal(result.prevDisabledAfterRestore, false);
    assert.equal(result.nextDisabledAfterRestore, false);
    assert.equal(result.mutationsOnHiddenSeek, 0, 'seeking while controls are hidden must not mutate hidden footer DOM');
    assert.equal(result.timeAfterSecondRestore, '0:04 / 0:06');
    assert.match(result.pillAfterSecondRestore, /03\/03 · outro/);
    assert.equal(result.nextDisabledAtOutro, true);
  });

  test('html layers preserve frame updates by default and honor updates: "change" across steps, media, pauses, seeks and loops', async t => {
    const htmlView = id => `<!doctype html><html><body><script>
      window.__steps = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:step') {
          window.__steps.push({
            view: e.data.view,
            step: e.data.step,
            seek: e.data.seek,
            elapsedMs: Math.round(e.data.elapsedMs),
            playing: e.data.playing,
            rate: e.data.rate,
            muted: e.data.muted,
            media: e.data.media ? e.data.media.map(m => ({
              target: m.target,
              active: m.active,
              playing: m.playing,
              timeSec: Math.round(m.timeSec * 100) / 100,
            })) : undefined,
          });
          parent.postMessage({ type: 'webvideo:applied', view: e.data.view, step: e.data.step }, '*');
        }
      });
    </script></body></html>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 3000,
        chapters: [chapter('c1', 0, 1500), chapter('c2', 1500, 3000)],
        visuals: [
          {
            id: 'animated',
            kind: 'html',
            src: 'views/animated/index.html',
            view: 'anim',
            start_ms: 0,
            end_ms: 3000,
          },
          {
            id: 'change-steps',
            kind: 'html',
            src: 'views/steps/index.html',
            view: 'deck',
            updates: 'change',
            start_ms: 0,
            end_ms: 3000,
            steps: [
              { at_ms: 0, step: 0 },
              { at_ms: 1000, step: 1 },
              { at_ms: 2000, step: 2 },
            ],
          },
          {
            id: 'change-media',
            kind: 'html',
            src: 'views/media/index.html',
            view: 'player',
            updates: 'change',
            start_ms: 0,
            end_ms: 3000,
            media: [{
              target: 'clip',
              segments: [{ start_ms: 1000, end_ms: 1800, trim_start_ms: 500 }],
            }],
          },
        ],
        interactions: [
          { ...button('gate', 1500, 2200), pause: 'start' },
        ],
      }),
      files: {
        'views/animated/index.html': htmlView('animated'),
        'views/steps/index.html': htmlView('steps'),
        'views/media/index.html': htmlView('media'),
      },
      query: 'muted=1&loop=1',
    });

    const result = await run(async ({ until, play, advance }) => {
      const ctrl = await window.__webvideoReady;
      const frameByTitle = name => Array.from(document.querySelectorAll('iframe')).find(f => f.src.includes(`/views/${name}/`));
      await until(() => {
        const a = frameByTitle('animated')?.contentWindow?.__steps;
        const s = frameByTitle('steps')?.contentWindow?.__steps;
        const m = frameByTitle('media')?.contentWindow?.__steps;
        return a?.length > 0 && s?.length > 0 && m?.length > 0;
      });
      const resetLogs = () => {
        for (const name of ['animated', 'steps', 'media']) {
          frameByTitle(name).contentWindow.__steps.length = 0;
        }
      };
      const snapshot = () => ({
        animated: [...frameByTitle('animated').contentWindow.__steps],
        steps: [...frameByTitle('steps').contentWindow.__steps],
        media: [...frameByTitle('media').contentWindow.__steps],
      });

      resetLogs();
      await play();
      // Advance 0 -> 900ms (still in step 0 and before media segment at 1000ms)
      advance(9);
      await new Promise(r => setTimeout(r, 20));
      const phase1 = snapshot();

      // Advance 900 -> 1600ms: crosses step 1 (1000ms), enters active media segment (1000..1800), hits interaction pause at 1500ms!
      resetLogs();
      advance(7);
      await new Promise(r => setTimeout(r, 20));
      const phase2 = snapshot();
      const pausedAtInteraction = !ctrl.isPlaying();
      const pausedElapsed = Math.round(ctrl.getElapsedMs());

      // Resume past interaction pause and advance through media end (1800ms), step 2 (2000ms), post-media gap (2000..2900), and loop wrap (3000 -> 0)
      resetLogs();
      ctrl.play();
      advance(16);
      await new Promise(r => setTimeout(r, 20));
      const phase3 = snapshot();

      // Explicit seek while paused on updates: "change" must still deliver with seek: true
      ctrl.pause();
      await new Promise(r => setTimeout(r, 20));
      resetLogs();
      ctrl.seek(2400);
      await new Promise(r => setTimeout(r, 20));
      const phaseSeek = snapshot();

      return { phase1, phase2, pausedAtInteraction, pausedElapsed, phase3, phaseSeek };
    });

    // Phase 1 (0 -> 900ms, 9 playing frames):
    // - default animated HTML receives every frame
    assert.ok(result.phase1.animated.length >= 9, `default animated HTML should get per-frame updates, got ${result.phase1.animated.length}`);
    // - updates: "change" step view gets only the single playing=true transition
    assert.equal(result.phase1.steps.length, 1, 'change-driven step view should only get playing=true in phase 1');
    assert.equal(result.phase1.steps[0].playing, true);
    assert.equal(result.phase1.steps[0].step, 0);
    // - updates: "change" media view is in a pre-segment gap (0..900ms): only playing=true transition, zero steady-gap spam
    assert.equal(result.phase1.media.length, 1, 'change-driven media view in gap should not spam steady frames');
    assert.equal(result.phase1.media[0].media[0].active, false);

    // Phase 2 (900 -> 1500ms interaction pause):
    assert.equal(result.pausedAtInteraction, true, 'interaction pause must trigger at 1500ms');
    assert.equal(result.pausedElapsed, 1500);
    // - step view receives step=1 at 1000ms and playing=false at interaction pause (1500ms)
    assert.equal(result.phase2.steps.length, 2, `expected 2 step messages (step 1 + interaction pause), got ${JSON.stringify(result.phase2.steps)}`);
    assert.equal(result.phase2.steps[0].step, 1);
    assert.equal(result.phase2.steps[1].playing, false);
    assert.equal(result.phase2.steps[1].elapsedMs, 1500);
    // - media view receives frame updates during active segment (1000..1500ms) and playing=false at pause
    const activeMediaMsgs = result.phase2.media.filter(m => m.media[0].active && m.media[0].playing);
    assert.ok(activeMediaMsgs.length >= 4, 'embedded media segment must stay frame-synced while actively playing');
    assert.equal(result.phase2.media.at(-1).playing, false);
    assert.equal(result.phase2.media.at(-1).media[0].timeSec, 1);

    // Phase 3 (resume at 1500ms -> media ends 1800ms -> step 2 at 2000ms -> loop wrap to 0ms):
    // - step view gets resume (playing:true), step=2, and loop wrap (step=0, elapsedMs=0) — NOT 16 frames!
    assert.ok(result.phase3.steps.length <= 5, `expected only discrete transitions in phase 3, got ${result.phase3.steps.length}`);
    assert.ok(result.phase3.steps.some(m => m.step === 2), 'step 2 must be delivered');
    assert.ok(result.phase3.steps.some(m => m.step === 0 && m.elapsedMs === 0), 'loop wrap must deliver step 0 at 0ms');
    // - media view gets active segment updates (1500..1800), gap exit at 1800, then stays quiet during 1900..2900 gap until loop wrap!
    const gapQuietMsgs = result.phase3.media.filter(m => m.elapsedMs >= 1900 && m.elapsedMs < 3000);
    assert.equal(gapQuietMsgs.length, 0, 'change-driven media view must skip steady frames in post-segment gap');

    // Phase 4 (explicit seek while paused):
    assert.equal(result.phaseSeek.steps.length, 1);
    assert.equal(result.phaseSeek.steps[0].seek, true);
    assert.equal(result.phaseSeek.steps[0].step, 2);
    assert.equal(result.phaseSeek.steps[0].elapsedMs, 2400);
  });

  test('direct-mount state and event subscriptions avoid paused polling, track cut display time, and clear on destroy', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        chapters: [
          chapter('a', 0, 2000),
          chapter('b', 2000, 4000),
          chapter('c', 4000, 6000),
        ],
        cuts: [cut('a', 'c')],
      }),
      query: 'controls=hidden&muted=1',
    });

    const result = await run(async ({ advance }) => {
      const ctrl = await window.__webvideoReady;
      const discrete = [];
      const throttled = [];
      const events = [];

      const unsubDiscrete = ctrl.subscribe(s => discrete.push(s), { immediate: false });
      const unsubThrottled = ctrl.subscribe(s => throttled.push(s), { timeIntervalMs: 250 });
      const unsubEvents = ctrl.subscribeEvents(e => events.push(e));

      const initialSnapshot = throttled[0];

      // Paused interval: zero callbacks should fire without state changes
      await new Promise(r => setTimeout(r, 320));
      const discreteWhilePaused = discrete.length;
      const throttledWhilePaused = throttled.length;

      // Apply named cut (includes a: 0..2000 and c: 4000..6000 -> displayDurationMs = 4000)
      ctrl.setCut('cut');
      ctrl.seek(4500);
      const cutSnap = ctrl.getState();

      // Play from 4500ms -> 6000ms (completion)
      discrete.length = 0;
      throttled.length = 0;
      events.length = 0;
      ctrl.play();
      // 15 ticks * 100ms = 1500ms -> reaches 6000ms end
      advance(16);
      const playingDiscrete = [...discrete];
      const playingThrottled = [...throttled];
      const playingEvents = [...events];

      // Paused after completion: zero callbacks
      const countAtEnd = throttled.length;
      await new Promise(r => setTimeout(r, 200));
      const countAfterWait = throttled.length;

      // Destroy must clear subscribers so no callbacks fire afterward
      ctrl.destroy();
      const countBeforePostDestroy = throttled.length;
      unsubDiscrete();
      unsubThrottled();
      unsubEvents();

      return {
        initialSnapshot,
        discreteWhilePaused,
        throttledWhilePaused,
        cutSnap,
        playingDiscrete,
        playingThrottled,
        playingEvents,
        countAtEnd,
        countAfterWait,
        countBeforePostDestroy,
      };
    });

    assert.equal(result.initialSnapshot.status, 'paused');
    assert.equal(result.initialSnapshot.controlsVisible, false);
    assert.equal(result.initialSnapshot.durationMs, 6000);
    assert.equal(result.initialSnapshot.displayDurationMs, 6000);
    assert.equal(result.initialSnapshot.revisionId, 1);

    assert.equal(result.discreteWhilePaused, 0, 'zero discrete callbacks while paused');
    assert.equal(result.throttledWhilePaused, 1, 'only immediate snapshot while paused — zero polling');

    assert.equal(result.cutSnap.cutId, 'cut');
    assert.equal(result.cutSnap.elapsedMs, 4500, 'source elapsedMs preserved');
    assert.equal(result.cutSnap.durationMs, 6000, 'source durationMs preserved');
    assert.equal(result.cutSnap.displayElapsedMs, 2500, 'cut-relative displayElapsedMs computed');
    assert.equal(result.cutSnap.displayDurationMs, 4000, 'cut-relative displayDurationMs computed');
    assert.equal(result.cutSnap.chapterId, 'c');

    // Discrete subscriber saw only play + ended (zero per-frame updates!)
    assert.deepEqual(result.playingDiscrete.map(s => s.status), ['playing', 'ended']);
    // Throttled subscriber (250ms over 1500ms) saw play + ~4-5 throttled ticks + ended (far fewer than 16 frames!)
    assert.ok(result.playingThrottled.length >= 4 && result.playingThrottled.length <= 8,
      `expected throttled ~250ms updates over 1500ms, got ${result.playingThrottled.length}`);
    assert.equal(result.playingThrottled.at(-1).status, 'ended');
    assert.ok(result.playingEvents.some(e => e.type === 'webvideo:ended'), 'subscribeEvents must receive webvideo:ended');
    assert.equal(result.countAfterWait, result.countAtEnd, 'zero callbacks while ended/paused');
  });

  test('cinema idle transitions notify controlsVisible subscribers and refresh controls on wake or cinema exit', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 6000,
        chapters: [
          chapter('intro', 0, 2000),
          chapter('middle', 2000, 4000),
          chapter('outro', 4000, 6000),
        ],
      }),
      query: 'muted=1',
    });

    const result = await run(async ({ get, advance }) => {
      const ctrl = await window.__webvideoReady;
      const root = get('#webvideo-root');
      const footer = get('#wv-footer');
      const cinemaCheck = get('#wv-cinema-check');

      let idleCallback = null;
      const origSetTimeout = window.setTimeout;
      const origClearTimeout = window.clearTimeout;
      window.setTimeout = (fn, delay, ...args) => {
        if (delay === 2800) {
          idleCallback = () => fn(...args);
          return 999999;
        }
        return origSetTimeout(fn, delay, ...args);
      };
      window.clearTimeout = id => {
        if (id === 999999) {
          idleCallback = null;
          return;
        }
        origClearTimeout(id);
      };

      const states = [];
      const unsub = ctrl.subscribe(s => states.push(s), { immediate: false });
      let footerMutations = 0;
      const mo = new MutationObserver(recs => { footerMutations += recs.length; });
      mo.observe(footer, { subtree: true, attributes: true, characterData: true, childList: true });

      try {
        cinemaCheck.checked = true;
        cinemaCheck.dispatchEvent(new Event('change'));
        ctrl.play();
        advance(3); // 300ms
        states.length = 0;

        // Trigger cinema idle hide -> must notify subscribers with controlsVisible: false
        idleCallback();
        const afterIdleHide = states.map(s => s.controlsVisible);
        const stateWhileIdle = ctrl.getState();

        // Advance across chapter boundary while cinema-idle -> zero footer DOM mutations
        mo.takeRecords();
        footerMutations = 0;
        advance(20); // 2300ms (chapter 'middle')
        await new Promise(r => origSetTimeout(r, 10));
        const mutationsWhileIdle = footerMutations;

        // Wake via pointermove -> must refresh footer immediately and notify controlsVisible: true
        states.length = 0;
        root.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
        const afterWake = states.map(s => s.controlsVisible);
        const timeAfterWake = get('#wv-time').textContent;
        const pillAfterWake = get('#wv-chapter-pill').textContent;

        // Re-enter idle, advance into 'outro', then exit Cinema mode directly via checkbox
        states.length = 0;
        idleCallback();
        const afterSecondIdle = states.map(s => s.controlsVisible);
        advance(20); // 4300ms (chapter 'outro')
        states.length = 0;
        cinemaCheck.checked = false;
        cinemaCheck.dispatchEvent(new Event('change'));
        const afterCinemaExit = states.map(s => s.controlsVisible);
        const timeAfterCinemaExit = get('#wv-time').textContent;
        const pillAfterCinemaExit = get('#wv-chapter-pill').textContent;

        return {
          afterIdleHide,
          stateWhileIdle,
          mutationsWhileIdle,
          afterWake,
          timeAfterWake,
          pillAfterWake,
          afterSecondIdle,
          afterCinemaExit,
          timeAfterCinemaExit,
          pillAfterCinemaExit,
        };
      } finally {
        unsub();
        mo.disconnect();
        window.setTimeout = origSetTimeout;
        window.clearTimeout = origClearTimeout;
      }
    });

    assert.deepEqual(result.afterIdleHide, [false], 'entering cinema idle must notify controlsVisible: false');
    assert.equal(result.stateWhileIdle.controlsVisible, false);
    assert.equal(result.mutationsWhileIdle, 0, 'cinema-idle footer must skip per-frame DOM updates');
    assert.deepEqual(result.afterWake, [true], 'waking from cinema idle must notify controlsVisible: true');
    assert.equal(result.timeAfterWake, '0:02 / 0:06');
    assert.match(result.pillAfterWake, /02\/03 · middle/);
    assert.deepEqual(result.afterSecondIdle, [false]);
    assert.deepEqual(result.afterCinemaExit, [true], 'exiting idle cinema mode must notify controlsVisible: true');
    assert.equal(result.timeAfterCinemaExit, '0:04 / 0:06', 'exiting idle cinema mode must immediately refresh footer time');
    assert.match(result.pillAfterCinemaExit, /03\/03 · outro/, 'exiting idle cinema mode must immediately refresh chapter pill');
  });

  test('short parent cut jumps propagate clock discontinuities to nested change-driven HTML views', async t => {
    const childHtml = `<!doctype html><html><body><script>
      window.__steps = [];
      window.addEventListener('message', e => {
        if (e.data && e.data.type === 'webvideo:step') {
          window.__steps.push({ elapsedMs: Math.round(e.data.elapsedMs), playing: e.data.playing, seek: e.data.seek });
          parent.postMessage({ type: 'webvideo:applied', view: e.data.view, step: e.data.step }, '*');
        }
      });
    </script></body></html>`;

    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 4000,
        chapters: [
          chapter('a', 0, 1000),
          chapter('skip', 1000, 1100),
          chapter('b', 1100, 4000),
        ],
        cuts: [cut('a', 'b')],
        visuals: [
          subvideo({ start_ms: 0, end_ms: 4000 }),
        ],
      }),
      child: manifest({
        duration_ms: 4000,
        visuals: [{
          id: 'nested-static',
          kind: 'html',
          src: 'views/nested/index.html',
          view: 'nested',
          updates: 'change',
          start_ms: 0,
          end_ms: 4000,
        }],
      }),
      files: {
        'views/nested/index.html': childHtml,
      },
      query: 'cut=cut&muted=1',
    });

    const result = await run(async ({ until, play, advance }) => {
      const iframe = () => document.querySelector('.wv-substage iframe');
      await until(() => iframe()?.contentWindow?.__steps?.length > 0);
      const log = iframe().contentWindow.__steps;
      log.length = 0;

      await play();
      advance(9); // 0 -> 900ms (steady frames before cut boundary)
      await new Promise(r => setTimeout(r, 20));
      const beforeCut = [...log];

      log.length = 0;
      advance(2); // 900 -> 1000ms (jumps 100ms across excluded 'skip' chapter to 1100ms, then 1200ms)
      await new Promise(r => setTimeout(r, 20));
      const acrossCut = [...log];

      return { beforeCut, acrossCut };
    });

    assert.equal(result.beforeCut.length, 1, 'nested change-driven HTML view must only receive playing: true during steady playback');
    assert.equal(result.beforeCut[0].playing, true);
    assert.equal(result.acrossCut.length, 1, 'short 100ms parent cut jump must deliver exactly one webvideo:step to nested change-driven HTML');
    assert.ok(result.acrossCut[0].elapsedMs >= 1100, `expected nested HTML elapsedMs >= 1100 after cut jump, got ${result.acrossCut[0].elapsedMs}`);
  });

  test('chapterId clears to undefined in chapter gaps and notifies subscribers without emitting malformed chapter events', async t => {
    const run = await openPlayer(t, browser, {
      video: manifest({
        duration_ms: 3000,
        chapters: [
          chapter('first', 0, 1000),
          chapter('second', 2000, 3000),
        ],
      }),
      query: 'controls=hidden&muted=1',
    });

    const result = await run(async ({ advance }) => {
      const ctrl = await window.__webvideoReady;
      const states = [];
      const chapterEvents = [];
      const unsubStates = ctrl.subscribe(s => states.push({ status: s.status, chapterId: s.chapterId, elapsedMs: s.elapsedMs }), { immediate: false });
      const unsubEvents = ctrl.subscribeEvents(e => {
        if (e.type === 'webvideo:chapter') chapterEvents.push(e.detail.chapterId);
      });

      const initialChapter = ctrl.getState().chapterId;
      ctrl.play();
      advance(12); // 1200ms -> inside gap [1000, 2000)
      const gapState = ctrl.getState();

      // Seek back into 'first' -> must restore chapterId and emit webvideo:chapter again
      ctrl.seek(500);
      const backInFirst = ctrl.getState();

      // Advance into 'second' and to completion (3000ms)
      ctrl.seek(2200);
      advance(10); // reaches 3000ms end
      const endState = ctrl.getState();

      unsubStates();
      unsubEvents();
      return { initialChapter, gapState, backInFirst, endState, states, chapterEvents };
    });

    assert.equal(result.initialChapter, 'first');
    assert.equal(result.gapState.chapterId, undefined, 'chapterId must clear to undefined inside a chapter gap');
    assert.ok(result.states.some(s => s.chapterId === undefined && s.elapsedMs >= 1000), 'discrete subscriber must be notified when leaving a chapter into a gap');
    assert.equal(result.backInFirst.chapterId, 'first');
    assert.deepEqual(result.chapterEvents, ['first', 'second'], 'webvideo:chapter must fire on re-entering first and entering second, never for gap');
    assert.equal(result.endState.status, 'ended');
    assert.equal(result.endState.chapterId, 'second', 'holding final visual frame at end keeps final chapter active');
  });
});
