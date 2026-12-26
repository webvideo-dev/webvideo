export interface Viewport {
  width: number;
  height: number;
}

export const defaultViewport: Viewport = { width: 1920, height: 1080 };

export interface NormalizedBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export type TransitionKind =
  | 'fade'
  | 'scale'
  | 'slide-up'
  | 'slide-down'
  | 'slide-left'
  | 'slide-right'
  | 'wipe-right'
  | 'wipe-left'
  | 'wipe-down'
  | 'wipe-up'
  | 'blur';

export type CubicBezierTuple = [number, number, number, number];

export type EasingName = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'spring';

export type Easing = EasingName | CubicBezierTuple;

export type WebVideoMeta = Record<string, unknown>;

export interface LayerTransition {
  kind: TransitionKind;
  duration_ms: number;
  easing?: Easing;
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'plus-lighter';

export interface VisualFilter {
  blur?: number;
  brightness?: number;
  contrast?: number;
  saturate?: number;
  grayscale?: number;
}

export type VisualMask =
  | {
      kind: 'radial';
      cx?: number;
      cy?: number;
      inner?: number;
      outer?: number;
      invert?: boolean;
    }
  | {
      kind: 'linear';
      angle_deg?: number;
      start?: number;
      end?: number;
      invert?: boolean;
    }
  | {
      kind: 'svg';
      src: string;
    };

export interface VisualMotionKeyframe {
  at_ms: number;
  box?: NormalizedBox;
  x?: number;
  y?: number;
  crop?: NormalizedBox;
  corner_radius?: number;
  opacity?: number;
  scale?: number;
  rotation_deg?: number;
  blur?: number;
  easing?: Easing;
}

export interface VisualMotion {
  interpolation?: 'linear' | 'smooth';
  keyframes: VisualMotionKeyframe[];
}

export interface VisualLayerBase {
  id: string;
  start_ms: number;
  end_ms: number;
  title?: string;
  box?: NormalizedBox;
  z?: number;
  space?: 'stage' | 'frame';
  opacity?: number;
  fit?: 'contain' | 'cover';
  crop?: NormalizedBox;
  corner_radius?: number;
  shadow?: boolean;
  background?: string;
  blend?: BlendMode;
  filter?: VisualFilter;
  backdrop_blur?: number;
  mask?: VisualMask;
  parent?: string;
  enter?: LayerTransition;
  exit?: LayerTransition;
  motion?: VisualMotion;
  meta?: WebVideoMeta;
}

export interface VideoPlaybackSegment {
  start_ms: number;
  end_ms: number;
  trim_start_ms?: number;
  rate?: number;
  muted?: boolean;
  volume?: number;
}

export interface HtmlVisualMediaTrack {
  target: string;
  segments: VideoPlaybackSegment[];
}

export interface HtmlVisual extends VisualLayerBase {
  kind: 'html';
  src: string;
  view?: string | number;
  steps?: Array<{
    at_ms: number;
    step: number | string;
  }>;
  media?: HtmlVisualMediaTrack[];
  interactive_on_pause?: boolean;
}

export interface SvgVisual extends VisualLayerBase {
  kind: 'svg';
  src: string;
}

export interface ImageVisualFrame {
  at_ms: number;
  src: string;
}

export interface ImageVisual extends VisualLayerBase {
  kind: 'image';
  src?: string;
  frames?: ImageVisualFrame[];
}

export interface VideoVisual extends VisualLayerBase {
  kind: 'video';
  src: string;
  segments?: VideoPlaybackSegment[];
  muted?: boolean;
  volume?: number;
}

export interface WebVideoSubVisual extends VisualLayerBase {
  kind: 'webvideo';
  src: string;
  cut?: string;
  lang?: string;
  segments?: VideoPlaybackSegment[];
  muted?: boolean;
  volume?: number;
  music?: boolean;
}

export type WebVideoVisual =
  | HtmlVisual
  | SvgVisual
  | ImageVisual
  | VideoVisual
  | WebVideoSubVisual;

export interface AudioGainKeyframe {
  at_ms: number;
  value: number;
}

export interface WebVideoAudioDucking {
  gain: number;
  attack_ms?: number;
  release_ms?: number;
}

export interface WebVideoAudioClipBase {
  id: string;
  src: string;
  duration_ms?: number;
  trim_start_ms?: number;
  volume?: number;
  fade_in_ms?: number;
  fade_out_ms?: number;
  pan?: number;
  gain?: AudioGainKeyframe[];
  loop?: boolean;
}

export interface WebVideoSpeechOrSfxClip extends WebVideoAudioClipBase {
  kind?: 'speech' | 'sfx';
  start_ms: number;
  end_ms: number;
  speaker?: string;
  text?: string;
  ducking?: never;
  continue_on_pause?: never;
}

export interface WebVideoMusicClip extends WebVideoAudioClipBase {
  kind: 'music';
  start_ms?: number;
  end_ms?: number;
  ducking?: WebVideoAudioDucking;
  continue_on_pause?: boolean;
  speaker?: never;
  text?: never;
}

export type WebVideoAudioClip = WebVideoSpeechOrSfxClip | WebVideoMusicClip;

export interface WebVideoCaptionCue {
  index?: number;
  start_ms: number;
  end_ms: number;
  text: string;
  speaker?: string;
}

export interface WebVideoCaptionTrack {
  lang: string;
  label: string;
  default?: boolean;
  src?: string;
  cues?: WebVideoCaptionCue[];
}

export interface EffectTarget {
  selector?: string;
  text?: string;
  occurrence?: number;
  box?: NormalizedBox;
  boxes?: NormalizedBox[];
}

export interface CameraTarget {
  box: NormalizedBox;
}

export interface WebVideoCameraMove {
  id: string;
  start_ms: number;
  end_ms: number;
  visual?: string;
  target?: CameraTarget;
  padding?: { x: number; y: number };
  transition_ms?: number;
  easing?: Easing;
}

export interface EffectBase {
  id: string;
  start_ms: number;
  end_ms: number;
  visual?: string;
  in_ms?: number;
  out_ms?: number;
}

export interface EffectWordSchedule {
  index: number;
  start_ms: number;
  end_ms: number;
}

export type EffectAnchor =
  | 'center'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right';

export type EffectPoint =
  | { x: number; y: number; dwell_ms?: number }
  | { target: EffectTarget; anchor?: EffectAnchor; dwell_ms?: number };

export type EffectEndpoint =
  | { x: number; y: number }
  | { target: EffectTarget; anchor?: EffectAnchor };

export type ArrowFlowStyle = 'dots' | 'dash' | 'pulse';

export interface ArrowFlow {
  style?: ArrowFlowStyle;
  speed?: number;
  count?: number;
  color?: string;
}

export type CursorSample =
  | { at_ms: number; x: number; y: number; click?: boolean; click_duration_ms?: number }
  | { at_ms: number; target: EffectTarget; anchor?: EffectAnchor; click?: boolean; click_duration_ms?: number };

export type StampIcon = 'check' | 'cross' | 'warning' | 'star' | 'info' | 'arrow-right';

export type OutlineStyle = 'solid' | 'dashed' | 'brackets';
export type CalloutPlacement = 'auto' | 'top' | 'bottom' | 'left' | 'right';
export type RedactMode = 'blur' | 'solid' | 'pattern';
export type KeysPosition = 'bottom-center' | 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right' | 'top-center';
export type DimensionAxis = 'x' | 'y';
export type DimensionSide = 'top' | 'bottom' | 'left' | 'right';
export type DimensionUnit = 'px' | 'percent';
export type LoupeShape = 'circle' | 'rounded-rect';

export interface KeysStep {
  at_ms?: number;
  keys: string[];
  label?: string;
}

export type WebVideoEffect =
  | (EffectBase & {
      kind: 'highlight';
      target: EffectTarget;
      color: string;
      opacity: number;
      blend?: 'source-over' | 'darken';
      corner_radius?: number;
      padding?: { x: number; y: number };
      bottom_border?: { color: string; opacity?: number; height?: number };
      words?: EffectWordSchedule[];
    })
  | (EffectBase & {
      kind: 'underline';
      target: EffectTarget;
      color: string;
      opacity: number;
      blend?: 'source-over' | 'darken';
      style?: 'solid' | 'dashed';
      width: number;
      offset?: number;
      words?: EffectWordSchedule[];
    })
  | (EffectBase & {
      kind: 'spotlight';
      targets: EffectTarget[];
      color?: string;
      opacity: number;
      shape?: 'rounded-rect' | 'ellipse';
      corner_radius?: number;
      softness?: number;
      padding?: { x: number; y: number };
    })
  | (EffectBase & {
      kind: 'laser';
      points: EffectPoint[];
      color: string;
      opacity: number;
      radius: number;
      glow?: number;
      trail_ms?: number;
      interpolation?: 'linear' | 'smooth';
    })
  | (EffectBase & {
      kind: 'arrow';
      from: EffectEndpoint;
      to: EffectEndpoint;
      color: string;
      opacity: number;
      width: number;
      curve?: number;
      draw_ms?: number;
      flow?: ArrowFlow;
    })
  | (EffectBase & {
      kind: 'stamp';
      target: EffectTarget;
      anchor?: EffectAnchor;
      icon?: StampIcon;
      text?: string;
      color: string;
      background?: string;
      opacity?: number;
      scale?: number;
      rotation_deg?: number;
      motion?: 'fade' | 'pop';
    })
  | (EffectBase & {
      kind: 'cursor';
      color?: string;
      samples: CursorSample[];
    })
  | (EffectBase & {
      kind: 'outline';
      target: EffectTarget;
      color: string;
      opacity: number;
      width: number;
      style?: OutlineStyle;
      shape?: 'rounded-rect' | 'ellipse';
      corner_radius?: number;
      padding?: { x: number; y: number };
      draw_ms?: number;
    })
  | (EffectBase & {
      kind: 'callout';
      target: EffectTarget;
      anchor?: EffectAnchor;
      title?: string;
      text?: string;
      badge?: string;
      placement?: CalloutPlacement;
      offset?: number;
      max_width?: number;
      color?: string;
      background?: string;
      opacity?: number;
    })
  | (EffectBase & {
      kind: 'redact';
      targets: EffectTarget[];
      mode?: RedactMode;
      blur?: number;
      color?: string;
      label?: string;
      padding?: { x: number; y: number };
      corner_radius?: number;
      opacity?: number;
    })
  | (EffectBase & {
      kind: 'keys';
      keys?: string[];
      steps?: KeysStep[];
      label?: string;
      target?: EffectTarget;
      anchor?: EffectAnchor;
      position?: KeysPosition;
      color?: string;
      background?: string;
      opacity?: number;
      scale?: number;
    })
  | (EffectBase & {
      kind: 'dimension';
      target?: EffectTarget;
      axis?: DimensionAxis;
      side?: DimensionSide;
      from?: EffectEndpoint;
      to?: EffectEndpoint;
      color: string;
      opacity?: number;
      width?: number;
      label?: string;
      unit?: DimensionUnit;
      guide_lines?: boolean;
      offset?: number;
    })
  | (EffectBase & {
      kind: 'loupe';
      target?: EffectTarget;
      points?: EffectPoint[];
      interpolation?: 'linear' | 'smooth';
      zoom: number;
      radius?: number;
      size?: { width: number; height: number };
      shape?: LoupeShape;
      lens_offset?: { x: number; y: number };
      border_color?: string;
      border_width?: number;
      opacity?: number;
    });

export interface WebVideoTranscriptWord {
  text: string;
  start_ms: number;
  end_ms: number;
}

export interface WebVideoTranscriptBlock {
  id: string;
  start_ms: number;
  end_ms: number;
  text: string;
  speaker?: string;
  words: WebVideoTranscriptWord[];
}

export type WebVideoNote =
  | {
      id?: string;
      kind: 'note';
      label?: string;
      text: string;
      copy_text?: string;
      language?: never;
    }
  | {
      id?: string;
      kind: 'code' | 'terminal';
      label?: string;
      language?: string;
      text: string;
      copy_text?: string;
    };

export interface WebVideoLink {
  id?: string;
  label: string;
  url: string;
}

export interface WebVideoChapter {
  id: string;
  index?: number;
  title: string;
  start_ms: number;
  end_ms: number;
  thumbnail?: string;
  transcript?: WebVideoTranscriptBlock[];
  notes?: WebVideoNote[];
  links?: WebVideoLink[];
  meta?: WebVideoMeta;
}

export type WebVideoCutSegment =
  | { chapter: string; start_ms?: never; end_ms?: never }
  | { start_ms: number; end_ms: number; chapter?: never };

export interface WebVideoCut {
  id: string;
  label: string;
  segments: WebVideoCutSegment[];
}

export type WebVideoCompanionTab = 'transcript' | 'chapters' | 'notes' | 'links';

export type WebVideoCompanionTarget =
  | { tab: WebVideoCompanionTab; chapter?: never; note?: never; link?: never }
  | { chapter: string; tab?: never; note?: never; link?: never }
  | { note: string; tab?: never; chapter?: never; link?: never }
  | { link: string; tab?: never; chapter?: never; note?: never };

export type WebVideoActionSeek =
  | { chapter: string; at_ms?: never }
  | { at_ms: number; chapter?: never };

export interface WebVideoAction {
  playback?: 'resume' | 'pause';
  seek?: WebVideoActionSeek;
  reveal?: WebVideoCompanionTarget;
  url?: string;
}

export interface WebVideoInteractionChoice {
  id?: string;
  label: string;
  action: WebVideoAction;
}

export interface WebVideoInteractionBase {
  id: string;
  start_ms: number;
  end_ms: number;
  visual?: string;
  pause?: 'start' | 'end';
  label?: string;
  point?: NormalizedPoint;
  meta?: WebVideoMeta;
}

export type WebVideoInteraction =
  | (WebVideoInteractionBase & {
      kind: 'hotspot';
      target?: EffectTarget;
      action: WebVideoAction;
      choices?: never;
    })
  | (WebVideoInteractionBase & {
      kind: 'cta';
      target?: never;
      action: WebVideoAction;
      choices?: never;
    })
  | (WebVideoInteractionBase & {
      kind: 'choice';
      target?: never;
      choices: WebVideoInteractionChoice[];
      action?: never;
    });

export type WebVideoCompanionCue = {
  at_ms: number;
  open?: boolean;
} & (
  | WebVideoCompanionTarget
  | { open: boolean; tab?: never; chapter?: never; note?: never; link?: never }
);

export interface WebVideoCompanionConfig {
  open?: boolean;
  tab?: WebVideoCompanionTab;
  chapter?: string;
  note?: string;
  link?: string;
  cues?: WebVideoCompanionCue[];
}

export interface WebVideoLocale {
  lang: string;
  label: string;
  src: string;
}

export interface WebVideoFileEntry {
  path: string;
  bytes?: number;
  sha256?: string;
}

export interface WebVideoManifest {
  $schema?: string;
  version: 1;
  title?: string;
  description?: string;
  lang?: string;
  poster?: string;
  background?: string;
  accent?: string;
  generated_at?: string;
  viewport: Viewport;
  duration_ms: number;
  visuals: WebVideoVisual[];
  audio?: WebVideoAudioClip[];
  captions?: WebVideoCaptionTrack[];
  camera?: WebVideoCameraMove[];
  effects?: WebVideoEffect[];
  chapters?: WebVideoChapter[];
  cuts?: WebVideoCut[];
  interactions?: WebVideoInteraction[];
  companion?: WebVideoCompanionConfig;
  locales?: WebVideoLocale[];
  files?: WebVideoFileEntry[];
  meta?: WebVideoMeta;
}

// --- Framework-Neutral HTML Bridge Protocol (postMessage) ---

export interface WebVideoStepMediaSync {
  target: string;
  active: boolean;
  timeMs: number;
  playing: boolean;
  rate: number;
  muted: boolean;
  volume: number;
}

export interface WebVideoPlayerState {
  status: string;
  pauseReason?: 'user' | 'interaction' | 'ended';
  elapsedMs: number;
  durationMs: number;
  chapterId?: string;
  cutId?: string;
  lang?: string;
  rate: number;
  muted: boolean;
  panelOpen?: boolean;
  autoOpenCompanion?: boolean;
}

export interface WebVideoStepMessage {
  type: 'webvideo:step';
  view?: string | number;
  step?: number | string;
  seek: boolean;
  elapsedMs: number;
  playing: boolean;
  rate: number;
  muted: boolean;
  media?: WebVideoStepMediaSync[];
}

export interface WebVideoContextMessage {
  type: 'webvideo:context';
  lang?: string;
  durationMs: number;
  cutDurationMs?: number;
  chapterId?: string;
  cutId?: string;
  theme: 'dark' | 'light';
  accent?: string;
  captionsEnabled: boolean;
  reducedMotion: boolean;
  interactive: boolean;
  nested: boolean;
  manifestUrl?: string;
  shareUrl?: string;
}

export interface WebVideoAppliedMessage {
  type: 'webvideo:applied';
  view?: string | number;
  step?: number | string;
}

export interface WebVideoMeasureRequestTarget {
  id: string;
  target: EffectTarget;
}

export interface WebVideoMeasureMessage {
  type: 'webvideo:measure';
  requestId: string;
  view?: string | number;
  step?: number | string;
  targets: WebVideoMeasureRequestTarget[];
}

export interface WebVideoMeasuredGeometry {
  box?: NormalizedBox;
  boxes?: NormalizedBox[];
  words?: NormalizedBox[];
}

export interface WebVideoGeometryMessage {
  type: 'webvideo:geometry';
  requestId: string;
  geometry: Record<string, WebVideoMeasuredGeometry>;
}

export interface WebVideoNavigateMessage {
  type: 'webvideo:navigate';
  view?: string | number;
  step?: number | string;
}

export interface WebVideoKeyMessage {
  type: 'webvideo:key';
  key: string;
  code?: string;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isNormalizedBox(value: unknown): value is NormalizedBox {
  if (!value || typeof value !== 'object') return false;
  const b = value as Record<string, unknown>;
  return isFiniteNumber(b.x) && isFiniteNumber(b.y)
    && isFiniteNumber(b.width) && b.width > 0
    && isFiniteNumber(b.height) && b.height > 0;
}

function isValidEffectTarget(value: unknown): value is EffectTarget {
  if (!value || typeof value !== 'object') return false;
  const t = value as Record<string, unknown>;
  const hasSelector = isNonEmptyString(t.selector);
  const hasText = isNonEmptyString(t.text);
  const hasBox = t.box !== undefined;
  const hasBoxes = t.boxes !== undefined;
  if (hasBox && !isNormalizedBox(t.box)) return false;
  if (hasBoxes && (!Array.isArray(t.boxes) || t.boxes.length === 0 || !t.boxes.every(isNormalizedBox))) return false;
  if (t.selector !== undefined && !hasSelector) return false;
  if (t.text !== undefined && !hasText) return false;
  if (t.occurrence !== undefined && (!isFiniteNumber(t.occurrence) || t.occurrence < 0)) return false;
  return hasSelector || hasText || hasBox || hasBoxes;
}

const VALID_ANCHORS = new Set<string>([
  'center',
  'top',
  'bottom',
  'left',
  'right',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
]);

function isValidAnchor(value: unknown): value is EffectAnchor {
  return typeof value === 'string' && VALID_ANCHORS.has(value);
}

function isValidEffectEndpoint(value: unknown): value is EffectEndpoint {
  if (!value || typeof value !== 'object') return false;
  const ep = value as Record<string, unknown>;
  if ('x' in ep || 'y' in ep) {
    if ('target' in ep || 'anchor' in ep) return false;
    return isFiniteNumber(ep.x) && ep.x >= 0 && ep.x <= 1
      && isFiniteNumber(ep.y) && ep.y >= 0 && ep.y <= 1;
  }
  if (!('target' in ep) || !isValidEffectTarget(ep.target)) return false;
  if (ep.anchor !== undefined && !isValidAnchor(ep.anchor)) return false;
  return true;
}

const VALID_ARROW_FLOW_STYLES = new Set<string>(['dots', 'dash', 'pulse']);
const VALID_OUTLINE_STYLES = new Set<string>(['solid', 'dashed', 'brackets']);
const VALID_OUTLINE_SHAPES = new Set<string>(['rounded-rect', 'ellipse']);
const VALID_CALLOUT_PLACEMENTS = new Set<string>(['auto', 'top', 'bottom', 'left', 'right']);
const VALID_REDACT_MODES = new Set<string>(['blur', 'solid', 'pattern']);
const VALID_KEYS_POSITIONS = new Set<string>(['bottom-center', 'bottom-left', 'bottom-right', 'top-left', 'top-right', 'top-center']);
const VALID_DIMENSION_AXES = new Set<string>(['x', 'y']);
const VALID_DIMENSION_SIDES = new Set<string>(['top', 'bottom', 'left', 'right']);
const VALID_DIMENSION_UNITS = new Set<string>(['px', 'percent']);
const VALID_LOUPE_SHAPES = new Set<string>(['circle', 'rounded-rect']);
const VALID_INTERPOLATIONS = new Set<string>(['linear', 'smooth']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

function isValidKeysStep(value: unknown): value is KeysStep {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  if (!isNonEmptyStringArray(s.keys)) return false;
  if (s.at_ms !== undefined && (!isFiniteNumber(s.at_ms) || s.at_ms < 0)) return false;
  if (s.label !== undefined && !isNonEmptyString(s.label)) return false;
  return true;
}

function isValidArrowFlow(value: unknown): value is ArrowFlow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const f = value as Record<string, unknown>;
  if (f.style !== undefined && (typeof f.style !== 'string' || !VALID_ARROW_FLOW_STYLES.has(f.style))) return false;
  if (f.speed !== undefined && (!isFiniteNumber(f.speed) || f.speed <= 0)) return false;
  if (f.count !== undefined && (!isFiniteNumber(f.count) || !Number.isInteger(f.count) || f.count < 1)) return false;
  if (f.color !== undefined && !isHexColor(f.color)) return false;
  return true;
}

function isValidCursorSample(value: unknown): value is CursorSample {
  if (!isValidEffectEndpoint(value)) return false;
  const s = value as Record<string, unknown>;
  if (!isFiniteNumber(s.at_ms) || s.at_ms < 0) return false;
  if (s.click !== undefined && typeof s.click !== 'boolean') return false;
  if (s.click_duration_ms !== undefined && (!isFiniteNumber(s.click_duration_ms) || s.click_duration_ms <= 0)) return false;
  return true;
}

function isValidEffectPoint(value: unknown): value is EffectPoint {
  if (!isValidEffectEndpoint(value)) return false;
  const pt = value as Record<string, unknown>;
  if (pt.dwell_ms !== undefined && (!isFiniteNumber(pt.dwell_ms) || pt.dwell_ms < 0)) return false;
  return true;
}

function validateInterval(label: string, start: unknown, end: unknown): string | null {
  if (!isFiniteNumber(start) || start < 0) return `${label} has an invalid start_ms`;
  if (!isFiniteNumber(end) || end <= start) return `${label} must have end_ms > start_ms`;
  return null;
}

function validateSegments(label: string, segments: unknown): string | null {
  if (segments === undefined) return null;
  if (!Array.isArray(segments)) return `${label} segments must be an array`;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg || typeof seg !== 'object') return `${label} segment[${i}] must be an object`;
    const s = seg as Record<string, unknown>;
    const err = validateInterval(`${label} segment[${i}]`, s.start_ms, s.end_ms);
    if (err) return err;
  }
  return null;
}

function validateEffect(eff: unknown, index: number, visualIds: ReadonlySet<string>, effectIds: Set<string>): string | null {
  if (!eff || typeof eff !== 'object') return `Effect[${index}] must be an object`;
  const e = eff as Record<string, unknown>;
  if (!isNonEmptyString(e.id)) return `Effect[${index}] requires a non-empty string id`;
  if (effectIds.has(e.id)) return `Duplicate effect id "${e.id}"`;
  effectIds.add(e.id);
  const label = `Effect "${e.id}"`;
  const intervalErr = validateInterval(label, e.start_ms, e.end_ms);
  if (intervalErr) return intervalErr;
  if (e.visual !== undefined) {
    if (!isNonEmptyString(e.visual) || !visualIds.has(e.visual)) {
      return `${label} references missing visual "${String(e.visual)}"`;
    }
  }
  switch (e.kind) {
    case 'highlight':
      if (!isValidEffectTarget(e.target)) return `${label} (highlight) requires a valid target`;
      if (!isHexColor(e.color)) return `${label} (highlight) requires a #rrggbb hex color`;
      if (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1) return `${label} (highlight) requires opacity in [0, 1]`;
      if ('radius' in e && e.radius !== undefined) return `${label} (highlight) must use "corner_radius" instead of "radius"`;
      if (e.corner_radius !== undefined && (!isFiniteNumber(e.corner_radius) || e.corner_radius < 0)) {
        return `${label} (highlight) corner_radius must be >= 0`;
      }
      if (e.bottom_border !== undefined) {
        if (!isPlainObject(e.bottom_border)) return `${label} (highlight) bottom_border must be an object`;
        if (!isHexColor(e.bottom_border.color)) return `${label} (highlight) bottom_border.color must be a #rrggbb hex color`;
      }
      return null;
    case 'underline':
      if (!isValidEffectTarget(e.target)) return `${label} (underline) requires a valid target`;
      if (!isHexColor(e.color)) return `${label} (underline) requires a #rrggbb hex color`;
      if (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1) return `${label} (underline) requires opacity in [0, 1]`;
      if (!isFiniteNumber(e.width) || e.width <= 0) return `${label} (underline) requires width > 0`;
      return null;
    case 'spotlight':
      if (!Array.isArray(e.targets) || e.targets.length === 0 || !e.targets.every(isValidEffectTarget)) {
        return `${label} (spotlight) requires a non-empty targets array`;
      }
      if (e.color !== undefined && !isHexColor(e.color)) return `${label} (spotlight) color must be a #rrggbb hex color`;
      if (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1) return `${label} (spotlight) requires opacity in [0, 1]`;
      if ('radius' in e && e.radius !== undefined) return `${label} (spotlight) must use "corner_radius" instead of "radius"`;
      if (e.corner_radius !== undefined && (!isFiniteNumber(e.corner_radius) || e.corner_radius < 0)) {
        return `${label} (spotlight) corner_radius must be >= 0`;
      }
      return null;
    case 'laser':
      if (!Array.isArray(e.points) || e.points.length === 0 || !e.points.every(isValidEffectPoint)) {
        return `${label} (laser) requires a non-empty points array`;
      }
      if (!isHexColor(e.color)) return `${label} (laser) requires a #rrggbb hex color`;
      if (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1) return `${label} (laser) requires opacity in [0, 1]`;
      if (!isFiniteNumber(e.radius) || e.radius <= 0) return `${label} (laser) requires radius > 0`;
      return null;
    case 'arrow':
      if (!isValidEffectEndpoint(e.from)) return `${label} (arrow) requires a valid from endpoint`;
      if (!isValidEffectEndpoint(e.to)) return `${label} (arrow) requires a valid to endpoint`;
      if (!isHexColor(e.color)) return `${label} (arrow) requires a #rrggbb hex color`;
      if (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1) return `${label} (arrow) requires opacity in [0, 1]`;
      if (!isFiniteNumber(e.width) || e.width <= 0) return `${label} (arrow) requires width > 0`;
      if (e.draw_ms !== undefined && (!isFiniteNumber(e.draw_ms) || e.draw_ms < 0)) {
        return `${label} (arrow) draw_ms must be >= 0`;
      }
      if (e.flow !== undefined && !isValidArrowFlow(e.flow)) {
        return `${label} (arrow) flow must be a valid flow configuration`;
      }
      return null;
    case 'stamp':
      if (!isValidEffectTarget(e.target)) return `${label} (stamp) requires a valid target`;
      if (e.anchor !== undefined && !isValidAnchor(e.anchor)) return `${label} (stamp) has an unsupported anchor`;
      if (!isHexColor(e.color)) return `${label} (stamp) requires a #rrggbb hex color`;
      if (e.background !== undefined && !isHexColor(e.background)) return `${label} (stamp) background must be a #rrggbb hex color`;
      return null;
    case 'cursor':
      if (e.color !== undefined && !isHexColor(e.color)) return `${label} (cursor) color must be a #rrggbb hex color`;
      if (!Array.isArray(e.samples) || e.samples.length === 0) {
        return `${label} (cursor) requires a non-empty samples array`;
      }
      for (let i = 0; i < e.samples.length; i++) {
        if (!isValidCursorSample(e.samples[i])) {
          return `${label} (cursor) sample[${i}] requires at_ms >= 0 and a valid endpoint`;
        }
      }
      if (e.clicks !== undefined) {
        return `${label} (cursor) clicks[] is not supported; use click on samples[]`;
      }
      return null;
    case 'outline':
      if (!isValidEffectTarget(e.target)) return `${label} (outline) requires a valid target`;
      if (!isHexColor(e.color)) return `${label} (outline) requires a #rrggbb hex color`;
      if (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1) return `${label} (outline) requires opacity in [0, 1]`;
      if (!isFiniteNumber(e.width) || e.width <= 0) return `${label} (outline) requires width > 0`;
      if (e.style !== undefined && (typeof e.style !== 'string' || !VALID_OUTLINE_STYLES.has(e.style))) {
        return `${label} (outline) style must be solid, dashed, or brackets`;
      }
      if (e.shape !== undefined && (typeof e.shape !== 'string' || !VALID_OUTLINE_SHAPES.has(e.shape))) {
        return `${label} (outline) shape must be rounded-rect or ellipse`;
      }
      if ('radius' in e && e.radius !== undefined) {
        return `${label} (outline) must use "corner_radius" instead of "radius"`;
      }
      if (e.corner_radius !== undefined && (!isFiniteNumber(e.corner_radius) || e.corner_radius < 0)) {
        return `${label} (outline) corner_radius must be >= 0`;
      }
      if (e.draw_ms !== undefined && (!isFiniteNumber(e.draw_ms) || e.draw_ms < 0)) {
        return `${label} (outline) draw_ms must be >= 0`;
      }
      return null;
    case 'callout':
      if (!isValidEffectTarget(e.target)) return `${label} (callout) requires a valid target`;
      if (e.anchor !== undefined && !isValidAnchor(e.anchor)) return `${label} (callout) has an unsupported anchor`;
      if (!isNonEmptyString(e.title) && !isNonEmptyString(e.text)) {
        return `${label} (callout) requires a non-empty title or text`;
      }
      if (e.title !== undefined && !isNonEmptyString(e.title)) return `${label} (callout) title must be a non-empty string`;
      if (e.text !== undefined && !isNonEmptyString(e.text)) return `${label} (callout) text must be a non-empty string`;
      if (e.badge !== undefined && !isNonEmptyString(e.badge)) return `${label} (callout) badge must be a non-empty string`;
      if (e.placement !== undefined && (typeof e.placement !== 'string' || !VALID_CALLOUT_PLACEMENTS.has(e.placement))) {
        return `${label} (callout) placement must be auto, top, bottom, left, or right`;
      }
      if (e.offset !== undefined && (!isFiniteNumber(e.offset) || e.offset < 0)) {
        return `${label} (callout) offset must be >= 0`;
      }
      if (e.max_width !== undefined && (!isFiniteNumber(e.max_width) || e.max_width <= 0)) {
        return `${label} (callout) max_width must be > 0`;
      }
      if (e.color !== undefined && !isHexColor(e.color)) return `${label} (callout) color must be a #rrggbb hex color`;
      if (e.background !== undefined && !isHexColor(e.background)) return `${label} (callout) background must be a #rrggbb hex color`;
      if (e.opacity !== undefined && (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1)) {
        return `${label} (callout) opacity must be in [0, 1]`;
      }
      return null;
    case 'redact':
      if (!Array.isArray(e.targets) || e.targets.length === 0 || !e.targets.every(isValidEffectTarget)) {
        return `${label} (redact) requires a non-empty targets array`;
      }
      if (e.mode !== undefined && (typeof e.mode !== 'string' || !VALID_REDACT_MODES.has(e.mode))) {
        return `${label} (redact) mode must be blur, solid, or pattern`;
      }
      if (e.blur !== undefined && (!isFiniteNumber(e.blur) || e.blur <= 0)) {
        return `${label} (redact) blur must be > 0`;
      }
      if (e.color !== undefined && !isHexColor(e.color)) return `${label} (redact) color must be a #rrggbb hex color`;
      if ('radius' in e && e.radius !== undefined) {
        return `${label} (redact) must use "corner_radius" instead of "radius"`;
      }
      if (e.corner_radius !== undefined && (!isFiniteNumber(e.corner_radius) || e.corner_radius < 0)) {
        return `${label} (redact) corner_radius must be >= 0`;
      }
      if (e.opacity !== undefined && (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1)) {
        return `${label} (redact) opacity must be in [0, 1]`;
      }
      return null;
    case 'keys': {
      const hasKeys = e.keys !== undefined;
      const hasSteps = e.steps !== undefined;
      if (hasKeys === hasSteps) return `${label} (keys) requires either keys or steps (not both)`;
      if (hasKeys && !isNonEmptyStringArray(e.keys)) return `${label} (keys) keys must be a non-empty string array`;
      if (hasSteps && (!Array.isArray(e.steps) || e.steps.length === 0 || !e.steps.every(isValidKeysStep))) {
        return `${label} (keys) steps must be a non-empty array of valid key steps`;
      }
      if (e.label !== undefined && !isNonEmptyString(e.label)) return `${label} (keys) label must be a non-empty string`;
      if (e.target !== undefined && !isValidEffectTarget(e.target)) return `${label} (keys) target must be a valid EffectTarget`;
      if (e.anchor !== undefined && !isValidAnchor(e.anchor)) return `${label} (keys) has an unsupported anchor`;
      if (e.position !== undefined && (typeof e.position !== 'string' || !VALID_KEYS_POSITIONS.has(e.position))) {
        return `${label} (keys) has an unsupported position`;
      }
      if (e.color !== undefined && !isHexColor(e.color)) return `${label} (keys) color must be a #rrggbb hex color`;
      if (e.background !== undefined && !isHexColor(e.background)) return `${label} (keys) background must be a #rrggbb hex color`;
      if (e.opacity !== undefined && (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1)) {
        return `${label} (keys) opacity must be in [0, 1]`;
      }
      if (e.scale !== undefined && (!isFiniteNumber(e.scale) || e.scale <= 0)) {
        return `${label} (keys) scale must be > 0`;
      }
      return null;
    }
    case 'dimension': {
      const hasTarget = e.target !== undefined;
      const hasFrom = e.from !== undefined;
      const hasTo = e.to !== undefined;
      if (hasTarget) {
        if (hasFrom || hasTo) return `${label} (dimension) cannot combine target with from/to`;
        if (!isValidEffectTarget(e.target)) return `${label} (dimension) requires a valid target`;
      } else {
        if (!isValidEffectEndpoint(e.from) || !isValidEffectEndpoint(e.to)) {
          return `${label} (dimension) requires either target or valid from and to endpoints`;
        }
      }
      if (!isHexColor(e.color)) return `${label} (dimension) requires a #rrggbb hex color`;
      if (e.axis !== undefined && (typeof e.axis !== 'string' || !VALID_DIMENSION_AXES.has(e.axis))) {
        return `${label} (dimension) axis must be x or y`;
      }
      if (e.side !== undefined && (typeof e.side !== 'string' || !VALID_DIMENSION_SIDES.has(e.side))) {
        return `${label} (dimension) side must be top, bottom, left, or right`;
      }
      if (e.unit !== undefined && (typeof e.unit !== 'string' || !VALID_DIMENSION_UNITS.has(e.unit))) {
        return `${label} (dimension) unit must be px or percent`;
      }
      if (e.opacity !== undefined && (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1)) {
        return `${label} (dimension) opacity must be in [0, 1]`;
      }
      if (e.width !== undefined && (!isFiniteNumber(e.width) || e.width <= 0)) {
        return `${label} (dimension) width must be > 0`;
      }
      if (e.label !== undefined && !isNonEmptyString(e.label)) {
        return `${label} (dimension) label must be a non-empty string`;
      }
      if (e.guide_lines !== undefined && typeof e.guide_lines !== 'boolean') {
        return `${label} (dimension) guide_lines must be a boolean`;
      }
      if (e.offset !== undefined && (!isFiniteNumber(e.offset) || e.offset < 0)) {
        return `${label} (dimension) offset must be >= 0`;
      }
      return null;
    }
    case 'loupe': {
      const hasTarget = e.target !== undefined;
      const hasPoints = e.points !== undefined;
      if (hasTarget === hasPoints) return `${label} (loupe) requires either target or points (not both)`;
      if (hasTarget && !isValidEffectTarget(e.target)) return `${label} (loupe) requires a valid target`;
      if (hasPoints && (!Array.isArray(e.points) || e.points.length === 0 || !e.points.every(isValidEffectPoint))) {
        return `${label} (loupe) requires a non-empty points array`;
      }
      if (e.interpolation !== undefined && (typeof e.interpolation !== 'string' || !VALID_INTERPOLATIONS.has(e.interpolation))) {
        return `${label} (loupe) interpolation must be linear or smooth`;
      }
      if (!isFiniteNumber(e.zoom) || e.zoom < 1.1 || e.zoom > 10) {
        return `${label} (loupe) requires zoom in [1.1, 10]`;
      }
      if (e.radius !== undefined && (!isFiniteNumber(e.radius) || e.radius <= 0)) {
        return `${label} (loupe) radius must be > 0`;
      }
      if (e.size !== undefined) {
        if (!e.size || typeof e.size !== 'object' || Array.isArray(e.size)) return `${label} (loupe) size must be an object`;
        const sz = e.size as Record<string, unknown>;
        if (!isFiniteNumber(sz.width) || sz.width <= 0 || sz.width > 1 || !isFiniteNumber(sz.height) || sz.height <= 0 || sz.height > 1) {
          return `${label} (loupe) size width and height must be in (0, 1]`;
        }
      }
      if (e.shape !== undefined && (typeof e.shape !== 'string' || !VALID_LOUPE_SHAPES.has(e.shape))) {
        return `${label} (loupe) shape must be circle or rounded-rect`;
      }
      if (e.lens_offset !== undefined) {
        if (!e.lens_offset || typeof e.lens_offset !== 'object' || Array.isArray(e.lens_offset)) {
          return `${label} (loupe) lens_offset must be an object`;
        }
        const lo = e.lens_offset as Record<string, unknown>;
        if (!isFiniteNumber(lo.x) || lo.x < -1 || lo.x > 1 || !isFiniteNumber(lo.y) || lo.y < -1 || lo.y > 1) {
          return `${label} (loupe) lens_offset x and y must be in [-1, 1]`;
        }
      }
      if (e.border_color !== undefined && !isHexColor(e.border_color)) {
        return `${label} (loupe) border_color must be a #rrggbb hex color`;
      }
      if (e.border_width !== undefined && (!isFiniteNumber(e.border_width) || e.border_width <= 0)) {
        return `${label} (loupe) border_width must be > 0`;
      }
      if (e.opacity !== undefined && (!isFiniteNumber(e.opacity) || e.opacity < 0 || e.opacity > 1)) {
        return `${label} (loupe) opacity must be in [0, 1]`;
      }
      return null;
    }
    default:
      return `${label} has unsupported kind "${String(e.kind)}"`;
  }
}

const VALID_VISUAL_KINDS = new Set(['html', 'svg', 'image', 'video', 'webvideo']);
const VALID_INTERACTION_KINDS = new Set(['cta', 'hotspot', 'choice']);
const VALID_AUDIO_KINDS = new Set(['speech', 'sfx', 'music']);
const VALID_COMPANION_TABS = new Set(['transcript', 'chapters', 'notes', 'links']);
const VALID_ACTION_KEYS = new Set(['playback', 'seek', 'reveal', 'url']);
const VALID_COMPANION_TARGET_KEYS = new Set(['tab', 'chapter', 'note', 'link']);
const VALID_TRANSITION_KINDS = new Set([
  'fade',
  'scale',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'wipe-right',
  'wipe-left',
  'wipe-down',
  'wipe-up',
  'blur',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateMeta(label: string, value: unknown): string | null {
  if (value === undefined) return null;
  if (!isPlainObject(value)) return `${label} meta must be an object`;
  return null;
}

function validateTransition(label: string, value: unknown): string | null {
  if (value === undefined) return null;
  if (!isPlainObject(value)) return `${label} must be an object`;
  if ('type' in value && value.type !== undefined) {
    return `${label} must use "kind" instead of "type"`;
  }
  if (!isNonEmptyString(value.kind) || !VALID_TRANSITION_KINDS.has(value.kind)) {
    return `${label} has unsupported kind "${String(value.kind)}"`;
  }
  if (!isFiniteNumber(value.duration_ms) || value.duration_ms < 0) {
    return `${label} requires duration_ms >= 0`;
  }
  return null;
}

function validateCompanionTarget(
  label: string,
  value: Record<string, unknown>,
  options: {
    required: boolean;
    strictKeys?: boolean;
    chapterIds: ReadonlySet<string>;
    noteIds: ReadonlySet<string>;
    linkIds: ReadonlySet<string>;
  },
): string | null {
  if (options.strictKeys) {
    for (const key of Object.keys(value)) {
      if (!VALID_COMPANION_TARGET_KEYS.has(key)) {
        return `${label} has unknown field "${key}"`;
      }
    }
  }
  if ('snippet' in value && value.snippet !== undefined) {
    return `${label} must use "note" instead of "snippet"`;
  }
  const hasTab = value.tab !== undefined;
  const hasChapter = value.chapter !== undefined;
  const hasNote = value.note !== undefined;
  const hasLink = value.link !== undefined;
  const count = (hasTab ? 1 : 0) + (hasChapter ? 1 : 0) + (hasNote ? 1 : 0) + (hasLink ? 1 : 0);
  if (options.required && count !== 1) {
    return `${label} must specify exactly one of tab, chapter, note, or link`;
  }
  if (!options.required && count > 1) {
    return `${label} may specify at most one of tab, chapter, note, or link`;
  }
  if (hasTab && (!isNonEmptyString(value.tab) || !VALID_COMPANION_TABS.has(value.tab))) {
    return `${label} has invalid tab "${String(value.tab)}"`;
  }
  if (hasChapter && (!isNonEmptyString(value.chapter) || !options.chapterIds.has(value.chapter))) {
    return `${label} references missing chapter "${String(value.chapter)}"`;
  }
  if (hasNote && (!isNonEmptyString(value.note) || !options.noteIds.has(value.note))) {
    return `${label} references missing note "${String(value.note)}"`;
  }
  if (hasLink && (!isNonEmptyString(value.link) || !options.linkIds.has(value.link))) {
    return `${label} references missing link "${String(value.link)}"`;
  }
  return null;
}

function validateAction(
  label: string,
  value: unknown,
  chapterIds: ReadonlySet<string>,
  noteIds: ReadonlySet<string>,
  linkIds: ReadonlySet<string>,
): string | null {
  if (!isPlainObject(value)) return `${label} action must be an object`;
  const keys = Object.keys(value);
  if (keys.length === 0) return `${label} action must specify at least one property`;
  for (const key of keys) {
    if (!VALID_ACTION_KEYS.has(key)) {
      return `${label} action has unknown field "${key}"`;
    }
  }

  const hasPlayback = value.playback !== undefined;
  const hasSeek = value.seek !== undefined;
  const hasReveal = value.reveal !== undefined;
  const hasUrl = value.url !== undefined;

  if (hasPlayback) {
    if (value.playback !== 'resume' && value.playback !== 'pause') {
      return `${label} action playback must be "resume" or "pause"`;
    }
  }

  if (hasSeek) {
    if (!isPlainObject(value.seek)) return `${label} action seek must be an object`;
    const seekKeys = Object.keys(value.seek);
    for (const sk of seekKeys) {
      if (sk !== 'chapter' && sk !== 'at_ms') {
        return `${label} action seek has unknown field "${sk}"`;
      }
    }
    const hasChapter = value.seek.chapter !== undefined;
    const hasAtMs = value.seek.at_ms !== undefined;
    if ((hasChapter ? 1 : 0) + (hasAtMs ? 1 : 0) !== 1) {
      return `${label} action seek must specify exactly one of chapter or at_ms`;
    }
    if (hasChapter) {
      if (!isNonEmptyString(value.seek.chapter) || !chapterIds.has(value.seek.chapter)) {
        return `${label} action seek references missing chapter "${String(value.seek.chapter)}"`;
      }
    } else if (!isFiniteNumber(value.seek.at_ms) || value.seek.at_ms < 0) {
      return `${label} action seek requires at_ms >= 0`;
    }
  }

  if (hasReveal) {
    if (!isPlainObject(value.reveal)) return `${label} action reveal must be an object`;
    const revErr = validateCompanionTarget(`${label} action reveal`, value.reveal, {
      required: true,
      strictKeys: true,
      chapterIds,
      noteIds,
      linkIds,
    });
    if (revErr) return revErr;
  }

  if (hasUrl) {
    if (!isNonEmptyString(value.url)) {
      return `${label} action url must be a non-empty string`;
    }
    if (hasSeek) {
      return `${label} action may not combine url with seek`;
    }
    if (value.playback === 'resume') {
      return `${label} action may not combine url with playback "resume"`;
    }
  }

  return null;
}

export function validateWebVideoManifest(value: unknown): string | null {
  if (!isPlainObject(value)) return 'Manifest must be a JSON object';
  const candidate = value;
  if (candidate.$schema !== undefined && !isNonEmptyString(candidate.$schema)) {
    return 'Manifest $schema must be a non-empty string';
  }
  if (candidate.version !== 1) return 'Manifest version must be 1';
  if ('fonts' in candidate && candidate.fonts !== undefined) {
    return 'Manifest fonts is not supported';
  }
  if ('soundtrack' in candidate && candidate.soundtrack !== undefined) {
    return 'Manifest soundtrack is not supported; use audio[] with kind "music"';
  }
  if (candidate.background !== undefined && !isHexColor(candidate.background)) {
    return 'Manifest background must be a #rrggbb hex color';
  }
  if (candidate.accent !== undefined && !isHexColor(candidate.accent)) {
    return 'Manifest accent must be a #rrggbb hex color';
  }
  const rootMetaErr = validateMeta('Manifest', candidate.meta);
  if (rootMetaErr) return rootMetaErr;
  if (!Array.isArray(candidate.visuals)) return 'Manifest visuals must be an array';
  if (!isFiniteNumber(candidate.duration_ms) || candidate.duration_ms <= 0) {
    return 'Manifest duration_ms must be a positive number';
  }
  const durationMs = candidate.duration_ms;
  const vp = candidate.viewport as Record<string, unknown> | undefined;
  if (
    !isPlainObject(vp)
    || !isFiniteNumber(vp.width)
    || !isFiniteNumber(vp.height)
    || !Number.isInteger(vp.width)
    || !Number.isInteger(vp.height)
    || vp.width < 240
    || vp.width > 4320
    || vp.width % 2 !== 0
    || vp.height < 240
    || vp.height > 4320
    || vp.height % 2 !== 0
  ) {
    return 'Manifest viewport requires even integer width and height in [240, 4320]';
  }

  const byId = new Map<string, { space: string; parent?: string }>();
  for (let i = 0; i < candidate.visuals.length; i++) {
    const item = candidate.visuals[i];
    if (!isPlainObject(item)) return `Visual[${i}] must be an object`;
    const v = item;
    if (!isNonEmptyString(v.id)) return `Visual[${i}] requires a non-empty string id`;
    if (byId.has(v.id)) return `Duplicate visual id "${v.id}"`;
    if (!isNonEmptyString(v.kind) || !VALID_VISUAL_KINDS.has(v.kind)) {
      return `Visual "${v.id}" has unsupported kind "${String(v.kind)}"`;
    }
    const intervalErr = validateInterval(`Visual "${v.id}"`, v.start_ms, v.end_ms);
    if (intervalErr) return intervalErr;
    if ((v.end_ms as number) > durationMs) {
      return `Visual "${v.id}" end_ms cannot exceed manifest duration_ms`;
    }
    if (v.background !== undefined && !isHexColor(v.background)) {
      return `Visual "${v.id}" background must be a #rrggbb hex color`;
    }
    if ('radius' in v && v.radius !== undefined) {
      return `Visual "${v.id}" must use "corner_radius" instead of "radius"`;
    }
    if (v.corner_radius !== undefined && (!isFiniteNumber(v.corner_radius) || v.corner_radius < 0)) {
      return `Visual "${v.id}" corner_radius must be >= 0`;
    }
    if (v.motion !== undefined) {
      if (!isPlainObject(v.motion) || !Array.isArray(v.motion.keyframes) || v.motion.keyframes.length === 0) {
        return `Visual "${v.id}" motion requires a non-empty keyframes array`;
      }
      for (let k = 0; k < v.motion.keyframes.length; k++) {
        const kf = v.motion.keyframes[k];
        if (!isPlainObject(kf)) return `Visual "${v.id}" motion.keyframes[${k}] must be an object`;
        if ('radius' in kf && kf.radius !== undefined) {
          return `Visual "${v.id}" motion.keyframes[${k}] must use "corner_radius" instead of "radius"`;
        }
        if (kf.corner_radius !== undefined && (!isFiniteNumber(kf.corner_radius) || kf.corner_radius < 0)) {
          return `Visual "${v.id}" motion.keyframes[${k}] corner_radius must be >= 0`;
        }
      }
    }
    const enterErr = validateTransition(`Visual "${v.id}" enter`, v.enter);
    if (enterErr) return enterErr;
    const exitErr = validateTransition(`Visual "${v.id}" exit`, v.exit);
    if (exitErr) return exitErr;
    const metaErr = validateMeta(`Visual "${v.id}"`, v.meta);
    if (metaErr) return metaErr;
    if (v.kind === 'webvideo' && 'soundtrack' in v && v.soundtrack !== undefined) {
      return `Visual "${v.id}" must use "music" instead of "soundtrack"`;
    }
    if (v.kind === 'video' || v.kind === 'webvideo') {
      const segErr = validateSegments(`Visual "${v.id}"`, v.segments);
      if (segErr) return segErr;
    }
    if (v.kind === 'html' && v.media !== undefined) {
      if (!Array.isArray(v.media)) return `Visual "${v.id}" media must be an array`;
      for (let m = 0; m < v.media.length; m++) {
        const track = v.media[m] as Record<string, unknown> | null;
        if (!track || typeof track !== 'object') return `Visual "${v.id}" media[${m}] must be an object`;
        const segErr = validateSegments(`Visual "${v.id}" media[${m}]`, track.segments);
        if (segErr) return segErr;
      }
    }
    byId.set(v.id, {
      space: typeof v.space === 'string' ? v.space : 'stage',
      parent: typeof v.parent === 'string' ? v.parent : undefined,
    });
  }

  const visualIds = new Set(byId.keys());
  for (const [id, info] of byId) {
    if (!info.parent) continue;
    const visited = new Set<string>([id]);
    let curId: string | undefined = info.parent;
    while (curId) {
      if (visited.has(curId)) return `Visual parent cycle detected involving "${id}"`;
      visited.add(curId);
      const parentInfo = byId.get(curId);
      if (!parentInfo) return `Visual "${id}" references missing parent "${curId}"`;
      if (parentInfo.space !== info.space) {
        return `Visual "${id}" cannot parent to "${curId}" across different coordinate spaces`;
      }
      curId = parentInfo.parent;
    }
  }

  if (candidate.audio !== undefined) {
    if (!Array.isArray(candidate.audio)) return 'Manifest audio must be an array';
    const audioIds = new Set<string>();
    for (let i = 0; i < candidate.audio.length; i++) {
      const item = candidate.audio[i];
      if (!isPlainObject(item)) return `Audio[${i}] must be an object`;
      const a = item;
      if (!isNonEmptyString(a.id)) return `Audio[${i}] requires a non-empty string id`;
      if (audioIds.has(a.id)) return `Duplicate audio id "${a.id}"`;
      audioIds.add(a.id);
      if (!isNonEmptyString(a.src)) return `Audio "${a.id}" requires a non-empty src`;
      const kind = a.kind === undefined ? 'speech' : a.kind;
      if (!isNonEmptyString(kind) || !VALID_AUDIO_KINDS.has(kind)) {
        return `Audio "${a.id}" has unsupported kind "${String(a.kind)}"`;
      }
      if (a.duration_ms !== undefined && (!isFiniteNumber(a.duration_ms) || a.duration_ms <= 0)) {
        return `Audio "${a.id}" duration_ms must be > 0`;
      }
      if (a.loop !== undefined && typeof a.loop !== 'boolean') {
        return `Audio "${a.id}" loop must be a boolean`;
      }
      if (a.trim_start_ms !== undefined && (!isFiniteNumber(a.trim_start_ms) || a.trim_start_ms < 0)) {
        return `Audio "${a.id}" trim_start_ms must be >= 0`;
      }
      if (a.volume !== undefined && (!isFiniteNumber(a.volume) || a.volume < 0 || a.volume > 2)) {
        return `Audio "${a.id}" volume must be in [0, 2]`;
      }
      if (a.fade_in_ms !== undefined && (!isFiniteNumber(a.fade_in_ms) || a.fade_in_ms < 0)) {
        return `Audio "${a.id}" fade_in_ms must be >= 0`;
      }
      if (a.fade_out_ms !== undefined && (!isFiniteNumber(a.fade_out_ms) || a.fade_out_ms < 0)) {
        return `Audio "${a.id}" fade_out_ms must be >= 0`;
      }
      if (a.pan !== undefined && (!isFiniteNumber(a.pan) || a.pan < -1 || a.pan > 1)) {
        return `Audio "${a.id}" pan must be in [-1, 1]`;
      }
      if (a.gain !== undefined) {
        if (!Array.isArray(a.gain) || a.gain.length === 0) {
          return `Audio "${a.id}" gain must be a non-empty array`;
        }
        for (let g = 0; g < a.gain.length; g++) {
          const kf = a.gain[g];
          if (!isPlainObject(kf) || !isFiniteNumber(kf.at_ms) || kf.at_ms < 0 || !isFiniteNumber(kf.value) || kf.value < 0 || kf.value > 2) {
            return `Audio "${a.id}" gain[${g}] requires at_ms >= 0 and value in [0, 2]`;
          }
        }
      }
      if (kind === 'music') {
        if (a.end_ms === undefined && a.duration_ms === undefined) {
          return `Audio "${a.id}" (music) requires duration_ms when end_ms is omitted`;
        }
        const startMs = a.start_ms === undefined ? 0 : a.start_ms;
        const endMs = a.end_ms === undefined ? durationMs : a.end_ms;
        const intervalErr = validateInterval(`Audio "${a.id}"`, startMs, endMs);
        if (intervalErr) return intervalErr;
        if ((endMs as number) > durationMs) {
          return `Audio "${a.id}" end_ms cannot exceed manifest duration_ms`;
        }
        if (a.speaker !== undefined) {
          return `Audio "${a.id}" speaker is not valid on kind "music"`;
        }
        if (a.text !== undefined) {
          return `Audio "${a.id}" text is not valid on kind "music"`;
        }
        if (a.continue_on_pause !== undefined && typeof a.continue_on_pause !== 'boolean') {
          return `Audio "${a.id}" continue_on_pause must be a boolean`;
        }
        if (a.ducking !== undefined) {
          if (!isPlainObject(a.ducking)) return `Audio "${a.id}" ducking must be an object`;
          if (!isFiniteNumber(a.ducking.gain) || a.ducking.gain < 0 || a.ducking.gain > 1) {
            return `Audio "${a.id}" ducking.gain must be in [0, 1]`;
          }
          if (a.ducking.attack_ms !== undefined && (!isFiniteNumber(a.ducking.attack_ms) || a.ducking.attack_ms < 0)) {
            return `Audio "${a.id}" ducking.attack_ms must be >= 0`;
          }
          if (a.ducking.release_ms !== undefined && (!isFiniteNumber(a.ducking.release_ms) || a.ducking.release_ms < 0)) {
            return `Audio "${a.id}" ducking.release_ms must be >= 0`;
          }
        }
      } else {
        const intervalErr = validateInterval(`Audio "${a.id}"`, a.start_ms, a.end_ms);
        if (intervalErr) return intervalErr;
        if (a.ducking !== undefined) {
          return `Audio "${a.id}" ducking is only valid on kind "music"`;
        }
        if (a.continue_on_pause !== undefined) {
          return `Audio "${a.id}" continue_on_pause is only valid on kind "music"`;
        }
      }
    }
  }

  if (candidate.captions !== undefined) {
    if (!Array.isArray(candidate.captions)) return 'Manifest captions must be an array';
    for (let i = 0; i < candidate.captions.length; i++) {
      const item = candidate.captions[i];
      if (!isPlainObject(item)) return `Caption[${i}] must be an object`;
      const track = item;
      if (typeof track.lang !== 'string' || track.lang.length < 2) {
        return `Caption[${i}] requires lang with at least 2 characters`;
      }
      if (!isNonEmptyString(track.label)) {
        return `Caption[${i}] requires a non-empty label`;
      }
      if ('vtt' in track && track.vtt !== undefined) {
        return `Caption[${i}] must use "src" instead of "vtt"`;
      }
      const hasSrc = track.src !== undefined;
      const hasCues = track.cues !== undefined;
      if (!hasSrc && !hasCues) {
        return `Caption[${i}] requires at least one of src or cues`;
      }
      if (hasSrc && !isNonEmptyString(track.src)) {
        return `Caption[${i}] src must be a non-empty string`;
      }
      if (hasCues) {
        if (!Array.isArray(track.cues)) return `Caption[${i}] cues must be an array`;
        for (let c = 0; c < track.cues.length; c++) {
          const cue = track.cues[c];
          if (!isPlainObject(cue)) return `Caption[${i}] cue[${c}] must be an object`;
          if (cue.index !== undefined && (!Number.isInteger(cue.index) || (cue.index as number) < 1)) {
            return `Caption[${i}] cue[${c}] index must be an integer >= 1`;
          }
          const cueErr = validateInterval(`Caption[${i}] cue[${c}]`, cue.start_ms, cue.end_ms);
          if (cueErr) return cueErr;
          if (typeof cue.text !== 'string') {
            return `Caption[${i}] cue[${c}] requires a string text`;
          }
          if (cue.speaker !== undefined && typeof cue.speaker !== 'string') {
            return `Caption[${i}] cue[${c}] speaker must be a string`;
          }
        }
      }
    }
  }

  const chapterMap = new Map<string, { startMs: number; endMs: number }>();
  const noteIds = new Set<string>();
  const linkIds = new Set<string>();
  if (candidate.chapters !== undefined) {
    if (!Array.isArray(candidate.chapters)) return 'Manifest chapters must be an array';
    for (let i = 0; i < candidate.chapters.length; i++) {
      const item = candidate.chapters[i];
      if (!isPlainObject(item)) return `Chapter[${i}] must be an object`;
      const ch = item;
      if (!isNonEmptyString(ch.id)) return `Chapter[${i}] requires a non-empty string id`;
      if (chapterMap.has(ch.id)) return `Duplicate chapter id "${ch.id}"`;
      if (ch.index !== undefined && (!Number.isInteger(ch.index) || (ch.index as number) < 0)) {
        return `Chapter "${ch.id}" index must be an integer >= 0`;
      }
      const intervalErr = validateInterval(`Chapter "${ch.id}"`, ch.start_ms, ch.end_ms);
      if (intervalErr) return intervalErr;
      if ((ch.end_ms as number) > durationMs) {
        return `Chapter "${ch.id}" end_ms cannot exceed manifest duration_ms`;
      }
      const metaErr = validateMeta(`Chapter "${ch.id}"`, ch.meta);
      if (metaErr) return metaErr;
      chapterMap.set(ch.id, { startMs: ch.start_ms as number, endMs: ch.end_ms as number });

      if (ch.transcript !== undefined && !Array.isArray(ch.transcript)) {
        return `Chapter "${ch.id}" transcript must be an array`;
      }

      if ('snippets' in ch && ch.snippets !== undefined) {
        return `Chapter "${ch.id}" must use "notes" instead of "snippets"`;
      }

      if (ch.notes !== undefined) {
        if (!Array.isArray(ch.notes)) return `Chapter "${ch.id}" notes must be an array`;
        const allowedNoteKeys = new Set(['id', 'kind', 'label', 'language', 'text', 'copy_text']);
        for (let s = 0; s < ch.notes.length; s++) {
          const note = ch.notes[s];
          if (!isPlainObject(note)) return `Chapter "${ch.id}" note[${s}] must be an object`;
          for (const key of Object.keys(note)) {
            if (!allowedNoteKeys.has(key)) {
              return `Chapter "${ch.id}" note[${s}] has unknown field "${key}"`;
            }
          }
          if (note.id !== undefined) {
            if (!isNonEmptyString(note.id)) return `Chapter "${ch.id}" note[${s}] id must be a non-empty string`;
            if (noteIds.has(note.id)) return `Duplicate note id "${note.id}"`;
            noteIds.add(note.id);
          }
          if (note.label !== undefined && typeof note.label !== 'string') {
            return `Chapter "${ch.id}" note[${s}] label must be a string`;
          }
          if (note.copy_text !== undefined && typeof note.copy_text !== 'string') {
            return `Chapter "${ch.id}" note[${s}] copy_text must be a string`;
          }
          if (note.kind === 'note') {
            if (typeof note.text !== 'string') {
              return `Chapter "${ch.id}" note[${s}] kind "note" requires a string "text" field`;
            }
            if (note.language !== undefined) {
              return `Chapter "${ch.id}" note[${s}] kind "note" may not specify "language"`;
            }
          } else if (note.kind === 'code' || note.kind === 'terminal') {
            if (typeof note.text !== 'string') {
              return `Chapter "${ch.id}" note[${s}] kind "${note.kind}" requires a string "text" field`;
            }
            if (note.language !== undefined && typeof note.language !== 'string') {
              return `Chapter "${ch.id}" note[${s}] language must be a string`;
            }
          } else {
            return `Chapter "${ch.id}" note[${s}] has invalid kind "${String(note.kind)}"`;
          }
        }
      }

      if (ch.links !== undefined) {
        if (!Array.isArray(ch.links)) return `Chapter "${ch.id}" links must be an array`;
        for (let l = 0; l < ch.links.length; l++) {
          const link = ch.links[l];
          if (!isPlainObject(link)) return `Chapter "${ch.id}" link[${l}] must be an object`;
          if (link.id !== undefined) {
            if (!isNonEmptyString(link.id)) return `Chapter "${ch.id}" link[${l}] id must be a non-empty string`;
            if (linkIds.has(link.id)) return `Duplicate link id "${link.id}"`;
            linkIds.add(link.id);
          }
        }
      }
    }
  }
  const chapterIds = new Set(chapterMap.keys());

  if (candidate.cuts !== undefined) {
    if (!Array.isArray(candidate.cuts)) return 'Manifest cuts must be an array';
    const cutIds = new Set<string>();
    for (let i = 0; i < candidate.cuts.length; i++) {
      const item = candidate.cuts[i];
      if (!isPlainObject(item)) return `Cut[${i}] must be an object`;
      const cut = item;
      if (!isNonEmptyString(cut.id)) return `Cut[${i}] requires a non-empty string id`;
      if (cutIds.has(cut.id)) return `Duplicate cut id "${cut.id}"`;
      cutIds.add(cut.id);
      if ('chapters' in cut && cut.chapters !== undefined) {
        return `Cut "${cut.id}" must use "segments" instead of "chapters"`;
      }
      if (!Array.isArray(cut.segments) || cut.segments.length === 0) {
        return `Cut "${cut.id}" requires a non-empty segments array`;
      }
      let prevEndMs: number | undefined;
      for (let s = 0; s < cut.segments.length; s++) {
        const seg = cut.segments[s];
        if (!isPlainObject(seg)) return `Cut "${cut.id}" segment[${s}] must be an object`;
        const hasChapter = seg.chapter !== undefined;
        const hasStart = seg.start_ms !== undefined;
        const hasEnd = seg.end_ms !== undefined;
        let startMs: number;
        let endMs: number;
        if (hasChapter && !hasStart && !hasEnd) {
          if (!isNonEmptyString(seg.chapter) || !chapterMap.has(seg.chapter)) {
            return `Cut "${cut.id}" segment[${s}] references missing chapter "${String(seg.chapter)}"`;
          }
          const ch = chapterMap.get(seg.chapter)!;
          startMs = ch.startMs;
          endMs = ch.endMs;
          if (endMs > durationMs) {
            return `Cut "${cut.id}" segment[${s}] end_ms cannot exceed manifest duration_ms`;
          }
        } else if (!hasChapter && hasStart && hasEnd) {
          const segErr = validateInterval(`Cut "${cut.id}" segment[${s}]`, seg.start_ms, seg.end_ms);
          if (segErr) return segErr;
          startMs = seg.start_ms as number;
          endMs = seg.end_ms as number;
          if (endMs > durationMs) {
            return `Cut "${cut.id}" segment[${s}] end_ms cannot exceed manifest duration_ms`;
          }
        } else {
          return `Cut "${cut.id}" segment[${s}] must specify either chapter or both start_ms and end_ms`;
        }
        if (prevEndMs !== undefined && startMs < prevEndMs) {
          return `Cut "${cut.id}" segment[${s}] must be strictly chronological and non-overlapping`;
        }
        prevEndMs = endMs;
      }
    }
  }

  if (candidate.camera !== undefined) {
    if (!Array.isArray(candidate.camera)) return 'Manifest camera must be an array';
    const cameraIds = new Set<string>();
    for (let i = 0; i < candidate.camera.length; i++) {
      const item = candidate.camera[i];
      if (!isPlainObject(item)) return `Camera[${i}] must be an object`;
      const cam = item;
      if (!isNonEmptyString(cam.id)) return `Camera[${i}] requires a non-empty string id`;
      if (cameraIds.has(cam.id)) return `Duplicate camera id "${cam.id}"`;
      cameraIds.add(cam.id);
      const intervalErr = validateInterval(`Camera "${cam.id}"`, cam.start_ms, cam.end_ms);
      if (intervalErr) return intervalErr;
      if (cam.visual !== undefined && (!isNonEmptyString(cam.visual) || !visualIds.has(cam.visual))) {
        return `Camera "${cam.id}" references missing visual "${String(cam.visual)}"`;
      }
      if (cam.target !== undefined) {
        if (!isPlainObject(cam.target)) {
          return `Camera "${cam.id}" target must be an object with box`;
        }
        for (const key of Object.keys(cam.target)) {
          if (key !== 'box') {
            return `Camera "${cam.id}" target has unsupported field "${key}"`;
          }
        }
        if (!isNormalizedBox(cam.target.box)) {
          return `Camera "${cam.id}" target requires a valid box`;
        }
      }
    }
  }

  if (candidate.effects !== undefined) {
    if (!Array.isArray(candidate.effects)) return 'Manifest effects must be an array';
    const effectIds = new Set<string>();
    for (let i = 0; i < candidate.effects.length; i++) {
      const err = validateEffect(candidate.effects[i], i, visualIds, effectIds);
      if (err) return err;
    }
  }

  if (candidate.interactions !== undefined) {
    if (!Array.isArray(candidate.interactions)) return 'Manifest interactions must be an array';
    const interIds = new Set<string>();
    for (let i = 0; i < candidate.interactions.length; i++) {
      const item = candidate.interactions[i];
      if (!isPlainObject(item)) return `Interaction[${i}] must be an object`;
      const inter = item;
      if (!isNonEmptyString(inter.id)) return `Interaction[${i}] requires a non-empty string id`;
      if (interIds.has(inter.id)) return `Duplicate interaction id "${inter.id}"`;
      interIds.add(inter.id);
      if (!isNonEmptyString(inter.kind) || !VALID_INTERACTION_KINDS.has(inter.kind)) {
        return `Interaction "${inter.id}" has unsupported kind "${String(inter.kind)}"`;
      }
      const intervalErr = validateInterval(`Interaction "${inter.id}"`, inter.start_ms, inter.end_ms);
      if (intervalErr) return intervalErr;
      const metaErr = validateMeta(`Interaction "${inter.id}"`, inter.meta);
      if (metaErr) return metaErr;
      if (inter.visual !== undefined && (!isNonEmptyString(inter.visual) || !visualIds.has(inter.visual))) {
        return `Interaction "${inter.id}" references missing visual "${String(inter.visual)}"`;
      }
      if (inter.selector !== undefined || inter.text !== undefined || inter.occurrence !== undefined) {
        return `Interaction "${inter.id}" must use target instead of top-level selector, text, or occurrence`;
      }
      if (inter.point !== undefined) {
        if (
          !isPlainObject(inter.point)
          || !isFiniteNumber(inter.point.x)
          || !isFiniteNumber(inter.point.y)
          || inter.point.x < -1
          || inter.point.x > 2
          || inter.point.y < -1
          || inter.point.y > 2
        ) {
          return `Interaction "${inter.id}" has invalid point coordinates`;
        }
      }
      if (inter.kind !== 'hotspot') {
        if (inter.target !== undefined) {
          return `Interaction "${inter.id}" (${inter.kind}) must not specify target`;
        }
      } else if (inter.target !== undefined) {
        if (!isValidEffectTarget(inter.target)) {
          return `Interaction "${inter.id}" target must be a valid EffectTarget`;
        }
        if (inter.point !== undefined) {
          return `Interaction "${inter.id}" must not combine point with target`;
        }
        if ((inter.target.selector !== undefined || inter.target.text !== undefined) && inter.visual === undefined) {
          return `Interaction "${inter.id}" selector/text target requires visual`;
        }
      }
      if (inter.kind === 'choice') {
        if (inter.actions !== undefined || inter.action !== undefined) {
          return `Interaction "${inter.id}" (choice) must not specify top-level action`;
        }
        if (!Array.isArray(inter.choices) || inter.choices.length === 0) {
          return `Interaction "${inter.id}" (choice) requires a non-empty choices array`;
        }
        const choiceIds = new Set<string>();
        for (let c = 0; c < inter.choices.length; c++) {
          const choice = inter.choices[c];
          if (!isPlainObject(choice)) return `Interaction "${inter.id}" choice[${c}] must be an object`;
          if (!isNonEmptyString(choice.label)) return `Interaction "${inter.id}" choice[${c}] requires a non-empty label`;
          if (choice.id !== undefined) {
            if (!isNonEmptyString(choice.id)) return `Interaction "${inter.id}" choice[${c}] id must be a non-empty string`;
            if (choiceIds.has(choice.id)) return `Interaction "${inter.id}" has duplicate choice id "${choice.id}"`;
            choiceIds.add(choice.id);
          }
          if (choice.actions !== undefined) {
            return `Interaction "${inter.id}" choice[${c}] must use action instead of actions[]`;
          }
          if (choice.chapter !== undefined || choice.at_ms !== undefined || choice.url !== undefined) {
            return `Interaction "${inter.id}" choice[${c}] must use action instead of flat chapter/at_ms/url`;
          }
          const actionErr = validateAction(`Interaction "${inter.id}" choice[${c}]`, choice.action, chapterIds, noteIds, linkIds);
          if (actionErr) return actionErr;
        }
      } else {
        if (inter.choices !== undefined) {
          return `Interaction "${inter.id}" (${inter.kind}) must not specify choices`;
        }
        if (inter.actions !== undefined) {
          return `Interaction "${inter.id}" (${inter.kind}) must use action instead of actions[]`;
        }
        const actionErr = validateAction(`Interaction "${inter.id}"`, inter.action, chapterIds, noteIds, linkIds);
        if (actionErr) return actionErr;
      }
    }
  }

  if (candidate.companion !== undefined) {
    if (!isPlainObject(candidate.companion)) return 'Manifest companion must be an object';
    const comp = candidate.companion;
    if (comp.open !== undefined && typeof comp.open !== 'boolean') {
      return 'Manifest companion.open must be a boolean';
    }
    const compTargetErr = validateCompanionTarget('Manifest companion', comp, {
      required: false,
      chapterIds,
      noteIds,
      linkIds,
    });
    if (compTargetErr) return compTargetErr;
    if (comp.cues !== undefined) {
      if (!Array.isArray(comp.cues)) return 'Manifest companion.cues must be an array';
      for (let i = 0; i < comp.cues.length; i++) {
        const cue = comp.cues[i];
        if (!isPlainObject(cue)) return `Companion cue[${i}] must be an object`;
        if (!isFiniteNumber(cue.at_ms) || cue.at_ms < 0) return `Companion cue[${i}] requires at_ms >= 0`;
        const hasOpen = cue.open !== undefined;
        if (hasOpen && typeof cue.open !== 'boolean') {
          return `Companion cue[${i}] open must be a boolean`;
        }
        const hasTarget = cue.tab !== undefined || cue.chapter !== undefined || cue.note !== undefined || cue.link !== undefined;
        if (!hasOpen && !hasTarget) {
          return `Companion cue[${i}] must specify open or one of tab, chapter, note, or link`;
        }
        const cueTargetErr = validateCompanionTarget(`Companion cue[${i}]`, cue, {
          required: false,
          chapterIds,
          noteIds,
          linkIds,
        });
        if (cueTargetErr) return cueTargetErr;
      }
    }
  }

  return null;
}

export function isWebVideoManifest(value: unknown): value is WebVideoManifest {
  return validateWebVideoManifest(value) === null;
}
