import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { waitFor } from './chromium.mjs';
import { makeSilentWav } from './fixtures.mjs';
import { startPlayCli } from './server.mjs';

// Each case gets its own origin, storage and real packaged player.
export async function openPlayer(t, browser, { video, child, files, query = '', embed, audioSeconds = 6, realClock = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'webvideo-player-'));
  const write = (name, data) => {
    const dest = join(dir, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
  };
  let cli, tab;
  const errors = [];
  t.after(async () => {
    try {
      if (tab) await browser.send('Target.disposeBrowserContext', { browserContextId: tab.browserContextId });
    } finally {
      await cli?.stop();
      rmSync(dir, { recursive: true, force: true });
      assert.deepEqual(errors, [], 'Browser or HTTP failures');
    }
  });
  write('webvideo.json', JSON.stringify(video));
  if (child) write('child.json', JSON.stringify(child));
  for (const [name, data] of Object.entries(files ?? {})) write(name, data);
  write('slide.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"/>');
  if (video.audio || child?.audio) write('bed.wav', makeSilentWav(audioSeconds));
  if (embed !== undefined) {
    write('host.html', `<!doctype html><script type="module" src="/embed.js"></script>
      <webvideo-player src="/webvideo.json" ${embed} style="width:960px;height:540px"></webvideo-player>
      <script>
        window.events = [];
        for (const name of ['ready', 'state', 'interaction', 'ended', 'error']) {
          document.querySelector('webvideo-player').addEventListener('webvideo:' + name,
            event => events.push({ name, ...event.detail }));
        }
      </script>`);
  }
  cli = await startPlayCli(dir);
  tab = await browser.openTab(cli.url + (embed === undefined ? '?' + query : 'host.html'), errors);
  const evaluate = expression => browser.evaluate(tab.sessionId, expression);
  await waitFor(() => evaluate(embed === undefined
    ? "!!document.querySelector('#wv-play-btn')"
    : "window.events?.some(event => event.name === 'ready')"));
  await evaluate(`(${setupPlayer})(${Boolean(child)}, ${Boolean(realClock)})`);
  const run = scenario => browser.evaluate(tab.sessionId, `(${scenario})(window.controls)`, true);
  run.move = async (x, y) => {
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x), y: Math.round(y), button: 'none' }, tab.sessionId);
  };
  run.click = async (x, y) => {
    const px = Math.round(x);
    const py = Math.round(y);
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 }, tab.sessionId);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 }, tab.sessionId);
  };
  run.drag = async (x1, y1, x2, y2) => {
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(x1), y: Math.round(y1), button: 'left', clickCount: 1 }, tab.sessionId);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), button: 'left', buttons: 1 }, tab.sessionId);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(x2), y: Math.round(y2), button: 'left', buttons: 1 }, tab.sessionId);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(x2), y: Math.round(y2), button: 'left', clickCount: 1 }, tab.sessionId);
  };
  run.key = async (key, code = key === ' ' ? 'Space' : key, vk = key === ' ' ? 32 : 0) => {
    const down = { type: 'keyDown', key, code, ...(key.length === 1 ? { text: key } : {}), ...(vk ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}) };
    const up = { type: 'keyUp', key, code, ...(vk ? { windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk } : {}) };
    await browser.send('Input.dispatchKeyEvent', down, tab.sessionId);
    await browser.send('Input.dispatchKeyEvent', up, tab.sessionId);
  };
  run.emulateReducedMotion = async enabled => {
    await browser.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: enabled ? 'reduce' : 'no-preference' }],
    }, tab.sessionId);
  };
  run.reload = async (nextQuery = query) => {
    await evaluate('window.__wvBeforeReload = true');
    const url = cli.url + (embed === undefined ? (nextQuery ? '?' + nextQuery : '') : 'host.html');
    const navigation = await browser.send('Page.navigate', { url }, tab.sessionId);
    if (navigation.errorText) throw new Error(navigation.errorText);
    await waitFor(() => evaluate(embed === undefined
      ? "!window.__wvBeforeReload && !!document.querySelector('#wv-play-btn')"
      : "!window.__wvBeforeReload && window.events?.some(event => event.name === 'ready')"));
    await evaluate(`(${setupPlayer})(${Boolean(child)}, ${Boolean(realClock)})`);
  };
  return run;
}

// Runs in Chromium. Advance only the player window's animation frames. Network,
// audio decoding and host messages use readiness signals on the real clock.
async function setupPlayer(hasChild, realClock) {
  const host = document.querySelector('webvideo-player');
  const win = host?.shadowRoot.querySelector('iframe').contentWindow ?? window;
  const get = selector => win.document.querySelector(selector);
  const realPerfNow = performance.now.bind(performance);
  async function until(condition) {
    const deadline = realPerfNow() + 5000;
    while (!condition()) {
      if (realPerfNow() > deadline) throw new Error('Timed out waiting for ' + condition);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  if (hasChild) await until(() => get('.wv-substage .wv-stage-group'));

  const audio = { starts: [], stops: 0, curves: [] };
  const source = win.AudioBufferSourceNode.prototype;
  const { start, stop } = source;
  source.start = function(...args) { audio.starts.push(args[1]); return start.apply(this, args); };
  source.stop = function(...args) { audio.stops++; return stop.apply(this, args); };
  const param = win.AudioParam.prototype;
  const curve = param.setValueCurveAtTime;
  param.setValueCurveAtTime = function(...args) {
    const result = curve.apply(this, args);
    audio.curves.push(args[2]);
    return result;
  };

  const frames = new Map();
  let id = 0;
  let clock = win.performance.now();
  let audioClockSec = 1;
  let inAdvance = false;
  if (!realClock) {
    if (win.BaseAudioContext) {
      Object.defineProperty(win.BaseAudioContext.prototype, 'currentTime', {
        configurable: true,
        get() { return audioClockSec; },
      });
    }
    win.setInterval = () => 0;
    win.clearInterval = () => {};
    win.requestAnimationFrame = fn => {
      if (!inAdvance && frames.size === 0) {
        clock = win.performance.now();
      }
      frames.set(++id, fn);
      return id;
    };
    win.cancelAnimationFrame = key => frames.delete(key);
  }
  const playing = () => get('#wv-play-btn').getAttribute('aria-label') === 'Pause';
  async function play() {
    get('#wv-play-btn').click();
    await until(() => (realClock ? playing() : frames.size) && (get('#wv-music-btn').hidden || audio.starts.length));
  }
  function advance(count = 1) {
    inAdvance = true;
    try {
      for (let i = 0; i < count; i++) {
        clock += 100;
        audioClockSec += 0.1;
        const batch = [...frames.values()];
        frames.clear();
        for (const fn of batch) fn(clock);
      }
    } finally {
      inAdvance = false;
    }
  }
  function share() {
    get('#wv-share-btn').click();
    const params = new URL(get('#wv-share-url').value).searchParams;
    get('#wv-share-btn').click();
    return Object.fromEntries(params);
  }
  window.controls = { host, win, get, until, play, advance, playing, share, audio };
}
