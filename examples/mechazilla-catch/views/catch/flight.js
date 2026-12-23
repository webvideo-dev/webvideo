export const limit = (x, min, max) => Math.min(max, Math.max(min, x));
export const rad = Math.PI / 180;
export const clampTime = 0.7;
export const ship = {
  pins: 43, center: 26, pivot: 3.23, exit: 0.33,
  radius: 1.15, azimuths: [330, 90, 210].map(a => a * rad),
};
// Project the sea-level triangle onto the locked camera's horizontal axis.
ship.anchors = ship.azimuths.map(a => ship.radius * Math.cos(a - 170 * rad));
export const handoff = 8;
const gravity = 9.81;
// Throttle that balances gravity at each stage of the landing burn.
const singleEngineHover = 0.78;
// Landing reserve measured as 20 seconds of hover at the handoff mass.
const reserve = 20 * singleEngineHover;
const contactTime = 14;
const padBelowRail = 84.73;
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
    // The automatic burn holds the same total flow through both cutoffs.
    fuel: 1 - singleEngineHover * Math.min(time, contactTime + clampTime) / reserve,
    ...approach, time, engines: [true, true, true], cuts: [-10, -10, -10],
    armClose: 0, contact: null, crash: null, miss: ''
  };
  if (t <= 0) {
    f.y += 12 - 0.5 * time - time ** 3 / 64;
    f.vy = 0.5 + 3 * time ** 2 / 64;
    f.x += f.vx * t + 0.084 * t * t;
    f.pitch = 0.45 * t;
    f.gimbal = 4 * Math.sin(t * 2);
    return f;
  }

  const u = Math.min(t / 6, 1);
  f.x = (approach.x + approach.vx * t) * (1 - u * u * (3 - 2 * u));
  f.y = 18 - 21 * u + 3 * u * u;
  f.vy = u < 1 ? 3.5 - u : 0;
  f.gimbal = 6 * Math.sin(2 * Math.PI * u);
  f.pitch = -1.6 * Math.sin(2 * Math.PI * u);
  // The center engine stays lit until the clamp completes, just as in live flight.
  f.cuts = [12, -10, 13.6];
  f.engines = [time < f.cuts[0], true, time < f.cuts[2]];
  f.throttle = hoverThrottle(running(f));
  if (time >= contactTime) {
    f.contact = contactTime;
    closeArms(f);
  }
  return f;
}

// Position is measured at the center of the hull, relative to a level catch.
// Vertical velocity is positive down. Angles are clockwise from upright.
export function pinOffset(f) {
  return f.x + (ship.pins - ship.center) * Math.sin(f.pitch * rad);
}

// Trace the two tilted edges through the open jaws. The rear truss runs
// behind the ship, so only its projecting tip blocks the flight corridor.
function armStrike(f) {
  const sin = Math.sin(f.pitch * rad);
  const cos = Math.cos(f.pitch * rad);
  for (let z = 0; z <= 45; z += 0.25) {
    const radius = z >= 42.75 ? 6 : limit(4.5 + (16 - z) / 2, 4.5, 7.8);
    const x = f.x + (z - ship.center) * sin;
    const depth = ship.pins - ship.center - f.y - (z - ship.center) * cos;
    const left = depth - radius * sin;
    const right = depth + radius * sin;
    if (left >= 0 && left <= 3 && x - radius <= -10.8) return { x: -10.8, depth: left };
    if (right >= 0 && right <= 11 && x + radius >= 10.8) return { x: 10.8, depth: right };
  }
  return null;
}

export function advance(f, dt, steer, throttle) {
  f.time += dt;
  if (f.contact === null && f.fuel > 0) {
    f.gimbal += limit(steer - f.gimbal, -85 * dt, 85 * dt);
    f.throttle = limit(f.throttle + throttle * 0.24 * dt, 0, 1);
  }
  const active = running(f);
  f.fuel = Math.max(0, f.fuel - active * f.throttle * dt / reserve);
  if (f.fuel === 0) {
    if (active) shutdown(f, f.time);
    // Loss of thrust before the arms lock releases the ship into free fall.
    f.contact = null;
    f.armClose = Math.max(0, f.armClose - dt / clampTime);
  }
  if (f.contact !== null) return closeArms(f);
  const perEngine = gravity * f.throttle / singleEngineHover;
  const thrust = perEngine * active;
  const vector = (f.pitch + f.gimbal) * rad;
  f.vx += (thrust * Math.sin(vector) - 0.54 * f.vx) * dt;
  f.vy += (gravity - thrust * Math.cos(vector)) * dt;
  f.x += f.vx * dt;
  f.y -= f.vy * dt;

  // Skirt leverage, off-center thrust and attitude stabilization.
  const offset = ship.anchors.reduce((sum, x, i) => sum + (f.engines[i] ? x : 0), 0);
  const torque = -(ship.center - ship.pivot) * thrust * Math.sin(f.gimbal * rad) - offset * perEngine;
  f.omega += (torque / (232 * rad) - 4.5 * f.pitch - 3.6 * f.omega) * dt;
  f.pitch = limit(f.pitch + f.omega * dt, -15, 15);
  if (Math.abs(f.pitch) === 15) f.omega = 0;

  const strike = armStrike(f);
  if (strike) {
    f.crash = { ...strike, time: f.time };
    f.miss = 'Starship struck a catch arm.';
  } else if (f.fuel === 0) {
    // The open catch plane is not a floor. Keep integrating down to the pad.
    const impactHeight = ship.pins - padBelowRail;
    if (f.y <= impactHeight) {
      f.y = impactHeight;
      f.crash = { x: f.x, depth: padBelowRail, time: f.time };
      f.miss = 'Fuel depleted. Starship hit the pad.';
    }
  } else if (Math.abs(f.x) > 24 || f.y > 38) f.miss = 'Stay inside the approach corridor.';
  else if (f.y <= 0) {
    f.y = 0;
    if (active !== 1) f.miss = 'The arms need exactly one engine running.';
    else if (Math.abs(pinOffset(f)) > 2) f.miss = 'Center the pins within 2 m.';
    else if (f.vy > 3) {
      f.crash = { x: pinOffset(f), depth: 0, time: f.time };
      f.miss = 'Hard impact. Slow to 3 m/s or less.';
    }
    else if (Math.abs(f.pitch) > 4) f.miss = 'Keep pitch within 4°.';
    else if (Math.abs(f.vx) > 2.5) f.miss = 'Ease off the steering earlier.';
    else f.contact = f.time;
  }
  if (f.miss) shutdown(f, f.time);
  if (f.miss || f.contact !== null) f.vy = f.vx = 0;
}
