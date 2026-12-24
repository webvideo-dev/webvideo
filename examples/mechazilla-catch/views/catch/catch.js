import { advance, handoff, hoverThrottle, limit, pinOffset, running, scripted } from './flight.js';
import { draw, ready } from './scene.js';
import { boom, impact, sound, unlock } from './sound.js';

const byId = id => document.getElementById(id);
const title = byId('title');
const headline = title.querySelector('h1');
const approachStartMs = 3000;
let opening = true;
let zoom = 1;
const canvas = byId('flight');
const plume = byId('plume');
const fuel = byId('fuel');
const throttle = byId('throttle');
const gimbal = byId('gimbal');
const reticlePip = byId('reticle-pip');
const cutNextBtn = byId('cut-next');
const buttons = [...document.querySelectorAll('#engines button')];
const touchControls = matchMedia('(pointer: coarse)');
// Cut outer engines 1 and 3 first so the single remaining landing engine (2) stays centered.
const CUT_ORDER = [0, 2, 1];
const keys = new Set();
let paused = true;
let flight = scripted(0);
let live = false;
let started = false;
let muted = true;
let visible = true;
let drag;
let lastFrame;
let animation;
let steering = 0;
let loaded = false;
let lastTouchCutAt = -1e9;

function write(id, text) {
  const node = byId(id);
  if (node && node.textContent !== text) node.textContent = text;
}

function decimal(value) {
  return Math.abs(value) < 0.05 ? '0.0' : value.toFixed(1);
}

function nextCutEngineIndex(f = flight) {
  return CUT_ORDER.find(i => f.engines[i]);
}

function render() {
  if (!loaded) return;
  draw(flight, zoom);
  byId('handoff').hidden = !live || started;
  document.body.classList.toggle('dragging', Boolean(drag));
  if (opening) return;
  const f = flight;
  const caught = f.armClose === 1;
  const offset = pinOffset(f);
  const active = running(f);
  const litEngines = f.engines.filter(Boolean).length;
  write('height', decimal(f.y));
  write('speed', decimal(f.vy));
  write('pitch', decimal(f.pitch));
  write('offset', decimal(offset));
  byId('speed').classList.toggle('good', f.vy >= 0 && f.vy <= 3);
  byId('offset').classList.toggle('good', Math.abs(offset) <= 2);
  byId('pitch').classList.toggle('good', Math.abs(f.pitch) <= 4);
  const percent = Math.ceil(f.fuel * 100 - 1e-8);
  if (fuel.getAttribute('aria-valuenow') !== String(percent)) {
    fuel.setAttribute('aria-valuenow', percent);
    fuel.style.setProperty('--remaining', percent + '%');
    fuel.classList.toggle('low', percent <= 20);
    write('reserve', percent + '%');
  }
  write('count', active + ' FIRING');
  byId('count').classList.toggle('armed', active === 1);
  const shownAngle = steering || f.gimbal;
  write('angle', decimal(shownAngle) + '°');
  write('power', Math.round(f.throttle * 100) + '%');
  throttle.value = Math.round(f.throttle * 100);
  gimbal.value = shownAngle;
  throttle.style.setProperty('--fill', throttle.value + '%');

  if (reticlePip) {
    const px = (shownAngle / 15) * 32;
    const py = (0.5 - f.throttle) * 44;
    reticlePip.style.setProperty('--pip-x', px.toFixed(1) + '%');
    reticlePip.style.setProperty('--pip-y', py.toFixed(1) + '%');
  }

  const controllable = live && f.fuel > 0 && !f.miss && f.contact === null;
  throttle.disabled = gimbal.disabled = !controllable;
  buttons.forEach((button, i) => {
    const state = f.engines[i] ? 'ON' : 'OFF';
    if (button.lastElementChild.textContent !== state) {
      button.lastElementChild.textContent = state;
      button.setAttribute('aria-label', f.engines[i] ? `Cut off engine ${i + 1}` : `Engine ${i + 1} off`);
    }
    button.classList.toggle('off', !f.engines[i]);
    button.disabled = !controllable || !f.engines[i];
  });

  const nextIdx = nextCutEngineIndex(f);
  cutNextBtn.disabled = !controllable || nextIdx === undefined;
  cutNextBtn.classList.toggle('caution', litEngines === 1 && controllable);
  if (nextIdx === undefined) {
    write('cut-title', 'All Engines Off');
    write('cut-sub', 'No restarts after cutoff');
  } else if (litEngines === 1) {
    write('cut-title', 'Cut Final Engine');
    write('cut-sub', `Keep Raptor ${nextIdx + 1} lit for catch`);
  } else {
    write('cut-title', 'Cut Engine');
    write('cut-sub', `Shut down Raptor ${nextIdx + 1} · ${litEngines} → ${litEngines - 1}`);
  }

  let phase = f.time <= handoff ? 'Final approach' : 'Catch replay';
  let hint = 'Catch on one engine at 3 m/s or less.';
  if (live) {
    phase = 'Manual control';
    if (!started) hint = touchControls.matches
      ? 'Left thumb: drag to steer. Right thumb: red cutoff.'
      : 'Drag or A/D + W/S to fly. Press O (or 1–3) to cut engines.';
    else if (f.fuel === 0) {
      phase = 'Free fall';
      hint = 'Fuel depleted. All engines off.';
    } else if (!f.engines.includes(true)) hint = 'All engines off. No restarts.';
    else if (!active) hint = 'Raise the throttle to add thrust.';
    else {
      const trim = Math.round(hoverThrottle(active) * 100);
      hint = active === 1 ? 'Armed. Stay at or below 3 m/s.' : 'Cut to one engine before contact.';
      hint += ' Hover at ' + trim + '%.';
    }
  }
  if (f.contact !== null) {
    phase = caught ? 'Arms locked' : 'Closing arms';
    hint = caught ? 'Pins seated. All engines shut down.' : 'One engine running until the arms lock.';
  }
  if (f.miss) {
    phase = 'Approach ended';
    hint = touchControls.matches
      ? 'Retry to take control from 18 m.'
      : 'Press R (or Retry) to take control from 18 m.';
  }
  write('phase', phase);
  write('hint', hint);
  const roundOver = caught || Boolean(f.miss);
  byId('reticle').hidden = !live || roundOver;
  byId('result').hidden = !roundOver;
  byId('result').classList.toggle('missed', !!f.miss);
  write('status', f.crash ? 'IMPACT' : f.miss ? 'CATCH MISSED' : 'Starship has landed');
  write('reason', f.miss);
  write('retry-label', caught ? 'Replay' : 'Retry');
  byId('result-actions').hidden = !paused;
}

function clearInput() {
  keys.clear();
  drag = null;
  steering = 0;
}

function reset() {
  clearInput();
  flight = scripted(handoff);
  started = false;
  lastFrame = undefined;
  if (plume.paused) plume.play().catch(() => {});
  window.focus();
  canvas.focus({ preventScroll: true });
  render();
}

function begin() {
  if (!live || flight.contact !== null || flight.miss || !flight.fuel) return false;
  unlock();
  if (plume.paused) plume.play().catch(() => {});
  started = true;
  return true;
}

function cutOff(i) {
  if (i === undefined || !flight.engines[i] || !begin()) return;
  flight.engines[i] = false;
  flight.cuts[i] = flight.time;
  impact();
  render();
}

function cutNextEngine() {
  const nextIdx = nextCutEngineIndex();
  if (nextIdx !== undefined) cutOff(nextIdx);
}

function tick(now) {
  const dt = Math.min((now - (lastFrame ?? now)) / 1000, 0.06);
  lastFrame = now;
  const f = flight;
  const pressed = (key, arrow) => Number(keys.has(key) || keys.has(arrow));
  if (started && !f.miss) {
    const turn = pressed('d', 'arrowright') - pressed('a', 'arrowleft');
    const power = pressed('w', 'arrowup') - pressed('s', 'arrowdown');
    const wasClosed = f.armClose === 1;
    const hadFuel = f.fuel > 0;
    const steps = Math.ceil(dt * 120);
    for (let i = 0; i < steps && !f.miss; i++) {
      advance(f, dt / steps, turn * 15 || steering, power);
    }
    if (hadFuel && !f.fuel) {
      clearInput();
      impact();
    }
    if (f.crash) boom();
    if (!wasClosed && f.armClose === 1) impact(true);
    if (!f.fuel || f.armClose === 1 || f.miss) plume.pause();
  } else {
    // Animate the exhaust while waiting, without consuming fuel or advancing physics.
    f.time += dt;
  }
  sound(f, live && visible, muted || document.hidden);
  render();
  animation = requestAnimationFrame(tick);
}

buttons.forEach((button, i) => {
  // A second finger can release without a click while another finger steers.
  // Touch capture still sends pointerup here if the finger slid off the button.
  button.addEventListener('pointerup', event => {
    if (event.pointerType === 'touch' && button.contains(document.elementFromPoint(event.clientX, event.clientY))) {
      cutOff(i);
    }
  });
  // Mouse, keyboard and accessibility activation. cutOff ignores a duplicate click.
  button.addEventListener('click', () => cutOff(i));
});

cutNextBtn.addEventListener('pointerup', event => {
  if (event.pointerType === 'touch' && cutNextBtn.contains(document.elementFromPoint(event.clientX, event.clientY))) {
    lastTouchCutAt = performance.now();
    cutNextEngine();
  }
});
cutNextBtn.addEventListener('click', event => {
  if (event.detail > 0 && performance.now() - lastTouchCutAt < 450) return;
  cutNextEngine();
});

byId('rules-btn').addEventListener('click', event => {
  event.preventDefault();
  send({ type: 'webvideo:key', key: 't', code: 'KeyT' });
});
byId('top-resume').addEventListener('click', event => {
  event.preventDefault();
  if (paused) send({ type: 'webvideo:key', key: ' ', code: 'Space' });
});
function retryFlight() {
  if (live) reset();
  else send({ type: 'webvideo:navigate', view: 'catch', step: 1 });
}
byId('retry').addEventListener('click', retryFlight);
byId('resume').addEventListener('click', event => {
  event.preventDefault();
  if (paused) send({ type: 'webvideo:key', key: ' ', code: 'Space' });
});
throttle.addEventListener('input', () => {
  if (begin()) flight.throttle = throttle.valueAsNumber / 100;
});
gimbal.addEventListener('input', () => {
  if (begin()) steering = gimbal.valueAsNumber;
});
function center() { steering = 0; }
gimbal.addEventListener('pointerup', center);
gimbal.addEventListener('pointercancel', center);
canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0 || drag || !begin()) return;
  canvas.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, power: flight.throttle };
  render();
});
canvas.addEventListener('pointermove', event => {
  if (event.pointerId !== drag?.id || flight.miss || flight.contact !== null) return;
  steering = limit((event.clientX - drag.x) * 150 / canvas.clientWidth, -15, 15);
  flight.throttle = limit(drag.power + (drag.y - event.clientY) * 1.4 / canvas.clientHeight, 0, 1);
});
canvas.addEventListener('lostpointercapture', event => {
  if (event.pointerId === drag?.id) {
    drag = null;
    center();
    render();
  }
});
// An unused tap in the flight area must not resume the host player.
document.addEventListener('click', event => { if (live) event.preventDefault(); });

function onKeyDown(event) {
  if (!visible || event.altKey || event.metaKey || event.ctrlKey) return;
  const key = event.key.toLowerCase();
  if (key === 'r' && (live || (paused && !byId('result').hidden))) {
    event.preventDefault();
    if (!event.repeat) retryFlight();
    return;
  }
  if (!live || !['a','d','w','s','arrowleft','arrowright','arrowup','arrowdown','1','2','3','o'].includes(key)) return;
  event.preventDefault();
  if (event.repeat) return;
  if (key === 'o') cutNextEngine();
  else if (['1','2','3'].includes(key)) cutOff(Number(key) - 1);
  else if (begin()) keys.add(key);
}
function onKeyUp(event) {
  keys.delete(event.key.toLowerCase());
}
window.addEventListener('keydown', onKeyDown);
window.addEventListener('keyup', onKeyUp);
window.addEventListener('blur', clearInput);
try {
  if (parent && parent !== window && frameElement) {
    const lifecycle = new AbortController();
    window.addEventListener('pagehide', () => lifecycle.abort(), { once: true });
    const rootNode = frameElement.getRootNode();
    const host = rootNode.host;
    const playerRoot = frameElement.closest('#webvideo-root') ?? rootNode;
    const parentTargetEligible = event => {
      const doc = parent.document;
      const active = doc.activeElement;
      const idleFocus = !active || active === doc.body || active === doc.documentElement;
      const forThisPlayer = host
        ? active === host || (idleFocus && doc.querySelectorAll('webvideo-player').length <= 1)
        : idleFocus || Boolean(playerRoot?.contains?.(active));
      if (!forThisPlayer || playerRoot?.querySelector?.('dialog[open]')) return false;
      return !event.composedPath().some(node =>
        typeof node?.matches === 'function' &&
        node.matches('input, textarea, select, [contenteditable="true"], dialog[open], [role="menu"], [role="menuitem"], [role="menuitemradio"]')
      );
    };
    parent.addEventListener('keydown', event => {
      if (parentTargetEligible(event)) onKeyDown(event);
    }, { capture: true, signal: lifecycle.signal });
    parent.addEventListener('keyup', onKeyUp, { capture: true, signal: lifecycle.signal });
    parent.addEventListener('blur', clearInput, { signal: lifecycle.signal });
  }
} catch {}
// The player can hide this iframe on a direct seek into the finale.
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  if (!visible) sound(flight, false, true);
}).observe(canvas);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInput();
    sound(flight, false, true);
  }
});

function syncPlume(message) {
  const phase = message.elapsedMs / 1000 % 1.5;
  if (flight.armClose === 1) {
    plume.pause();
    return;
  }
  if (!message.playing) plume.pause();
  else {
    plume.playbackRate = message.rate || 1;
    if (plume.paused) plume.play().catch(() => {});
  }
  if (message.seek || !message.playing || Math.abs(plume.currentTime - phase) > 0.08) {
    plume.currentTime = phase;
  }
}

function apply(message) {
  // Both scenes share the same iframe. The flight clock starts after the title.
  const time = (message.elapsedMs - approachStartMs) / 1000;
  opening = time < 0;
  document.body.classList.toggle('opening', opening);
  const t = limit(-time / 0.85, 0, 1);
  zoom = t * t * (3 - 2 * t);
  if (opening) {
    // Leave the paused first frame clear for the player's own title and play button.
    headline.style.opacity = Math.min(1, message.elapsedMs / 250);
    title.style.opacity = Math.min(1, zoom * 1.7);
  }
  paused = !message.playing;
  const manual = paused && time === handoff;
  if (manual && !message.muted && (!live || muted)) unlock();
  muted = message.muted;
  if (manual !== live) {
    live = manual;
    document.body.classList.toggle('live', live);
    if (live) {
      reset();
      animation = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(animation);
      clearInput();
      sound(flight, false, muted);
    }
  }
  if (!live) {
    flight = scripted(Math.max(0, time));
    syncPlume(message);
    render();
  }
}

function measure(node) {
  const rect = node.getBoundingClientRect();
  return {
    x: rect.left / innerWidth, y: rect.top / innerHeight,
    width: rect.width / innerWidth, height: rect.height / innerHeight
  };
}

const send = data => parent.postMessage(data, '*');
window.addEventListener('message', async event => {
  if (event.source !== parent) return;
  const message = event.data;
  if (message?.type === 'webvideo:step') {
    apply(message);
    if (loaded) send({ type: 'webvideo:applied', view: message.view, step: message.step });
  } else if (message?.type === 'webvideo:measure') {
    await document.fonts.ready;
    const geometry = {};
    for (const { id, target } of message.targets ?? []) {
      if (!target?.selector) continue;
      const node = document.querySelector(target.selector);
      if (!node) continue;
      const box = measure(node);
      if (!box.width || !box.height) continue;
      geometry[id] = { box };
      if (node === headline) geometry[id].words = Array.from(headline.children, measure);
    }
    send({ type: 'webvideo:geometry', requestId: message.requestId, geometry });
  }
});
plume.addEventListener('seeked', () => { if (plume.paused) render(); });
plume.addEventListener('loadeddata', render);
await Promise.all([ready, document.fonts.ready]);
loaded = true;
render();
send({ type: 'webvideo:applied', view: opening ? 'title' : 'catch', step: 0 });
