import type {
  CubicBezierTuple,
  Easing,
  NormalizedBox,
  VideoPlaybackSegment,
  VisualLayerBase,
  VisualMask,
  VisualMotionKeyframe,
  WebVideoAudioClip,
  WebVideoCameraMove,
  WebVideoChapter,
  WebVideoCompanionCue,
  WebVideoCut,
  WebVideoInteraction,
  WebVideoMusicClip,
  WebVideoSubVisual,
} from './contracts.js';

export const FULL_STAGE_BOX: NormalizedBox = { x: 0, y: 0, width: 1, height: 1 };
export const STAGE_REFERENCE_PX = 1080;

export function stageReferenceScale(stageWidthPx: number, stageHeightPx: number): number {
  return Math.min(Math.max(1, stageWidthPx), Math.max(1, stageHeightPx)) / STAGE_REFERENCE_PX;
}

/**
 * Half-open [startMs, endMs) interval membership with terminal-frame hold at holdEndMs.
 * When holding at t === holdEndMs, items whose active interval covers the final instant
 * (startMs < holdEndMs && endMs >= holdEndMs) remain active while items starting at
 * holdEndMs remain excluded.
 */
export function isIntervalActive(
  startMs: number,
  endMs: number,
  t: number,
  holdEndMs?: number,
): boolean {
  if (holdEndMs !== undefined && t === holdEndMs) {
    return startMs < holdEndMs && endMs >= holdEndMs;
  }
  return t >= startMs && t < endMs;
}

export interface CroppedMediaLayout {
  /** Cropped media viewport rect inside the visual box (CSS/canvas px, relative to visual box top-left). */
  cropBoxX: number;
  cropBoxY: number;
  cropBoxW: number;
  cropBoxH: number;
  /** Full uncropped source media rect relative to cropBox top-left (CSS/canvas px). */
  mediaX: number;
  mediaY: number;
  mediaW: number;
  mediaH: number;
}

/**
 * Applies normalized source `crop` (0..1 of intrinsic source dimensions) BEFORE `fit`
 * ("contain" | "cover" | "fill") fits that cropped sub-rectangle into `(boxW, boxH)`.
 */
export function computeCroppedMediaLayout(
  boxW: number,
  boxH: number,
  srcW: number,
  srcH: number,
  fit: 'contain' | 'cover' | 'fill',
  crop?: NormalizedBox,
): CroppedMediaLayout {
  const cX = crop ? crop.x : 0;
  const cY = crop ? crop.y : 0;
  const cW = crop ? Math.max(0.001, crop.width) : 1;
  const cH = crop ? Math.max(0.001, crop.height) : 1;

  const subSrcW = Math.max(1e-6, cW * srcW);
  const subSrcH = Math.max(1e-6, cH * srcH);

  let cropBoxW = boxW;
  let cropBoxH = boxH;
  let cropBoxX = 0;
  let cropBoxY = 0;
  if (fit !== 'fill') {
    const s = fit === 'cover'
      ? Math.max(boxW / subSrcW, boxH / subSrcH)
      : Math.min(boxW / subSrcW, boxH / subSrcH);
    cropBoxW = subSrcW * s;
    cropBoxH = subSrcH * s;
    cropBoxX = (boxW - cropBoxW) / 2;
    cropBoxY = (boxH - cropBoxH) / 2;
  }

  const mediaW = cropBoxW / cW;
  const mediaH = cropBoxH / cH;
  const mediaX = -cX * mediaW;
  const mediaY = -cY * mediaH;
  return { cropBoxX, cropBoxY, cropBoxW, cropBoxH, mediaX, mediaY, mediaW, mediaH };
}

/**
 * Projects a visual-local normalized box through a visual's evaluated box, offset,
 * uniform scale, and rotationDeg (around the visual's center in stage pixel aspect space),
 * returning the stage-space axis-aligned bounding box of the 4 transformed corners.
 */
export function projectBoxThroughVisualState(
  localBox: NormalizedBox,
  vs: Pick<EvaluatedVisualState, 'box' | 'offsetX' | 'offsetY' | 'scale' | 'rotationDeg'>,
  aspect = 1,
): NormalizedBox {
  const vx = vs.box.x + vs.offsetX;
  const vy = vs.box.y + vs.offsetY;
  const vw = vs.box.width;
  const vh = vs.box.height;
  const vcx = vx + vw / 2;
  const vcy = vy + vh / 2;
  const s = vs.scale;
  const safeAspect = aspect > 0 ? aspect : 1;
  const rad = (vs.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const xs = [localBox.x, localBox.x + localBox.width];
  const ys = [localBox.y, localBox.y + localBox.height];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      const sdx = (xs[ix] - 0.5) * vw * s;
      const sdy = (ys[iy] - 0.5) * vh * s;
      const px = sdx * safeAspect;
      const sx = vcx + (px * cos - sdy * sin) / safeAspect;
      const sy = vcy + (px * sin + sdy * cos);
      if (sx < minX) minX = sx;
      if (sy < minY) minY = sy;
      if (sx > maxX) maxX = sx;
      if (sy > maxY) maxY = sy;
    }
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(0.001, maxX - minX),
    height: Math.max(0.001, maxY - minY),
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function solveCubicBezier(x: number, tuple: CubicBezierTuple): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1, x2, y2] = tuple;
  if (x1 === y1 && x2 === y2) return x;

  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleDerivX = (u: number) => (3 * ax * u + 2 * bx) * u + cx;
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u;

  // Newton-Raphson first
  let u = x;
  for (let i = 0; i < 8; i++) {
    const err = sampleX(u) - x;
    if (Math.abs(err) < 1e-6) return sampleY(u);
    const d = sampleDerivX(u);
    if (Math.abs(d) < 1e-6) break;
    const next = u - err / d;
    if (next < 0 || next > 1) break;
    u = next;
  }

  // Fallback bisection on [0, 1]
  let lo = 0;
  let hi = 1;
  u = x;
  for (let i = 0; i < 20; i++) {
    const err = sampleX(u) - x;
    if (Math.abs(err) < 1e-6) break;
    if (err < 0) lo = u;
    else hi = u;
    u = 0.5 * (lo + hi);
  }
  return sampleY(u);
}

const SPRING_ZETA = 0.65;
const SPRING_OMEGA = 10;
const SPRING_OMEGA_D = SPRING_OMEGA * Math.sqrt(1 - SPRING_ZETA * SPRING_ZETA);
const SPRING_END_RAW = 1 - Math.exp(-SPRING_ZETA * SPRING_OMEGA) * (
  Math.cos(SPRING_OMEGA_D) + (SPRING_ZETA * SPRING_OMEGA / SPRING_OMEGA_D) * Math.sin(SPRING_OMEGA_D)
);

function evaluateSpring(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const raw = 1 - Math.exp(-SPRING_ZETA * SPRING_OMEGA * x) * (
    Math.cos(SPRING_OMEGA_D * x) + (SPRING_ZETA * SPRING_OMEGA / SPRING_OMEGA_D) * Math.sin(SPRING_OMEGA_D * x)
  );
  return raw / SPRING_END_RAW;
}

export function applyEasing(t: number, easing: Easing = 'linear'): number {
  const x = clamp(t, 0, 1);
  if (Array.isArray(easing)) {
    return solveCubicBezier(x, easing);
  }
  switch (easing) {
    case 'ease-in':
      return x * x * x;
    case 'ease-out': {
      const inv = 1 - x;
      return 1 - inv * inv * inv;
    }
    case 'ease-in-out':
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'spring':
      return evaluateSpring(x);
    case 'linear':
    default:
      return x;
  }
}

export function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1)
    + (-p0 + p2) * t
    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
    + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

export interface ClipInset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface EvaluatedVisualState {
  box: NormalizedBox;
  crop?: NormalizedBox;
  cornerRadius: number;
  opacity: number;
  scale: number;
  rotationDeg: number;
  offsetX: number;
  offsetY: number;
  blur: number;
  clipInset?: ClipInset;
}

export interface ResolvedKeyframe {
  at_ms: number;
  box: NormalizedBox;
  crop?: NormalizedBox;
  cornerRadius: number;
  opacity: number;
  scale: number;
  rotationDeg: number;
  blur: number;
  easing: Easing;
}

const TRANSITION_BLUR_PX = 24;

/** Binary search: largest index i in [0, len-1] with getTime(items[i]) <= targetMs, or -1 if none. */
export function findLastAtOrBefore<T>(
  items: readonly T[],
  targetMs: number,
  getTime: (item: T) => number,
): number {
  let lo = 0;
  let hi = items.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (getTime(items[mid]) <= targetMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function lerpBox(a: NormalizedBox, b: NormalizedBox, t: number): NormalizedBox {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    width: lerp(a.width, b.width, t),
    height: lerp(a.height, b.height, t),
  };
}

export function resolveKeyframes(layer: VisualLayerBase): ResolvedKeyframe[] {
  const baseBox = layer.box ?? FULL_STAGE_BOX;
  const baseCrop = layer.crop;
  const baseCornerRadius = layer.corner_radius ?? 0;
  const baseOpacity = layer.opacity ?? 1;
  const baseBlur = layer.filter?.blur ?? 0;
  const raw = layer.motion?.keyframes;
  if (!raw || raw.length === 0) return [];

  const sorted = [...raw].sort((a, b) => a.at_ms - b.at_ms);
  let curBox = { ...baseBox };
  let curCrop = baseCrop ? { ...baseCrop } : undefined;
  let curCornerRadius = baseCornerRadius;
  let curOpacity = baseOpacity;
  let curScale = 1;
  let curRot = 0;
  let curBlur = baseBlur;

  return sorted.map((kf: VisualMotionKeyframe) => {
    if (kf.box) {
      curBox = { ...kf.box };
    } else if (kf.x !== undefined || kf.y !== undefined) {
      curBox = {
        ...curBox,
        x: kf.x ?? curBox.x,
        y: kf.y ?? curBox.y,
      };
    }
    if (kf.crop) curCrop = { ...kf.crop };
    if (kf.corner_radius !== undefined) curCornerRadius = kf.corner_radius;
    if (kf.opacity !== undefined) curOpacity = kf.opacity;
    if (kf.scale !== undefined) curScale = kf.scale;
    if (kf.rotation_deg !== undefined) curRot = kf.rotation_deg;
    if (kf.blur !== undefined) curBlur = kf.blur;
    return {
      at_ms: kf.at_ms,
      box: { ...curBox },
      crop: curCrop ? { ...curCrop } : undefined,
      cornerRadius: curCornerRadius,
      opacity: curOpacity,
      scale: curScale,
      rotationDeg: curRot,
      blur: curBlur,
      easing: kf.easing ?? 'linear',
    };
  });
}

export function validateVisualParentGraph(visuals: readonly VisualLayerBase[]): void {
  const byId = new Map<string, VisualLayerBase>();
  for (const v of visuals) byId.set(v.id, v);
  for (const v of visuals) {
    if (!v.parent) continue;
    const childSpace = v.space ?? 'stage';
    const visited = new Set<string>([v.id]);
    let curParentId: string | undefined = v.parent;
    while (curParentId) {
      if (visited.has(curParentId)) {
        throw new Error(`Visual parent cycle detected involving "${v.id}"`);
      }
      visited.add(curParentId);
      const parent = byId.get(curParentId);
      if (!parent) break;
      if ((parent.space ?? 'stage') !== childSpace) {
        throw new Error(`Visual "${v.id}" cannot parent to "${parent.id}" across different coordinate spaces`);
      }
      curParentId = parent.parent;
    }
  }
}

export function evaluateOwnVisualStateWithKeyframes(
  layer: VisualLayerBase,
  elapsedMs: number,
  kfs: readonly ResolvedKeyframe[],
): EvaluatedVisualState {
  const baseBox = layer.box ?? FULL_STAGE_BOX;
  let box: NormalizedBox = { ...baseBox };
  let crop: NormalizedBox | undefined = layer.crop ? { ...layer.crop } : undefined;
  let cornerRadius = layer.corner_radius ?? 0;
  let opacity = layer.opacity ?? 1;
  let scale = 1;
  let rotationDeg = 0;
  let blur = layer.filter?.blur ?? 0;

  if (kfs.length > 0) {
    if (elapsedMs <= kfs[0].at_ms) {
      const k = kfs[0];
      box = { ...k.box };
      crop = k.crop ? { ...k.crop } : undefined;
      cornerRadius = k.cornerRadius;
      opacity = k.opacity;
      scale = k.scale;
      rotationDeg = k.rotationDeg;
      blur = k.blur;
    } else if (elapsedMs >= kfs[kfs.length - 1].at_ms) {
      const k = kfs[kfs.length - 1];
      box = { ...k.box };
      crop = k.crop ? { ...k.crop } : undefined;
      cornerRadius = k.cornerRadius;
      opacity = k.opacity;
      scale = k.scale;
      rotationDeg = k.rotationDeg;
      blur = k.blur;
    } else {
      const i = Math.max(0, Math.min(kfs.length - 2, findLastAtOrBefore(kfs, elapsedMs, k => k.at_ms)));
      const k1 = kfs[i];
      const k2 = kfs[i + 1];
      const span = Math.max(1, k2.at_ms - k1.at_ms);
      const rawT = clamp((elapsedMs - k1.at_ms) / span, 0, 1);
      const t = applyEasing(rawT, k2.easing);

      const useSmooth = layer.motion?.interpolation === 'smooth' && kfs.length >= 3;
      if (useSmooth) {
        const k0 = kfs[Math.max(0, i - 1)];
        const k3 = kfs[Math.min(kfs.length - 1, i + 2)];
        box = {
          x: catmullRom(k0.box.x, k1.box.x, k2.box.x, k3.box.x, t),
          y: catmullRom(k0.box.y, k1.box.y, k2.box.y, k3.box.y, t),
          width: lerp(k1.box.width, k2.box.width, t),
          height: lerp(k1.box.height, k2.box.height, t),
        };
      } else {
        box = lerpBox(k1.box, k2.box, t);
      }

      if (k1.crop && k2.crop) {
        crop = lerpBox(k1.crop, k2.crop, t);
      } else if (k1.crop || k2.crop) {
        crop = lerpBox(k1.crop ?? FULL_STAGE_BOX, k2.crop ?? FULL_STAGE_BOX, t);
      }
      cornerRadius = lerp(k1.cornerRadius, k2.cornerRadius, t);
      opacity = lerp(k1.opacity, k2.opacity, t);
      scale = lerp(k1.scale, k2.scale, t);
      rotationDeg = lerp(k1.rotationDeg, k2.rotationDeg, t);
      blur = lerp(k1.blur, k2.blur, t);
    }
  }

  let offsetX = 0;
  let offsetY = 0;
  let clipTop = 0;
  let clipRight = 0;
  let clipBottom = 0;
  let clipLeft = 0;

  if (layer.enter && layer.enter.duration_ms > 0) {
    const enterElapsed = elapsedMs - layer.start_ms;
    if (enterElapsed >= 0 && enterElapsed < layer.enter.duration_ms) {
      const p = applyEasing(enterElapsed / layer.enter.duration_ms, layer.enter.easing ?? 'ease-out');
      const cp = clamp(p, 0, 1);
      switch (layer.enter.kind) {
        case 'fade':
          opacity *= cp;
          break;
        case 'scale':
          opacity *= cp;
          scale *= lerp(0.92, 1, p);
          break;
        case 'slide-up':
          opacity *= cp;
          offsetY += lerp(0.06, 0, p);
          break;
        case 'slide-down':
          opacity *= cp;
          offsetY -= lerp(0.06, 0, p);
          break;
        case 'slide-left':
          opacity *= cp;
          offsetX += lerp(0.06, 0, p);
          break;
        case 'slide-right':
          opacity *= cp;
          offsetX -= lerp(0.06, 0, p);
          break;
        case 'wipe-right':
          clipRight = Math.max(clipRight, 1 - cp);
          break;
        case 'wipe-left':
          clipLeft = Math.max(clipLeft, 1 - cp);
          break;
        case 'wipe-down':
          clipBottom = Math.max(clipBottom, 1 - cp);
          break;
        case 'wipe-up':
          clipTop = Math.max(clipTop, 1 - cp);
          break;
        case 'blur':
          opacity *= cp;
          blur += lerp(TRANSITION_BLUR_PX, 0, cp);
          break;
      }
    }
  }

  if (layer.exit && layer.exit.duration_ms > 0) {
    const exitRemaining = layer.end_ms - elapsedMs;
    if (exitRemaining >= 0 && exitRemaining < layer.exit.duration_ms) {
      const p = applyEasing(exitRemaining / layer.exit.duration_ms, layer.exit.easing ?? 'ease-in');
      const cp = clamp(p, 0, 1);
      switch (layer.exit.kind) {
        case 'fade':
          opacity *= cp;
          break;
        case 'scale':
          opacity *= cp;
          scale *= lerp(0.92, 1, p);
          break;
        case 'slide-up':
          opacity *= cp;
          offsetY -= lerp(0.06, 0, p);
          break;
        case 'slide-down':
          opacity *= cp;
          offsetY += lerp(0.06, 0, p);
          break;
        case 'slide-left':
          opacity *= cp;
          offsetX -= lerp(0.06, 0, p);
          break;
        case 'slide-right':
          opacity *= cp;
          offsetX += lerp(0.06, 0, p);
          break;
        case 'wipe-right':
          clipLeft = Math.max(clipLeft, 1 - cp);
          break;
        case 'wipe-left':
          clipRight = Math.max(clipRight, 1 - cp);
          break;
        case 'wipe-down':
          clipTop = Math.max(clipTop, 1 - cp);
          break;
        case 'wipe-up':
          clipBottom = Math.max(clipBottom, 1 - cp);
          break;
        case 'blur':
          opacity *= cp;
          blur += lerp(TRANSITION_BLUR_PX, 0, cp);
          break;
      }
    }
  }

  const hasClip = clipTop > 0 || clipRight > 0 || clipBottom > 0 || clipLeft > 0;
  return {
    box: {
      x: box.x,
      y: box.y,
      width: Math.max(0.001, box.width),
      height: Math.max(0.001, box.height),
    },
    crop: crop
      ? {
          x: crop.x,
          y: crop.y,
          width: Math.max(0.001, crop.width),
          height: Math.max(0.001, crop.height),
        }
      : undefined,
    cornerRadius: Math.max(0, cornerRadius),
    opacity: clamp(opacity, 0, 1),
    scale: Math.max(0.001, scale),
    rotationDeg,
    offsetX,
    offsetY,
    blur: Math.max(0, blur),
    ...(hasClip ? { clipInset: { top: clipTop, right: clipRight, bottom: clipBottom, left: clipLeft } } : {}),
  };
}

function evaluateOwnVisualState(layer: VisualLayerBase, elapsedMs: number): EvaluatedVisualState {
  return evaluateOwnVisualStateWithKeyframes(layer, elapsedMs, resolveKeyframes(layer));
}

function evaluateWithParentChain(
  layer: VisualLayerBase,
  elapsedMs: number,
  byId: ReadonlyMap<string, VisualLayerBase>,
  visited: Set<string>,
  aspect: number,
  getKeyframes?: (id: string) => readonly ResolvedKeyframe[] | undefined,
): EvaluatedVisualState {
  const kfs = getKeyframes?.(layer.id);
  const own = kfs ? evaluateOwnVisualStateWithKeyframes(layer, elapsedMs, kfs) : evaluateOwnVisualState(layer, elapsedMs);
  if (!layer.parent) return own;
  if (visited.has(layer.parent)) {
    throw new Error(`Visual parent cycle detected involving "${layer.id}"`);
  }
  const parent = byId.get(layer.parent);
  if (!parent) return own;
  if ((parent.space ?? 'stage') !== (layer.space ?? 'stage')) {
    throw new Error(`Visual "${layer.id}" cannot parent to "${parent.id}" across different coordinate spaces`);
  }

  visited.add(layer.parent);
  const pState = evaluateWithParentChain(parent, elapsedMs, byId, visited, aspect, getKeyframes);
  const pBase = parent.box ?? FULL_STAGE_BOX;
  const pBaseCx = pBase.x + pBase.width / 2;
  const pBaseCy = pBase.y + pBase.height / 2;
  const pCurCx = pState.box.x + pState.offsetX + pState.box.width / 2;
  const pCurCy = pState.box.y + pState.offsetY + pState.box.height / 2;

  const cCx = own.box.x + own.offsetX + own.box.width / 2;
  const cCy = own.box.y + own.offsetY + own.box.height / 2;
  const safeAspect = aspect > 0 ? aspect : 1;
  const rx = (cCx - pBaseCx) * pState.scale * safeAspect;
  const ry = (cCy - pBaseCy) * pState.scale;
  const rad = (pState.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const newCx = pCurCx + (rx * cos - ry * sin) / safeAspect;
  const newCy = pCurCy + (rx * sin + ry * cos);

  return {
    ...own,
    offsetX: own.offsetX + (newCx - cCx),
    offsetY: own.offsetY + (newCy - cCy),
    scale: own.scale * pState.scale,
    rotationDeg: own.rotationDeg + pState.rotationDeg,
  };
}

export function evaluateVisualState(
  layer: VisualLayerBase,
  elapsedMs: number,
  allVisuals?: readonly VisualLayerBase[] | ReadonlyMap<string, VisualLayerBase>,
  aspect = 1,
  getKeyframes?: (id: string) => readonly ResolvedKeyframe[] | undefined,
): EvaluatedVisualState {
  if (!layer.parent || !allVisuals) {
    const kfs = getKeyframes?.(layer.id);
    return kfs ? evaluateOwnVisualStateWithKeyframes(layer, elapsedMs, kfs) : evaluateOwnVisualState(layer, elapsedMs);
  }
  const byId: ReadonlyMap<string, VisualLayerBase> = allVisuals instanceof Map
    ? allVisuals
    : new Map((allVisuals as readonly VisualLayerBase[]).map(v => [v.id, v]));
  return evaluateWithParentChain(layer, elapsedMs, byId, new Set([layer.id]), aspect, getKeyframes);
}

export function formatMaskCss(
  mask: VisualMask | undefined,
  resolveSrc: (src: string) => string = src => src,
): string {
  if (!mask) return '';
  if (mask.kind === 'svg') {
    const safeUrl = resolveSrc(mask.src).replace(/"/g, '\\"');
    return `url("${safeUrl}")`;
  }
  if (mask.kind === 'radial') {
    const cx = clamp(mask.cx ?? 0.5, 0, 1) * 100;
    const cy = clamp(mask.cy ?? 0.5, 0, 1) * 100;
    const inner = clamp(mask.inner ?? 0.4, 0, 2) * 100;
    const outer = clamp(mask.outer ?? 0.7, 0, 2) * 100;
    const [a, b] = mask.invert ? ['transparent', '#000'] : ['#000', 'transparent'];
    return `radial-gradient(circle at ${cx}% ${cy}%, ${a} ${inner}%, ${b} ${outer}%)`;
  }
  const angle = mask.angle_deg ?? 180;
  const start = clamp(mask.start ?? 0, 0, 1) * 100;
  const end = clamp(mask.end ?? 1, 0, 1) * 100;
  const [a, b] = mask.invert ? ['transparent', '#000'] : ['#000', 'transparent'];
  return `linear-gradient(${angle}deg, ${a} ${start}%, ${b} ${end}%)`;
}

export interface CameraTransform {
  scale: number;
  /** Normalized pan translation in stage coordinates (applied before/with scale). */
  tx: number;
  ty: number;
}

function resolveCameraTarget(
  move: WebVideoCameraMove,
  atMs: number,
  resolveBox: (move: WebVideoCameraMove, atMs: number) => NormalizedBox,
): CameraTransform {
  const rawBox = resolveBox(move, atMs);
  const padX = move.padding?.x ?? 0.04;
  const padY = move.padding?.y ?? 0.04;
  const w = clamp(rawBox.width + padX * 2, 0.08, 1);
  const h = clamp(rawBox.height + padY * 2, 0.08, 1);
  const scale = clamp(Math.min(1 / w, 1 / h), 1, 6);
  const cx = clamp(rawBox.x + rawBox.width / 2, 0, 1);
  const cy = clamp(rawBox.y + rawBox.height / 2, 0, 1);
  const maxPan = (scale - 1) / (2 * scale);
  return {
    scale,
    tx: clamp(0.5 - cx, -maxPan, maxPan),
    ty: clamp(0.5 - cy, -maxPan, maxPan),
  };
}

function evaluateCameraMoveAt(
  ordered: readonly WebVideoCameraMove[],
  idx: number,
  atMs: number,
  resolveBox: (move: WebVideoCameraMove, atMs: number) => NormalizedBox,
  prevIdxTable?: readonly number[],
): CameraTransform {
  const move = ordered[idx];
  const target = resolveCameraTarget(move, atMs, resolveBox);
  const transMs = Math.max(0, move.transition_ms ?? 350);
  const into = atMs - move.start_ms;
  if (transMs <= 0 || into >= transMs) {
    return target;
  }

  const weight = applyEasing(into / transMs, move.easing ?? 'ease-in-out');

  // Smooth handoff from an immediately preceding contiguous or overlapping move
  let prevIdx = -1;
  if (prevIdxTable) {
    prevIdx = prevIdxTable[idx];
  } else {
    for (let j = idx - 1; j >= 0; j--) {
      if (ordered[j].start_ms <= move.start_ms && ordered[j].end_ms >= move.start_ms) {
        prevIdx = j;
        break;
      }
    }
  }
  const from: CameraTransform = prevIdx >= 0
    ? evaluateCameraMoveAt(ordered, prevIdx, move.start_ms, resolveBox, prevIdxTable)
    : { scale: 1, tx: 0, ty: 0 };

  const scale = clamp(lerp(from.scale, target.scale, weight), 1, 6);
  const maxPan = (scale - 1) / (2 * scale);
  const tx = clamp(lerp(from.tx, target.tx, weight), -maxPan, maxPan);
  const ty = clamp(lerp(from.ty, target.ty, weight), -maxPan, maxPan);
  return { scale, tx, ty };
}

export function evaluateCameraPrepared(
  ordered: readonly WebVideoCameraMove[],
  prevIdxTable: readonly number[],
  elapsedMs: number,
  resolveBox: (move: WebVideoCameraMove, atMs: number) => NormalizedBox,
  holdEndMs?: number,
): CameraTransform {
  if (ordered.length === 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }
  // Candidate moves have start_ms <= elapsedMs; find upper bound via binary search
  const lastStartIdx = findLastAtOrBefore(ordered, elapsedMs, m => m.start_ms);
  let activeIdx = -1;
  for (let i = lastStartIdx; i >= 0; i--) {
    if (isIntervalActive(ordered[i].start_ms, ordered[i].end_ms, elapsedMs, holdEndMs)) {
      activeIdx = i;
      break;
    }
  }
  if (activeIdx < 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }
  return evaluateCameraMoveAt(ordered, activeIdx, elapsedMs, resolveBox, prevIdxTable);
}

export function evaluateCamera(
  moves: WebVideoCameraMove[] | undefined,
  elapsedMs: number,
  resolveBox: (move: WebVideoCameraMove, atMs: number) => NormalizedBox,
  holdEndMs?: number,
): CameraTransform {
  if (!moves || moves.length === 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }

  const ordered = moves
    .map((m, i) => ({ m, i }))
    .sort((a, b) => a.m.start_ms - b.m.start_ms || a.i - b.i)
    .map(entry => entry.m);

  let activeIdx = -1;
  for (let i = 0; i < ordered.length; i++) {
    const m = ordered[i];
    if (isIntervalActive(m.start_ms, m.end_ms, elapsedMs, holdEndMs)) {
      activeIdx = i;
    }
  }
  if (activeIdx < 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }

  return evaluateCameraMoveAt(ordered, activeIdx, elapsedMs, resolveBox);
}

export interface EvaluatedVideoSegment {
  active: boolean;
  timeMs: number;
  playing: boolean;
  rate: number;
  muted: boolean;
  volume: number;
}

export function evaluateVideoSegmentTimeSorted(
  sorted: readonly VideoPlaybackSegment[] | undefined,
  layerStartMs: number,
  elapsedMs: number,
  isPlaying: boolean,
  masterRate: number,
  defaultMuted: boolean,
  defaultVolume: number,
  holdEndMs?: number,
): EvaluatedVideoSegment {
  if (!sorted || sorted.length === 0) {
    return {
      active: true,
      timeMs: Math.max(0, elapsedMs - layerStartMs),
      playing: isPlaying,
      rate: masterRate,
      muted: defaultMuted,
      volume: defaultVolume,
    };
  }

  // Find active segment: first segment matching [start_ms, end_ms) (or terminal hold at holdEndMs)
  // Note: segments may overlap; scan up to lastStartIdx to preserve exact first-match tie behavior
  const lastStartIdx = findLastAtOrBefore(sorted, elapsedMs, s => s.start_ms);
  for (let i = 0; i <= lastStartIdx; i++) {
    const seg = sorted[i];
    if (isIntervalActive(seg.start_ms, seg.end_ms, elapsedMs, holdEndMs)) {
      const rate = seg.rate ?? 1;
      const trim = seg.trim_start_ms ?? 0;
      const timeMs = Math.max(0, trim + (elapsedMs - seg.start_ms) * rate);
      return {
        active: true,
        timeMs,
        playing: isPlaying,
        rate: rate * masterRate,
        muted: seg.muted ?? defaultMuted,
        volume: seg.volume ?? defaultVolume,
      };
    }
  }

  // Gap before/between/after segments -> freeze hold on nearest source boundary (tie -> preceding end)
  let prev: VideoPlaybackSegment | undefined;
  let next: VideoPlaybackSegment | undefined;
  for (let i = 0; i <= lastStartIdx; i++) {
    if (elapsedMs >= sorted[i].end_ms) prev = sorted[i];
  }
  if (lastStartIdx + 1 < sorted.length) {
    next = sorted[lastStartIdx + 1];
  }
  let hold: VideoPlaybackSegment;
  let atEnd: boolean;
  if (prev && next) {
    const distPrev = elapsedMs - prev.end_ms;
    const distNext = next.start_ms - elapsedMs;
    if (distNext < distPrev) {
      hold = next;
      atEnd = false;
    } else {
      hold = prev;
      atEnd = true;
    }
  } else if (prev) {
    hold = prev;
    atEnd = true;
  } else {
    hold = next ?? sorted[0];
    atEnd = false;
  }
  const holdRate = hold.rate ?? 1;
  const holdTrim = hold.trim_start_ms ?? 0;
  const holdTimeMs = atEnd ? holdTrim + (hold.end_ms - hold.start_ms) * holdRate : holdTrim;
  return {
    active: false,
    timeMs: Math.max(0, holdTimeMs),
    playing: false,
    rate: holdRate * masterRate,
    muted: true,
    volume: 0,
  };
}

export function evaluateVideoSegmentTime(
  segments: VideoPlaybackSegment[] | undefined,
  layerStartMs: number,
  elapsedMs: number,
  isPlaying: boolean,
  masterRate: number,
  defaultMuted: boolean,
  defaultVolume: number,
  holdEndMs?: number,
): EvaluatedVideoSegment {
  if (!segments || segments.length === 0) {
    return evaluateVideoSegmentTimeSorted(undefined, layerStartMs, elapsedMs, isPlaying, masterRate, defaultMuted, defaultVolume, holdEndMs);
  }
  const sorted = [...segments].sort((a, b) => a.start_ms - b.start_ms);
  return evaluateVideoSegmentTimeSorted(sorted, layerStartMs, elapsedMs, isPlaying, masterRate, defaultMuted, defaultVolume, holdEndMs);
}

export function resolveAudioClipBounds(
  clip: WebVideoAudioClip,
  totalDurationMs = 0,
): { startMs: number; endMs: number; loop: boolean; isMusic: boolean } {
  const isMusic = clip.kind === 'music';
  const startMs = clip.start_ms ?? 0;
  const endMs = clip.end_ms ?? totalDurationMs;
  const loop = clip.loop ?? isMusic;
  return { startMs, endMs, loop, isMusic };
}

export function computeAudioClipBufferOffsetSec(
  clip: WebVideoAudioClip,
  elapsedMs: number,
  bufferDurationSec: number,
  totalDurationMs = 0,
): number | undefined {
  const { startMs, endMs, loop } = resolveAudioClipBounds(clip, totalDurationMs);
  if (elapsedMs < startMs || elapsedMs >= endMs) return undefined;
  const safeDur = Math.max(0.001, bufferDurationSec);
  const trimSec = Math.max(0, (clip.trim_start_ms ?? 0) / 1000);
  if (trimSec >= safeDur) return undefined;
  const intoSec = Math.max(0, (elapsedMs - startMs) / 1000);
  if (loop) {
    const loopSpan = Math.max(0.001, safeDur - trimSec);
    return trimSec + (intoSec % loopSpan);
  }
  const offset = trimSec + intoSec;
  if (offset >= safeDur) return undefined;
  return offset;
}

export function evaluateAudioClipGainSorted(
  clip: WebVideoAudioClip,
  sortedGain: readonly { at_ms: number; value: number }[] | undefined,
  elapsedMs: number,
  totalDurationMs = 0,
): number {
  const { startMs, endMs } = resolveAudioClipBounds(clip, totalDurationMs);
  let gain = clamp(clip.volume ?? 1, 0, 2);

  if (sortedGain && sortedGain.length > 0) {
    let env: number;
    if (elapsedMs <= sortedGain[0].at_ms) {
      env = sortedGain[0].value;
    } else if (elapsedMs >= sortedGain[sortedGain.length - 1].at_ms) {
      env = sortedGain[sortedGain.length - 1].value;
    } else {
      const i = Math.max(0, Math.min(sortedGain.length - 2, findLastAtOrBefore(sortedGain, elapsedMs, k => k.at_ms)));
      const k1 = sortedGain[i];
      const k2 = sortedGain[i + 1];
      const span = Math.max(1, k2.at_ms - k1.at_ms);
      const t = clamp((elapsedMs - k1.at_ms) / span, 0, 1);
      env = lerp(k1.value, k2.value, t);
    }
    gain *= clamp(env, 0, 2);
  }

  const fadeIn = clip.fade_in_ms ?? 0;
  if (fadeIn > 0) {
    const into = elapsedMs - startMs;
    if (into < fadeIn) {
      gain *= clamp(into / fadeIn, 0, 1);
    }
  }

  const fadeOut = clip.fade_out_ms ?? 0;
  if (fadeOut > 0) {
    const remaining = endMs - elapsedMs;
    if (remaining < fadeOut) {
      gain *= clamp(remaining / fadeOut, 0, 1);
    }
  }

  return clamp(gain, 0, 2);
}

export function evaluateAudioClipGain(
  clip: WebVideoAudioClip,
  elapsedMs: number,
  totalDurationMs = 0,
): number {
  const sorted = clip.gain && clip.gain.length > 0
    ? [...clip.gain].sort((a, b) => a.at_ms - b.at_ms)
    : undefined;
  return evaluateAudioClipGainSorted(clip, sorted, elapsedMs, totalDurationMs);
}

export function evaluateAudioClipPan(clip: WebVideoAudioClip): number {
  return clamp(clip.pan ?? 0, -1, 1);
}

export const DEFAULT_MAX_NESTING_DEPTH = 2;

export function canonicalManifestUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return url.split('#')[0];
  }
}

export interface ResolvedSubVideoNesting {
  canonicalUrl: string;
  leafCycle: boolean;
}

export function resolveSubVideoNesting(
  childUrl: string,
  ancestorUrls: ReadonlySet<string>,
  depth: number,
  maxDepth = DEFAULT_MAX_NESTING_DEPTH,
): ResolvedSubVideoNesting {
  const canonicalUrl = canonicalManifestUrl(childUrl);
  if (depth > maxDepth) {
    throw new Error(`Maximum webvideo nesting depth (${maxDepth}) exceeded at "${canonicalUrl}"`);
  }
  return {
    canonicalUrl,
    leafCycle: ancestorUrls.has(canonicalUrl),
  };
}

export interface EvaluatedSubVideoClock {
  active: boolean;
  ended: boolean;
  timeMs: number;
  playing: boolean;
  rate: number;
  muted: boolean;
  volume: number;
}

export function mapCutLocalTime(
  localMs: number,
  cutIntervals: readonly CutInterval[] | undefined,
  childDurationMs: number,
  holdEnd = false,
): { timeMs: number; ended: boolean } {
  const clamped = Math.max(0, localMs);
  if (!cutIntervals || cutIntervals.length === 0) {
    if (childDurationMs > 0 && clamped >= childDurationMs) {
      return { timeMs: childDurationMs, ended: true };
    }
    return { timeMs: clamped, ended: false };
  }
  let remaining = clamped;
  for (let i = 0; i < cutIntervals.length; i++) {
    const seg = cutIntervals[i];
    const span = Math.max(0, seg.endMs - seg.startMs);
    if (remaining < span) {
      return { timeMs: seg.startMs + remaining, ended: false };
    }
    if (holdEnd && remaining === span && span > 0 && i < cutIntervals.length - 1) {
      return { timeMs: seg.endMs, ended: false };
    }
    remaining -= span;
  }
  const last = cutIntervals[cutIntervals.length - 1];
  return { timeMs: last.endMs, ended: true };
}

export function evaluateSubVideoClock(
  layer: Pick<WebVideoSubVisual, 'start_ms' | 'end_ms' | 'segments' | 'muted' | 'volume'>,
  elapsedMs: number,
  isPlaying: boolean,
  masterRate: number,
  childDurationMs: number,
  cutIntervals?: readonly CutInterval[],
  holdEndMs?: number,
): EvaluatedSubVideoClock {
  const seg = evaluateVideoSegmentTime(
    layer.segments,
    layer.start_ms,
    elapsedMs,
    isPlaying,
    masterRate,
    layer.muted ?? false,
    layer.volume ?? 1,
    holdEndMs,
  );
  const holdEnd = holdEndMs !== undefined && elapsedMs === holdEndMs && seg.active;
  const mapped = mapCutLocalTime(seg.timeMs, cutIntervals, childDurationMs, holdEnd);
  return {
    active: seg.active && !mapped.ended,
    ended: mapped.ended,
    timeMs: mapped.timeMs,
    playing: seg.playing && !mapped.ended,
    rate: seg.rate,
    muted: seg.muted,
    volume: seg.volume,
  };
}

export function mapChildTimeToParent(
  layer: Pick<WebVideoSubVisual, 'start_ms' | 'end_ms' | 'segments'>,
  childTimeMs: number,
  cutIntervals?: readonly CutInterval[],
  referenceParentMs?: number,
): number | undefined {
  let localMs: number | undefined;
  if (cutIntervals && cutIntervals.length > 0) {
    let cursor = 0;
    for (const seg of cutIntervals) {
      const span = Math.max(0, seg.endMs - seg.startMs);
      if (childTimeMs >= seg.startMs && childTimeMs <= seg.endMs) {
        localMs = cursor + (childTimeMs - seg.startMs);
        break;
      }
      cursor += span;
    }
    if (localMs === undefined) return undefined;
  } else {
    localMs = Math.max(0, childTimeMs);
  }

  const segments: VideoPlaybackSegment[] = layer.segments && layer.segments.length > 0
    ? layer.segments
    : [{ start_ms: layer.start_ms, end_ms: layer.end_ms, trim_start_ms: 0, rate: 1 }];

  const mapInSegment = (seg: VideoPlaybackSegment): number | undefined => {
    const rate = seg.rate ?? 1;
    if (rate <= 0) return undefined;
    const trim = seg.trim_start_ms ?? 0;
    const segStart = Math.max(layer.start_ms, seg.start_ms);
    const segEnd = Math.min(layer.end_ms, seg.end_ms);
    if (segEnd <= segStart) return undefined;
    const localStart = trim + (segStart - seg.start_ms) * rate;
    const localEnd = trim + (segEnd - seg.start_ms) * rate;
    if (localMs! >= localStart && localMs! <= localEnd) {
      return clamp(seg.start_ms + (localMs! - trim) / rate, layer.start_ms, layer.end_ms);
    }
    return undefined;
  };

  if (referenceParentMs !== undefined) {
    for (const seg of segments) {
      const segStart = Math.max(layer.start_ms, seg.start_ms);
      const segEnd = Math.min(layer.end_ms, seg.end_ms);
      if (referenceParentMs >= segStart && referenceParentMs < segEnd) {
        const hit = mapInSegment(seg);
        if (hit !== undefined) return hit;
      }
    }
  }

  for (const seg of segments) {
    const hit = mapInSegment(seg);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

export interface SpeechWindow {
  start_ms: number;
  end_ms: number;
}

function mapSpeechWindows(
  windows: readonly SpeechWindow[],
  durationMs: number,
  intervals: readonly CutInterval[] | undefined,
  direction: 'toCut' | 'toSource',
): SpeechWindow[] {
  if (!windows.length) return [];
  if (intervals?.length) {
    return projectAcrossCut(windows, intervals, direction, (_, start_ms, end_ms) => ({ start_ms, end_ms }));
  }
  const cap = durationMs > 0 ? durationMs : Number.POSITIVE_INFINITY;
  const clipped: SpeechWindow[] = [];
  for (const win of windows) {
    const lo = Math.max(0, win.start_ms);
    const hi = Math.min(cap, win.end_ms);
    if (hi > lo) clipped.push({ start_ms: lo, end_ms: hi });
  }
  return clipped;
}

export function isAudibleSpeechClip(clip: WebVideoAudioClip): boolean {
  if (clip.kind === 'music' || clip.kind === 'sfx') return false;
  if (clip.end_ms <= clip.start_ms) return false;
  if ((clip.volume ?? 1) <= 0) return false;
  if (clip.gain && clip.gain.length > 0 && clip.gain.every(k => k.value <= 0)) return false;
  return true;
}

export function projectChildSpeechWindows(
  layer: Pick<WebVideoSubVisual, 'start_ms' | 'end_ms' | 'segments' | 'muted' | 'volume'>,
  childAudio: readonly WebVideoAudioClip[] | undefined,
  childDurationMs: number,
  cutIntervals?: readonly CutInterval[],
  childExtraSpeechWindows?: readonly SpeechWindow[],
): SpeechWindow[] {
  const baseMuted = layer.muted ?? false;
  const baseVolume = layer.volume ?? 1;
  const rawSpeech: SpeechWindow[] = [];
  for (const clip of childAudio ?? []) {
    if (!isAudibleSpeechClip(clip) || clip.kind === 'music') continue;
    rawSpeech.push({ start_ms: clip.start_ms, end_ms: clip.end_ms });
  }
  for (const win of childExtraSpeechWindows ?? []) {
    if (win.end_ms > win.start_ms) rawSpeech.push(win);
  }
  const localSpeech = mapSpeechWindows(rawSpeech, childDurationMs, cutIntervals, 'toCut');
  if (localSpeech.length === 0) return [];

  const segments: VideoPlaybackSegment[] = layer.segments && layer.segments.length > 0
    ? layer.segments
    : [{ start_ms: layer.start_ms, end_ms: layer.end_ms, trim_start_ms: 0, rate: 1, muted: baseMuted, volume: baseVolume }];

  const projected: SpeechWindow[] = [];
  for (const seg of segments) {
    const segMuted = seg.muted ?? baseMuted;
    const segVol = seg.volume ?? baseVolume;
    if (segMuted || segVol <= 0) continue;
    const rate = seg.rate ?? 1;
    if (rate <= 0) continue;
    const trim = seg.trim_start_ms ?? 0;
    const segStart = Math.max(layer.start_ms, seg.start_ms);
    const segEnd = Math.min(layer.end_ms, seg.end_ms);
    if (segEnd <= segStart) continue;
    const localStart = trim + (segStart - seg.start_ms) * rate;
    const localEnd = trim + (segEnd - seg.start_ms) * rate;

    for (const ls of localSpeech) {
      const lo = Math.max(ls.start_ms, localStart);
      const hi = Math.min(ls.end_ms, localEnd);
      if (hi > lo) {
        projected.push({
          start_ms: seg.start_ms + (lo - trim) / rate,
          end_ms: seg.start_ms + (hi - trim) / rate,
        });
      }
    }
  }
  return projected;
}

export function projectParentSpeechToChild(
  layer: Pick<WebVideoSubVisual, 'start_ms' | 'end_ms' | 'segments'>,
  parentSpeechWindows: readonly SpeechWindow[] | undefined,
  childDurationMs: number,
  cutIntervals?: readonly CutInterval[],
  activeParentMs?: number,
): SpeechWindow[] {
  if (!parentSpeechWindows || parentSpeechWindows.length === 0) return [];
  const allSegments: VideoPlaybackSegment[] = layer.segments && layer.segments.length > 0
    ? layer.segments
    : [{ start_ms: layer.start_ms, end_ms: layer.end_ms, trim_start_ms: 0, rate: 1 }];

  // When activeParentMs is provided, only project from the currently active parent segment
  // so repeated source occurrences do not inherit ducking from a different occurrence.
  const segments = activeParentMs !== undefined
    ? allSegments.filter(seg => {
        const s = Math.max(layer.start_ms, seg.start_ms);
        const e = Math.min(layer.end_ms, seg.end_ms);
        return activeParentMs >= s && activeParentMs < e;
      })
    : allSegments;
  if (segments.length === 0) return [];

  // Step 1: map parent speech intervals into child cut-local coordinates
  const localWindows: SpeechWindow[] = [];
  for (const seg of segments) {
    const rate = seg.rate ?? 1;
    if (rate <= 0) continue;
    const trim = seg.trim_start_ms ?? 0;
    const segStart = Math.max(layer.start_ms, seg.start_ms);
    const segEnd = Math.min(layer.end_ms, seg.end_ms);
    if (segEnd <= segStart) continue;
    for (const pw of parentSpeechWindows) {
      const lo = Math.max(pw.start_ms, segStart);
      const hi = Math.min(pw.end_ms, segEnd);
      if (hi > lo) {
        localWindows.push({
          start_ms: trim + (lo - seg.start_ms) * rate,
          end_ms: trim + (hi - seg.start_ms) * rate,
        });
      }
    }
  }
  return mapSpeechWindows(localWindows, childDurationMs, cutIntervals, 'toSource');
}

export function clipSpeechWindowsToCut(
  windows: readonly SpeechWindow[],
  cutIntervals?: readonly CutInterval[],
): SpeechWindow[] {
  if (!cutIntervals || cutIntervals.length === 0) return windows.length > 0 ? [...windows] : [];
  if (windows.length === 0) return [];
  const clipped: SpeechWindow[] = [];
  for (const win of windows) {
    if (win.end_ms <= win.start_ms) continue;
    const first = firstIntervalEndingAfter(cutIntervals, win.start_ms);
    for (let i = first; i < cutIntervals.length && cutIntervals[i].startMs < win.end_ms; i++) {
      const seg = cutIntervals[i];
      const lo = Math.max(win.start_ms, seg.startMs);
      const hi = Math.min(win.end_ms, seg.endMs);
      if (hi > lo) clipped.push({ start_ms: lo, end_ms: hi });
    }
  }
  return clipped;
}

export function evaluateMusicClipGainWithWindows(
  clip: WebVideoMusicClip,
  sortedGain: readonly { at_ms: number; value: number }[] | undefined,
  speechWindows: readonly SpeechWindow[],
  elapsedMs: number,
  totalDurationMs: number,
  extraSpeechWindows?: readonly SpeechWindow[],
  cutIntervals?: readonly CutInterval[],
): number {
  const { startMs, endMs } = resolveAudioClipBounds(clip, totalDurationMs);
  if (elapsedMs < startMs || elapsedMs >= endMs) return 0;

  let gain = evaluateAudioClipGainSorted(clip, sortedGain, elapsedMs, totalDurationMs);

  const activeSpeech = cutIntervals && cutIntervals.length > 0
    ? clipSpeechWindowsToCut(speechWindows, cutIntervals)
    : speechWindows;
  const activeExtra = cutIntervals && cutIntervals.length > 0 && extraSpeechWindows && extraSpeechWindows.length > 0
    ? clipSpeechWindowsToCut(extraSpeechWindows, cutIntervals)
    : extraSpeechWindows;

  const hasSpeech = activeSpeech.length > 0 || (activeExtra && activeExtra.length > 0);
  if (clip.ducking && hasSpeech) {
    const duckGain = clamp(clip.ducking.gain, 0, 1);
    const attack = Math.max(1, clip.ducking.attack_ms ?? 180);
    const release = Math.max(1, clip.ducking.release_ms ?? 420);
    let duckFactor = 1;
    const applyWindow = (winStartMs: number, winEndMs: number): void => {
      if (elapsedMs >= winStartMs && elapsedMs <= winEndMs) {
        duckFactor = Math.min(duckFactor, duckGain);
      } else if (elapsedMs >= winStartMs - attack && elapsedMs < winStartMs) {
        const p = (elapsedMs - (winStartMs - attack)) / attack;
        duckFactor = Math.min(duckFactor, lerp(1, duckGain, clamp(p, 0, 1)));
      } else if (elapsedMs > winEndMs && elapsedMs <= winEndMs + release) {
        const p = (elapsedMs - winEndMs) / release;
        duckFactor = Math.min(duckFactor, lerp(duckGain, 1, clamp(p, 0, 1)));
      }
    };
    for (const win of activeSpeech) applyWindow(win.start_ms, win.end_ms);
    for (const win of activeExtra ?? []) applyWindow(win.start_ms, win.end_ms);
    gain *= duckFactor;
  }

  return clamp(gain, 0, 2);
}

export function evaluateMusicClipPauseGain(
  clip: WebVideoMusicClip,
  sortedGain: readonly { at_ms: number; value: number }[] | undefined,
  elapsedMs: number,
  totalDurationMs: number,
): number {
  const { startMs, endMs } = resolveAudioClipBounds(clip, totalDurationMs);
  if (elapsedMs < startMs || elapsedMs >= endMs) return 0;
  const base = evaluateAudioClipGainSorted(clip, sortedGain, elapsedMs, totalDurationMs);
  const pauseDuck = clip.ducking ? clamp(clip.ducking.gain, 0, 1) : 1;
  return clamp(base * pauseDuck, 0, 2);
}

export function evaluateMusicClipGain(
  clip: WebVideoMusicClip,
  audioClips: WebVideoAudioClip[] | undefined,
  elapsedMs: number,
  totalDurationMs: number,
  extraSpeechWindows?: readonly SpeechWindow[],
  cutIntervals?: readonly CutInterval[],
): number {
  const sorted = clip.gain && clip.gain.length > 0
    ? [...clip.gain].sort((a, b) => a.at_ms - b.at_ms)
    : undefined;
  const speechWindows: SpeechWindow[] = [];
  for (const item of audioClips ?? []) {
    if (isAudibleSpeechClip(item) && item.kind !== 'music') {
      speechWindows.push({ start_ms: item.start_ms, end_ms: item.end_ms });
    }
  }
  return evaluateMusicClipGainWithWindows(clip, sorted, speechWindows, elapsedMs, totalDurationMs, extraSpeechWindows, cutIntervals);
}

export function getChapterIndex(chapter: Pick<WebVideoChapter, 'index'>, arrayIndex: number): number {
  return chapter.index ?? (arrayIndex + 1);
}

export interface CutInterval {
  chapterId?: string;
  startMs: number;
  endMs: number;
}

export function resolveCutIntervals(
  chapters: readonly WebVideoChapter[] | undefined,
  cut: WebVideoCut | undefined,
): CutInterval[] {
  if (!cut || !Array.isArray(cut.segments)) return [];
  const byId = new Map((chapters ?? []).map(ch => [ch.id, ch]));
  const intervals: CutInterval[] = [];
  for (const seg of cut.segments) {
    if ('chapter' in seg && typeof seg.chapter === 'string') {
      const ch = byId.get(seg.chapter);
      if (ch && ch.end_ms > ch.start_ms) {
        intervals.push({ chapterId: ch.id, startMs: ch.start_ms, endMs: ch.end_ms });
      }
    } else if (typeof seg.start_ms === 'number' && typeof seg.end_ms === 'number' && seg.end_ms > seg.start_ms) {
      intervals.push({ startMs: seg.start_ms, endMs: seg.end_ms });
    }
  }
  return intervals;
}

export function getCutTotalDuration(intervals: readonly CutInterval[]): number {
  let total = 0;
  for (const seg of intervals) {
    total += Math.max(0, seg.endMs - seg.startMs);
  }
  return total;
}

export function isTimeInCutIntervals(intervals: readonly CutInterval[], sourceMs: number): boolean {
  for (const seg of intervals) {
    if (sourceMs >= seg.startMs && sourceMs < seg.endMs) return true;
  }
  return false;
}

export function getCutIntervalContaining(intervals: readonly CutInterval[], sourceMs: number): CutInterval | undefined {
  for (const seg of intervals) {
    if (sourceMs >= seg.startMs && sourceMs < seg.endMs) return seg;
  }
  return undefined;
}

export function sourceToCutTime(intervals: readonly CutInterval[], sourceMs: number): number {
  if (intervals.length === 0) return Math.max(0, sourceMs);
  let cursor = 0;
  for (const seg of intervals) {
    const span = Math.max(0, seg.endMs - seg.startMs);
    if (sourceMs <= seg.startMs) return cursor;
    if (sourceMs < seg.endMs) return cursor + (sourceMs - seg.startMs);
    cursor += span;
  }
  return cursor;
}

export function cutToSourceTime(intervals: readonly CutInterval[], cutMs: number): number {
  if (intervals.length === 0) return Math.max(0, cutMs);
  let remaining = Math.max(0, cutMs);
  for (const seg of intervals) {
    const span = Math.max(0, seg.endMs - seg.startMs);
    if (remaining < span) return seg.startMs + remaining;
    remaining -= span;
  }
  const last = intervals[intervals.length - 1];
  return last.endMs;
}

export function snapSourceTimeToCut(
  intervals: readonly CutInterval[],
  sourceMs: number,
): { timeMs: number; ended: boolean } {
  if (intervals.length === 0) return { timeMs: sourceMs, ended: false };
  for (const seg of intervals) {
    if (sourceMs >= seg.startMs && sourceMs < seg.endMs) {
      return { timeMs: sourceMs, ended: false };
    }
    if (sourceMs < seg.startMs) {
      return { timeMs: seg.startMs, ended: false };
    }
  }
  const last = intervals[intervals.length - 1];
  return { timeMs: last.endMs, ended: true };
}

// Validated cuts are chronological and disjoint. At a shared boundary the
// interval ending there is excluded and the one starting there is included.
function firstIntervalEndingAfter(intervals: readonly CutInterval[], ms: number): number {
  return findLastAtOrBefore(intervals, ms, seg => seg.endMs) + 1;
}

function projectAcrossCut<T extends { start_ms: number; end_ms: number }, R>(
  items: readonly T[],
  intervals: readonly CutInterval[],
  direction: 'toCut' | 'toSource',
  project: (item: T, startMs: number, endMs: number, inputStartMs: number) => R,
): R[] {
  if (!items.length) return [];
  let cursor = 0;
  const slices = intervals.map(({ startMs, endMs }) => {
    const cutStartMs = cursor;
    cursor += endMs - startMs;
    return direction === 'toCut'
      ? { startMs, endMs, outputStartMs: cutStartMs, results: [] as R[] }
      : { startMs: cutStartMs, endMs: cursor, outputStartMs: startMs, results: [] as R[] };
  });
  // Inputs can overlap or arrive out of order. Visit only intersecting slices
  // and preserve the original item order within each slice.
  for (const item of items) {
    const first = firstIntervalEndingAfter(slices, item.start_ms);
    for (let i = first; i < slices.length && slices[i].startMs < item.end_ms; i++) {
      const slice = slices[i];
      const lo = Math.max(item.start_ms, slice.startMs);
      const hi = Math.min(item.end_ms, slice.endMs);
      if (hi <= lo) continue;
      slice.results.push(project(
        item,
        slice.outputStartMs + (lo - slice.startMs),
        slice.outputStartMs + (hi - slice.startMs),
        lo,
      ));
    }
  }
  return slices.flatMap(slice => slice.results);
}

export function firstIncludedTimeForChapter(
  intervals: readonly CutInterval[],
  chapter: Pick<WebVideoChapter, 'start_ms' | 'end_ms'>,
): number | undefined {
  if (intervals.length === 0) return chapter.start_ms;
  const seg = intervals[firstIntervalEndingAfter(intervals, chapter.start_ms)];
  return seg && seg.startMs < chapter.end_ms ? Math.max(seg.startMs, chapter.start_ms) : undefined;
}

export interface ProjectedCutChapterSlice {
  chapter: WebVideoChapter;
  startMs: number;
  endMs: number;
  sourceStartMs: number;
}

export function projectChapterSlicesForCut(
  chapters: readonly WebVideoChapter[],
  intervals: readonly CutInterval[],
): ProjectedCutChapterSlice[] {
  if (intervals.length === 0) {
    return chapters.map(chapter => ({
      chapter,
      startMs: chapter.start_ms,
      endMs: chapter.end_ms,
      sourceStartMs: chapter.start_ms,
    }));
  }
  return projectAcrossCut(chapters, intervals, 'toCut', (chapter, startMs, endMs, sourceStartMs) => ({
    chapter, startMs, endMs, sourceStartMs,
  }));
}

export interface LayerStackEntry {
  wrapperZ: number;
  effectZ: number;
}

export interface LayerStackOrder {
  byId: Map<string, LayerStackEntry>;
  stageEffectsZ: number;
}

export function computeLayerStackOrder(visuals: readonly Pick<VisualLayerBase, 'id' | 'space' | 'z'>[]): LayerStackOrder {
  const byId = new Map<string, LayerStackEntry>();
  const stage: Array<{ id: string; z: number; idx: number }> = [];
  const frame: Array<{ id: string; z: number; idx: number }> = [];
  visuals.forEach((v, idx) => {
    const entry = { id: v.id, z: v.z ?? 0, idx };
    if ((v.space ?? 'stage') === 'frame') frame.push(entry);
    else stage.push(entry);
  });
  const cmp = (a: { z: number; idx: number }, b: { z: number; idx: number }) => a.z - b.z || a.idx - b.idx;
  stage.sort(cmp);
  frame.sort(cmp);
  stage.forEach((entry, rank) => {
    const base = (rank + 1) * 2;
    byId.set(entry.id, { wrapperZ: base, effectZ: base + 1 });
  });
  frame.forEach((entry, rank) => {
    const base = (rank + 1) * 2;
    byId.set(entry.id, { wrapperZ: base, effectZ: base + 1 });
  });
  return {
    byId,
    stageEffectsZ: (stage.length + 1) * 2 + 1,
  };
}

export interface TriggeredCompanionCue {
  index: number;
  cue: WebVideoCompanionCue;
}

export function collectCrossedCompanionCues(
  cues: readonly WebVideoCompanionCue[] | undefined,
  prevMs: number,
  nowMs: number,
  triggered: ReadonlySet<number>,
  includeStartBoundary = false,
  excludeEndBoundary = false,
): TriggeredCompanionCue[] {
  if (!cues || cues.length === 0 || nowMs < prevMs) return [];
  const ordered = cues
    .map((cue, index) => ({ cue, index }))
    .sort((a, b) => a.cue.at_ms - b.cue.at_ms || a.index - b.index);
  const fired: TriggeredCompanionCue[] = [];
  for (const item of ordered) {
    if (triggered.has(item.index)) continue;
    const t = item.cue.at_ms;
    const afterStart = includeStartBoundary ? t >= prevMs : t > prevMs;
    const beforeEnd = excludeEndBoundary ? t < nowMs : t <= nowMs;
    if (afterStart && beforeEnd) fired.push(item);
  }
  return fired;
}

export function resolveActiveCompanionCueAt(
  cues: readonly WebVideoCompanionCue[] | undefined,
  nowMs: number,
  cutIntervals?: readonly CutInterval[],
): WebVideoCompanionCue | undefined {
  if (!cues || cues.length === 0 || nowMs < 0) return undefined;
  const ordered = cues
    .map((cue, index) => ({ cue, index }))
    .sort((a, b) => a.cue.at_ms - b.cue.at_ms || a.index - b.index);
  const hasCut = Boolean(cutIntervals && cutIntervals.length > 0);
  let active: WebVideoCompanionCue | undefined;
  for (const item of ordered) {
    if (item.cue.at_ms > nowMs) break;
    if (hasCut && !isTimeInCutIntervals(cutIntervals!, item.cue.at_ms)) continue;
    if (item.cue.tab !== undefined || item.cue.chapter !== undefined || item.cue.note !== undefined || item.cue.link !== undefined) {
      active = item.cue;
    }
  }
  return active;
}

export interface TriggeredInteractionPause {
  key: string;
  interaction: WebVideoInteraction;
  pauseAtMs: number;
}

export function findTriggeredInteractionPause(
  interactions: readonly WebVideoInteraction[] | undefined,
  prevMs: number,
  nowMs: number,
  triggered: ReadonlySet<string>,
  includeStartBoundary = false,
): TriggeredInteractionPause | undefined {
  if (!interactions || interactions.length === 0 || nowMs < prevMs) return undefined;
  let best: TriggeredInteractionPause | undefined;
  for (const inter of interactions) {
    if (!inter.pause) continue;
    const key = `${inter.id}:${inter.pause}`;
    if (triggered.has(key)) continue;
    let triggerMs: number;
    let pauseAtMs: number;
    if (inter.pause === 'start') {
      triggerMs = inter.start_ms;
      pauseAtMs = inter.start_ms;
    } else {
      triggerMs = Math.max(inter.start_ms, inter.end_ms - 1);
      pauseAtMs = triggerMs;
    }
    const crossed = includeStartBoundary
      ? triggerMs >= prevMs && triggerMs <= nowMs
      : triggerMs > prevMs && triggerMs <= nowMs;
    if (crossed && (!best || pauseAtMs < best.pauseAtMs)) {
      best = { key, interaction: inter, pauseAtMs };
    }
  }
  return best;
}
