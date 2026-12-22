import type {
  CalloutPlacement,
  DimensionUnit,
  EffectEndpoint,
  EffectTarget,
  KeysPosition,
  NormalizedBox,
  RedactMode,
  StampIcon,
  WebVideoEffect,
  WebVideoMeasuredGeometry,
} from './contracts.js';
import { applyEasing, catmullRom, clamp, lerp } from './motion.js';

export interface EffectTheme {
  surface: string;
  ink: string;
  inkMuted: string;
  border: string;
  accent: string;
  accentInk: string;
  font: string;
  isLight?: boolean;
}

export interface LoupeSource {
  source: CanvasImageSource;
  width: number;
  height: number;
}

export type LoupeSourceResolver = (visualId?: string) => LoupeSource | undefined;

export interface EffectPaintOptions {
  theme?: EffectTheme;
  viewport?: { width: number; height: number };
  resolveLoupeSource?: LoupeSourceResolver;
}

export const DEFAULT_EFFECT_THEME: EffectTheme = {
  surface: 'rgba(21, 29, 40, 0.94)',
  ink: '#f1f5f9',
  inkMuted: 'rgba(241, 245, 249, 0.78)',
  border: 'rgba(148, 163, 184, 0.34)',
  accent: '#60a5fa',
  accentInk: '#0b0f19',
  font: 'system-ui, -apple-system, sans-serif',
  isLight: false,
};

export type GeometryResolver = (
  effectId: string,
  target: EffectTarget,
  visualId?: string,
) => WebVideoMeasuredGeometry | undefined;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${clamp(alpha, 0, 1)})`;
}

function envelopeAlpha(effect: WebVideoEffect, elapsedMs: number): number {
  if (elapsedMs < effect.start_ms || elapsedMs >= effect.end_ms) return 0;
  const defaultFade = effect.kind === 'redact' ? 0 : 180;
  const inMs = effect.in_ms ?? defaultFade;
  const outMs = effect.out_ms ?? defaultFade;
  let alpha = 1;
  if (inMs > 0 && elapsedMs - effect.start_ms < inMs) {
    alpha = Math.min(alpha, applyEasing((elapsedMs - effect.start_ms) / inMs, 'ease-out'));
  }
  if (outMs > 0 && effect.end_ms - elapsedMs < outMs) {
    alpha = Math.min(alpha, applyEasing((effect.end_ms - elapsedMs) / outMs, 'ease-in'));
  }
  return clamp(alpha, 0, 1);
}

function resolveBoxes(
  effectId: string,
  target: EffectTarget,
  visualId: string | undefined,
  resolveGeometry: GeometryResolver,
): { boxes: NormalizedBox[]; words?: NormalizedBox[] } {
  const measured = resolveGeometry(effectId, target, visualId);
  if (measured) {
    const boxes = measured.boxes && measured.boxes.length > 0
      ? measured.boxes
      : measured.box
        ? [measured.box]
        : [];
    if (boxes.length > 0) return { boxes, words: measured.words };
  }
  if (target.boxes && target.boxes.length > 0) return { boxes: target.boxes };
  if (target.box) return { boxes: [target.box] };
  return { boxes: [] };
}

function anchorPoint(box: NormalizedBox, anchor = 'center'): { x: number; y: number } {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  switch (anchor) {
    case 'top-left': return { x: box.x, y: box.y };
    case 'top': case 'top-center': return { x: cx, y: box.y };
    case 'top-right': return { x: box.x + box.width, y: box.y };
    case 'left': case 'center-left': return { x: box.x, y: cy };
    case 'right': case 'center-right': return { x: box.x + box.width, y: cy };
    case 'bottom-left': return { x: box.x, y: box.y + box.height };
    case 'bottom': case 'bottom-center': return { x: cx, y: box.y + box.height };
    case 'bottom-right': return { x: box.x + box.width, y: box.y + box.height };
    case 'center':
    default:
      return { x: cx, y: cy };
  }
}

function resolveEndpoint(
  effectId: string,
  ep: EffectEndpoint,
  visualId: string | undefined,
  resolveGeometry: GeometryResolver,
): { x: number; y: number } | undefined {
  if ('x' in ep && 'y' in ep) return { x: ep.x, y: ep.y };
  const { boxes } = resolveBoxes(effectId, ep.target, visualId, resolveGeometry);
  if (boxes.length === 0) return undefined;
  return anchorPoint(boxes[0], ep.anchor);
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawStampIcon(ctx: CanvasRenderingContext2D, icon: StampIcon, size: number, color: string): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(2, size * 0.14);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const r = size * 0.42;
  switch (icon) {
    case 'check':
      ctx.beginPath();
      ctx.moveTo(-r * 0.7, 0);
      ctx.lineTo(-r * 0.15, r * 0.55);
      ctx.lineTo(r * 0.8, -r * 0.55);
      ctx.stroke();
      break;
    case 'cross':
      ctx.beginPath();
      ctx.moveTo(-r * 0.55, -r * 0.55);
      ctx.lineTo(r * 0.55, r * 0.55);
      ctx.moveTo(r * 0.55, -r * 0.55);
      ctx.lineTo(-r * 0.55, r * 0.55);
      ctx.stroke();
      break;
    case 'warning':
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.75);
      ctx.lineTo(r * 0.78, r * 0.65);
      ctx.lineTo(-r * 0.78, r * 0.65);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.25);
      ctx.lineTo(0, r * 0.18);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, r * 0.42, size * 0.06, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'star':
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r * 0.85 : r * 0.38;
        const ang = -Math.PI / 2 + (i * Math.PI) / 5;
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      break;
    case 'info':
      ctx.beginPath();
      ctx.arc(0, -r * 0.42, size * 0.07, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.1);
      ctx.lineTo(0, r * 0.58);
      ctx.stroke();
      break;
    case 'arrow-right':
      ctx.beginPath();
      ctx.moveTo(-r * 0.7, 0);
      ctx.lineTo(r * 0.65, 0);
      ctx.moveTo(r * 0.15, -r * 0.48);
      ctx.lineTo(r * 0.68, 0);
      ctx.lineTo(r * 0.15, r * 0.48);
      ctx.stroke();
      break;
  }
  ctx.restore();
}

export interface ResolvedLaserPoint {
  x: number;
  y: number;
  dwell_ms?: number;
}

export interface ResolvedCursorSample {
  at_ms: number;
  x: number;
  y: number;
  click?: boolean;
  click_duration_ms?: number;
}

export function sampleCursorPosition(
  samples: readonly ResolvedCursorSample[],
  elapsedMs: number,
): { x: number; y: number } | undefined {
  if (samples.length === 0) return undefined;
  if (samples.length === 1 || elapsedMs <= samples[0].at_ms) {
    return { x: samples[0].x, y: samples[0].y };
  }
  const last = samples[samples.length - 1];
  if (elapsedMs >= last.at_ms) {
    return { x: last.x, y: last.y };
  }
  let i = 0;
  while (i < samples.length - 1 && samples[i + 1].at_ms <= elapsedMs) i++;
  const a = samples[i];
  const b = samples[i + 1];
  const span = Math.max(1, b.at_ms - a.at_ms);
  const t = clamp((elapsedMs - a.at_ms) / span, 0, 1);
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
  };
}

export function evaluateArrowDrawProgress(
  effect: Pick<Extract<WebVideoEffect, { kind: 'arrow' }>, 'start_ms' | 'end_ms' | 'in_ms' | 'draw_ms'>,
  elapsedMs: number,
): number {
  if (effect.draw_ms !== undefined) {
    if (effect.draw_ms <= 0) return 1;
    return applyEasing(clamp((elapsedMs - effect.start_ms) / effect.draw_ms, 0, 1), 'ease-out');
  }
  const drawDur = Math.max(1, Math.min(effect.in_ms ?? 320, effect.end_ms - effect.start_ms));
  return applyEasing(clamp((elapsedMs - effect.start_ms) / drawDur, 0, 1), 'ease-out');
}

export function evaluateArrowFlowPackets(
  count: number,
  speed: number,
  elapsedMs: number,
  startMs: number,
  maxProgress = 1,
): number[] {
  const n = Math.max(1, Math.floor(count));
  const spd = speed > 0 ? speed : 1;
  const dtSec = Math.max(0, elapsedMs - startMs) / 1000;
  const phase = (dtSec * spd) % 1;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = (phase + i / n) % 1;
    if (u <= maxProgress) out.push(u);
  }
  return out;
}

export function evaluateOutlineDrawProgress(
  effect: Pick<Extract<WebVideoEffect, { kind: 'outline' }>, 'start_ms' | 'draw_ms'>,
  elapsedMs: number,
): number {
  if (effect.draw_ms === undefined || effect.draw_ms <= 0) return 1;
  return applyEasing(clamp((elapsedMs - effect.start_ms) / effect.draw_ms, 0, 1), 'ease-out');
}

export function buildDashedRevealPattern(
  dash: number,
  gap: number,
  revealed: number,
  perimeter: number,
): number[] {
  const safePerimeter = Math.max(1, perimeter);
  if (revealed <= 0) return [0, safePerimeter];
  const pattern: number[] = [];
  let acc = 0;
  while (acc < revealed) {
    const d = Math.min(dash, revealed - acc);
    pattern.push(d);
    acc += d;
    if (acc >= revealed) break;
    const g = Math.min(gap, revealed - acc);
    pattern.push(g);
    acc += g;
  }
  const remainder = Math.max(safePerimeter, safePerimeter - revealed);
  if (pattern.length % 2 === 1) {
    pattern.push(remainder);
  } else if (pattern.length > 0) {
    pattern[pattern.length - 1] += remainder;
  }
  return pattern;
}

export interface CalloutLayout {
  side: 'top' | 'bottom' | 'left' | 'right';
  x: number;
  y: number;
  width: number;
  height: number;
  connectX: number;
  connectY: number;
}

export function computeCalloutLayout(
  anchorX: number,
  anchorY: number,
  cardW: number,
  cardH: number,
  canvasW: number,
  canvasH: number,
  placement: CalloutPlacement = 'auto',
  offset = 28,
  margin = 12,
): CalloutLayout {
  const w = Math.min(cardW, Math.max(40, canvasW - margin * 2));
  const h = Math.min(cardH, Math.max(24, canvasH - margin * 2));
  const space: Record<'top' | 'bottom' | 'left' | 'right', number> = {
    top: anchorY - margin - offset,
    bottom: canvasH - margin - anchorY - offset,
    right: canvasW - margin - anchorX - offset,
    left: anchorX - margin - offset,
  };
  const fits = (s: 'top' | 'bottom' | 'left' | 'right'): boolean =>
    (s === 'top' || s === 'bottom') ? space[s] >= h : space[s] >= w;

  let side: 'top' | 'bottom' | 'left' | 'right';
  if (placement === 'auto') {
    const order: Array<'top' | 'bottom' | 'right' | 'left'> = ['top', 'bottom', 'right', 'left'];
    side = order.find(fits) ?? order.reduce((best, s) => (space[s] > space[best] ? s : best), 'top');
  } else {
    side = placement;
    if (!fits(side)) {
      const opp: Record<'top' | 'bottom' | 'left' | 'right', 'top' | 'bottom' | 'left' | 'right'> = {
        top: 'bottom',
        bottom: 'top',
        left: 'right',
        right: 'left',
      };
      if (space[opp[side]] > space[side]) side = opp[side];
    }
  }

  let rawX = anchorX - w / 2;
  let rawY = anchorY - offset - h;
  if (side === 'bottom') rawY = anchorY + offset;
  else if (side === 'left') {
    rawX = anchorX - offset - w;
    rawY = anchorY - h / 2;
  } else if (side === 'right') {
    rawX = anchorX + offset;
    rawY = anchorY - h / 2;
  }

  const maxX = Math.max(margin, canvasW - margin - w);
  const maxY = Math.max(margin, canvasH - margin - h);
  const x = clamp(rawX, margin, maxX);
  const y = clamp(rawY, margin, maxY);
  const connectX = clamp(anchorX, x, x + w);
  const connectY = clamp(anchorY, y, y + h);
  return { side, x, y, width: w, height: h, connectX, connectY };
}

export interface ResolvedRedactRect {
  key: string;
  effectId: string;
  mode: RedactMode;
  x: number;
  y: number;
  width: number;
  height: number;
  blur: number;
  color: string;
  label?: string;
  radius: number;
  opacity: number;
}

export function resolveRedactRects(
  effects: readonly WebVideoEffect[],
  elapsedMs: number,
  resolveGeometry: GeometryResolver,
): ResolvedRedactRect[] {
  const out: ResolvedRedactRect[] = [];
  for (const effect of effects) {
    if (effect.kind !== 'redact') continue;
    const env = envelopeAlpha(effect, elapsedMs);
    if (env <= 0) continue;
    const opacity = clamp((effect.opacity ?? 1) * env, 0, 1);
    if (opacity <= 0) continue;
    const mode: RedactMode = effect.mode ?? 'blur';
    const blur = effect.blur ?? 12;
    const color = effect.color ?? '#0f172a';
    const radius = effect.radius ?? 6;
    const padX = effect.padding?.x ?? 0.004;
    const padY = effect.padding?.y ?? 0.004;

    effect.targets.forEach((target, tIdx) => {
      const { boxes } = resolveBoxes(`${effect.id}:${tIdx}`, target, effect.visual, resolveGeometry);
      boxes.forEach((b, bIdx) => {
        const x = clamp(b.x - padX, 0, 1);
        const y = clamp(b.y - padY, 0, 1);
        const x2 = clamp(b.x + b.width + padX, 0, 1);
        const y2 = clamp(b.y + b.height + padY, 0, 1);
        const width = Math.max(0, x2 - x);
        const height = Math.max(0, y2 - y);
        if (width <= 0 || height <= 0) return;
        out.push({
          key: `${effect.id}:${tIdx}:${bIdx}`,
          effectId: effect.id,
          mode,
          x,
          y,
          width,
          height,
          blur,
          color,
          label: effect.label,
          radius,
          opacity,
        });
      });
    });
  }
  return out;
}

function splitOversizedWord(ctx: CanvasRenderingContext2D, word: string, maxWidth: number): string[] {
  if (ctx.measureText(word).width <= maxWidth) return [word];
  const chars = Array.from(word);
  const parts: string[] = [];
  let cur = '';
  for (const ch of chars) {
    const next = cur + ch;
    if (cur && ctx.measureText(next).width > maxWidth) {
      parts.push(cur);
      cur = ch;
    } else {
      cur = next;
    }
  }
  if (cur) parts.push(cur);
  return parts.length > 0 ? parts : [word];
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    const rawWords = para.split(/\s+/).filter(Boolean);
    if (rawWords.length === 0) {
      lines.push('');
      continue;
    }
    const words: string[] = [];
    for (const w of rawWords) {
      words.push(...splitOversizedWord(ctx, w, maxWidth));
    }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${line} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
      } else {
        lines.push(line);
        line = words[i];
      }
    }
    lines.push(line);
  }
  return lines;
}

export interface ActiveKeysStep {
  keys: string[];
  label?: string;
  stepIndex: number;
  pressProgress: number;
}

export function resolveActiveKeysStep(
  effect: Pick<Extract<WebVideoEffect, { kind: 'keys' }>, 'start_ms' | 'end_ms' | 'keys' | 'steps' | 'label'>,
  elapsedMs: number,
): ActiveKeysStep | undefined {
  if (effect.steps && effect.steps.length > 0) {
    const steps = effect.steps;
    const totalDur = Math.max(1, effect.end_ms - effect.start_ms);
    const hasExplicitTimes = steps.some(s => s.at_ms !== undefined);
    let idx = 0;
    let stepStartMs = effect.start_ms;
    if (hasExplicitTimes) {
      for (let i = 0; i < steps.length; i++) {
        const t = steps[i].at_ms ?? (effect.start_ms + (i * totalDur) / steps.length);
        if (elapsedMs >= t) {
          idx = i;
          stepStartMs = t;
        }
      }
    } else {
      const slot = totalDur / steps.length;
      idx = clamp(Math.floor((elapsedMs - effect.start_ms) / slot), 0, steps.length - 1);
      stepStartMs = effect.start_ms + idx * slot;
    }
    const step = steps[idx];
    return {
      keys: step.keys,
      label: step.label ?? effect.label,
      stepIndex: idx,
      pressProgress: clamp((elapsedMs - stepStartMs) / 140, 0, 1),
    };
  }
  if (effect.keys && effect.keys.length > 0) {
    return {
      keys: effect.keys,
      label: effect.label,
      stepIndex: 0,
      pressProgress: clamp((elapsedMs - effect.start_ms) / 140, 0, 1),
    };
  }
  return undefined;
}

export function formatDimensionLabel(
  spanPx: number,
  spanNorm: number,
  label?: string,
  unit: DimensionUnit = 'px',
): string {
  if (label) return label;
  if (unit === 'percent') {
    const pct = (spanNorm * 100).toFixed(1).replace(/\.0$/, '');
    return `${pct}%`;
  }
  return `${Math.round(spanPx)}px`;
}

function evalQuadBezier(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  t: number,
): { x: number; y: number } {
  const inv = 1 - t;
  return {
    x: inv * inv * x1 + 2 * inv * t * cx + t * t * x2,
    y: inv * inv * y1 + 2 * inv * t * cy + t * t * y2,
  };
}

function estimateQuadBezierLength(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  segments = 16,
): number {
  let total = 0;
  let prevX = x1;
  let prevY = y1;
  for (let i = 1; i <= segments; i++) {
    const pt = evalQuadBezier(x1, y1, cx, cy, x2, y2, i / segments);
    total += Math.hypot(pt.x - prevX, pt.y - prevY);
    prevX = pt.x;
    prevY = pt.y;
  }
  return Math.max(1, total);
}

export function sampleLaserPosition(
  points: readonly ResolvedLaserPoint[],
  startMs: number,
  endMs: number,
  tMs: number,
  interpolation: 'linear' | 'smooth' = 'linear',
): { x: number; y: number } {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return { x: points[0].x, y: points[0].y };

  const totalDur = Math.max(1, endMs - startMs);
  const elapsed = clamp(tMs - startMs, 0, totalDur);
  const rawDwells = points.map(p => Math.max(0, p.dwell_ms ?? 0));
  const totalDwell = rawDwells.reduce((sum, d) => sum + d, 0);

  let dwells: number[];
  let movePerSeg: number;
  if (totalDwell >= totalDur && totalDwell > 0) {
    const scale = totalDur / totalDwell;
    dwells = rawDwells.map(d => d * scale);
    movePerSeg = 0;
  } else {
    dwells = rawDwells;
    movePerSeg = (totalDur - totalDwell) / (points.length - 1);
  }

  let cursor = 0;
  for (let i = 0; i < points.length; i++) {
    const dwellEnd = cursor + dwells[i];
    if (elapsed <= dwellEnd || i === points.length - 1) {
      return { x: points[i].x, y: points[i].y };
    }
    cursor = dwellEnd;
    const moveEnd = cursor + movePerSeg;
    if (movePerSeg > 0 && elapsed < moveEnd) {
      const localT = clamp((elapsed - cursor) / movePerSeg, 0, 1);
      if (interpolation === 'smooth' && points.length >= 3) {
        const p0 = points[Math.max(0, i - 1)];
        const p1 = points[i];
        const p2 = points[i + 1];
        const p3 = points[Math.min(points.length - 1, i + 2)];
        return {
          x: catmullRom(p0.x, p1.x, p2.x, p3.x, localT),
          y: catmullRom(p0.y, p1.y, p2.y, p3.y, localT),
        };
      }
      return {
        x: lerp(points[i].x, points[i + 1].x, localT),
        y: lerp(points[i].y, points[i + 1].y, localT),
      };
    }
    cursor = moveEnd;
  }
  const last = points[points.length - 1];
  return { x: last.x, y: last.y };
}

export function computeStaticEffectsKey(
  effects: readonly WebVideoEffect[],
  elapsedMs: number,
  width: number,
  height: number,
  geomVersion: number,
  themeKey = '',
): string | null {
  let key = `${width}x${height}|g${geomVersion}|t${themeKey}`;
  let activeCount = 0;
  for (let i = 0; i < effects.length; i++) {
    const effect = effects[i];
    if (effect.kind === 'redact') continue;
    if (elapsedMs < effect.start_ms || elapsedMs >= effect.end_ms) continue;
    const env = envelopeAlpha(effect, elapsedMs);
    if (env <= 0) continue;
    // Any fade-in/fade-out transition is dynamic
    if (env < 1) return null;
    activeCount++;
    switch (effect.kind) {
      case 'spotlight':
      case 'callout':
      case 'dimension':
        break;
      case 'keys': {
        if (effect.steps && effect.steps.length > 1) return null;
        if (elapsedMs < effect.start_ms + 140) return null;
        break;
      }
      case 'outline': {
        if (effect.draw_ms && effect.draw_ms > 0 && elapsedMs < effect.start_ms + effect.draw_ms) {
          return null;
        }
        break;
      }
      case 'highlight':
        if (effect.words && effect.words.length > 0) return null;
        break;
      case 'underline': {
        if (effect.words && effect.words.length > 0) return null;
        const totalDur = Math.max(1, effect.end_ms - effect.start_ms);
        const inSpan = Math.max(1, Math.min(effect.in_ms ?? 350, totalDur));
        const outSpan = Math.max(0, Math.min(effect.out_ms ?? 0, totalDur));
        if (elapsedMs < effect.start_ms + inSpan) return null;
        if (outSpan > 0 && elapsedMs > effect.end_ms - outSpan) return null;
        break;
      }
      case 'arrow': {
        if (effect.flow) return null;
        if (effect.draw_ms !== undefined) {
          if (effect.draw_ms > 0 && elapsedMs < effect.start_ms + effect.draw_ms) return null;
          break;
        }
        const drawDur = Math.max(1, Math.min(effect.in_ms ?? 320, effect.end_ms - effect.start_ms));
        if (elapsedMs < effect.start_ms + drawDur) return null;
        break;
      }
      case 'stamp': {
        if (effect.motion === 'pop') {
          const inMs = Math.max(1, effect.in_ms ?? 220);
          if (elapsedMs < effect.start_ms + inMs) return null;
        }
        break;
      }
      case 'laser':
      case 'cursor':
      case 'loupe':
        return null;
    }
    key += `|${effect.id}`;
  }
  return activeCount > 0 ? key : null;
}

export interface EffectRenderer {
  paint(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    effects: readonly WebVideoEffect[],
    elapsedMs: number,
    resolveGeometry: GeometryResolver,
    options?: EffectPaintOptions,
  ): boolean;
  clearCaches(): void;
  destroy(): void;
}

interface SpotlightMaskEntry {
  key: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  lastUsed: number;
}

const MAX_SPOTLIGHT_CACHE_ENTRIES = 4;

class WebVideoEffectRenderer implements EffectRenderer {
  #spotlightCache: SpotlightMaskEntry[] = [];
  #useSeq = 0;

  #acquireSpotlightMask(key: string, width: number, height: number): { entry: SpotlightMaskEntry; hit: boolean } | undefined {
    for (const item of this.#spotlightCache) {
      if (item.key === key && item.canvas.width === width && item.canvas.height === height) {
        item.lastUsed = ++this.#useSeq;
        return { entry: item, hit: true };
      }
    }
    if (typeof document === 'undefined') return undefined;

    let entry: SpotlightMaskEntry;
    if (this.#spotlightCache.length < MAX_SPOTLIGHT_CACHE_ENTRIES) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      entry = { key, canvas, ctx: canvas.getContext('2d'), lastUsed: ++this.#useSeq };
      this.#spotlightCache.push(entry);
    } else {
      // Reuse least-recently-used canvas to avoid allocating a new element
      let oldest = this.#spotlightCache[0];
      for (let i = 1; i < this.#spotlightCache.length; i++) {
        if (this.#spotlightCache[i].lastUsed < oldest.lastUsed) oldest = this.#spotlightCache[i];
      }
      entry = oldest;
      entry.key = key;
      entry.lastUsed = ++this.#useSeq;
      if (entry.canvas.width !== width || entry.canvas.height !== height) {
        entry.canvas.width = width;
        entry.canvas.height = height;
      }
      if (!entry.ctx) entry.ctx = entry.canvas.getContext('2d');
    }
    return { entry, hit: false };
  }

  paintSpotlight(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    effect: Extract<WebVideoEffect, { kind: 'spotlight' }>,
    env: number,
    resolveGeometry: GeometryResolver,
  ): void {
    const allBoxes: NormalizedBox[] = [];
    effect.targets.forEach((t, idx) => {
      allBoxes.push(...resolveBoxes(`${effect.id}:${idx}`, t, effect.visual, resolveGeometry).boxes);
    });
    const padX = (effect.padding?.x ?? 0.012) * width;
    const padY = (effect.padding?.y ?? 0.012) * height;
    const r = effect.radius ?? 14;
    const bg = effect.color ?? '#000000';
    const shape = effect.shape ?? 'rounded-rect';
    const rawSoft = effect.softness ?? 0;
    const softPx = rawSoft > 1
      ? rawSoft * (Math.min(width, height) / 720)
      : rawSoft * Math.min(width, height) * 0.45;

    let boxesKey = '';
    for (let i = 0; i < allBoxes.length; i++) {
      const b = allBoxes[i];
      if (i > 0) boxesKey += ';';
      boxesKey += `${b.x.toFixed(5)},${b.y.toFixed(5)},${b.width.toFixed(5)},${b.height.toFixed(5)}`;
    }
    const maskKey = `${width}x${height}|${bg}|${shape}|${r}|${padX.toFixed(2)}|${padY.toFixed(2)}|${softPx.toFixed(2)}|${boxesKey}`;
    const acquired = this.#acquireSpotlightMask(maskKey, width, height);
    if (!acquired || !acquired.entry.ctx) return;

    const { entry, hit } = acquired;
    if (!hit) {
      const octx = entry.ctx!;
      octx.save();
      octx.globalCompositeOperation = 'source-over';
      octx.clearRect(0, 0, width, height);
      octx.fillStyle = hexToRgba(bg, 1);
      octx.fillRect(0, 0, width, height);
      octx.globalCompositeOperation = 'destination-out';

      const drawCutout = (expand: number, alpha: number) => {
        octx.fillStyle = `rgba(0,0,0,${clamp(alpha, 0, 1)})`;
        for (const b of allBoxes) {
          const x = b.x * width - padX - expand;
          const y = b.y * height - padY - expand;
          const w = Math.max(1, b.width * width + (padX + expand) * 2);
          const h = Math.max(1, b.height * height + (padY + expand) * 2);
          octx.beginPath();
          if (shape === 'ellipse') {
            octx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
          } else {
            const rad = Math.min(r + Math.max(0, expand * 0.5), w / 2, h / 2);
            roundedRectPath(octx, x, y, w, h, rad);
          }
          octx.fill();
        }
      };

      if (softPx > 1) {
        const steps = 16;
        for (let i = steps; i >= 1; i--) {
          const t = i / steps;
          const smooth = t * t * (3 - 2 * t);
          const expand = (1 - t) * softPx;
          drawCutout(expand, smooth * (1 / (steps * 0.35)));
        }
      }
      drawCutout(0, 1);
      octx.restore();
    }

    ctx.globalAlpha = clamp(effect.opacity * env, 0, 1);
    ctx.drawImage(entry.canvas, 0, 0);
  }

  paint(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    effects: readonly WebVideoEffect[],
    elapsedMs: number,
    resolveGeometry: GeometryResolver,
    options?: EffectPaintOptions,
  ): boolean {
    return paintWebVideoEffectsInternal(ctx, width, height, effects, elapsedMs, resolveGeometry, this, options);
  }

  clearCaches(): void {
    for (const item of this.#spotlightCache) {
      item.key = '';
    }
  }

  destroy(): void {
    for (const item of this.#spotlightCache) {
      item.canvas.width = 0;
      item.canvas.height = 0;
      item.ctx = null;
      item.key = '';
    }
    this.#spotlightCache.length = 0;
  }
}

export function createEffectRenderer(): EffectRenderer {
  return new WebVideoEffectRenderer();
}

export function paintWebVideoEffects(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  effects: readonly WebVideoEffect[],
  elapsedMs: number,
  resolveGeometry: GeometryResolver,
  options?: EffectPaintOptions,
): boolean {
  return paintWebVideoEffectsInternal(ctx, width, height, effects, elapsedMs, resolveGeometry, undefined, options);
}

function paintWebVideoEffectsInternal(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  effects: readonly WebVideoEffect[],
  elapsedMs: number,
  resolveGeometry: GeometryResolver,
  renderer?: WebVideoEffectRenderer,
  options?: EffectPaintOptions,
): boolean {
  if (effects.length === 0 || width <= 0 || height <= 0) return false;
  const theme = options?.theme ?? DEFAULT_EFFECT_THEME;
  const viewportW = options?.viewport?.width ?? 1280;
  const viewportH = options?.viewport?.height ?? 720;
  const resolveLoupeSource = options?.resolveLoupeSource;
  ctx.clearRect(0, 0, width, height);
  let painted = false;

  for (const effect of effects) {
    if (effect.kind === 'redact') continue;
    const env = envelopeAlpha(effect, elapsedMs);
    if (env <= 0) continue;
    painted = true;

    ctx.save();
    switch (effect.kind) {
      case 'highlight': {
        const { boxes, words } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
        const padX = (effect.padding?.x ?? 0.004) * width;
        const padY = (effect.padding?.y ?? 0.004) * height;
        const radius = effect.radius ?? 6;
        ctx.globalCompositeOperation = effect.blend === 'darken' ? 'darken' : 'source-over';
        ctx.fillStyle = hexToRgba(effect.color, effect.opacity * env);

        const drawHighlightBox = (rx: number, ry: number, rw: number, rh: number, alpha: number) => {
          if (rw <= 0 || rh <= 0 || alpha <= 0) return;
          ctx.fillStyle = hexToRgba(effect.color, effect.opacity * alpha);
          roundedRectPath(ctx, rx, ry, rw, rh, radius);
          ctx.fill();
          if (effect.bottom_border) {
            const bh = Math.max(1.5, (effect.bottom_border.height ?? 0.004) * height);
            ctx.fillStyle = hexToRgba(effect.bottom_border.color, (effect.bottom_border.opacity ?? 0.95) * alpha);
            ctx.fillRect(rx, ry + rh - bh, rw, bh);
          }
        };

        if (effect.words && effect.words.length > 0 && words && words.length > 0) {
          for (const w of effect.words) {
            if (elapsedMs < w.start_ms || elapsedMs >= w.end_ms) continue;
            const wb = words[w.index];
            if (!wb) continue;
            const rh = wb.height * height + padY * 2;
            const wordPadX = Math.min(padX, rh * 0.12);
            const fadeIn = Math.min(80, Math.max(1, (w.end_ms - w.start_ms) * 0.25));
            const wordAlpha = clamp((elapsedMs - w.start_ms) / fadeIn, 0, 1);
            const rx = wb.x * width - wordPadX;
            const ry = wb.y * height - padY;
            const rw = wb.width * width + wordPadX * 2;
            drawHighlightBox(rx, ry, Math.max(1, rw), rh, env * wordAlpha);
          }
        } else {
          const revealProg = effect.words && effect.words.length > 0
            ? clamp(
                effect.words.filter(w => elapsedMs >= w.start_ms).length / effect.words.length,
                0,
                1,
              )
            : 1;
          for (const b of boxes) {
            const rx = b.x * width - padX;
            const ry = b.y * height - padY;
            const rw = (b.width * width + padX * 2) * revealProg;
            const rh = b.height * height + padY * 2;
            drawHighlightBox(rx, ry, rw, rh, env);
          }
        }
        break;
      }

      case 'underline': {
        const { boxes, words } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
        const offsetPx = (effect.offset ?? 3) * (height / 720);
        const lineW = Math.max(1, effect.width * (height / 720));
        ctx.globalCompositeOperation = effect.blend === 'darken' ? 'darken' : 'source-over';
        ctx.strokeStyle = hexToRgba(effect.color, effect.opacity * env);
        ctx.lineWidth = lineW;
        ctx.lineCap = 'round';
        if (effect.style === 'dashed') ctx.setLineDash([lineW * 3, lineW * 2]);

        const drawUnderlineSpan = (b: NormalizedBox, startFrac: number, endFrac: number) => {
          const s = clamp(startFrac, 0, 1);
          const e = clamp(endFrac, 0, 1);
          if (e <= s) return;
          const x1 = b.x * width + b.width * width * s;
          const x2 = b.x * width + b.width * width * e;
          const y = (b.y + b.height) * height + offsetPx;
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2, y);
          ctx.stroke();
        };

        if (effect.words && effect.words.length > 0 && words && words.length > 0) {
          for (const w of effect.words) {
            if (elapsedMs < w.start_ms) continue;
            const wb = words[w.index];
            if (!wb) continue;
            const prog = w.end_ms > w.start_ms ? clamp((elapsedMs - w.start_ms) / (w.end_ms - w.start_ms), 0, 1) : 1;
            drawUnderlineSpan(wb, 0, prog);
          }
        } else {
          const totalDur = Math.max(1, effect.end_ms - effect.start_ms);
          const inSpan = Math.max(1, Math.min(effect.in_ms ?? 350, totalDur));
          const outSpan = Math.max(0, Math.min(effect.out_ms ?? 0, totalDur));
          const wipeEnd = effect.words && effect.words.length > 0
            ? clamp(effect.words.filter(w => elapsedMs >= w.start_ms).length / effect.words.length, 0, 1)
            : applyEasing(clamp((elapsedMs - effect.start_ms) / inSpan, 0, 1), 'ease-out');
          const wipeStart = outSpan > 0 && elapsedMs > effect.end_ms - outSpan
            ? applyEasing(clamp((elapsedMs - (effect.end_ms - outSpan)) / outSpan, 0, 1), 'ease-in')
            : 0;
          const totalW = boxes.reduce((sum, b) => sum + Math.max(0.0001, b.width), 0);
          let cursor = 0;
          for (const b of boxes) {
            const segW = Math.max(0.0001, b.width);
            const segStart = cursor / totalW;
            const segEnd = (cursor + segW) / totalW;
            const localStart = (wipeStart - segStart) / (segEnd - segStart);
            const localEnd = (wipeEnd - segStart) / (segEnd - segStart);
            drawUnderlineSpan(b, localStart, localEnd);
            cursor += segW;
          }
        }
        break;
      }

      case 'spotlight': {
        if (renderer) {
          renderer.paintSpotlight(ctx, width, height, effect, env, resolveGeometry);
          break;
        }
        const allBoxes: NormalizedBox[] = [];
        effect.targets.forEach((t, idx) => {
          allBoxes.push(...resolveBoxes(`${effect.id}:${idx}`, t, effect.visual, resolveGeometry).boxes);
        });
        const padX = (effect.padding?.x ?? 0.012) * width;
        const padY = (effect.padding?.y ?? 0.012) * height;
        const r = effect.radius ?? 14;
        const bg = effect.color ?? '#000000';

        // Cross-browser smoothstep multi-ring destination-out feathered spotlight
        const rawSoft = effect.softness ?? 0;
        const softPx = rawSoft > 1
          ? rawSoft * (Math.min(width, height) / 720)
          : rawSoft * Math.min(width, height) * 0.45;
        const off = document.createElement('canvas');
        off.width = width;
        off.height = height;
        const octx = off.getContext('2d');
        if (octx) {
          octx.fillStyle = hexToRgba(bg, effect.opacity * env);
          octx.fillRect(0, 0, width, height);
          octx.globalCompositeOperation = 'destination-out';

          const drawCutout = (expand: number, alpha: number) => {
            octx.fillStyle = `rgba(0,0,0,${clamp(alpha, 0, 1)})`;
            for (const b of allBoxes) {
              const x = b.x * width - padX - expand;
              const y = b.y * height - padY - expand;
              const w = Math.max(1, b.width * width + (padX + expand) * 2);
              const h = Math.max(1, b.height * height + (padY + expand) * 2);
              octx.beginPath();
              if (effect.shape === 'ellipse') {
                octx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
              } else {
                const rad = Math.min(r + Math.max(0, expand * 0.5), w / 2, h / 2);
                roundedRectPath(octx, x, y, w, h, rad);
              }
              octx.fill();
            }
          };

          if (softPx > 1) {
            const steps = 16;
            for (let i = steps; i >= 1; i--) {
              const t = i / steps;
              const smooth = t * t * (3 - 2 * t);
              const expand = (1 - t) * softPx;
              drawCutout(expand, smooth * (1 / (steps * 0.35)));
            }
          }
          drawCutout(0, 1);
          ctx.drawImage(off, 0, 0);
        }
        break;
      }

      case 'laser': {
        const resolvedPts: ResolvedLaserPoint[] = [];
        effect.points.forEach((pt, idx) => {
          const coord = resolveEndpoint(`${effect.id}:pt:${idx}`, pt, effect.visual, resolveGeometry);
          if (coord) resolvedPts.push({ x: coord.x, y: coord.y, dwell_ms: pt.dwell_ms ?? 0 });
        });
        if (resolvedPts.length === 0) break;

        const samplePos = (tMs: number): { x: number; y: number } =>
          sampleLaserPosition(resolvedPts, effect.start_ms, effect.end_ms, tMs, effect.interpolation ?? 'linear');

        // Smooth continuous glowing comet trail
        const trailMs = effect.trail_ms ?? 260;
        const steps = 28;
        const rPx = Math.max(2, effect.radius * (height / 720));
        if (trailMs > 0) {
          const trailPts: Array<{ x: number; y: number; frac: number }> = [];
          for (let i = steps; i >= 0; i--) {
            const sampleT = elapsedMs - (trailMs * i) / steps;
            if (sampleT < effect.start_ms) continue;
            const p = samplePos(sampleT);
            trailPts.push({ x: p.x * width, y: p.y * height, frac: 1 - i / (steps + 1) });
          }
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let i = 1; i < trailPts.length; i++) {
            const a = trailPts[i - 1];
            const b = trailPts[i];
            ctx.strokeStyle = hexToRgba(effect.color, effect.opacity * env * b.frac * 0.65);
            ctx.lineWidth = Math.max(1, rPx * 1.6 * b.frac);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }

        const head = samplePos(elapsedMs);
        const hx = head.x * width;
        const hy = head.y * height;
        const glow = (effect.glow ?? 14) * (height / 720);
        if (glow > 0) {
          const grad = ctx.createRadialGradient(hx, hy, rPx * 0.3, hx, hy, rPx + glow);
          grad.addColorStop(0, hexToRgba(effect.color, effect.opacity * env * 0.7));
          grad.addColorStop(1, hexToRgba(effect.color, 0));
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(hx, hy, rPx + glow, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = hexToRgba(effect.color, effect.opacity * env);
        ctx.beginPath();
        ctx.arc(hx, hy, rPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = hexToRgba('#ffffff', 0.85 * env);
        ctx.beginPath();
        ctx.arc(hx, hy, rPx * 0.42, 0, Math.PI * 2);
        ctx.fill();
        break;
      }

      case 'arrow': {
        const pFrom = resolveEndpoint(`${effect.id}:from`, effect.from, effect.visual, resolveGeometry);
        const pTo = resolveEndpoint(`${effect.id}:to`, effect.to, effect.visual, resolveGeometry);
        if (!pFrom || !pTo) break;

        const x1 = pFrom.x * width;
        const y1 = pFrom.y * height;
        const x2 = pTo.x * width;
        const y2 = pTo.y * height;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy) || 1;
        const curve = effect.curve ?? 0;
        const cx = (x1 + x2) / 2 - (dy / len) * curve * len;
        const cy = (y1 + y2) / 2 + (dx / len) * curve * len;

        const prog = evaluateArrowDrawProgress(effect, elapsedMs);
        if (prog <= 0) break;

        // Subdivide quadratic Bezier up to prog
        const qx = lerp(lerp(x1, cx, prog), lerp(cx, x2, prog), prog);
        const qy = lerp(lerp(y1, cy, prog), lerp(cy, y2, prog), prog);
        const c1x = lerp(x1, cx, prog);
        const c1y = lerp(y1, cy, prog);

        const scale = height / 720;
        const lw = Math.max(1.5, effect.width * scale);
        const baseAlpha = effect.opacity * env;
        const flow = effect.flow;
        const flowStyle = flow?.style ?? 'dots';
        const flowSpeed = flow?.speed ?? 1;
        const flowCount = flow?.count ?? 3;
        const flowColor = flow?.color ?? effect.color;

        ctx.lineWidth = lw;
        ctx.lineCap = 'round';

        if (flow && flowStyle === 'dash') {
          // Faint continuous guide track beneath marching dashes
          ctx.strokeStyle = hexToRgba(effect.color, baseAlpha * 0.25);
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(c1x, c1y, qx, qy);
          ctx.stroke();

          const arcLen = estimateQuadBezierLength(x1, y1, cx, cy, x2, y2);
          const period = Math.max(lw * 4, arcLen / Math.max(1, flowCount * 2));
          const dashLen = period * 0.55;
          const gapLen = period * 0.45;
          const dtSec = Math.max(0, elapsedMs - effect.start_ms) / 1000;
          ctx.strokeStyle = hexToRgba(flowColor, baseAlpha);
          ctx.setLineDash([dashLen, gapLen]);
          ctx.lineDashOffset = -(dtSec * flowSpeed * arcLen);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(c1x, c1y, qx, qy);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.lineDashOffset = 0;
        } else {
          ctx.strokeStyle = hexToRgba(effect.color, baseAlpha);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(c1x, c1y, qx, qy);
          ctx.stroke();
        }

        // Directional flow packets (dots / pulse) along Bezier up to prog
        if (flow && (flowStyle === 'dots' || flowStyle === 'pulse')) {
          const packets = evaluateArrowFlowPackets(flowCount, flowSpeed, elapsedMs, effect.start_ms, prog);
          for (const u of packets) {
            const edgeFade = Math.min(clamp(u / 0.08, 0, 1), clamp((1 - u) / 0.08, 0, 1));
            const packetAlpha = baseAlpha * edgeFade;
            if (packetAlpha <= 0) continue;

            if (flowStyle === 'dots') {
              const pt = evalQuadBezier(x1, y1, cx, cy, x2, y2, u);
              const outerR = Math.max(lw * 1.45, 4.5 * scale);
              const innerR = Math.max(lw * 0.72, 2.2 * scale);
              ctx.fillStyle = hexToRgba(flowColor, packetAlpha);
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = hexToRgba('#ffffff', packetAlpha * 0.9);
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, innerR, 0, Math.PI * 2);
              ctx.fill();
            } else {
              const tailSpan = Math.min(0.18, 0.5 / Math.max(1, flowCount));
              const steps = 8;
              ctx.lineCap = 'round';
              for (let s = 1; s <= steps; s++) {
                const t0 = Math.max(0, u - tailSpan * (1 - (s - 1) / steps));
                const t1 = Math.max(0, u - tailSpan * (1 - s / steps));
                if (t1 <= t0) continue;
                const a = evalQuadBezier(x1, y1, cx, cy, x2, y2, t0);
                const b = evalQuadBezier(x1, y1, cx, cy, x2, y2, t1);
                const frac = s / steps;
                ctx.strokeStyle = hexToRgba(flowColor, packetAlpha * frac * 0.85);
                ctx.lineWidth = Math.max(1.5, lw * (0.9 + 1.3 * frac));
                ctx.beginPath();
                ctx.moveTo(a.x, a.y);
                ctx.lineTo(b.x, b.y);
                ctx.stroke();
              }
              const head = evalQuadBezier(x1, y1, cx, cy, x2, y2, u);
              const headR = Math.max(lw * 1.15, 3.6 * scale);
              ctx.fillStyle = hexToRgba('#ffffff', packetAlpha * 0.95);
              ctx.beginPath();
              ctx.arc(head.x, head.y, headR, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }

        // Arrowhead tangent at prog
        const headScale = effect.draw_ms !== undefined && effect.draw_ms > 0
          ? clamp(prog / 0.12, 0, 1)
          : 1;
        if (headScale > 0) {
          const tx = 2 * (1 - prog) * (cx - x1) + 2 * prog * (x2 - cx);
          const ty = 2 * (1 - prog) * (cy - y1) + 2 * prog * (y2 - cy);
          const angle = Math.atan2(ty, tx);
          const headLen = Math.max(10, lw * 3.6) * headScale;
          ctx.fillStyle = hexToRgba(effect.color, baseAlpha);
          ctx.beginPath();
          ctx.moveTo(qx, qy);
          ctx.lineTo(qx - headLen * Math.cos(angle - Math.PI / 6), qy - headLen * Math.sin(angle - Math.PI / 6));
          ctx.lineTo(qx - headLen * Math.cos(angle + Math.PI / 6), qy - headLen * Math.sin(angle + Math.PI / 6));
          ctx.closePath();
          ctx.fill();
        }
        break;
      }

      case 'stamp': {
        const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
        if (boxes.length === 0) break;
        const pt = anchorPoint(boxes[0], effect.anchor ?? 'top-right');
        const sx = pt.x * width;
        const sy = pt.y * height;
        const baseScale = (effect.scale ?? 1) * (height / 720);
        let popScale = 1;
        if (effect.motion === 'pop') {
          const inMs = Math.max(1, effect.in_ms ?? 220);
          const p = clamp((elapsedMs - effect.start_ms) / inMs, 0, 1);
          popScale = p < 0.7 ? lerp(0.5, 1.12, p / 0.7) : lerp(1.12, 1, (p - 0.7) / 0.3);
        }

        ctx.translate(sx, sy);
        if (effect.rotation_deg) ctx.rotate((effect.rotation_deg * Math.PI) / 180);
        ctx.scale(popScale, popScale);
        ctx.globalAlpha = (effect.opacity ?? 1) * env;

        const fontSize = Math.round(15 * baseScale);
        ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
        const textW = effect.text ? ctx.measureText(effect.text).width : 0;
        const iconSize = effect.icon ? 18 * baseScale : 0;
        const gap = effect.icon && effect.text ? 7 * baseScale : 0;
        const padX = 12 * baseScale;
        const padY = 7 * baseScale;
        const pillW = padX * 2 + iconSize + gap + textW;
        const pillH = padY * 2 + Math.max(iconSize, fontSize * 1.15);

        roundedRectPath(ctx, -pillW / 2, -pillH / 2, pillW, pillH, pillH / 2);
        ctx.fillStyle = effect.background ?? '#0f172a';
        ctx.fill();
        ctx.strokeStyle = effect.color;
        ctx.lineWidth = Math.max(1.5, 2 * baseScale);
        ctx.stroke();

        let cursorX = -pillW / 2 + padX;
        if (effect.icon) {
          ctx.save();
          ctx.translate(cursorX + iconSize / 2, 0);
          drawStampIcon(ctx, effect.icon, iconSize, effect.color);
          ctx.restore();
          cursorX += iconSize + gap;
        }
        if (effect.text) {
          ctx.fillStyle = effect.color;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.fillText(effect.text, cursorX, 1);
        }
        break;
      }

      case 'cursor': {
        const samples = effect.samples;
        if (!samples || samples.length === 0) break;

        const resolvedSamples: ResolvedCursorSample[] = [];
        for (let idx = 0; idx < samples.length; idx++) {
          const sample = samples[idx];
          const coord = resolveEndpoint(`${effect.id}:sample:${idx}`, sample, effect.visual, resolveGeometry);
          if (coord) {
            resolvedSamples.push({
              at_ms: sample.at_ms,
              x: coord.x,
              y: coord.y,
              click: sample.click,
              click_duration_ms: sample.click_duration_ms,
            });
          }
        }

        const color = effect.color ?? '#38bdf8';
        const scale = height / 720;

        // Collect click ripples from inline sample clicks and explicit clicks[]
        const resolvedClicks: Array<{ at_ms: number; x: number; y: number; duration_ms: number }> = [];
        for (const s of resolvedSamples) {
          if (s.click) {
            resolvedClicks.push({
              at_ms: s.at_ms,
              x: s.x,
              y: s.y,
              duration_ms: s.click_duration_ms ?? 450,
            });
          }
        }
        if (effect.clicks) {
          for (let idx = 0; idx < effect.clicks.length; idx++) {
            const click = effect.clicks[idx];
            const coord = resolveEndpoint(`${effect.id}:click:${idx}`, click, effect.visual, resolveGeometry);
            if (coord) {
              resolvedClicks.push({
                at_ms: click.at_ms,
                x: coord.x,
                y: coord.y,
                duration_ms: click.duration_ms ?? 450,
              });
            }
          }
        }

        for (const click of resolvedClicks) {
          const dt = elapsedMs - click.at_ms;
          if (dt < 0 || dt > click.duration_ms) continue;
          const p = dt / click.duration_ms;
          const r = lerp(4 * scale, 28 * scale, applyEasing(p, 'ease-out'));
          ctx.strokeStyle = hexToRgba(color, (1 - p) * env * 0.9);
          ctx.lineWidth = Math.max(1.5, 2.5 * scale);
          ctx.beginPath();
          ctx.arc(click.x * width, click.y * height, r, 0, Math.PI * 2);
          ctx.stroke();
        }

        const pos = sampleCursorPosition(resolvedSamples, elapsedMs);
        if (!pos) break;

        // Pointer arrow
        ctx.save();
        ctx.translate(pos.x * width, pos.y * height);
        ctx.scale(scale, scale);
        ctx.globalAlpha = env;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, 22);
        ctx.lineTo(5.5, 17);
        ctx.lineTo(10, 25);
        ctx.lineTo(13, 23.5);
        ctx.lineTo(8.5, 15.5);
        ctx.lineTo(16, 15.5);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#0b0f19';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
        break;
      }

      case 'keys': {
        const active = resolveActiveKeysStep(effect, elapsedMs);
        if (!active || active.keys.length === 0) break;

        const baseScale = (effect.scale ?? 1) * (height / 720);
        const fontFamily = theme.font || DEFAULT_EFFECT_THEME.font;
        const keyFontSize = Math.max(11, Math.round(14 * baseScale));
        const labelFontSize = Math.max(10, Math.round(13 * baseScale));
        const keyPadX = 11 * baseScale;
        const keyH = 30 * baseScale;
        const keyMinW = 30 * baseScale;
        const plusW = 14 * baseScale;
        const padX = 12 * baseScale;
        const padY = 9 * baseScale;
        const labelGap = active.label ? 12 * baseScale : 0;

        ctx.font = `700 ${keyFontSize}px ${fontFamily}`;
        const keyWidths = active.keys.map(k => Math.max(keyMinW, ctx.measureText(k).width + keyPadX * 2));
        let keysTotalW = 0;
        for (let i = 0; i < keyWidths.length; i++) {
          if (i > 0) keysTotalW += plusW;
          keysTotalW += keyWidths[i];
        }

        let labelW = 0;
        if (active.label) {
          ctx.font = `500 ${labelFontSize}px ${fontFamily}`;
          labelW = ctx.measureText(active.label).width;
        }

        const pillW = Math.min(width - 24 * baseScale, padX * 2 + keysTotalW + labelGap + labelW);
        const pillH = padY * 2 + keyH;
        const margin = 16 * baseScale;

        let cx = width / 2;
        let cy = height - 68 * baseScale;
        if (effect.target) {
          const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
          if (boxes.length > 0) {
            const pt = anchorPoint(boxes[0], effect.anchor ?? 'bottom');
            cx = pt.x * width;
            cy = pt.y * height + pillH / 2 + 14 * baseScale;
          }
        } else {
          const pos: KeysPosition = effect.position ?? 'bottom-center';
          if (pos === 'bottom-left') { cx = margin + pillW / 2; cy = height - 68 * baseScale; }
          else if (pos === 'bottom-right') { cx = width - margin - pillW / 2; cy = height - 68 * baseScale; }
          else if (pos === 'top-left') { cx = margin + pillW / 2; cy = margin + pillH / 2; }
          else if (pos === 'top-right') { cx = width - margin - pillW / 2; cy = margin + pillH / 2; }
          else if (pos === 'top-center') { cx = width / 2; cy = margin + pillH / 2; }
        }

        const x = clamp(cx - pillW / 2, margin, Math.max(margin, width - margin - pillW));
        const y = clamp(cy - pillH / 2, margin, Math.max(margin, height - margin - pillH));
        const alpha = clamp((effect.opacity ?? 1) * env, 0, 1);
        const bgFill = effect.background ?? theme.surface;
        const inkColor = effect.color ?? theme.ink;
        const pressOffset = (1 - applyEasing(active.pressProgress, 'ease-out')) * 2.5 * baseScale;

        ctx.globalAlpha = alpha;
        ctx.save();
        ctx.shadowColor = theme.isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(0, 0, 0, 0.42)';
        ctx.shadowBlur = 16 * baseScale;
        ctx.shadowOffsetY = 5 * baseScale;
        roundedRectPath(ctx, x, y, pillW, pillH, 12 * baseScale);
        ctx.fillStyle = bgFill;
        ctx.fill();
        ctx.restore();

        roundedRectPath(ctx, x, y, pillW, pillH, 12 * baseScale);
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = Math.max(1, 1.2 * baseScale);
        ctx.stroke();

        // Draw keycaps and optional label clipped inside pill bounds
        ctx.save();
        roundedRectPath(ctx, x, y, pillW, pillH, 12 * baseScale);
        ctx.clip();
        let curX = x + padX;
        const keyBaseY = y + padY;
        const capR = 6 * baseScale;
        for (let i = 0; i < active.keys.length; i++) {
          if (i > 0) {
            ctx.font = `600 ${Math.max(10, Math.round(12 * baseScale))}px ${fontFamily}`;
            ctx.fillStyle = theme.inkMuted;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('+', curX + plusW / 2, keyBaseY + keyH / 2);
            curX += plusW;
          }
          const kw = keyWidths[i];
          const ky = keyBaseY + pressOffset;
          // 3D bottom lip
          roundedRectPath(ctx, curX, keyBaseY + 2 * baseScale, kw, keyH, capR);
          ctx.fillStyle = theme.isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(0, 0, 0, 0.55)';
          ctx.fill();
          // Keycap face
          roundedRectPath(ctx, curX, ky, kw, keyH - 2 * baseScale, capR);
          ctx.fillStyle = theme.isLight ? 'rgba(241, 245, 249, 0.96)' : 'rgba(30, 41, 59, 0.96)';
          ctx.fill();
          ctx.strokeStyle = effect.color ? hexToRgba(effect.color, 0.55) : theme.border;
          ctx.lineWidth = Math.max(1, 1.1 * baseScale);
          ctx.stroke();

          ctx.font = `700 ${keyFontSize}px ${fontFamily}`;
          ctx.fillStyle = inkColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(active.keys[i], curX + kw / 2, ky + (keyH - 2 * baseScale) / 2 + 0.5 * baseScale);
          curX += kw;
        }

        if (active.label) {
          curX += labelGap;
          ctx.font = `500 ${labelFontSize}px ${fontFamily}`;
          ctx.fillStyle = effect.color ?? theme.inkMuted;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(active.label, curX, keyBaseY + keyH / 2);
        }
        ctx.restore();
        break;
      }

      case 'dimension': {
        const scale = height / 720;
        const lw = Math.max(1.2, (effect.width ?? 2) * scale);
        const alpha = clamp((effect.opacity ?? 0.95) * env, 0, 1);
        const guideLines = effect.guide_lines ?? true;
        const offsetPx = (effect.offset ?? 18) * scale;

        let x1 = 0;
        let y1 = 0;
        let x2 = 0;
        let y2 = 0;
        let g1x = 0;
        let g1y = 0;
        let g2x = 0;
        let g2y = 0;
        let spanNorm = 0;
        let spanPx = 0;

        if (effect.target) {
          const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
          if (boxes.length === 0) break;
          const b = boxes[0];
          const axis = effect.axis ?? 'x';
          if (axis === 'x') {
            const side = effect.side === 'bottom' ? 'bottom' : 'top';
            const bx1 = b.x * width;
            const bx2 = (b.x + b.width) * width;
            const edgeY = side === 'bottom' ? (b.y + b.height) * height : b.y * height;
            const barY = clamp(side === 'bottom' ? edgeY + offsetPx : edgeY - offsetPx, 14 * scale, height - 14 * scale);
            x1 = bx1; y1 = barY;
            x2 = bx2; y2 = barY;
            g1x = bx1; g1y = edgeY;
            g2x = bx2; g2y = edgeY;
            spanNorm = b.width;
            spanPx = b.width * viewportW;
          } else {
            const side = effect.side === 'left' ? 'left' : 'right';
            const by1 = b.y * height;
            const by2 = (b.y + b.height) * height;
            const edgeX = side === 'left' ? b.x * width : (b.x + b.width) * width;
            const barX = clamp(side === 'left' ? edgeX - offsetPx : edgeX + offsetPx, 14 * scale, width - 14 * scale);
            x1 = barX; y1 = by1;
            x2 = barX; y2 = by2;
            g1x = edgeX; g1y = by1;
            g2x = edgeX; g2y = by2;
            spanNorm = b.height;
            spanPx = b.height * viewportH;
          }
        } else if (effect.from && effect.to) {
          const pFrom = resolveEndpoint(`${effect.id}:from`, effect.from, effect.visual, resolveGeometry);
          const pTo = resolveEndpoint(`${effect.id}:to`, effect.to, effect.visual, resolveGeometry);
          if (!pFrom || !pTo) break;
          if (effect.axis === 'x') {
            const midY = ((pFrom.y + pTo.y) / 2) * height;
            x1 = pFrom.x * width; y1 = midY;
            x2 = pTo.x * width; y2 = midY;
            g1x = pFrom.x * width; g1y = pFrom.y * height;
            g2x = pTo.x * width; g2y = pTo.y * height;
            spanNorm = Math.abs(pTo.x - pFrom.x);
            spanPx = spanNorm * viewportW;
          } else if (effect.axis === 'y') {
            const midX = ((pFrom.x + pTo.x) / 2) * width;
            x1 = midX; y1 = pFrom.y * height;
            x2 = midX; y2 = pTo.y * height;
            g1x = pFrom.x * width; g1y = pFrom.y * height;
            g2x = pTo.x * width; g2y = pTo.y * height;
            spanNorm = Math.abs(pTo.y - pFrom.y);
            spanPx = spanNorm * viewportH;
          } else {
            x1 = pFrom.x * width; y1 = pFrom.y * height;
            x2 = pTo.x * width; y2 = pTo.y * height;
            g1x = x1; g1y = y1;
            g2x = x2; g2y = y2;
            const dxNorm = pTo.x - pFrom.x;
            const dyNorm = pTo.y - pFrom.y;
            spanNorm = Math.hypot(dxNorm, dyNorm);
            spanPx = Math.hypot(dxNorm * viewportW, dyNorm * viewportH);
          }
        } else {
          break;
        }

        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        if (len < 1) break;
        const nx = -dy / len;
        const ny = dx / len;
        const tickHalf = Math.max(5 * scale, lw * 3);

        // Optional dashed extension guide lines
        if (guideLines) {
          ctx.strokeStyle = hexToRgba(effect.color, alpha * 0.55);
          ctx.lineWidth = Math.max(1, lw * 0.75);
          ctx.setLineDash([4 * scale, 4 * scale]);
          if (Math.hypot(x1 - g1x, y1 - g1y) > 1) {
            ctx.beginPath();
            ctx.moveTo(g1x, g1y);
            ctx.lineTo(x1, y1);
            ctx.stroke();
          }
          if (Math.hypot(x2 - g2x, y2 - g2y) > 1) {
            ctx.beginPath();
            ctx.moveTo(g2x, g2y);
            ctx.lineTo(x2, y2);
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }

        // Main dimension bar + perpendicular end ticks
        ctx.strokeStyle = hexToRgba(effect.color, alpha);
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.moveTo(x1 - nx * tickHalf, y1 - ny * tickHalf);
        ctx.lineTo(x1 + nx * tickHalf, y1 + ny * tickHalf);
        ctx.moveTo(x2 - nx * tickHalf, y2 - ny * tickHalf);
        ctx.lineTo(x2 + nx * tickHalf, y2 + ny * tickHalf);
        ctx.stroke();

        // Centered measurement pill
        const text = formatDimensionLabel(spanPx, spanNorm, effect.label, effect.unit ?? 'px');
        const fontSize = Math.max(10, Math.round(12 * scale));
        ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
        const textW = ctx.measureText(text).width;
        const pillPadX = 7 * scale;
        const pillW = textW + pillPadX * 2;
        const pillH = fontSize * 1.55;
        const mx = clamp((x1 + x2) / 2, pillW / 2 + 4, width - pillW / 2 - 4);
        const my = clamp((y1 + y2) / 2, pillH / 2 + 4, height - pillH / 2 - 4);

        roundedRectPath(ctx, mx - pillW / 2, my - pillH / 2, pillW, pillH, pillH / 2);
        ctx.fillStyle = hexToRgba(effect.color, alpha);
        ctx.fill();
        ctx.fillStyle = '#0b0f19';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, mx, my + 0.5 * scale);
        break;
      }

      case 'loupe': {
        let focal: { x: number; y: number } | undefined;
        if (effect.points && effect.points.length > 0) {
          const resolvedPts: ResolvedLaserPoint[] = [];
          effect.points.forEach((pt, idx) => {
            const coord = resolveEndpoint(`${effect.id}:pt:${idx}`, pt, effect.visual, resolveGeometry);
            if (coord) resolvedPts.push({ x: coord.x, y: coord.y, dwell_ms: pt.dwell_ms ?? 0 });
          });
          if (resolvedPts.length > 0) {
            focal = sampleLaserPosition(resolvedPts, effect.start_ms, effect.end_ms, elapsedMs, effect.interpolation ?? 'linear');
          }
        } else if (effect.target) {
          const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
          if (boxes.length > 0) focal = anchorPoint(boxes[0], 'center');
        }
        if (!focal) break;

        const scale = height / 720;
        const shape = effect.shape ?? 'circle';
        const zoom = clamp(effect.zoom, 1.1, 10);
        const defaultR = (effect.radius ?? 84) * scale;
        const lensW = shape === 'rounded-rect' && effect.size ? effect.size.width * width : defaultR * 2;
        const lensH = shape === 'rounded-rect' && effect.size ? effect.size.height * height : defaultR * 2;
        const halfW = lensW / 2;
        const halfH = lensH / 2;

        const fx = focal.x * width;
        const fy = focal.y * height;
        const offX = (effect.lens_offset?.x ?? 0) * width;
        const offY = (effect.lens_offset?.y ?? 0) * height;
        const margin = 10 * scale;
        const lcx = clamp(fx + offX, margin + halfW, Math.max(margin + halfW, width - margin - halfW));
        const lcy = clamp(fy + offY, margin + halfH, Math.max(margin + halfH, height - margin - halfH));
        const borderColor = effect.border_color ?? '#38bdf8';
        const borderW = Math.max(1.5, (effect.border_width ?? 3) * scale);
        const alpha = clamp((effect.opacity ?? 1) * env, 0, 1);

        ctx.globalAlpha = alpha;

        // When lens is offset from focal point, draw focal reticle + leader cone
        const dist = Math.hypot(lcx - fx, lcy - fy);
        if (dist > 4 * scale) {
          const reticleR = Math.max(8 * scale, Math.min(halfW, halfH) / zoom);
          ctx.strokeStyle = hexToRgba(borderColor, 0.85);
          ctx.lineWidth = Math.max(1.2, 1.8 * scale);
          ctx.beginPath();
          ctx.arc(fx, fy, reticleR, 0, Math.PI * 2);
          ctx.stroke();

          // Subtle translucent leader cone
          const ang = Math.atan2(lcy - fy, lcx - fx);
          const perp = ang + Math.PI / 2;
          const lensAnchorR = Math.min(halfW, halfH) * 0.65;
          ctx.fillStyle = hexToRgba(borderColor, 0.14);
          ctx.beginPath();
          ctx.moveTo(fx + Math.cos(perp) * reticleR, fy + Math.sin(perp) * reticleR);
          ctx.lineTo(lcx + Math.cos(perp) * lensAnchorR, lcy + Math.sin(perp) * lensAnchorR);
          ctx.lineTo(lcx - Math.cos(perp) * lensAnchorR, lcy - Math.sin(perp) * lensAnchorR);
          ctx.lineTo(fx - Math.cos(perp) * reticleR, fy - Math.sin(perp) * reticleR);
          ctx.closePath();
          ctx.fill();
        }

        const traceLensPath = () => {
          if (shape === 'rounded-rect') {
            roundedRectPath(ctx, lcx - halfW, lcy - halfH, lensW, lensH, Math.min(16 * scale, halfW, halfH));
          } else {
            ctx.beginPath();
            ctx.arc(lcx, lcy, Math.min(halfW, halfH), 0, Math.PI * 2);
          }
        };

        // Drop shadow + backdrop
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 20 * scale;
        ctx.shadowOffsetY = 6 * scale;
        traceLensPath();
        ctx.fillStyle = '#0b0f19';
        ctx.fill();
        ctx.restore();

        // Clipped magnified drawImage from image/svg/video source (or clean reticle fallback for html/cross-origin)
        ctx.save();
        traceLensPath();
        ctx.clip();

        const loupeSrc = resolveLoupeSource?.(effect.visual);
        let drewSource = false;
        if (loupeSrc && loupeSrc.width > 0 && loupeSrc.height > 0) {
          const srcCropW = (lensW / width) * loupeSrc.width / zoom;
          const srcCropH = (lensH / height) * loupeSrc.height / zoom;
          const sx = focal.x * loupeSrc.width - srcCropW / 2;
          const sy = focal.y * loupeSrc.height - srcCropH / 2;
          try {
            ctx.drawImage(loupeSrc.source, sx, sy, srcCropW, srcCropH, lcx - halfW, lcy - halfH, lensW, lensH);
            drewSource = true;
          } catch {
            drewSource = false;
          }
        }
        if (!drewSource) {
          // Clean deterministic fallback reticle when source is HTML iframe or cross-origin tainted
          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.fillRect(lcx - halfW, lcy - halfH, lensW, lensH);
          ctx.strokeStyle = hexToRgba(borderColor, 0.45);
          ctx.lineWidth = Math.max(1, 1.5 * scale);
          const cross = Math.min(halfW, halfH) * 0.35;
          ctx.beginPath();
          ctx.moveTo(lcx - cross, lcy);
          ctx.lineTo(lcx + cross, lcy);
          ctx.moveTo(lcx, lcy - cross);
          ctx.lineTo(lcx, lcy + cross);
          ctx.stroke();
        }
        ctx.restore();

        // Crisp lens border + zoom badge
        traceLensPath();
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = borderW;
        ctx.stroke();

        const zoomLabel = `${Number(zoom.toFixed(1))}×`;
        const badgeFont = Math.max(9, Math.round(11 * scale));
        ctx.font = `700 ${badgeFont}px system-ui, -apple-system, sans-serif`;
        const bw = ctx.measureText(zoomLabel).width + 10 * scale;
        const bh = badgeFont * 1.55;
        const bx = lcx - bw / 2;
        const by = lcy + halfH - bh / 2;
        roundedRectPath(ctx, bx, by, bw, bh, bh / 2);
        ctx.fillStyle = borderColor;
        ctx.fill();
        ctx.fillStyle = '#0b0f19';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(zoomLabel, lcx, by + bh / 2 + 0.5 * scale);
        break;
      }

      case 'outline': {
        const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
        if (boxes.length === 0) break;
        const prog = evaluateOutlineDrawProgress(effect, elapsedMs);
        if (prog <= 0) break;

        const scale = height / 720;
        const lw = Math.max(1.5, effect.width * scale);
        const padX = (effect.padding?.x ?? 0.008) * width;
        const padY = (effect.padding?.y ?? 0.008) * height;
        const radius = (effect.radius ?? 8) * scale;
        const style = effect.style ?? 'solid';
        const shape = effect.shape ?? 'rounded-rect';

        ctx.strokeStyle = hexToRgba(effect.color, effect.opacity * env);
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (const b of boxes) {
          const x = b.x * width - padX;
          const y = b.y * height - padY;
          const w = Math.max(1, b.width * width + padX * 2);
          const h = Math.max(1, b.height * height + padY * 2);

          if (style === 'brackets') {
            if (shape === 'ellipse') {
              const rx = w / 2;
              const ry = h / 2;
              const cx = x + rx;
              const cy = y + ry;
              const span = (Math.PI / 5) * prog;
              const corners = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
              for (const mid of corners) {
                ctx.beginPath();
                ctx.ellipse(cx, cy, rx, ry, 0, mid - span / 2, mid + span / 2);
                ctx.stroke();
              }
            } else {
              const arm = clamp(Math.min(w, h) * 0.24, 10 * scale, 28 * scale) * prog;
              const r = Math.min(radius, arm * 0.5, w / 2, h / 2);
              // Top-left
              ctx.beginPath();
              ctx.moveTo(x, y + arm);
              ctx.lineTo(x, y + r);
              if (r > 0) ctx.quadraticCurveTo(x, y, x + r, y);
              ctx.lineTo(x + arm, y);
              ctx.stroke();
              // Top-right
              ctx.beginPath();
              ctx.moveTo(x + w - arm, y);
              ctx.lineTo(x + w - r, y);
              if (r > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + r);
              ctx.lineTo(x + w, y + arm);
              ctx.stroke();
              // Bottom-right
              ctx.beginPath();
              ctx.moveTo(x + w, y + h - arm);
              ctx.lineTo(x + w, y + h - r);
              if (r > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
              ctx.lineTo(x + w - arm, y + h);
              ctx.stroke();
              // Bottom-left
              ctx.beginPath();
              ctx.moveTo(x + arm, y + h);
              ctx.lineTo(x + r, y + h);
              if (r > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - r);
              ctx.lineTo(x, y + h - arm);
              ctx.stroke();
            }
          } else {
            let perimeter: number;
            if (shape === 'ellipse') {
              const rx = w / 2;
              const ry = h / 2;
              // Ramanujan perimeter approximation
              perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
              ctx.beginPath();
              ctx.ellipse(x + rx, y + ry, rx, ry, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * prog);
              if (style === 'dashed') ctx.setLineDash([lw * 3, lw * 2]);
              ctx.stroke();
              ctx.setLineDash([]);
            } else {
              const r = Math.min(radius, w / 2, h / 2);
              perimeter = 2 * (w + h) - 8 * r + 2 * Math.PI * r;
              roundedRectPath(ctx, x, y, w, h, r);
              if (style === 'dashed') {
                if (prog < 1) {
                  ctx.setLineDash(buildDashedRevealPattern(lw * 3, lw * 2, perimeter * prog, perimeter));
                } else {
                  ctx.setLineDash([lw * 3, lw * 2]);
                }
              } else if (prog < 1) {
                ctx.setLineDash([perimeter * prog, perimeter]);
              }
              ctx.stroke();
              ctx.setLineDash([]);
            }
          }
        }
        break;
      }

      case 'callout': {
        const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
        if (boxes.length === 0) break;
        const pt = anchorPoint(boxes[0], effect.anchor ?? 'center');
        const ax = pt.x * width;
        const ay = pt.y * height;

        const scale = height / 720;
        const padX = 14 * scale;
        const padY = 11 * scale;
        const cardRadius = 10 * scale;
        const margin = 12 * scale;
        const offsetPx = (effect.offset ?? 28) * scale;
        const maxCardW = Math.min((effect.max_width ?? 280) * scale, Math.max(80, width - margin * 2));
        const innerMaxW = Math.max(40, maxCardW - padX * 2);

        const titleSize = Math.max(11, Math.round(14 * scale));
        const bodySize = Math.max(10, Math.round(12.5 * scale));
        const badgeSize = Math.max(9, Math.round(11 * scale));
        const titleLineH = titleSize * 1.3;
        const bodyLineH = bodySize * 1.4;
        const fontFamily = theme.font || DEFAULT_EFFECT_THEME.font;

        const badgeText = effect.badge;
        let badgeW = 0;
        const badgeH = badgeText ? badgeSize * 1.6 : 0;
        const badgeGap = badgeText ? 8 * scale : 0;
        if (badgeText) {
          ctx.font = `700 ${badgeSize}px ${fontFamily}`;
          badgeW = Math.max(badgeH, ctx.measureText(badgeText).width + 12 * scale);
        }

        const titleLines: string[] = [];
        let maxTextW = 0;
        if (effect.title) {
          ctx.font = `700 ${titleSize}px ${fontFamily}`;
          const avail = Math.max(40, innerMaxW - badgeW - badgeGap);
          titleLines.push(...wrapCanvasText(ctx, effect.title, avail));
          for (const line of titleLines) {
            maxTextW = Math.max(maxTextW, ctx.measureText(line).width + badgeW + badgeGap);
          }
        }

        const bodyLines: string[] = [];
        if (effect.text) {
          ctx.font = `500 ${bodySize}px ${fontFamily}`;
          const avail = !effect.title && badgeText ? Math.max(40, innerMaxW - badgeW - badgeGap) : innerMaxW;
          bodyLines.push(...wrapCanvasText(ctx, effect.text, avail));
          for (const line of bodyLines) {
            const extra = !effect.title && badgeText ? badgeW + badgeGap : 0;
            maxTextW = Math.max(maxTextW, ctx.measureText(line).width + extra);
          }
        }

        const contentW = Math.min(innerMaxW, Math.max(badgeW, maxTextW));
        const titleBlockH = titleLines.length > 0 ? Math.max(badgeH, titleLines.length * titleLineH) : 0;
        const bodyBlockH = bodyLines.length > 0
          ? (!effect.title && badgeText ? Math.max(badgeH, bodyLines.length * bodyLineH) : bodyLines.length * bodyLineH)
          : 0;
        const sectionGap = titleBlockH > 0 && bodyBlockH > 0 ? 5 * scale : 0;
        const cardW = Math.min(maxCardW, contentW + padX * 2);
        const cardH = padY * 2 + titleBlockH + sectionGap + bodyBlockH;

        const layout = computeCalloutLayout(
          ax,
          ay,
          cardW,
          cardH,
          width,
          height,
          effect.placement ?? 'auto',
          offsetPx,
          margin,
        );

        const alpha = clamp((effect.opacity ?? 1) * env, 0, 1);
        const accentColor = effect.color ?? theme.accent;
        const bgFill = effect.background ?? theme.surface;
        const inkColor = effect.color ?? theme.ink;
        const bodyColor = effect.color ?? (effect.title ? theme.inkMuted : theme.ink);

        ctx.globalAlpha = alpha;

        // Leader line from target anchor to nearest point on clamped card edge
        ctx.strokeStyle = accentColor;
        ctx.lineWidth = Math.max(1.5, 2 * scale);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(layout.connectX, layout.connectY);
        ctx.stroke();

        // Anchor dot
        const dotR = Math.max(3, 4 * scale);
        ctx.fillStyle = accentColor;
        ctx.beginPath();
        ctx.arc(ax, ay, dotR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = bgFill;
        ctx.lineWidth = Math.max(1.2, 1.8 * scale);
        ctx.stroke();

        // Card container with subtle shadow
        ctx.save();
        ctx.shadowColor = theme.isLight ? 'rgba(15, 23, 42, 0.18)' : 'rgba(0, 0, 0, 0.42)';
        ctx.shadowBlur = 16 * scale;
        ctx.shadowOffsetY = 5 * scale;
        roundedRectPath(ctx, layout.x, layout.y, layout.width, layout.height, cardRadius);
        ctx.fillStyle = bgFill;
        ctx.fill();
        ctx.restore();

        roundedRectPath(ctx, layout.x, layout.y, layout.width, layout.height, cardRadius);
        ctx.strokeStyle = effect.color ? hexToRgba(effect.color, 0.45) : theme.border;
        ctx.lineWidth = Math.max(1, 1.2 * scale);
        ctx.stroke();

        // Badge + Title + Text (clipped to clamped card bounds and truncated if height-constrained)
        ctx.save();
        roundedRectPath(ctx, layout.x, layout.y, layout.width, layout.height, cardRadius);
        ctx.clip();

        const maxContentBottom = layout.y + layout.height - padY;
        const truncateWithEllipsis = (line: string, maxW: number): string => {
          let trimmed = line.trimEnd();
          if (ctx.measureText(`${trimmed}…`).width <= maxW) return `${trimmed}…`;
          while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxW) {
            trimmed = trimmed.slice(0, -1).trimEnd();
          }
          return `${trimmed}…`;
        };

        let curY = layout.y + padY;
        const leftX = layout.x + padX;
        if (badgeText && curY < maxContentBottom) {
          const badgeY = curY;
          roundedRectPath(ctx, leftX, badgeY, badgeW, badgeH, badgeH / 2);
          ctx.fillStyle = accentColor;
          ctx.fill();
          ctx.font = `700 ${badgeSize}px ${fontFamily}`;
          ctx.fillStyle = theme.accentInk;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeText, leftX + badgeW / 2, badgeY + badgeH / 2 + 0.5 * scale);
        }

        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        if (titleLines.length > 0 && curY < maxContentBottom) {
          ctx.font = `700 ${titleSize}px ${fontFamily}`;
          ctx.fillStyle = inkColor;
          const tx = leftX + badgeW + badgeGap;
          const availTitleW = Math.max(24, layout.width - padX * 2 - badgeW - badgeGap);
          const maxTitleRows = Math.max(1, Math.floor((maxContentBottom - curY) / titleLineH));
          const visibleTitleRows = Math.min(titleLines.length, maxTitleRows);
          for (let i = 0; i < visibleTitleRows; i++) {
            const isTruncated = i === visibleTitleRows - 1 && visibleTitleRows < titleLines.length;
            const text = isTruncated ? truncateWithEllipsis(titleLines[i], availTitleW) : titleLines[i];
            ctx.fillText(text, tx, curY + i * titleLineH);
          }
          curY += Math.max(badgeH, visibleTitleRows * titleLineH) + sectionGap;
        }
        if (bodyLines.length > 0 && curY + bodySize * 0.8 <= maxContentBottom) {
          ctx.font = `500 ${bodySize}px ${fontFamily}`;
          ctx.fillStyle = bodyColor;
          const bx = !effect.title && badgeText ? leftX + badgeW + badgeGap : leftX;
          const availBodyW = Math.max(24, layout.width - padX * 2 - (!effect.title && badgeText ? badgeW + badgeGap : 0));
          const maxBodyRows = Math.max(1, Math.floor((maxContentBottom - curY) / bodyLineH));
          const visibleBodyRows = Math.min(bodyLines.length, maxBodyRows);
          for (let i = 0; i < visibleBodyRows; i++) {
            const isTruncated = i === visibleBodyRows - 1 && visibleBodyRows < bodyLines.length;
            const text = isTruncated ? truncateWithEllipsis(bodyLines[i], availBodyW) : bodyLines[i];
            ctx.fillText(text, bx, curY + i * bodyLineH);
          }
        }
        ctx.restore();
        break;
      }

      case 'keys': {
        const active = resolveActiveKeysStep(effect, elapsedMs);
        if (!active || active.keys.length === 0) break;

        const baseScale = (effect.scale ?? 1) * (height / 720);
        const fontFamily = theme.font || DEFAULT_EFFECT_THEME.font;
        const keyFontSize = Math.max(11, Math.round(14 * baseScale));
        const labelFontSize = Math.max(10, Math.round(13 * baseScale));
        const keyPadX = 11 * baseScale;
        const keyH = 30 * baseScale;
        const keyMinW = 30 * baseScale;
        const plusW = 14 * baseScale;
        const padX = 12 * baseScale;
        const padY = 9 * baseScale;
        const labelGap = active.label ? 12 * baseScale : 0;

        ctx.font = `700 ${keyFontSize}px ${fontFamily}`;
        const keyWidths = active.keys.map(k => Math.max(keyMinW, ctx.measureText(k).width + keyPadX * 2));
        let keysTotalW = 0;
        for (let i = 0; i < keyWidths.length; i++) {
          if (i > 0) keysTotalW += plusW;
          keysTotalW += keyWidths[i];
        }

        let labelW = 0;
        if (active.label) {
          ctx.font = `500 ${labelFontSize}px ${fontFamily}`;
          labelW = ctx.measureText(active.label).width;
        }

        const pillW = Math.min(width - 24 * baseScale, padX * 2 + keysTotalW + labelGap + labelW);
        const pillH = padY * 2 + keyH;
        const margin = 16 * baseScale;

        let cx = width / 2;
        let cy = height - 68 * baseScale;
        if (effect.target) {
          const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
          if (boxes.length > 0) {
            const pt = anchorPoint(boxes[0], effect.anchor ?? 'bottom');
            cx = pt.x * width;
            cy = pt.y * height + pillH / 2 + 14 * baseScale;
          }
        } else {
          const pos: KeysPosition = effect.position ?? 'bottom-center';
          if (pos === 'bottom-left') { cx = margin + pillW / 2; cy = height - 68 * baseScale; }
          else if (pos === 'bottom-right') { cx = width - margin - pillW / 2; cy = height - 68 * baseScale; }
          else if (pos === 'top-left') { cx = margin + pillW / 2; cy = margin + pillH / 2; }
          else if (pos === 'top-right') { cx = width - margin - pillW / 2; cy = margin + pillH / 2; }
          else if (pos === 'top-center') { cx = width / 2; cy = margin + pillH / 2; }
        }

        const x = clamp(cx - pillW / 2, margin, Math.max(margin, width - margin - pillW));
        const y = clamp(cy - pillH / 2, margin, Math.max(margin, height - margin - pillH));
        const alpha = clamp((effect.opacity ?? 1) * env, 0, 1);
        const bgFill = effect.background ?? theme.surface;
        const inkColor = effect.color ?? theme.ink;
        const pressOffset = (1 - applyEasing(active.pressProgress, 'ease-out')) * 2.5 * baseScale;

        ctx.globalAlpha = alpha;
        ctx.save();
        ctx.shadowColor = theme.isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(0, 0, 0, 0.42)';
        ctx.shadowBlur = 16 * baseScale;
        ctx.shadowOffsetY = 5 * baseScale;
        roundedRectPath(ctx, x, y, pillW, pillH, 12 * baseScale);
        ctx.fillStyle = bgFill;
        ctx.fill();
        ctx.restore();

        roundedRectPath(ctx, x, y, pillW, pillH, 12 * baseScale);
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = Math.max(1, 1.2 * baseScale);
        ctx.stroke();

        // Draw keycaps and optional label clipped inside pill bounds
        ctx.save();
        roundedRectPath(ctx, x, y, pillW, pillH, 12 * baseScale);
        ctx.clip();
        let curX = x + padX;
        const keyBaseY = y + padY;
        const capR = 6 * baseScale;
        for (let i = 0; i < active.keys.length; i++) {
          if (i > 0) {
            ctx.font = `600 ${Math.max(10, Math.round(12 * baseScale))}px ${fontFamily}`;
            ctx.fillStyle = theme.inkMuted;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('+', curX + plusW / 2, keyBaseY + keyH / 2);
            curX += plusW;
          }
          const kw = keyWidths[i];
          const ky = keyBaseY + pressOffset;
          // 3D bottom lip
          roundedRectPath(ctx, curX, keyBaseY + 2 * baseScale, kw, keyH, capR);
          ctx.fillStyle = theme.isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(0, 0, 0, 0.55)';
          ctx.fill();
          // Keycap face
          roundedRectPath(ctx, curX, ky, kw, keyH - 2 * baseScale, capR);
          ctx.fillStyle = theme.isLight ? 'rgba(241, 245, 249, 0.96)' : 'rgba(30, 41, 59, 0.96)';
          ctx.fill();
          ctx.strokeStyle = effect.color ? hexToRgba(effect.color, 0.55) : theme.border;
          ctx.lineWidth = Math.max(1, 1.1 * baseScale);
          ctx.stroke();

          ctx.font = `700 ${keyFontSize}px ${fontFamily}`;
          ctx.fillStyle = inkColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(active.keys[i], curX + kw / 2, ky + (keyH - 2 * baseScale) / 2 + 0.5 * baseScale);
          curX += kw;
        }

        if (active.label) {
          curX += labelGap;
          ctx.font = `500 ${labelFontSize}px ${fontFamily}`;
          ctx.fillStyle = effect.color ?? theme.inkMuted;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(active.label, curX, keyBaseY + keyH / 2);
        }
        ctx.restore();
        break;
      }

      case 'dimension': {
        const scale = height / 720;
        const lw = Math.max(1.2, (effect.width ?? 2) * scale);
        const alpha = clamp((effect.opacity ?? 0.95) * env, 0, 1);
        const guideLines = effect.guide_lines ?? true;
        const offsetPx = (effect.offset ?? 18) * scale;

        let x1 = 0;
        let y1 = 0;
        let x2 = 0;
        let y2 = 0;
        let g1x = 0;
        let g1y = 0;
        let g2x = 0;
        let g2y = 0;
        let spanNorm = 0;
        let spanPx = 0;

        if (effect.target) {
          const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
          if (boxes.length === 0) break;
          const b = boxes[0];
          const axis = effect.axis ?? 'x';
          if (axis === 'x') {
            const side = effect.side === 'bottom' ? 'bottom' : 'top';
            const bx1 = b.x * width;
            const bx2 = (b.x + b.width) * width;
            const edgeY = side === 'bottom' ? (b.y + b.height) * height : b.y * height;
            const barY = clamp(side === 'bottom' ? edgeY + offsetPx : edgeY - offsetPx, 14 * scale, height - 14 * scale);
            x1 = bx1; y1 = barY;
            x2 = bx2; y2 = barY;
            g1x = bx1; g1y = edgeY;
            g2x = bx2; g2y = edgeY;
            spanNorm = b.width;
            spanPx = b.width * viewportW;
          } else {
            const side = effect.side === 'left' ? 'left' : 'right';
            const by1 = b.y * height;
            const by2 = (b.y + b.height) * height;
            const edgeX = side === 'left' ? b.x * width : (b.x + b.width) * width;
            const barX = clamp(side === 'left' ? edgeX - offsetPx : edgeX + offsetPx, 14 * scale, width - 14 * scale);
            x1 = barX; y1 = by1;
            x2 = barX; y2 = by2;
            g1x = edgeX; g1y = by1;
            g2x = edgeX; g2y = by2;
            spanNorm = b.height;
            spanPx = b.height * viewportH;
          }
        } else if (effect.from && effect.to) {
          const pFrom = resolveEndpoint(`${effect.id}:from`, effect.from, effect.visual, resolveGeometry);
          const pTo = resolveEndpoint(`${effect.id}:to`, effect.to, effect.visual, resolveGeometry);
          if (!pFrom || !pTo) break;
          if (effect.axis === 'x') {
            const midY = ((pFrom.y + pTo.y) / 2) * height;
            x1 = pFrom.x * width; y1 = midY;
            x2 = pTo.x * width; y2 = midY;
            g1x = pFrom.x * width; g1y = pFrom.y * height;
            g2x = pTo.x * width; g2y = pTo.y * height;
            spanNorm = Math.abs(pTo.x - pFrom.x);
            spanPx = spanNorm * viewportW;
          } else if (effect.axis === 'y') {
            const midX = ((pFrom.x + pTo.x) / 2) * width;
            x1 = midX; y1 = pFrom.y * height;
            x2 = midX; y2 = pTo.y * height;
            g1x = pFrom.x * width; g1y = pFrom.y * height;
            g2x = pTo.x * width; g2y = pTo.y * height;
            spanNorm = Math.abs(pTo.y - pFrom.y);
            spanPx = spanNorm * viewportH;
          } else {
            x1 = pFrom.x * width; y1 = pFrom.y * height;
            x2 = pTo.x * width; y2 = pTo.y * height;
            g1x = x1; g1y = y1;
            g2x = x2; g2y = y2;
            const dxNorm = pTo.x - pFrom.x;
            const dyNorm = pTo.y - pFrom.y;
            spanNorm = Math.hypot(dxNorm, dyNorm);
            spanPx = Math.hypot(dxNorm * viewportW, dyNorm * viewportH);
          }
        } else {
          break;
        }

        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        if (len < 1) break;
        const nx = -dy / len;
        const ny = dx / len;
        const tickHalf = Math.max(5 * scale, lw * 3);

        // Optional dashed extension guide lines
        if (guideLines) {
          ctx.strokeStyle = hexToRgba(effect.color, alpha * 0.55);
          ctx.lineWidth = Math.max(1, lw * 0.75);
          ctx.setLineDash([4 * scale, 4 * scale]);
          if (Math.hypot(x1 - g1x, y1 - g1y) > 1) {
            ctx.beginPath();
            ctx.moveTo(g1x, g1y);
            ctx.lineTo(x1, y1);
            ctx.stroke();
          }
          if (Math.hypot(x2 - g2x, y2 - g2y) > 1) {
            ctx.beginPath();
            ctx.moveTo(g2x, g2y);
            ctx.lineTo(x2, y2);
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }

        // Main dimension bar + perpendicular end ticks
        ctx.strokeStyle = hexToRgba(effect.color, alpha);
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.moveTo(x1 - nx * tickHalf, y1 - ny * tickHalf);
        ctx.lineTo(x1 + nx * tickHalf, y1 + ny * tickHalf);
        ctx.moveTo(x2 - nx * tickHalf, y2 - ny * tickHalf);
        ctx.lineTo(x2 + nx * tickHalf, y2 + ny * tickHalf);
        ctx.stroke();

        // Centered measurement pill
        const text = formatDimensionLabel(spanPx, spanNorm, effect.label, effect.unit ?? 'px');
        const fontSize = Math.max(10, Math.round(12 * scale));
        ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
        const textW = ctx.measureText(text).width;
        const pillPadX = 7 * scale;
        const pillW = textW + pillPadX * 2;
        const pillH = fontSize * 1.55;
        const mx = clamp((x1 + x2) / 2, pillW / 2 + 4, width - pillW / 2 - 4);
        const my = clamp((y1 + y2) / 2, pillH / 2 + 4, height - pillH / 2 - 4);

        roundedRectPath(ctx, mx - pillW / 2, my - pillH / 2, pillW, pillH, pillH / 2);
        ctx.fillStyle = hexToRgba(effect.color, alpha);
        ctx.fill();
        ctx.fillStyle = '#0b0f19';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, mx, my + 0.5 * scale);
        break;
      }

      case 'loupe': {
        let focal: { x: number; y: number } | undefined;
        if (effect.points && effect.points.length > 0) {
          const resolvedPts: ResolvedLaserPoint[] = [];
          effect.points.forEach((pt, idx) => {
            const coord = resolveEndpoint(`${effect.id}:pt:${idx}`, pt, effect.visual, resolveGeometry);
            if (coord) resolvedPts.push({ x: coord.x, y: coord.y, dwell_ms: pt.dwell_ms ?? 0 });
          });
          if (resolvedPts.length > 0) {
            focal = sampleLaserPosition(resolvedPts, effect.start_ms, effect.end_ms, elapsedMs, effect.interpolation ?? 'linear');
          }
        } else if (effect.target) {
          const { boxes } = resolveBoxes(effect.id, effect.target, effect.visual, resolveGeometry);
          if (boxes.length > 0) focal = anchorPoint(boxes[0], 'center');
        }
        if (!focal) break;

        const scale = height / 720;
        const shape = effect.shape ?? 'circle';
        const zoom = clamp(effect.zoom, 1.1, 10);
        const defaultR = (effect.radius ?? 84) * scale;
        const lensW = shape === 'rounded-rect' && effect.size ? effect.size.width * width : defaultR * 2;
        const lensH = shape === 'rounded-rect' && effect.size ? effect.size.height * height : defaultR * 2;
        const halfW = lensW / 2;
        const halfH = lensH / 2;

        const fx = focal.x * width;
        const fy = focal.y * height;
        const offX = (effect.lens_offset?.x ?? 0) * width;
        const offY = (effect.lens_offset?.y ?? 0) * height;
        const margin = 10 * scale;
        const lcx = clamp(fx + offX, margin + halfW, Math.max(margin + halfW, width - margin - halfW));
        const lcy = clamp(fy + offY, margin + halfH, Math.max(margin + halfH, height - margin - halfH));
        const borderColor = effect.border_color ?? '#38bdf8';
        const borderW = Math.max(1.5, (effect.border_width ?? 3) * scale);
        const alpha = clamp((effect.opacity ?? 1) * env, 0, 1);

        ctx.globalAlpha = alpha;

        // When lens is offset from focal point, draw focal reticle + leader cone
        const dist = Math.hypot(lcx - fx, lcy - fy);
        if (dist > 4 * scale) {
          const reticleR = Math.max(8 * scale, Math.min(halfW, halfH) / zoom);
          ctx.strokeStyle = hexToRgba(borderColor, 0.85);
          ctx.lineWidth = Math.max(1.2, 1.8 * scale);
          ctx.beginPath();
          ctx.arc(fx, fy, reticleR, 0, Math.PI * 2);
          ctx.stroke();

          // Subtle translucent leader cone
          const ang = Math.atan2(lcy - fy, lcx - fx);
          const perp = ang + Math.PI / 2;
          const lensAnchorR = Math.min(halfW, halfH) * 0.65;
          ctx.fillStyle = hexToRgba(borderColor, 0.14);
          ctx.beginPath();
          ctx.moveTo(fx + Math.cos(perp) * reticleR, fy + Math.sin(perp) * reticleR);
          ctx.lineTo(lcx + Math.cos(perp) * lensAnchorR, lcy + Math.sin(perp) * lensAnchorR);
          ctx.lineTo(lcx - Math.cos(perp) * lensAnchorR, lcy - Math.sin(perp) * lensAnchorR);
          ctx.lineTo(fx - Math.cos(perp) * reticleR, fy - Math.sin(perp) * reticleR);
          ctx.closePath();
          ctx.fill();
        }

        const traceLensPath = () => {
          if (shape === 'rounded-rect') {
            roundedRectPath(ctx, lcx - halfW, lcy - halfH, lensW, lensH, Math.min(16 * scale, halfW, halfH));
          } else {
            ctx.beginPath();
            ctx.arc(lcx, lcy, Math.min(halfW, halfH), 0, Math.PI * 2);
          }
        };

        // Drop shadow + backdrop
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 20 * scale;
        ctx.shadowOffsetY = 6 * scale;
        traceLensPath();
        ctx.fillStyle = '#0b0f19';
        ctx.fill();
        ctx.restore();

        // Clipped magnified drawImage from image/svg/video source (or clean reticle fallback for html/cross-origin)
        ctx.save();
        traceLensPath();
        ctx.clip();

        const loupeSrc = resolveLoupeSource?.(effect.visual);
        let drewSource = false;
        if (loupeSrc && loupeSrc.width > 0 && loupeSrc.height > 0) {
          const srcCropW = (lensW / width) * loupeSrc.width / zoom;
          const srcCropH = (lensH / height) * loupeSrc.height / zoom;
          const sx = focal.x * loupeSrc.width - srcCropW / 2;
          const sy = focal.y * loupeSrc.height - srcCropH / 2;
          try {
            ctx.drawImage(loupeSrc.source, sx, sy, srcCropW, srcCropH, lcx - halfW, lcy - halfH, lensW, lensH);
            drewSource = true;
          } catch {
            drewSource = false;
          }
        }
        if (!drewSource) {
          // Clean deterministic fallback reticle when source is HTML iframe or cross-origin tainted
          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.fillRect(lcx - halfW, lcy - halfH, lensW, lensH);
          ctx.strokeStyle = hexToRgba(borderColor, 0.45);
          ctx.lineWidth = Math.max(1, 1.5 * scale);
          const cross = Math.min(halfW, halfH) * 0.35;
          ctx.beginPath();
          ctx.moveTo(lcx - cross, lcy);
          ctx.lineTo(lcx + cross, lcy);
          ctx.moveTo(lcx, lcy - cross);
          ctx.lineTo(lcx, lcy + cross);
          ctx.stroke();
        }
        ctx.restore();

        // Crisp lens border + zoom badge
        traceLensPath();
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = borderW;
        ctx.stroke();

        const zoomLabel = `${Number(zoom.toFixed(1))}×`;
        const badgeFont = Math.max(9, Math.round(11 * scale));
        ctx.font = `700 ${badgeFont}px system-ui, -apple-system, sans-serif`;
        const bw = ctx.measureText(zoomLabel).width + 10 * scale;
        const bh = badgeFont * 1.55;
        const bx = lcx - bw / 2;
        const by = lcy + halfH - bh / 2;
        roundedRectPath(ctx, bx, by, bw, bh, bh / 2);
        ctx.fillStyle = borderColor;
        ctx.fill();
        ctx.fillStyle = '#0b0f19';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(zoomLabel, lcx, by + bh / 2 + 0.5 * scale);
        break;
      }
    }
    ctx.restore();
  }
  return painted;
}
