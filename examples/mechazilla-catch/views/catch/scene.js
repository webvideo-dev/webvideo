import { clampTime, pinOffset, rad, running, ship } from './flight.js';

const main = document.querySelector('#flight').getContext('2d', { alpha: false });
const detail = document.querySelector('#detail').getContext('2d');
const plume = document.querySelector('#plume');
const pending = [];
function image(name) {
  const img = new Image();
  img.src = '../../assets/' + name + '.webp';
  pending.push(img.decode());
  return img;
}
const tower = image('tower_bg');
const hull = image('starship');
const bell = image('raptor_bell');
const mount = image('bay_mount');
const vacuumRear = image('bay_aft');
const vacuumFront = image('bay_fore');
const array = image('raptor_array');
const rearBells = image('raptor_back');
const frontBells = image('raptor_front');
function arm(side) {
  return Array.from({ length: 31 }, (_, i) => image('chopstick_' + side + '_' + String(i).padStart(2, '0')));
}
const front = arm('front');
const back = arm('back');
export const ready = Promise.all(pending);

// Crop origins are in the locked 1920 × 1080 frame. The ship origin is the skirt rim.
const scale = 7.5;
const rail = 324.525;
const base = rail + ship.pins * scale;
const pivot = ship.pivot * scale;
const center = ship.center * scale;

function light(ctx, x, y, radius, alpha) {
  if (alpha <= 0) return;
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, 'rgba(255,182,76,' + alpha + ')');
  gradient.addColorStop(1, 'rgba(255,86,8,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

const PLUME_W = 144;
const PLUME_H = 288;
const plumeRaw = document.createElement('canvas');
plumeRaw.width = PLUME_W;
plumeRaw.height = PLUME_H;
const plumeRawCtx = plumeRaw.getContext('2d', { willReadFrequently: true });
const plumeKeyed = document.createElement('canvas');
plumeKeyed.width = PLUME_W;
plumeKeyed.height = PLUME_H;
const plumeKeyedCtx = plumeKeyed.getContext('2d');
let hasKeyedPlume = false;
let lastPlumeKeyedTime = -1;

function syncKeyedPlume() {
  if (!plumeRawCtx || !plumeKeyedCtx || plume.readyState < 2 || plume.videoWidth <= 0) return;
  const t = plume.currentTime;
  if (hasKeyedPlume && Math.abs(t - lastPlumeKeyedTime) <= 0.004) return;
  try {
    plumeRawCtx.clearRect(0, 0, PLUME_W, PLUME_H);
    plumeRawCtx.drawImage(plume, 0, 0, PLUME_W, PLUME_H);
    const img = plumeRawCtx.getImageData(0, 0, PLUME_W, PLUME_H);
    const d = img.data;
    let peak = 0;
    for (let p = 0; p < d.length; p += 4) {
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const m = r > g ? (r > b ? r : b) : (g > b ? g : b);
      if (m > peak) peak = m;
      if (m <= 8) {
        d[p + 3] = 0;
      } else {
        const a = m < 22 ? Math.round(((m - 8) / 14) * m) : m;
        const s = 255 / m;
        d[p] = Math.min(255, (r * s + 0.5) | 0);
        d[p + 1] = Math.min(255, (g * s + 0.5) | 0);
        d[p + 2] = Math.min(255, (b * s + 0.5) | 0);
        d[p + 3] = a;
      }
    }
    if (peak > 24) {
      plumeKeyedCtx.putImageData(img, 0, 0);
      hasKeyedPlume = true;
      lastPlumeKeyedTime = t;
    }
  } catch {
    // Fallback procedural plume handles unavailable frames
  }
}

function drawProceduralPlume(ctx, f, h) {
  const pulse = 0.94 + 0.06 * Math.sin(f.time * 48);
  const len = h * 0.72 * pulse;
  const outer = ctx.createLinearGradient(0, 0, 0, len);
  outer.addColorStop(0, 'rgba(255, 224, 150, 0.92)');
  outer.addColorStop(0.28, 'rgba(255, 146, 56, 0.72)');
  outer.addColorStop(0.68, 'rgba(168, 92, 210, 0.28)');
  outer.addColorStop(1, 'rgba(90, 60, 180, 0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.moveTo(-7.5, 0);
  ctx.quadraticCurveTo(-13, len * 0.36, 0, len);
  ctx.quadraticCurveTo(13, len * 0.36, 7.5, 0);
  ctx.closePath();
  ctx.fill();

  const core = ctx.createLinearGradient(0, 0, 0, len * 0.58);
  core.addColorStop(0, 'rgba(255, 252, 240, 0.98)');
  core.addColorStop(0.55, 'rgba(255, 210, 135, 0.74)');
  core.addColorStop(1, 'rgba(255, 140, 50, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.moveTo(-4.5, 0);
  ctx.quadraticCurveTo(-6, len * 0.25, 0, len * 0.58);
  ctx.quadraticCurveTo(6, len * 0.25, 4.5, 0);
  ctx.closePath();
  ctx.fill();
}

function exhaust(ctx, f, i) {
  ctx.globalCompositeOperation = 'source-over';
  if (f.engines[i] && f.throttle > 0) {
    const h = 288 * (0.32 + f.throttle * 0.87);
    ctx.globalAlpha = Math.min(1, 0.4 + f.throttle);
    if (hasKeyedPlume) {
      ctx.drawImage(plumeKeyed, -72, -1, 144, h);
    } else {
      drawProceduralPlume(ctx, f, h);
    }
    ctx.globalAlpha = 1;
    light(ctx, 0, 3, 10, 0.65);
  }
  const age = f.time - f.cuts[i];
  if (age >= 0 && age < 0.35) light(ctx, 0, age * 65, 8 + age * 46, 1 - age / 0.35);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

function drawShip(f) {
  main.drawImage(rearBells, -38, 609 - base, 76, 42);
  ship.anchors.forEach((x, i) => {
    main.save();
    main.translate(x * scale, -pivot);
    main.rotate(f.gimbal * rad);
    main.drawImage(bell, -10, 620 - base + pivot, 20, 30);
    main.translate(0, pivot - ship.exit * scale);
    exhaust(main, f, i);
    main.restore();
  });
  main.drawImage(frontBells, -38, 609 - base, 76, 42);
  main.drawImage(hull, -68, 248 - base, 136, 404);
}

// The side camera looks up 16 degrees. The sheet has 31 one-degree poses,
// including the moving actuators. Both vacuum passes stay fixed to the skirt.
function drawArray(f) {
  detail.fillStyle = '#0c1826';
  detail.fillRect(0, 0, 576, 480);
  if (f.crash) return;
  const frame = 15 + Math.round(f.gimbal);
  detail.drawImage(mount, 0, 0);
  detail.globalAlpha = 0.5;
  detail.drawImage(vacuumRear, 0, 0);
  detail.globalAlpha = 1;
  detail.drawImage(array, frame % 8 * 432, Math.floor(frame / 8) * 360, 432, 360, 0, 0, 576, 480);

  const tilt = 16 * rad;
  const angle = (frame - 15) * rad;
  const length = ship.pivot - ship.exit;
  const z = ship.pivot - length * Math.cos(angle);
  for (const [i, azimuth] of ship.azimuths.entries()) {
    const x = -ship.radius * Math.cos(azimuth) - length * Math.sin(angle);
    const y = ship.radius * Math.sin(azimuth);
    detail.save();
    detail.translate(288 + 70 * x, 324 - 70 * (z * Math.cos(tilt) + y * Math.sin(tilt)));
    detail.rotate(Math.atan2(Math.sin(angle), Math.cos(angle) * Math.cos(tilt)));
    detail.scale(6.7, 7.5);
    exhaust(detail, f, i);
    detail.restore();
  }
  detail.globalAlpha = 0.5;
  detail.drawImage(vacuumFront, 0, 0);
  detail.globalAlpha = 1;
}

function steam(x, y, age, power) {
  // Fixed paths make every puff reproducible on a seek.
  for (let i = 0; i < 48; i++) {
    const t = age - i / 65;
    if (t <= 0 || t >= 3) continue;
    const r = (12 + t * 32) * (1 + 0.3 * Math.cos(i * 35));
    const dx = (i % 2 ? 1 : -1) * (20 + t * (44 + 21 * Math.cos(i)));
    main.fillStyle = 'rgba(236,245,255,' + power * 0.085 * Math.sin(t * Math.PI / 3) + ')';
    main.beginPath();
    main.arc(x + dx, y - (27 + Math.sin(i * 2) * 22) * t, r, 0, Math.PI * 2);
    main.fill();
  }
}

function target(f) {
  const color = running(f) === 1 && Math.abs(pinOffset(f)) <= 2 ? '#78f3cd' : '#ffbf63';
  main.save();
  main.translate(960, rail);
  main.fillStyle = main.strokeStyle = color;
  main.lineWidth = 3;
  main.shadowColor = '#071627';
  main.shadowBlur = 5;
  main.font = '650 19px Inter, sans-serif';
  main.textAlign = 'right';
  main.fillText('CATCH', -173, 7);
  main.fillRect(-157, -1, 57, 3);
  main.setLineDash([6, 6]);
  main.beginPath();
  main.moveTo(-100, 0);
  main.lineTo(95, 0);
  main.stroke();
  main.setLineDash([]);
  main.strokeRect(-15, -7, 30, 14);
  main.restore();
}

// Fixed launch times and directions keep the display identical after seeking.
const salutes = [
  [0.35, 715, 235, 180, '#ffb34e'],
  [0.86, 1285, 192, 154, '#63ffcb'],
  [1.32, 868, 132, 115, '#ffe49a'],
  [2.28, 1205, 256, 150, '#ff8866'],
  [2.48, 655, 322, 128, '#65e5ff'],
  [3.15, 815, 205, 200, '#ffbd50'],
  [3.18, 1315, 175, 150, '#ffe4ad']
];
function sparks(x, y, age, size, color, gravity) {
  if (age < 0 || age > 2.2) return;
  main.save();
  main.globalCompositeOperation = 'lighter';
  main.lineCap = 'round';
  main.strokeStyle = color;
  main.fillStyle = '#fff7de';
  const distance = t => size * (1 - Math.exp(-2.2 * t));
  const tail = Math.max(0, age - 0.13);
  light(main, x, y, size, Math.max(0, 0.85 - age * 2));
  for (let i = 0; i < 110; i++) {
    const a = i * 2.4 + x;
    const spread = Math.sqrt(1 - (i / 55 - 1) ** 2);
    const dx = Math.cos(a) * spread;
    const dy = Math.sin(a) * spread;
    const px = x + dx * distance(age);
    const py = y + dy * distance(age) + gravity * age * age;
    main.globalAlpha = Math.min(1, Math.max(0, 1.65 + 0.5 * Math.sin(i * 17) - age));
    main.lineWidth = 1.5 + i % 3;
    main.beginPath();
    main.moveTo(x + dx * distance(tail), y + dy * distance(tail) + gravity * tail * tail);
    main.lineTo(px, py);
    main.stroke();
    if (Math.cos(i + age * 22) > 0) main.fillRect(px - 2, py - 2, 4, 4);
  }
  main.restore();
}

function fireworks(time) {
  for (const [at, x, y, size, color] of salutes) {
    const age = time - at;
    if (age < 0 && age >= -0.35) {
      const top = y - age * 840;
      const trail = main.createLinearGradient(x, top, x, top + 110);
      trail.addColorStop(0, 'white');
      trail.addColorStop(1, 'transparent');
      main.fillStyle = trail;
      main.fillRect(x, top, 3, 110);
    }
    sparks(x, y, age, size, color, 72);
  }
}

function explosion(crash, time) {
  const age = time - crash.time;
  if (age > 3.5) return;
  const x = 960 + crash.x * scale;
  const y = rail + crash.depth * scale;
  main.save();
  for (let i = 0; i < 26; i++) {
    const t = age - i * 0.012;
    if (t <= 0) continue;
    const d = (1 - Math.exp(-3 * t)) * (45 + i * 4);
    const px = x + Math.cos(i * 2.4) * d;
    const py = y + Math.sin(i * 2.4) * d - 58 * t;
    const r = 30 + 58 * t;
    main.globalAlpha = Math.min(1, Math.max(0, 1 - t / 3));
    const cloud = main.createRadialGradient(px, py, 0, px, py, r);
    cloud.addColorStop(0, t < 0.45 ? '#fff6b8' : '#373841');
    cloud.addColorStop(0.52, t < 0.65 ? '#ff6215' : '#484345');
    cloud.addColorStop(1, '#2b242000');
    main.fillStyle = cloud;
    main.fillRect(px - r, py - r, r * 2, r * 2);
  }
  main.restore();
  sparks(x, y, age, 274, '#ff932e', 194);
}

export function draw(f, zoom) {
  syncKeyedPlume();
  // Reveal the full landing corridor from a closer view of the same approach.
  main.save();
  main.translate(-525 * zoom, 0);
  main.scale(1 + 0.9 * zoom, 1 + 0.9 * zoom);
  const frame = Math.round(f.armClose * 30);
  const x = 960 + scale * f.x;
  const y = base - scale * f.y;
  const power = f.throttle * running(f) / 3;
  main.drawImage(tower, 0, 0);
  if (f.armClose === 1) fireworks(f.time - f.contact - clampTime);
  main.drawImage(back[frame], 796, 306);
  if (!zoom && !f.armClose && f.fuel && !f.crash) target(f);
  main.save();
  main.translate(x, y - center);
  main.rotate(f.pitch * rad);
  main.translate(0, center);
  if (f.crash) main.globalAlpha = Math.max(0, 1 - (f.time - f.crash.time) * 3);
  drawShip(f);
  main.restore();
  main.drawImage(front[frame], 796, 306);
  if (f.crash) explosion(f.crash, f.time);

  main.globalCompositeOperation = 'screen';
  light(main, x - Math.sin(f.pitch * rad) * center, y + 34, 210, power * 0.9);
  light(main, 1112, y + 70, 165, power * 0.48);
  main.globalCompositeOperation = 'source-over';
  steam(x, 1000, f.time % 3, power);
  steam(x, 1000, f.time % 3 + 3, power);
  if (f.contact !== null) {
    steam(960, rail + 25, f.time - f.contact, 1);
    const vent = f.time - f.contact - 4;
    if (vent >= 0) {
      steam(x, rail + 66, vent % 2, 0.48);
      steam(x, rail + 66, vent % 2 + 2, 0.48);
    }
  }

  main.restore();
  if (!zoom) drawArray(f);
}
