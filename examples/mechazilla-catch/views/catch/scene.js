import { pinOffset, rad, running } from './flight.js';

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
const hull = image('booster');
const bell = image('raptor_bell');
const rearBells = image('raptor_back');
const frontBells = image('raptor_front');
function arm(side) {
  return Array.from({ length: 31 }, (_, i) => image('chopstick_' + side + '_' + String(i).padStart(2, '0')));
}
const front = arm('front');
const back = arm('back');
export const ready = Promise.all(pending);

// Orthographic projection, in pixels at 1920 × 1080. The cropped passes keep
// their registration to the rail, skirt and 2.95 m engine pivot plane.
const scale = 7.5;
const rail = 324.525;
const base = rail + 64.18 * scale;
const pivot = 2.95 * scale;
const center = 32 * scale;
const anchors = [270, 150, 30].map(angle =>
  scale * 0.8 * (0.6131 * Math.cos(angle * rad) + 0.79 * Math.sin(angle * rad)));

function light(ctx, x, y, radius, alpha) {
  if (alpha <= 0) return;
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, 'rgba(255,182,76,' + alpha + ')');
  gradient.addColorStop(1, 'rgba(255,86,8,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function booster(ctx, f) {
  ctx.drawImage(hull, -82, 250 - base, 164, 580);
  // The ten middle and twenty outer engines stay fixed to the thrust ring.
  ctx.drawImage(rearBells, -38, 778 - base, 76, 32);
  anchors.forEach((x, i) => {
    ctx.save();
    ctx.translate(x, -pivot);
    ctx.rotate(f.gimbal * rad);
    ctx.drawImage(bell, -10, 776 - base + pivot, 20, 36);
    ctx.translate(0, pivot - 0.6);
    ctx.globalCompositeOperation = 'screen';
    if (f.engines[i] && f.throttle > 0) {
      const length = 288 * (0.32 + f.throttle * 0.87);
      if (plume.readyState >= 2) {
        ctx.globalAlpha = Math.min(1, 0.4 + f.throttle);
        ctx.drawImage(plume, -72, -1, 144, length);
      }
      light(ctx, 0, 3, 10, 0.65);
    }
    const age = f.time - f.cuts[i];
    if (age >= 0 && age < 0.35) light(ctx, 0, age * 65, 8 + age * 46, 1 - age / 0.35);
    ctx.restore();
  });
  // Ghost the near half in the instrument view to expose the inner pivots.
  ctx.save();
  if (ctx === detail) ctx.globalAlpha = 0.24;
  ctx.drawImage(frontBells, -38, 778 - base, 76, 32);
  ctx.restore();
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

export function draw(f) {
  const frame = Math.round(f.armClose * 30);
  const x = 960 + scale * f.x;
  const y = base - scale * f.y;
  const power = f.throttle * running(f) / 3;
  main.drawImage(tower, 0, 0);
  main.drawImage(back[frame], 796, 306);
  if (!f.armClose) target(f);
  main.save();
  main.translate(x, y - center);
  main.rotate(f.pitch * rad);
  main.translate(0, center);
  booster(main, f);
  main.restore();
  main.drawImage(front[frame], 796, 306);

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

  detail.fillStyle = '#172638';
  detail.fillRect(0, 0, 420, 320);
  detail.save();
  detail.translate(210, 199);
  detail.scale(5.5, 5.5);
  booster(detail, f);
  detail.restore();
}
