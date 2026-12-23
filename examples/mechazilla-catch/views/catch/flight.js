export const limit = (x, min, max) => Math.min(max, Math.max(min, x));
export const rad = Math.PI / 180;
const clampTime = 0.7;
export const handoff = 8;
const gravity = 9.81;
// Throttle that balances gravity at each stage of the landing burn.
const singleEngineHover = 0.78;
export function hoverThrottle(count) {
  return count ? singleEngineHover / count : 0;
}
const approach = { x: -3.6, y: 18, vx: 0.24, vy: 3.5, pitch: 0, omega: 0, gimbal: 0, throttle: hoverThrottle(3) };

export function running(f) {
  return f.throttle > 0 ? f.engines.filter(Boolean).length : 0;
}

function shutdown(f, time) {
  f.engines.forEach((on, i) => { if (on) f.cuts[i] = time; });
  f.engines.fill(false);
  f.throttle = 0;
}

function closeArms(f) {
  if (f.armClose === 1) return;
  const lock = f.contact + clampTime;
  f.armClose = f.time >= lock ? 1 : (f.time - f.contact) / clampTime;
  if (f.armClose === 1) shutdown(f, lock);
}

export function scripted(time) {
  const t = time - handoff;
  const f = {
    ...approach, time, engines: [true, true, true], cuts: [-10, -10, -10],
    armClose: 0, contact: null, miss: ''
  };
  if (t <= 0) {
    f.y -= 3.5 * t + 0.09 * t * t;
    f.vy += 0.18 * t;
    f.x += f.vx * t - 0.11 * t * t;
    f.pitch = -0.5 * t;
    f.gimbal = 4 * Math.sin(t * 2);
    return f;
  }

  const u = Math.min(t / 6, 1);
  f.x = (approach.x + approach.vx * t) * (1 - u * u * (3 - 2 * u));
  f.y = 18 - 21 * u + 3 * u * u;
  f.vy = u < 1 ? 3.5 - u : 0;
  f.gimbal = 6 * Math.sin(2 * Math.PI * u);
  f.pitch = -1.6 * Math.sin(2 * Math.PI * u);
  const contact = 14;
  // The center engine stays lit until the clamp completes, just as in live flight.
  f.cuts = [12, -10, 13.6];
  f.engines = [time < f.cuts[0], true, time < f.cuts[2]];
  f.throttle = hoverThrottle(running(f));
  if (time >= contact) {
    f.contact = contact;
    closeArms(f);
  }
  return f;
}

// Position is measured at the center of the hull, relative to a level catch.
// Vertical velocity is positive down. Angles are clockwise from upright.
export function pinOffset(f) {
  return f.x + 32.18 * Math.sin(f.pitch * rad);
}

export function advance(f, dt, steer, throttle) {
  f.time += dt;
  if (f.contact !== null) return closeArms(f);
  f.gimbal += limit(steer - f.gimbal, -85 * dt, 85 * dt);
  f.throttle = limit(f.throttle + throttle * 0.24 * dt, 0, 1);
  const perEngine = gravity * f.throttle / singleEngineHover;
  const active = running(f);
  const thrust = perEngine * active;
  const vector = (f.pitch + f.gimbal) * rad;
  f.vx += (thrust * Math.sin(vector) - 0.54 * f.vx) * dt;
  f.vy += (gravity - thrust * Math.cos(vector)) * dt;
  f.x += f.vx * dt;
  f.y -= f.vy * dt;

  // Skirt leverage, off-center thrust and attitude stabilization.
  const imbalance = Number(f.engines[0]) - Number(f.engines[2]);
  const torque = -29 * thrust * Math.sin(f.gimbal * rad) + 0.7 * imbalance * perEngine;
  f.omega += (torque / (430 * rad) - 4.5 * f.pitch - 3.6 * f.omega) * dt;
  f.pitch = limit(f.pitch + f.omega * dt, -15, 15);
  if (Math.abs(f.pitch) === 15) f.omega = 0;

  if (Math.abs(f.x) > 24 || f.y > 38) f.miss = 'Stay inside the approach corridor.';
  else if (f.y <= 0) {
    f.y = 0;
    if (active !== 1) f.miss = 'The arms need exactly one engine running.';
    else if (Math.abs(pinOffset(f)) > 2) f.miss = 'Center the pins within 2 m.';
    else if (f.vy > 3) f.miss = 'Slow to 3 m/s or less.';
    else if (Math.abs(f.pitch) > 4) f.miss = 'Keep pitch within 4°.';
    else if (Math.abs(f.vx) > 2.5) f.miss = 'Ease off the steering earlier.';
    else f.contact = f.time;
  }
  if (f.miss) shutdown(f, f.time);
  if (f.miss || f.contact !== null) f.vy = f.vx = 0;
}
