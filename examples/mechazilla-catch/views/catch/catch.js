import { advance, handoff, hoverThrottle, limit, pinOffset, running, scripted } from './flight.js';
import { draw, ready } from './scene.js';
import { impact, sound, unlock } from './sound.js';

const byId = id => document.getElementById(id);
const canvas = byId('flight');
const plume = byId('plume');
const throttle = byId('throttle');
const gimbal = byId('gimbal');
const buttons = [...document.querySelectorAll('#engines button')];
const keys = new Set();
let flight = scripted(0);
let live = false;
let started = false;
let muted = true;
let drag;
let lastFrame;
let animation;
let steering = 0;
let loaded = false;

function write(id, text) {
  const node = byId(id);
  if (node.textContent !== text) node.textContent = text;
}

function decimal(value) {
  return Math.abs(value) < 0.05 ? '0.0' : value.toFixed(1);
}

function render() {
  if (!loaded) return;
  draw(flight);
  const f = flight;
  const caught = f.armClose === 1;
  const offset = pinOffset(f);
  const active = running(f);
  write('height', decimal(f.y));
  write('speed', decimal(f.vy));
  write('pitch', decimal(f.pitch));
  write('offset', decimal(offset));
  byId('speed').classList.toggle('good', f.vy >= 0 && f.vy <= 3);
  byId('offset').classList.toggle('good', Math.abs(offset) <= 2);
  byId('pitch').classList.toggle('good', Math.abs(f.pitch) <= 4);
  write('count', active + ' / 33 ON');
  byId('count').classList.toggle('armed', active === 1);
  write('angle', decimal(f.gimbal) + '°');
  write('power', Math.round(f.throttle * 100) + '%');
  throttle.value = Math.round(f.throttle * 100);
  gimbal.value = steering || f.gimbal;
  buttons.forEach((button, i) => button.setAttribute('aria-pressed', f.engines[i]));

  let phase = f.time <= handoff ? 'Final approach' : 'Catch replay';
  let hint = 'Catch on one engine at 3 m/s or less.';
  if (live) {
    phase = started ? 'Manual control' : 'Your controls';
    if (!started) hint = 'Drag or use A/D and W/S. Cut to one engine with 1–3.';
    else if (!active) hint = 'Restore thrust on one engine.';
    else {
      const trim = Math.round(hoverThrottle(active) * 100);
      hint = active === 1 ? 'Armed. Stay at or below 3 m/s.' : 'Cut to one engine before contact.';
      hint += ' Hover at ' + trim + '%.';
    }
  }
  if (f.contact !== null) {
    phase = caught ? 'Tower secured' : 'Closing arms';
    hint = caught ? 'Pins seated. All engines shut down.' : 'One engine running until the arms lock.';
  }
  if (f.miss) {
    phase = 'Approach ended';
    hint = 'Retry to take control from 18 m.';
  }
  if (!live && f.time >= 18) {
    phase = 'Load transferred';
    hint = 'Both arms support the booster. Tank venting in progress.';
  }
  write('phase', phase);
  write('hint', hint);
  byId('result').hidden = !caught && !f.miss;
  byId('result').classList.toggle('missed', !!f.miss);
  write('status', f.miss ? 'CATCH MISSED' : 'CATCH CONFIRMED');
  write('reason', f.miss || 'Super Heavy secured on both arms.');
  byId('retry').hidden = !live;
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
  canvas.focus({ preventScroll: true });
  render();
}

function begin() {
  if (!live || flight.contact !== null || flight.miss) return false;
  unlock();
  if (plume.paused) plume.play().catch(() => {});
  started = true;
  return true;
}

function toggle(i) {
  if (!begin()) return;
  flight.engines[i] = !flight.engines[i];
  if (!flight.engines[i]) {
    flight.cuts[i] = flight.time;
    impact();
  }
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
    const steps = Math.ceil(dt * 120);
    for (let i = 0; i < steps && !f.miss; i++) {
      advance(f, dt / steps, turn * 15 || steering, power);
    }
    if (!wasClosed && f.armClose === 1) impact(true);
    if (f.armClose === 1 || f.miss) plume.pause();
  } else if (f.miss) f.time += dt;
  sound(f, started, muted || document.hidden);
  render();
  animation = requestAnimationFrame(tick);
}

buttons.forEach((button, i) => button.addEventListener('click', () => toggle(i)));
byId('retry').addEventListener('click', reset);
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
  }
});
// An unused tap in the flight area must not resume the host player.
document.addEventListener('click', event => { if (live) event.preventDefault(); });

window.addEventListener('keydown', event => {
  if (!live || event.altKey || event.metaKey || event.ctrlKey) return;
  const key = event.key.toLowerCase();
  if (!['a','d','w','s','arrowleft','arrowright','arrowup','arrowdown','1','2','3'].includes(key)) return;
  event.preventDefault();
  if (event.repeat) return;
  if (['1','2','3'].includes(key)) toggle(Number(key) - 1);
  else if (begin()) keys.add(key);
});
window.addEventListener('keyup', event => keys.delete(event.key.toLowerCase()));
window.addEventListener('blur', clearInput);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInput();
    sound(flight, false, true);
  }
});

function syncPlume(message) {
  const phase = flight.time % 1.5;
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
  const time = message.elapsedMs / 1000;
  muted = message.muted;
  const manual = !message.playing && time === handoff;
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
    flight = scripted(time);
    syncPlume(message);
    render();
  }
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
      const rect = document.querySelector(target.selector)?.getBoundingClientRect();
      if (rect?.width && rect.height) {
        geometry[id] = { box: {
          x: rect.left / innerWidth, y: rect.top / innerHeight,
          width: rect.width / innerWidth, height: rect.height / innerHeight
        } };
      }
    }
    send({ type: 'webvideo:geometry', requestId: message.requestId, geometry });
  }
});
plume.addEventListener('seeked', () => { if (plume.paused) render(); });
plume.addEventListener('loadeddata', render);
await Promise.all([ready, document.fonts.ready]);
loaded = true;
render();
send({ type: 'webvideo:applied', view: 'catch', step: 0 });
