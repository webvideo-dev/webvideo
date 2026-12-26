import type { BounceStageNode } from './audio-bounce.js';
import type {
  HtmlVisual,
  ImageVisual,
  NormalizedBox,
  SvgVisual,
  VideoVisual,
  WebVideoAction,
  WebVideoContextMessage,
  WebVideoEffect,
  WebVideoInteraction,
  WebVideoInteractionChoice,
  WebVideoManifest,
  WebVideoMeasuredGeometry,
  WebVideoStepMediaSync,
  WebVideoSubVisual,
} from './contracts.js';
import { isWebVideoManifest, validateWebVideoManifest } from './contracts.js';
import { findDisallowedManifestResource, resolveHttpUrl, resolveSameOriginHtmlUrl, safeHref } from './urls.js';
import {
  clamp,
  clipSpeechWindowsToCut,
  computeAudioClipBufferOffsetSec,
  computeCroppedMediaLayout,
  DEFAULT_MAX_NESTING_DEPTH,
  evaluateAudioClipGainSorted,
  evaluateVideoSegmentTimeSorted,
  findTriggeredInteractionPause,
  firstIncludedTimeForChapter,
  formatMaskCss,
  FULL_STAGE_BOX,
  getCutIntervalContaining,
  getCutTotalDuration,
  isIntervalActive,
  mapChildTimeToParent,
  projectBoxThroughVisualState,
  projectChildSpeechWindows,
  projectParentSpeechToChild,
  resolveCutIntervals,
  resolveSubVideoNesting,
  snapSourceTimeToCut,
  stageReferenceScale,
  validateVisualParentGraph,
  type CutInterval,
  type EvaluatedSubVideoClock,
  type SpeechWindow,
} from './motion.js';
import {
  evaluatePreparedCamera,
  evaluatePreparedHtmlStep,
  evaluatePreparedImageFrameUrl,
  evaluatePreparedMusicClipGain,
  evaluatePreparedMusicClipPauseGain,
  evaluatePreparedSubVideoClock,
  evaluatePreparedVideoSegment,
  evaluatePreparedVisualState,
  findChapterIndexAt,
  prepareTimeline,
  type PreparedAudioClip,
  type PreparedTimeline,
  type PreparedVisual,
} from './timeline.js';
import {
  computeStaticEffectsKey,
  createEffectRenderer,
  DEFAULT_EFFECT_THEME,
  invertVisualPoint,
  resolveRedactRects,
  type EffectTheme,
  type GeometryResolver,
  type LoupeSourceResolver,
  type ResolvedRedactRect,
} from './effects.js';
import type { StagePerfSnapshot } from './perf-hud.js';
import {
  areViewContextMessagesEqual,
  buildSanitizedShareUrl,
  buildViewContextMessage,
  eventPathElements,
  eventPathMatches,
  isAllowedMessageOrigin,
  isEditableOrModalEvent,
  normalizeShortcutKey,
  parseExpectedOrigin,
  parseViewApplied,
  parseViewGeometry,
  parseViewKey,
  parseViewNavigate,
  resolveHtmlPostMessageTarget,
  sanitizeManifestContextUrl,
  type HtmlMessageTargetResolution,
} from './bridge.js';

const INTERACTIVE_HTML_CLICK_SELECTOR = [
  'a[href]',
  'area[href]',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  'details',
  'audio',
  'video',
  'option',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[onclick]',
  '[tabindex]:not([tabindex="-1"])',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="searchbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
].join(', ');

function isInteractiveHtmlClickEvent(e: Event, win: Window, doc: Document): boolean {
  if (eventPathMatches(e, INTERACTIVE_HTML_CLICK_SELECTOR)) return true;
  const el = eventPathElements(e)[0] ?? null;
  if (el && el !== doc.body && el !== doc.documentElement && typeof win.getComputedStyle === 'function') {
    if (win.getComputedStyle(el).cursor === 'pointer') {
      const bodyCursor = doc.body ? win.getComputedStyle(doc.body).cursor : '';
      if (bodyCursor !== 'pointer') return true;
    }
  }
  return false;
}

interface LayerDomCache {
  display: string;
  zIndex: string;
  left: string;
  top: string;
  width: string;
  height: string;
  opacity: string;
  borderRadius: string;
  background: string;
  shadow: boolean;
  mixBlendMode: string;
  filter: string;
  backdropFilter: string;
  clipPath: string;
  maskImage: string;
  transform: string;
  innerLeft: string;
  innerTop: string;
  innerWidth: string;
  innerHeight: string;
  innerTransformOrigin: string;
  innerTransform: string;
  mediaCropKey: string;
  effZIndex: string;
  effLeft: string;
  effTop: string;
  effWidth: string;
  effHeight: string;
  effOpacity: string;
  effTransform: string;
  effClipPath: string;
  interactive: boolean;
  subLeft: string;
  subTop: string;
  appliedStaticVisualId?: string;
  appliedLayoutGen: number;
  lastWidthPx: number;
  lastHeightPx: number;
}

function createLayerDomCache(zIndex: number, effectZ: number): LayerDomCache {
  return {
    display: 'none',
    zIndex: String(zIndex),
    left: '',
    top: '',
    width: '',
    height: '',
    opacity: '',
    borderRadius: '',
    background: '',
    shadow: false,
    mixBlendMode: '',
    filter: '',
    backdropFilter: '',
    clipPath: '',
    maskImage: '',
    transform: '',
    innerLeft: '',
    innerTop: '',
    innerWidth: '',
    innerHeight: '',
    innerTransformOrigin: '',
    innerTransform: '',
    mediaCropKey: '',
    effZIndex: String(effectZ),
    effLeft: '',
    effTop: '',
    effWidth: '',
    effHeight: '',
    effOpacity: '',
    effTransform: '',
    effClipPath: '',
    interactive: false,
    subLeft: '',
    subTop: '',
    appliedStaticVisualId: undefined,
    appliedLayoutGen: -1,
    lastWidthPx: 0,
    lastHeightPx: 0,
  };
}

interface HtmlPoolEntry {
  src: string;
  expectedOrigin?: string;
  observedOpaqueOrigin?: boolean;
  iframe: HTMLIFrameElement;
  wrapper: HTMLDivElement;
  effectCanvas: HTMLCanvasElement;
  dom: LayerDomCache;
  effectCanvasDirty: boolean;
  effectCanvasVisible: boolean;
  effectStaticKey: string;
  loaded: boolean;
  ready: boolean;
  everApplied: boolean;
  appliedCount: number;
  loadWaiters: Array<() => void>;
  appliedWaiters: Array<() => void>;
  assignedVisualId?: string;
  lastView?: string | number;
  lastStep?: number | string;
  lastContext?: WebVideoContextMessage;
  measured: Map<string, WebVideoMeasuredGeometry>;
  frameListeners?: AbortController;
  suppressedBridgeKeys: Array<{ key: string; expiresAt: number }>;
}

interface VideoSeekGrace {
  targetSec: number;
  untilMs: number;
  allowDecodeDrop: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface VideoSeekRecovery {
  targetSec: number;
  attempts: number;
  mode: 'ready' | 'unbuffered' | 'reloading';
  holdPausedUntilSeeked: boolean;
  timer?: ReturnType<typeof setTimeout>;
  lastBufferedEndSec?: number;
}

interface MediaLayerEntry {
  prepared: PreparedVisual;
  visual: SvgVisual | ImageVisual | VideoVisual;
  wrapper: HTMLDivElement;
  inner: HTMLDivElement;
  el: HTMLImageElement | HTMLVideoElement;
  effectCanvas: HTMLCanvasElement;
  dom: LayerDomCache;
  effectCanvasDirty: boolean;
  effectCanvasVisible: boolean;
  effectStaticKey: string;
  lastFrameSrc?: string;
  lastHoldTargetSec?: number;
  lastMediaMuted?: boolean;
  lastMediaVolume?: number;
  lastMediaRate?: number;
  videoAbort?: AbortController;
  videoWaiting?: boolean;
  videoActivePlaying?: boolean;
  videoTargetSec?: number;
  videoError?: string;
  videoErrorRecoverableOnSeek?: boolean;
  pendingVideoSeekSec?: number;
  videoSeekTargetSec?: number;
  videoSeekGrace?: VideoSeekGrace;
  videoSeekRecovery?: VideoSeekRecovery;
  loupeSvgCanvas?: HTMLCanvasElement;
  loupeSvgSrc?: string;
}

interface SubVideoEntry {
  prepared: PreparedVisual;
  visual: WebVideoSubVisual;
  wrapper: HTMLDivElement;
  inner: HTMLDivElement;
  subStageEl: HTMLDivElement;
  effectCanvas: HTMLCanvasElement;
  dom: LayerDomCache;
  effectCanvasDirty: boolean;
  effectCanvasVisible: boolean;
  effectStaticKey: string;
  stage?: WebVideoStage;
  cutIntervals?: CutInterval[];
  childSpeech?: readonly SpeechWindow[];
  parentSpeech?: {
    external?: readonly SpeechWindow[];
    cutIntervals?: readonly CutInterval[];
    startMs: number;
    endMs: number;
    windows: readonly SpeechWindow[];
  };
  gainNode?: GainNode;
  targetGain: number;
  lastActive?: boolean;
  lastRenderedParentMs?: number;
  lastRenderedChildMs?: number;
  lastAudioParentMs?: number;
  lastAudioChildMs?: number;
  error?: string;
  loadPromise?: Promise<void>;
}

interface ActiveAudioSource {
  prepared: PreparedAudioClip;
  source: AudioBufferSourceNode;
  gain: GainNode;
  targetGain: number;
  playbackRate: number;
  panner?: StereoPannerNode;
  pausedContinue?: boolean;
  fadeIn?: { untilSec: number; targetGain: number };
}

interface FadingAudioSource {
  source: AudioBufferSourceNode;
  gain: GainNode;
  panner?: StereoPannerNode;
  timer?: ReturnType<typeof setTimeout>;
}

const MUSIC_RESUME_CROSSFADE_SEC = 0.15;
const CROSSFADE_SAMPLES = 32;

// AudioParam.value can still be approaching a previously scheduled target.
function syncClipParameters(ctx: AudioContext, active: ActiveAudioSource, rate: number, gain: number): void {
  if (active.playbackRate !== rate) {
    active.source.playbackRate.value = rate;
    active.playbackRate = rate;
  }
  if (active.fadeIn && !active.pausedContinue) {
    if (ctx.currentTime < active.fadeIn.untilSec) return;
    active.fadeIn = undefined;
  }
  if (active.targetGain === gain) return;
  // An interaction can pause during the fade. Schedule its gain after the curve.
  const at = Math.max(ctx.currentTime, active.fadeIn?.untilSec ?? 0);
  active.gain.gain.setTargetAtTime(gain, at, active.prepared.isMusic ? 0.03 : 0.015);
  active.targetGain = gain;
}

function syncChildGain(ctx: AudioContext, sub: SubVideoEntry, gain: number): void {
  if (sub.targetGain === gain) return;
  sub.gainNode?.gain.setTargetAtTime(gain, ctx.currentTime, 0.015);
  sub.targetGain = gain;
}

function buildEqualPowerFadeOut(fromGain: number): Float32Array {
  const curve = new Float32Array(CROSSFADE_SAMPLES);
  for (let i = 0; i < CROSSFADE_SAMPLES; i++) {
    const t = i / (CROSSFADE_SAMPLES - 1);
    curve[i] = Math.max(0, fromGain * Math.cos(t * Math.PI * 0.5));
  }
  return curve;
}

function buildEqualPowerFadeIn(toGain: number): Float32Array {
  const curve = new Float32Array(CROSSFADE_SAMPLES);
  for (let i = 0; i < CROSSFADE_SAMPLES; i++) {
    const t = i / (CROSSFADE_SAMPLES - 1);
    curve[i] = Math.max(0, toGain * Math.sin(t * Math.PI * 0.5));
  }
  return curve;
}

function stripRevealFromAction(action: WebVideoAction): WebVideoAction | undefined {
  if (action.reveal === undefined) return action;
  const { reveal: _ignored, ...rest } = action;
  return rest.playback !== undefined || rest.seek !== undefined || rest.url !== undefined ? rest : undefined;
}

function filterInteractionForSurface(
  inter: WebVideoInteraction,
  allowReveal: boolean,
): WebVideoInteraction | undefined {
  if (allowReveal) return inter;
  if (inter.kind === 'choice') {
    let changed = false;
    const usable: WebVideoInteractionChoice[] = [];
    for (const ch of inter.choices) {
      const filtered = stripRevealFromAction(ch.action);
      if (!filtered) {
        changed = true;
        continue;
      }
      if (filtered !== ch.action) {
        changed = true;
        usable.push({ ...ch, action: filtered });
      } else {
        usable.push(ch);
      }
    }
    if (usable.length === 0) return undefined;
    return changed ? { ...inter, choices: usable } : inter;
  }
  const filtered = stripRevealFromAction(inter.action);
  if (!filtered) return undefined;
  return filtered === inter.action ? inter : { ...inter, action: filtered };
}

export interface StageMediaError {
  visualId: string;
  src: string;
  message: string;
}

export function sanitizeMediaErrorUrl(rawSrc: string, manifestUrl?: URL): string {
  try {
    const resolved = manifestUrl ? new URL(rawSrc, manifestUrl) : new URL(rawSrc);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      if (resolved.protocol === 'data:' || resolved.protocol === 'javascript:') {
        return resolved.protocol;
      }
      resolved.username = '';
      resolved.password = '';
      resolved.search = '';
      resolved.hash = '';
      return resolved.href;
    }
    if (manifestUrl && resolved.origin === manifestUrl.origin && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawSrc)) {
      return rawSrc.split(/[?#]/, 1)[0] || rawSrc;
    }
    return `${resolved.origin}${resolved.pathname}`;
  } catch {
    return rawSrc.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@?#]+@/, '$1').split(/[?#]/, 1)[0] || rawSrc;
  }
}

export function formatVideoMediaError(
  error: { code?: number; message?: string } | null | undefined,
  visualId: string,
  rawSrc: string,
  manifestUrl?: URL,
): string {
  const displaySrc = sanitizeMediaErrorUrl(rawSrc, manifestUrl);
  const code = error?.code;
  const detail = typeof error?.message === 'string' && error.message.trim() ? ` (${error.message.trim()})` : '';
  switch (code) {
    case 1:
      return `Video "${visualId}" playback was aborted (${displaySrc}).`;
    case 2:
      return `Network error loading video "${visualId}" (${displaySrc}). Check HTTPS availability and HTTP Range support${detail}.`;
    case 3:
      return `Failed to decode video "${visualId}" (${displaySrc}). The file may be corrupted or use an unsupported codec${detail}.`;
    case 4:
      return `Could not load video "${visualId}" (${displaySrc}). The media file was not found, blocked, or uses an unsupported format${detail}.`;
    default:
      return `Failed to load video "${visualId}" (${displaySrc})${detail}.`;
  }
}

const VIDEO_END_EPSILON_SEC = 0.05;
const VIDEO_BUFFERED_EPSILON_SEC = 0.05;
const VIDEO_BUFFERED_SEEK_GRACE_MS = 100;
const VIDEO_SEEK_EPSILON_SEC = 0.005;
const VIDEO_READY_SEEK_STALL_MS = 450;
const VIDEO_RECOVERY_RETRY_MS = 650;
const VIDEO_RECOVERY_RELOAD_MS = 1500;
const VIDEO_UNBUFFERED_SEEK_STALL_MS = 5000;
const VIDEO_SEEK_NUDGE_SEC = 0.02;
const VIDEO_MAX_SEEK_RECOVERY_ATTEMPTS = 3;

function clampVideoTime(vid: HTMLVideoElement, targetSec: number): number {
  const safeTarget = Number.isFinite(targetSec) ? Math.max(0, targetSec) : 0;
  if (Number.isFinite(vid.duration) && vid.duration > 0) {
    return Math.min(safeTarget, Math.max(0, vid.duration - 0.01));
  }
  return safeTarget;
}

function getLastBufferedEndSec(vid: HTMLVideoElement): number {
  const ranges = vid.buffered;
  if (!ranges || ranges.length === 0) return 0;
  let maxEnd = 0;
  for (let i = 0; i < ranges.length; i++) {
    const end = ranges.end(i);
    if (Number.isFinite(end) && end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

function computeRecoveryNudgeSec(vid: HTMLVideoElement, targetSec: number): number {
  const maxSec = Number.isFinite(vid.duration) && vid.duration > 0
    ? Math.max(0, vid.duration - 0.01)
    : targetSec + VIDEO_SEEK_NUDGE_SEC;
  if (targetSec + VIDEO_SEEK_NUDGE_SEC <= maxSec) {
    return targetSec + VIDEO_SEEK_NUDGE_SEC;
  }
  return Math.max(0, targetSec - VIDEO_SEEK_NUDGE_SEC);
}

function formatSeekTimeLabel(sec: number): string {
  const totalSec = Math.max(0, Math.round(sec));
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function isVideoAtEnd(vid: HTMLVideoElement, targetSec?: number): boolean {
  if (Number.isFinite(vid.duration) && vid.duration > 0) {
    const endThreshold = Math.max(0, vid.duration - Math.min(VIDEO_END_EPSILON_SEC, vid.duration * 0.25));
    if (targetSec !== undefined && targetSec >= endThreshold) return true;
    if (!vid.seeking && vid.currentTime >= endThreshold) return true;
  }
  return !vid.seeking && vid.ended;
}

function isTimeBuffered(vid: HTMLVideoElement, targetSec: number): boolean {
  if (!Number.isFinite(targetSec) || targetSec < 0) return false;
  const ranges = vid.buffered;
  if (!ranges || ranges.length === 0) return false;
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (end <= start) continue;
    if (targetSec >= start - VIDEO_BUFFERED_EPSILON_SEC && end - targetSec >= VIDEO_BUFFERED_EPSILON_SEC) {
      return true;
    }
  }
  return false;
}

export type StagePauseReason = 'user' | 'interaction' | 'ended';

export interface WebVideoRuntimeContext {
  theme: 'dark' | 'light';
  accent?: string;
  captionsEnabled: boolean;
  reducedMotion: boolean;
  pageUrl?: string;
  runtimeOrigin?: string;
  defaultBundleUrl?: string;
  shareUrlDisabled?: boolean;
  rootCutId?: string;
  rootLang?: string;
}

export interface WebVideoStageHost {
  ensureAudioContext: () => AudioContext | undefined;
  getAudioContext?: () => AudioContext | undefined;
  getAudioDecodeContext?: () => BaseAudioContext | undefined;
  getActiveCutId?: () => string | undefined;
  getActiveCutIntervals?: () => readonly CutInterval[];
  getRuntimeContext?: () => WebVideoRuntimeContext;
  getDestinationNode: () => AudioNode | undefined;
  getAudioState: () => {
    elapsedMs: number;
    playing: boolean;
    rate: number;
    muted: boolean;
    volume: number;
    musicMuted: boolean;
    musicVolume: number;
  };
  onInteractionAction?: (
    inter: WebVideoInteraction,
    action: WebVideoAction,
    choice?: WebVideoInteractionChoice,
    handledByAnchor?: boolean,
  ) => boolean | void;
  onPauseRequest?: (pauseAtMs?: number) => void;
  onNavigate?: (targetMs: number) => void;
  onShortcutKey?: (key: string) => void;
  onHtmlStageClick?: () => void;
  onHtmlFramePointerDown?: () => void;
  onSubStageLoaded?: () => void;
  onAudioDecoded?: () => void;
  onVideoBufferingChange?: (buffering: boolean) => void;
  onMediaError?: (error: StageMediaError) => void;
}

export interface WebVideoStageOptions {
  manifest: WebVideoManifest;
  manifestUrl: URL;
  prepared?: PreparedTimeline;
  cacheBust?: string;
  proxyOrigin?: string;
  allowedOrigin?: string;
  stageEl: HTMLElement;
  stageGroup?: HTMLElement;
  frameGroup?: HTMLElement;
  stageEffectsCanvas?: HTMLCanvasElement;
  interactionsHost?: HTMLElement;
  ancestorUrls: ReadonlySet<string>;
  depth: number;
  maxDepth?: number;
  leafStage?: boolean;
  playMusic: boolean;
  allowReveal?: boolean;
  host: WebVideoStageHost;
}

export interface TriggeredPausesSnapshot {
  own: string[];
  children: Record<string, TriggeredPausesSnapshot>;
}

export interface StageInteractionPausePoint {
  readonly sourceMs: number;
  readonly triggered: TriggeredPausesSnapshot;
  readonly label?: string;
}

export interface PauseCandidate {
  pauseAtMs: number;
  markTriggered: () => void;
  commit: () => void;
}

export interface WebVideoStage {
  readonly manifest: WebVideoManifest;
  readonly manifestUrl: URL;
  readonly stageEl: HTMLElement;
  resize: (widthPx: number, heightPx: number) => boolean;
  renderFrame: (
    nowMs: number,
    isSeek: boolean,
    playing: boolean,
    playbackRate: number,
    muted: boolean,
    volume: number,
    settling?: boolean,
    holdEndMs?: number,
  ) => void;
  renderEffectsOnly: (nowMs: number) => void;
  syncAudio: (
    nowMs: number,
    playing: boolean,
    playbackRate: number,
    forceRestart: boolean,
    volumeScale?: number,
    mutedOverride?: boolean,
    pauseReason?: StagePauseReason,
    externalSpeechWindows?: readonly SpeechWindow[],
  ) => void;
  stopAllAudio: (preserveEndedPause?: boolean) => void;
  stopNonContinuingAudio: () => void;
  suspendMedia: () => void;
  preloadAudio: (decode?: boolean, priorityMs?: number, playbackRate?: number) => Promise<void>;
  prepareAudioForPlay: (atMs: number, playbackRate?: number) => Promise<void>;
  maintainAudioWindow: (atMs: number, playing: boolean, playbackRate?: number, force?: boolean) => void;
  evictAllUnusedAudio: () => void;
  isAudioReady: (atMs?: number) => boolean;
  isVideoBuffering: () => boolean;
  holdForBuffering: () => void;
  hasAudibleMusic: () => boolean;
  handleWindowMessage: (event: MessageEvent) => boolean;
  syncHtmlContext: () => void;
  getProjectedSpeechWindows: () => readonly SpeechWindow[];
  flushInteractionPauseBefore: (endExclusiveMs: number, startMsOverride?: number, includeStartOverride?: boolean) => number | undefined;
  findEarliestInteractionPause: (limitMs: number, startMsOverride?: number, includeStartOverride?: boolean) => PauseCandidate | undefined;
  collectInteractionPausePoints: () => StageInteractionPausePoint[];
  setInteractionClock: (ms: number, includeStart?: boolean) => void;
  getTriggeredPauses: () => TriggeredPausesSnapshot;
  restoreTriggeredPauses: (snapshot: TriggeredPausesSnapshot) => void;
  resetInteractionPauses: () => void;
  resetInteractionClock: () => void;
  getPerfStats: () => StagePerfSnapshot;
  settleFrame: (nowMs: number, timeoutMs?: number, holdEndMs?: number) => Promise<void>;
  getBounceStageNode: () => Promise<BounceStageNode>;
  destroy: () => void;
}

export function createWebVideoStage(options: WebVideoStageOptions): WebVideoStage {
  const {
    manifest,
    manifestUrl,
    stageEl,
    ancestorUrls,
    depth,
    playMusic,
    host,
  } = options;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_NESTING_DEPTH;
  const leafStage = Boolean(options.leafStage);
  const omittedVisualIds = leafStage
    ? new Set((manifest.visuals ?? []).filter(v => v.kind === 'webvideo').map(v => v.id))
    : undefined;
  const allowReveal = depth === 0 && (options.allowReveal ?? true);
  const surfaceInteractions: WebVideoInteraction[] = [];
  for (const inter of manifest.interactions ?? []) {
    if (inter.visual && omittedVisualIds?.has(inter.visual)) continue;
    const filtered = filterInteractionForSurface(inter, allowReveal);
    if (filtered) surfaceInteractions.push(filtered);
  }
  const activeInteractions: WebVideoInteraction[] = [];
  let activeFromMs = 0;
  let activeUntilMs = 0;
  let activeHoldEndMs: number | undefined;

  const stageGroup = options.stageGroup ?? (() => {
    const el = document.createElement('div');
    el.className = 'wv-stage-group';
    stageEl.appendChild(el);
    return el;
  })();
  const stageEffectsCanvas = options.stageEffectsCanvas ?? (() => {
    const el = document.createElement('canvas');
    el.className = 'wv-stage-effects';
    stageGroup.appendChild(el);
    return el;
  })();
  const frameGroup = options.frameGroup ?? (() => {
    const el = document.createElement('div');
    el.className = 'wv-frame-group';
    stageEl.appendChild(el);
    return el;
  })();
  const interactionsHost = options.interactionsHost ?? (() => {
    const el = document.createElement('div');
    el.className = 'wv-interactions';
    stageEl.appendChild(el);
    return el;
  })();

  let destroyed = false;
  let lastReportedVideoBuffering = false;
  let stagePxW = manifest.viewport.width;
  let stagePxH = manifest.viewport.height;
  let lastRenderedNowMs = 0;
  let lastRenderedHoldEndMs: number | undefined;
  let lastRenderedRate = 1;
  let lastRenderedMuted = false;
  let lastRenderedVolume = 1;
  let lastInteractionPlayMs: number | undefined;
  let includeInteractionStartNext = false;
  const timeline = options.prepared ?? prepareTimeline(manifest, manifestUrl);
  const stackOrder = timeline.stackOrder;
  const effectRenderer = createEffectRenderer();
  stageEffectsCanvas.style.zIndex = String(stackOrder.stageEffectsZ);
  stageGroup.style.transformOrigin = '50% 50%';
  stageGroup.style.transform = '';
  let lastStageTransform = '';
  let stageEffectsDirty = false;
  let stageEffectsVisible = false;
  let stageEffectsStaticKey = '';
  let effectRepaints = 0;
  let geomVersion = 0;
  stageEffectsCanvas.style.display = 'none';

  const htmlPool: HtmlPoolEntry[] = [];
  const mediaLayers = new Map<string, MediaLayerEntry>();
  const subVideos = new Map<string, SubVideoEntry>();
  let projectedSpeech: readonly SpeechWindow[] | undefined;
  let mixedSpeech: { external: readonly SpeechWindow[]; windows: readonly SpeechWindow[] } | undefined;
  const imageCache = new Map<string, HTMLImageElement>();
  const visualsById = timeline.rawVisualsById;
  const visualsWithEffects = timeline.visualsWithEffects;
  const triggeredPauses = new Set<string>();
  const renderedInteractions = new Map<string, {
    wrap: HTMLElement;
    isAttached: boolean;
    kind: WebVideoInteraction['kind'];
    labelEl?: HTMLElement;
    lastStyleKey: string;
  }>();
  let lastCam = { scale: 1, tx: 0, ty: 0 };

  const audioBufferCache = new Map<string, AudioBuffer>();
  const failedAudioUrls = new Set<string>();
  const rawAudioCache = new Map<string, ArrayBuffer>();
  const pendingAudioFetches = new Map<string, Promise<ArrayBuffer | undefined>>();
  const pendingAudioDecodes = new Map<string, Promise<void>>();
  const activeAudioSources = new Map<string, ActiveAudioSource>();
  const endedDuringPauseIds = new Set<string>();
  const endedPlaybackIds = new Set<string>();
  const fadingAudioSources = new Set<FadingAudioSource>();
  let measureSeq = 0;
  let layoutGen = 0;
  const pendingMeasureVisual = new Map<string, {
    entry: HtmlPoolEntry;
    visualId: string;
    view?: string | number;
    step?: number | string;
    layoutGen: number;
    targetIds: Set<string>;
  }>();

  function retirePendingMeasurements(entry?: HtmlPoolEntry): void {
    if (!entry) {
      pendingMeasureVisual.clear();
      return;
    }
    for (const [reqId, pending] of pendingMeasureVisual.entries()) {
      if (pending.entry === entry) pendingMeasureVisual.delete(reqId);
    }
  }

  const cacheBust = options.cacheBust;
  const allowedOrigin = options.allowedOrigin;
  const withCacheBust = (href: string): string => {
    if (!cacheBust) return href;
    try {
      const u = new URL(href);
      if (u.origin !== manifestUrl.origin) return href;
      u.searchParams.set('_wv_rev', cacheBust);
      return u.href;
    } catch {
      return href;
    }
  };
  const assetUrl = (rel: string): string => {
    const resolved = resolveHttpUrl(rel, manifestUrl, allowedOrigin);
    return resolved ? withCacheBust(resolved.href) : '';
  };
  const allowedProxyOrigin = (
    !allowedOrigin
    && options.proxyOrigin
    && typeof window !== 'undefined'
    && manifestUrl.origin === window.location.origin
  ) ? options.proxyOrigin : undefined;
  const htmlViewUrl = (rel: string): string | undefined => {
    const resolved = resolveSameOriginHtmlUrl(rel, manifestUrl, allowedProxyOrigin);
    if (!resolved) return undefined;
    if (allowedOrigin && resolved.origin !== allowedOrigin) return undefined;
    return withCacheBust(resolved.href);
  };

  function createLayerDom(space: 'stage' | 'frame', wrapperZ: number, effectZ: number): { wrapper: HTMLDivElement; effectCanvas: HTMLCanvasElement } {
    const wrapper = document.createElement('div');
    wrapper.className = 'wv-layer';
    wrapper.style.zIndex = String(wrapperZ);
    wrapper.style.display = 'none';
    const effectCanvas = document.createElement('canvas');
    effectCanvas.className = 'wv-effect-canvas';
    effectCanvas.width = 1;
    effectCanvas.height = 1;
    effectCanvas.style.zIndex = String(effectZ);
    effectCanvas.style.display = 'none';
    const parent = space === 'frame' ? frameGroup : stageGroup;
    parent.appendChild(wrapper);
    parent.appendChild(effectCanvas);
    return { wrapper, effectCanvas };
  }

  function getEndBoundaryMs(): number {
    const cuts = host.getActiveCutIntervals?.();
    if (cuts && cuts.length > 0) {
      return Math.min(manifest.duration_ms, cuts[cuts.length - 1].endMs);
    }
    return manifest.duration_ms;
  }

  function resolveVisualTime(
    rawNowMs: number,
    holdEndOverride?: number,
  ): { nowMs: number; holdEndMs: number | undefined } {
    const endBoundary = getEndBoundaryMs();
    if (endBoundary > 0 && rawNowMs >= endBoundary) {
      return { nowMs: endBoundary, holdEndMs: endBoundary };
    }
    const nowMs = Math.max(0, rawNowMs);
    if (holdEndOverride !== undefined && holdEndOverride > 0 && nowMs === holdEndOverride) {
      return { nowMs, holdEndMs: holdEndOverride };
    }
    return { nowMs, holdEndMs: undefined };
  }

  function resolveChapterIdAt(visualNowMs: number, holdEndMs?: number): string | undefined {
    const idx = findChapterIndexAt(timeline.chapters, visualNowMs, holdEndMs);
    if (idx < 0) return undefined;
    const ch = timeline.chapters[idx];
    return isIntervalActive(ch.start_ms, ch.end_ms, visualNowMs, holdEndMs) ? ch.id : undefined;
  }

  function currentVisualTime(): { nowMs: number; holdEndMs: number | undefined } {
    return resolveVisualTime(lastRenderedNowMs, lastRenderedHoldEndMs);
  }

  function isOpaqueHtmlEntry(entry: HtmlPoolEntry): boolean {
    if (entry.observedOpaqueOrigin) return true;
    if (typeof window !== 'undefined' && window.origin === 'null') return true;
    const iframe = entry.iframe;
    if (iframe.hasAttribute('sandbox') && !iframe.sandbox.contains('allow-same-origin')) {
      return true;
    }
    return false;
  }

  function resolveHtmlMessageTarget(entry: HtmlPoolEntry): HtmlMessageTargetResolution {
    return resolveHtmlPostMessageTarget({
      expectedOrigin: entry.expectedOrigin,
      opaque: isOpaqueHtmlEntry(entry),
    });
  }

  function postToHtmlEntry(entry: HtmlPoolEntry, payload: unknown): HtmlMessageTargetResolution {
    const delivery = resolveHtmlMessageTarget(entry);
    entry.iframe.contentWindow?.postMessage(payload, delivery.targetOrigin);
    return delivery;
  }

  function syncHtmlEntryContext(
    entry: HtmlPoolEntry,
    chapterId: string | undefined,
    force = false,
  ): void {
    if (destroyed || (!entry.loaded && !entry.ready) || !entry.assignedVisualId) return;
    const delivery = resolveHtmlMessageTarget(entry);
    if (!delivery.isOpaque && !entry.expectedOrigin) return;
    const runtimeCtx = host.getRuntimeContext?.();
    const cutId = host.getActiveCutId?.();
    const cutIntervals = host.getActiveCutIntervals?.() ?? [];
    const cutDurationMs = cutId && cutIntervals.length > 0
      ? getCutTotalDuration(cutIntervals)
      : undefined;
    const nextContext = buildViewContextMessage({
      lang: manifest.lang,
      durationMs: manifest.duration_ms,
      cutDurationMs,
      chapterId,
      cutId,
      theme: runtimeCtx?.theme ?? 'dark',
      accent: runtimeCtx?.accent,
      captionsEnabled: runtimeCtx?.captionsEnabled ?? false,
      reducedMotion: runtimeCtx?.reducedMotion ?? false,
      interactive: entry.dom.interactive,
      nested: depth > 0,
      manifestUrl: delivery.isWildcard
        ? undefined
        : sanitizeManifestContextUrl(manifestUrl.href, entry.expectedOrigin),
      shareUrl: delivery.isWildcard
        ? undefined
        : buildSanitizedShareUrl(runtimeCtx?.pageUrl, entry.expectedOrigin, {
            cutId: runtimeCtx?.rootCutId,
            lang: runtimeCtx?.rootLang,
            disabled: runtimeCtx?.shareUrlDisabled,
            runtimeOrigin: runtimeCtx?.runtimeOrigin,
            defaultBundleUrl: runtimeCtx?.defaultBundleUrl,
          }),
    });
    if (!force && areViewContextMessagesEqual(entry.lastContext, nextContext)) return;
    entry.lastContext = nextContext;
    entry.iframe.contentWindow?.postMessage(nextContext, delivery.targetOrigin);
  }

  const hasThemeAwareEffects = (manifest.effects ?? []).some(e => e.kind === 'callout' || e.kind === 'keys');
  const hasLoupeEffects = (manifest.effects ?? []).some(e => e.kind === 'loupe');

  function syncHtmlContext(): void {
    if (destroyed) return;
    const vt = currentVisualTime();
    const chapterId = resolveChapterIdAt(vt.nowMs, vt.holdEndMs);
    for (const entry of htmlPool) {
      if (entry.assignedVisualId && (entry.loaded || entry.ready)) {
        syncHtmlEntryContext(entry, chapterId, false);
      }
    }
    if (hasThemeAwareEffects) renderEffectsOnly(vt.nowMs, vt.holdEndMs);
    for (const sub of subVideos.values()) {
      if (sub.lastActive) sub.stage?.syncHtmlContext();
    }
  }

  function requestHtmlMeasurements(entry: HtmlPoolEntry, visualId: string, force = false): void {
    const allTargets = timeline.measureTargetsByVisual.get(visualId);
    if (!allTargets || allTargets.length === 0) return;
    const delivery = resolveHtmlMessageTarget(entry);
    const allowedTargets = delivery.isWildcard
      ? allTargets.filter(t => !t.redact)
      : allTargets;
    if (allowedTargets.length === 0) {
      if (force) retirePendingMeasurements(entry);
      return;
    }
    for (const [reqId, pending] of pendingMeasureVisual.entries()) {
      if (pending.entry !== entry) continue;
      if (
        !force
        && pending.visualId === visualId
        && pending.view === entry.lastView
        && pending.step === entry.lastStep
        && pending.layoutGen === layoutGen
      ) {
        // Coalesce while an identical assignment and layout already has an in-flight measurement
        return;
      }
      pendingMeasureVisual.delete(reqId);
    }
    const requestId = `m-${depth}-${++measureSeq}`;
    pendingMeasureVisual.set(requestId, {
      entry,
      visualId,
      view: entry.lastView,
      step: entry.lastStep,
      layoutGen,
      targetIds: new Set(allowedTargets.map(t => t.id)),
    });
    entry.iframe.contentWindow?.postMessage({
      type: 'webvideo:measure',
      requestId,
      view: entry.lastView,
      step: entry.lastStep,
      targets: allowedTargets.map(({ id, target }) => ({ id, target })),
    }, delivery.targetOrigin);
  }

  async function loadSubVideo(sub: SubVideoEntry): Promise<void> {
    const v = sub.visual;
    try {
      let childUrl = resolveHttpUrl(v.src, manifestUrl, allowedOrigin);
      if (!childUrl) throw new Error(`Unsupported nested WebVideo URL: ${v.src}`);
      const nextAncestors = new Set(ancestorUrls);
      let nesting = resolveSubVideoNesting(childUrl.href, ancestorUrls, depth + 1, maxDepth);
      let canonical = nesting.canonicalUrl;
      let leafCycle = nesting.leafCycle;
      nextAncestors.add(canonical);
      const stripCacheBust = (u: URL): URL => {
        if (!cacheBust) return u;
        const clean = new URL(u.href);
        clean.searchParams.delete('_wv_rev');
        return clean;
      };
      const fetchInit: RequestInit = {
        ...(cacheBust ? { cache: 'no-store' } : {}),
        ...(allowedOrigin ? { redirect: 'manual' } : {}),
      };
      const res = await fetch(withCacheBust(childUrl.href), fetchInit);
      if (allowedOrigin && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))) {
        throw new Error(`Redirected nested WebVideo URL is not allowed: ${childUrl.href}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${childUrl.href}`);
      if (res.url) {
        const resolvedFinal = resolveHttpUrl(res.url, childUrl, allowedOrigin);
        if (!resolvedFinal) throw new Error(`Unsupported redirected nested WebVideo URL: ${res.url}`);
        childUrl = stripCacheBust(resolvedFinal);
        nesting = resolveSubVideoNesting(childUrl.href, ancestorUrls, depth + 1, maxDepth);
        canonical = nesting.canonicalUrl;
        leafCycle = leafCycle || nesting.leafCycle;
        nextAncestors.add(canonical);
      }
      const data: unknown = await res.json();
      const validationErr = validateWebVideoManifest(data);
      if (validationErr || !isWebVideoManifest(data)) {
        throw new Error(`Nested manifest "${childUrl.href}" is invalid: ${validationErr ?? 'failed validation'}`);
      }
      let childManifest: WebVideoManifest = data;
      if (v.lang && childManifest.locales && v.lang.toLowerCase() !== (childManifest.lang ?? '').toLowerCase()) {
        const loc = childManifest.locales.find(l => l.lang.toLowerCase() === v.lang!.toLowerCase());
        if (loc) {
          const nextChildUrl = resolveHttpUrl(loc.src, childUrl, allowedOrigin);
          if (!nextChildUrl) throw new Error(`Unsupported nested locale URL: ${loc.src}`);
          childUrl = nextChildUrl;
          nesting = resolveSubVideoNesting(childUrl.href, ancestorUrls, depth + 1, maxDepth);
          canonical = nesting.canonicalUrl;
          leafCycle = leafCycle || nesting.leafCycle;
          nextAncestors.add(canonical);
          const locRes = await fetch(withCacheBust(childUrl.href), fetchInit);
          if (allowedOrigin && (locRes.type === 'opaqueredirect' || (locRes.status >= 300 && locRes.status < 400))) {
            throw new Error(`Redirected nested locale URL is not allowed: ${childUrl.href}`);
          }
          if (!locRes.ok) throw new Error(`HTTP ${locRes.status} loading ${childUrl.href}`);
          if (locRes.url) {
            const resolvedLocFinal = resolveHttpUrl(locRes.url, childUrl, allowedOrigin);
            if (!resolvedLocFinal) throw new Error(`Unsupported redirected nested locale URL: ${locRes.url}`);
            childUrl = stripCacheBust(resolvedLocFinal);
            nesting = resolveSubVideoNesting(childUrl.href, ancestorUrls, depth + 1, maxDepth);
            canonical = nesting.canonicalUrl;
            leafCycle = leafCycle || nesting.leafCycle;
            nextAncestors.add(canonical);
          }
          const locData: unknown = await locRes.json();
          const locErr = validateWebVideoManifest(locData);
          if (locErr || !isWebVideoManifest(locData)) {
            throw new Error(`Nested localized manifest "${childUrl.href}" is invalid: ${locErr ?? 'failed validation'}`);
          }
          childManifest = locData;
        }
      }
      if (allowedOrigin) {
        const badRes = findDisallowedManifestResource(childManifest, childUrl, allowedOrigin);
        if (badRes) {
          throw new Error(`Cross-origin resource "${badRes.ref}" (${badRes.field}) is not allowed in nested manifest`);
        }
      }
      validateVisualParentGraph(childManifest.visuals);
      if (destroyed) return;

      const childCut = v.cut ? childManifest.cuts?.find(c => c.id === v.cut) : undefined;
      sub.cutIntervals = childCut ? resolveCutIntervals(childManifest.chapters, childCut) : undefined;

      const childStage = createWebVideoStage({
        manifest: childManifest,
        manifestUrl: childUrl,
        cacheBust,
        proxyOrigin: allowedProxyOrigin,
        allowedOrigin,
        stageEl: sub.subStageEl,
        ancestorUrls: nextAncestors,
        depth: depth + 1,
        maxDepth,
        leafStage: leafCycle,
        playMusic: Boolean(v.music),
        host: {
          ensureAudioContext: host.ensureAudioContext,
          getAudioContext: host.getAudioContext,
          getAudioDecodeContext: host.getAudioDecodeContext,
          getDestinationNode: () => {
            const ctx = host.ensureAudioContext();
            const parentDest = host.getDestinationNode();
            if (!ctx || !parentDest) return undefined;
            if (!sub.gainNode) {
              sub.gainNode = ctx.createGain();
              sub.gainNode.gain.value = sub.targetGain;
              sub.gainNode.connect(parentDest);
            }
            return sub.gainNode;
          },
          getAudioState: host.getAudioState,
          onInteractionAction: (inter, action, choice, handledByAnchor) => {
            const effectiveAction = choice?.action ?? action;
            const resolveChildChapterMs = (id: string): number | undefined => {
              const ch = (childManifest.chapters ?? []).find(c => c.id === id);
              if (ch) {
                return sub.cutIntervals && sub.cutIntervals.length > 0
                  ? firstIncludedTimeForChapter(sub.cutIntervals, ch)
                  : ch.start_ms;
              }
              const vis = childManifest.visuals.find(item => item.id === id);
              return vis?.start_ms;
            };
            const mapChildAction = (act: WebVideoAction): WebVideoAction | undefined => {
              const mapped: WebVideoAction = {};
              if (act.playback !== undefined) mapped.playback = act.playback;
              if (act.url !== undefined) mapped.url = act.url;
              if (act.seek !== undefined) {
                const rawChildTarget = act.seek.chapter !== undefined
                  ? resolveChildChapterMs(act.seek.chapter)
                  : act.seek.at_ms;
                const childTarget = rawChildTarget !== undefined && sub.cutIntervals && sub.cutIntervals.length > 0
                  ? snapSourceTimeToCut(sub.cutIntervals, rawChildTarget).timeMs
                  : rawChildTarget;
                const parentMs = childTarget !== undefined ? mapChildTimeToParent(v, childTarget, sub.cutIntervals, lastRenderedNowMs) : undefined;
                if (parentMs === undefined) return undefined;
                mapped.seek = { at_ms: parentMs };
              }
              return mapped.playback !== undefined || mapped.seek !== undefined || mapped.url !== undefined
                ? mapped
                : undefined;
            };
            const mappedAction = mapChildAction(effectiveAction);
            if (!mappedAction) return false;
            const mappedEndMs = mapChildTimeToParent(v, inter.end_ms, sub.cutIntervals, lastRenderedNowMs) ?? v.end_ms;
            const mappedInter: WebVideoInteraction = { ...inter, end_ms: mappedEndMs };
            if (choice) {
              const mappedChoice: WebVideoInteractionChoice = {
                ...(choice.id !== undefined ? { id: choice.id } : {}),
                label: choice.label,
                action: mappedAction,
              };
              return host.onInteractionAction?.(mappedInter, mappedAction, mappedChoice, handledByAnchor);
            }
            return host.onInteractionAction?.(mappedInter, mappedAction, undefined, handledByAnchor);
          },
          onPauseRequest: childPauseAtMs => {
            const parentMs = childPauseAtMs !== undefined
              ? mapChildTimeToParent(v, childPauseAtMs, sub.cutIntervals, lastRenderedNowMs)
              : undefined;
            host.onPauseRequest?.(parentMs);
          },
          onNavigate: childTargetMs => {
            const parentMs = mapChildTimeToParent(v, childTargetMs, sub.cutIntervals, lastRenderedNowMs);
            if (parentMs !== undefined) host.onNavigate?.(parentMs);
          },
          onShortcutKey: host.onShortcutKey,
          onHtmlStageClick: host.onHtmlStageClick,
          onHtmlFramePointerDown: host.onHtmlFramePointerDown,
          onSubStageLoaded: () => onSubStageLoaded(sub),
          onAudioDecoded: host.onAudioDecoded,
          onVideoBufferingChange: () => syncVideoBufferingState(),
          onMediaError: err => host.onMediaError?.(err),
          getActiveCutId: () => childCut?.id,
          getActiveCutIntervals: () => sub.cutIntervals ?? [],
          getRuntimeContext: host.getRuntimeContext,
        },
      });
      sub.stage = childStage;
      if (audioWindowEvictedAll) {
        childStage.evictAllUnusedAudio();
      } else if (audioWindowCenterMs !== undefined) {
        const lookaheadMs = computeLookaheadMs(audioWindowPlaying, audioWindowRate);
        const lookaheadRanges = projectAudioForwardRanges(audioWindowCenterMs, lookaheadMs);
        const overlapStart = firstSubVideoOverlapStartMs(sub, lookaheadRanges);
        if (overlapStart !== undefined) {
          const childClock = getSubVideoAudioClock(sub, overlapStart, audioWindowRate);
          childStage.maintainAudioWindow(
            childClock.timeMs,
            audioWindowPlaying,
            childClock.rate,
            true,
          );
        }
      } else {
        const immediateRanges = projectAudioForwardRanges(0, AUDIO_READY_LEAD_MS);
        const overlapStart = firstSubVideoOverlapStartMs(sub, immediateRanges);
        if (overlapStart !== undefined) {
          const childClock = getSubVideoAudioClock(sub, overlapStart, 1);
          void childStage.preloadAudio(false, childClock.timeMs, childClock.rate);
        }
      }
      onSubStageLoaded(sub);
    } catch (err) {
      sub.error = err instanceof Error ? err.message : String(err);
    }
  }

  // Build layers once for this manifest
  stageEl.style.background = manifest.background ?? '#0b0f19';

  for (const pv of timeline.visualsOrdered) {
    const v = pv.visual;
    if (v.kind === 'svg') {
      const u = assetUrl(v.src);
      if (!imageCache.has(u)) {
        const img = new Image();
        img.src = u;
        img.decode?.().catch(() => {});
        imageCache.set(u, img);
      }
    } else if (v.kind === 'image') {
      const urls = pv.imageFrames ? pv.imageFrames.map(f => f.url) : v.src ? [assetUrl(v.src)] : [];
      for (const u of urls) {
        if (!imageCache.has(u)) {
          const img = new Image();
          img.src = u;
          img.decode?.().catch(() => {});
          imageCache.set(u, img);
        }
      }
    }
  }

  // Pooled HTML iframes (restricted to the declaring manifest's own HTTP(S) origin)
  const htmlBySrc = new Map<string, HtmlVisual[]>();
  for (const pv of timeline.htmlVisuals) {
    const hv = pv.visual as HtmlVisual;
    const u = htmlViewUrl(hv.src);
    if (!u) continue;
    const list = htmlBySrc.get(u) ?? [];
    list.push(hv);
    htmlBySrc.set(u, list);
  }
  for (const [src, list] of htmlBySrc.entries()) {
    const events: Array<{ t: number; delta: number }> = [];
    for (const hv of list) {
      events.push({ t: hv.start_ms, delta: 1 });
      events.push({ t: hv.end_ms, delta: -1 });
    }
    events.sort((a, b) => a.t - b.t || a.delta - b.delta);
    let cur = 0;
    let peak = 1;
    for (const ev of events) {
      cur += ev.delta;
      if (cur > peak) peak = cur;
    }
    for (let i = 0; i < peak; i++) {
      const sample = list[0];
      const sampleStack = stackOrder.byId.get(sample.id) ?? { wrapperZ: 2, effectZ: 3 };
      const { wrapper, effectCanvas } = createLayerDom(sample.space ?? 'stage', sampleStack.wrapperZ, sampleStack.effectZ);
      const iframe = document.createElement('iframe');
      iframe.title = sample.title ?? sample.id;
      iframe.style.opacity = '0';
      iframe.style.transition = 'opacity 120ms ease';
      const expectedOrigin = parseExpectedOrigin(src);
      if (expectedOrigin && typeof window !== 'undefined' && expectedOrigin !== window.location.origin) {
        iframe.sandbox.add('allow-scripts', 'allow-same-origin', 'allow-forms', 'allow-popups');
      }
      const entry: HtmlPoolEntry = {
        src,
        expectedOrigin,
        iframe,
        wrapper,
        effectCanvas,
        dom: createLayerDomCache(sampleStack.wrapperZ, sampleStack.effectZ),
        effectCanvasDirty: false,
        effectCanvasVisible: false,
        effectStaticKey: '',
        loaded: false,
        ready: false,
        everApplied: false,
        appliedCount: 0,
        loadWaiters: [],
        appliedWaiters: [],
        measured: new Map(),
        suppressedBridgeKeys: [],
      };
      iframe.addEventListener('load', () => {
        if (destroyed) return;
        const wasLoaded = entry.loaded;
        entry.loaded = true;
        if (entry.loadWaiters.length > 0) {
          for (const resolveLoad of entry.loadWaiters.splice(0)) resolveLoad();
        }
        if (wasLoaded) {
          entry.lastContext = undefined;
          entry.observedOpaqueOrigin = false;
        }
        entry.suppressedBridgeKeys.length = 0;
        retirePendingMeasurements(entry);
        entry.measured.clear();
        bindSameOriginHtmlFrame(entry);
        setTimeout(() => {
          if (!entry.ready) {
            entry.ready = true;
            entry.iframe.style.opacity = '1';
          }
        }, 120);
        let contentDoc: Document | null = null;
        let docInaccessible = false;
        try {
          contentDoc = iframe.contentDocument;
          if (!contentDoc) docInaccessible = true;
        } catch {
          docInaccessible = true;
        }
        if (
          !wasLoaded
          && docInaccessible
          && entry.expectedOrigin
          && typeof window !== 'undefined'
          && entry.expectedOrigin === window.location.origin
        ) {
          entry.observedOpaqueOrigin = true;
        }
        if (contentDoc) {
          try {
            const fonts = contentDoc.fonts;
            if (fonts && typeof fonts.ready?.then === 'function') {
              void fonts.ready.then(() => {
                if (!destroyed && entry.assignedVisualId) requestHtmlMeasurements(entry, entry.assignedVisualId, true);
              });
            }
          } catch {
            // Cross-origin iframe handles document.fonts.ready itself
          }
        }
        const st = host.getAudioState();
        const vt = currentVisualTime();
        syncHtmlLayers(vt.nowMs, true, st.playing, st.rate, st.muted, st.volume, false, vt.holdEndMs);
        renderEffectsOnly(vt.nowMs, vt.holdEndMs);
        if (entry.assignedVisualId) requestHtmlMeasurements(entry, entry.assignedVisualId);
      });
      iframe.src = src;
      wrapper.appendChild(iframe);
      htmlPool.push(entry);
    }
  }

  // Media layers (svg, image, video) & nested webvideo layers
  const initialMuted = host.getAudioState().muted;
  for (const pv of timeline.visualsOrdered) {
    const v = pv.visual;
    if (v.kind === 'html') continue;
    if (v.kind === 'webvideo' && leafStage) continue;
    const vStack = pv.stack;
    const { wrapper, effectCanvas } = createLayerDom(v.space ?? 'stage', vStack.wrapperZ, vStack.effectZ);
    const inner = document.createElement('div');
    inner.className = 'wv-layer-crop';
    wrapper.appendChild(inner);

    if (v.kind === 'webvideo') {
      const subStageEl = document.createElement('div');
      subStageEl.className = 'wv-substage';
      inner.appendChild(subStageEl);
      const sub: SubVideoEntry = {
        prepared: pv,
        visual: v,
        wrapper,
        inner,
        subStageEl,
        targetGain: v.muted ? 0 : clamp(v.volume ?? 1, 0, 2),
        effectCanvas,
        dom: createLayerDomCache(vStack.wrapperZ, vStack.effectZ),
        effectCanvasDirty: false,
        effectCanvasVisible: false,
        effectStaticKey: '',
      };
      subVideos.set(v.id, sub);
      sub.loadPromise = loadSubVideo(sub);
      continue;
    }

    let el: HTMLImageElement | HTMLVideoElement;
    let videoAbort: AbortController | undefined;
    let initialVideoError: string | undefined;
    if (v.kind === 'video') {
      const vid = document.createElement('video');
      const resolvedVideoUrl = assetUrl(v.src);
      if (resolvedVideoUrl) {
        vid.src = resolvedVideoUrl;
      } else {
        initialVideoError = `Invalid video URL for "${v.id}" (${sanitizeMediaErrorUrl(v.src, manifestUrl)}).`;
      }
      if (manifest.poster) vid.poster = assetUrl(manifest.poster);
      vid.playsInline = true;
      vid.preload = 'auto';
      vid.muted = v.muted ?? initialMuted;
      vid.style.objectFit = v.fit ?? 'contain';
      videoAbort = new AbortController();
      el = vid;
    } else {
      const img = document.createElement('img');
      img.alt = v.title ?? v.id;
      img.decoding = 'async';
      img.style.objectFit = v.fit ?? 'contain';
      const hasCrop = Boolean(v.crop || v.motion?.keyframes?.some(kf => Boolean(kf.crop)));
      if (hasLoupeEffects || hasCrop) {
        img.addEventListener('load', () => {
          if (destroyed) return;
          const vt = currentVisualTime();
          if (hasCrop) {
            const mediaEntry = mediaLayers.get(v.id);
            if (mediaEntry) {
              mediaEntry.dom.appliedLayoutGen = -1;
              if (mediaEntry.dom.display !== 'none') {
                applyLayerTransform(mediaEntry.wrapper, mediaEntry.effectCanvas, mediaEntry.dom, mediaEntry.prepared, vt.nowMs, mediaEntry.inner, mediaEntry.el);
              }
            }
          }
          if (hasLoupeEffects && !host.getAudioState().playing) {
            renderEffectsOnly(vt.nowMs, vt.holdEndMs);
          }
        });
      }
      if (v.kind === 'svg') img.src = assetUrl(v.src);
      else if (v.src) img.src = assetUrl(v.src);
      else if (pv.imageFrames && pv.imageFrames.length > 0) img.src = pv.imageFrames[0].url;
      el = img;
    }
    inner.appendChild(el);
    const entry: MediaLayerEntry = {
      prepared: pv,
      visual: v,
      wrapper,
      inner,
      el,
      effectCanvas,
      dom: createLayerDomCache(vStack.wrapperZ, vStack.effectZ),
      effectCanvasDirty: false,
      effectCanvasVisible: false,
      effectStaticKey: '',
      videoAbort,
      videoWaiting: false,
      videoActivePlaying: false,
      videoTargetSec: undefined,
      videoError: initialVideoError,
    };
    mediaLayers.set(v.id, entry);
    if (v.kind === 'video') {
      if (initialVideoError) {
        const sanitized = sanitizeMediaErrorUrl(v.src, manifestUrl);
        queueMicrotask(() => {
          if (!destroyed) host.onMediaError?.({ visualId: v.id, src: sanitized, message: initialVideoError! });
        });
      } else if (videoAbort) {
        const vid = el as HTMLVideoElement;
        const sig = videoAbort.signal;
        const onVideoReady = (): void => {
          if (destroyed) return;
          if (!vid.seeking) {
            entry.videoSeekTargetSec = undefined;
            clearVideoSeekGrace(entry);
            if (entry.pendingVideoSeekSec === undefined) {
              clearVideoSeekRecovery(entry);
            }
            if (vid.readyState >= 3 || isVideoAtEnd(vid, entry.videoTargetSec)) {
              entry.videoWaiting = false;
              if (entry.videoError && !vid.error) {
                entry.videoError = undefined;
                entry.videoErrorRecoverableOnSeek = false;
              }
            }
            if (hasLoupeEffects && !host.getAudioState().playing) {
              const vt = currentVisualTime();
              renderEffectsOnly(vt.nowMs, vt.holdEndMs);
            }
          }
          syncVideoSeekWatchdog(entry, vid);
          syncVideoBufferingState();
          if (
            !vid.seeking
            && entry.videoActivePlaying
            && entry.pendingVideoSeekSec === undefined
            && vid.paused
            && !vid.ended
            && !entry.videoError
            && !isVideoAtEnd(vid, entry.videoTargetSec)
            && (isLayerVideoBuffering(entry) || (host.getAudioState().playing && !isVideoBuffering()))
          ) {
            vid.play().catch(() => {});
          }
        };
        const hasVideoCrop = Boolean(v.crop || v.motion?.keyframes?.some(kf => Boolean(kf.crop)));
        vid.addEventListener('loadedmetadata', () => {
          if (destroyed) return;
          if (hasVideoCrop) {
            entry.dom.appliedLayoutGen = -1;
            if (entry.dom.display !== 'none') {
              applyLayerTransform(entry.wrapper, entry.effectCanvas, entry.dom, entry.prepared, currentVisualTime().nowMs, entry.inner, entry.el);
            }
          }
          if (entry.pendingVideoSeekSec !== undefined && vid.readyState >= 1) {
            const target = clampVideoTime(vid, entry.pendingVideoSeekSec);
            entry.pendingVideoSeekSec = undefined;
            if (!entry.videoActivePlaying) {
              entry.lastHoldTargetSec = target;
            }
            if (!isSeekingToTarget(entry, vid, target) && (Math.abs(vid.currentTime - target) > VIDEO_SEEK_EPSILON_SEC || vid.ended)) {
              issueVideoSeek(entry, vid, target);
            }
          }
          const holdPaused = Boolean(entry.videoSeekRecovery?.holdPausedUntilSeeked) && vid.seeking;
          if (
            !holdPaused
            && entry.videoActivePlaying
            && vid.paused
            && !vid.ended
            && !entry.videoError
            && !isVideoAtEnd(vid, entry.videoTargetSec)
            && (isLayerVideoBuffering(entry) || (host.getAudioState().playing && !isVideoBuffering()))
          ) {
            vid.play().catch(() => {});
          }
          onVideoReady();
        }, { signal: sig });
        vid.addEventListener('seeking', () => {
          if (destroyed || !entry.videoActivePlaying || entry.videoError) return;
          syncVideoSeekWatchdog(entry, vid);
          syncVideoBufferingState();
        }, { signal: sig });
        vid.addEventListener('waiting', () => {
          if (destroyed) return;
          if (!entry.videoActivePlaying || entry.videoError || isVideoAtEnd(vid, entry.videoTargetSec)) return;
          if (!hasActiveBufferedSeekGrace(entry, vid) || !entry.videoSeekGrace?.allowDecodeDrop) {
            clearVideoSeekGrace(entry);
          }
          entry.videoWaiting = true;
          syncVideoSeekWatchdog(entry, vid);
          syncVideoBufferingState();
        }, { signal: sig });
        vid.addEventListener('canplay', onVideoReady, { signal: sig });
        vid.addEventListener('canplaythrough', onVideoReady, { signal: sig });
        vid.addEventListener('playing', onVideoReady, { signal: sig });
        vid.addEventListener('seeked', onVideoReady, { signal: sig });
        vid.addEventListener('timeupdate', () => {
          if (destroyed) return;
          if (!entry.videoWaiting && !entry.videoSeekRecovery) return;
          if (!vid.seeking) onVideoReady();
        }, { signal: sig });
        vid.addEventListener('ended', () => {
          if (destroyed) return;
          entry.videoSeekTargetSec = undefined;
          clearVideoSeekGrace(entry);
          clearVideoSeekRecovery(entry);
          entry.videoWaiting = false;
          syncVideoBufferingState();
        }, { signal: sig });
        vid.addEventListener('error', () => {
          if (destroyed) return;
          const message = formatVideoMediaError(vid.error, v.id, v.src, manifestUrl);
          entry.videoError = message;
          entry.videoErrorRecoverableOnSeek = false;
          entry.videoSeekTargetSec = undefined;
          clearVideoSeekGrace(entry);
          clearVideoSeekRecovery(entry);
          entry.videoWaiting = false;
          syncVideoBufferingState();
          host.onMediaError?.({
            visualId: v.id,
            src: sanitizeMediaErrorUrl(v.src, manifestUrl),
            message,
          });
        }, { signal: sig });
      }
    }
  }

  function applyLayerTransform(
    wrapper: HTMLDivElement,
    effectCanvas: HTMLCanvasElement,
    dom: LayerDomCache,
    pv: PreparedVisual,
    nowMs: number,
    innerCrop?: HTMLDivElement,
    mediaEl?: HTMLImageElement | HTMLVideoElement,
  ): { widthPx: number; heightPx: number; crop?: NormalizedBox } {
    const visual = pv.visual;
    if (
      pv.isStaticEffective
      && dom.display === 'block'
      && dom.appliedStaticVisualId === visual.id
      && dom.appliedLayoutGen === layoutGen
    ) {
      return { widthPx: dom.lastWidthPx, heightPx: dom.lastHeightPx, crop: pv.staticState?.crop };
    }
    const st = evaluatePreparedVisualState(timeline, pv, nowMs);
    const refScale = stageReferenceScale(stagePxW, stagePxH);
    const rawLeftPx = (st.box.x + st.offsetX) * stagePxW;
    const rawTopPx = (st.box.y + st.offsetY) * stagePxH;
    const leftPx = pv.isStaticEffective ? rawLeftPx : 0;
    const topPx = pv.isStaticEffective ? rawTopPx : 0;
    const offsetXPx = pv.isStaticEffective ? 0 : rawLeftPx;
    const offsetYPx = pv.isStaticEffective ? 0 : rawTopPx;
    const widthPx = st.box.width * stagePxW;
    const heightPx = st.box.height * stagePxH;
    dom.lastWidthPx = widthPx;
    dom.lastHeightPx = heightPx;
    dom.appliedLayoutGen = layoutGen;
    dom.appliedStaticVisualId = pv.isStaticEffective ? visual.id : undefined;
    const radiusPx = Math.max(0, st.cornerRadius * refScale);
    const parent = (visual.space ?? 'stage') === 'frame' ? frameGroup : stageGroup;
    if (wrapper.parentElement !== parent) {
      parent.appendChild(wrapper);
      parent.appendChild(effectCanvas);
    }
    const layerStack = pv.stack;
    const styleRec = wrapper.style as unknown as Record<string, string>;

    if (dom.display !== 'block') {
      dom.display = 'block';
      wrapper.style.display = 'block';
    }
    const zStr = String(layerStack.wrapperZ);
    if (dom.zIndex !== zStr) {
      dom.zIndex = zStr;
      wrapper.style.zIndex = zStr;
    }
    const leftStr = `${leftPx}px`;
    if (dom.left !== leftStr) {
      dom.left = leftStr;
      wrapper.style.left = leftStr;
    }
    const topStr = `${topPx}px`;
    if (dom.top !== topStr) {
      dom.top = topStr;
      wrapper.style.top = topStr;
    }
    const widthStr = `${widthPx}px`;
    if (dom.width !== widthStr) {
      dom.width = widthStr;
      wrapper.style.width = widthStr;
    }
    const heightStr = `${heightPx}px`;
    if (dom.height !== heightStr) {
      dom.height = heightStr;
      wrapper.style.height = heightStr;
    }
    const opacityStr = String(st.opacity);
    if (dom.opacity !== opacityStr) {
      dom.opacity = opacityStr;
      wrapper.style.opacity = opacityStr;
    }
    const radiusStr = radiusPx > 0.001 ? `${radiusPx.toFixed(2)}px` : '0px';
    if (dom.borderRadius !== radiusStr) {
      dom.borderRadius = radiusStr;
      wrapper.style.borderRadius = radiusStr;
    }
    if (dom.background !== pv.backgroundCss) {
      dom.background = pv.backgroundCss;
      wrapper.style.background = pv.backgroundCss;
    }
    const hasShadow = Boolean(visual.shadow);
    if (dom.shadow !== hasShadow) {
      dom.shadow = hasShadow;
      wrapper.classList.toggle('wv-shadow', hasShadow);
    }
    if (dom.mixBlendMode !== pv.blendCss) {
      dom.mixBlendMode = pv.blendCss;
      styleRec.mixBlendMode = pv.blendCss;
    }

    let filterCss = '';
    const scaledBlurPx = st.blur * refScale;
    if (scaledBlurPx > 0.001) {
      filterCss = pv.staticFilterParts.length > 0
        ? `blur(${scaledBlurPx.toFixed(2)}px) ${pv.staticFilterParts.join(' ')}`
        : `blur(${scaledBlurPx.toFixed(2)}px)`;
    } else if (pv.staticFilterParts.length > 0) {
      filterCss = pv.staticFilterParts.join(' ');
    }
    if (dom.filter !== filterCss) {
      dom.filter = filterCss;
      styleRec.filter = filterCss;
    }

    const backdropFilterCss = pv.backdropBlur > 0
      ? `blur(${(pv.backdropBlur * refScale).toFixed(2)}px)`
      : '';
    if (dom.backdropFilter !== backdropFilterCss) {
      dom.backdropFilter = backdropFilterCss;
      styleRec.backdropFilter = backdropFilterCss;
      styleRec.webkitBackdropFilter = backdropFilterCss;
    }

    const clipCss = st.clipInset
      ? `inset(${(st.clipInset.top * 100).toFixed(3)}% ${(st.clipInset.right * 100).toFixed(3)}% ${(st.clipInset.bottom * 100).toFixed(3)}% ${(st.clipInset.left * 100).toFixed(3)}%)`
      : '';
    if (dom.clipPath !== clipCss) {
      dom.clipPath = clipCss;
      styleRec.clipPath = clipCss;
    }

    const maskCss = cacheBust && visual.mask?.kind === 'svg'
      ? formatMaskCss(visual.mask, assetUrl)
      : pv.maskCss;
    if (dom.maskImage !== maskCss) {
      dom.maskImage = maskCss;
      styleRec.maskImage = maskCss;
      styleRec.webkitMaskImage = maskCss;
      const maskSize = maskCss ? '100% 100%' : '';
      const maskRepeat = maskCss ? 'no-repeat' : '';
      const maskPos = maskCss ? 'center' : '';
      styleRec.maskSize = maskSize;
      styleRec.webkitMaskSize = maskSize;
      styleRec.maskRepeat = maskRepeat;
      styleRec.webkitMaskRepeat = maskRepeat;
      styleRec.maskPosition = maskPos;
      styleRec.webkitMaskPosition = maskPos;
    }

    // Apply keyframe motion offsets via GPU translate3d rather than CSS layout left/top so
    // Blink does not snap fractional subpixel pans to integer CSS pixels on composited layers.
    const transformParts: string[] = [];
    if (offsetXPx !== 0 || offsetYPx !== 0) {
      transformParts.push(`translate3d(${offsetXPx}px, ${offsetYPx}px, 0)`);
    }
    if (st.scale !== 1) {
      transformParts.push(`scale(${st.scale})`);
    }
    if (st.rotationDeg !== 0) {
      transformParts.push(`rotate(${st.rotationDeg}deg)`);
    }
    const transformStr = transformParts.join(' ');
    if (dom.transform !== transformStr) {
      dom.transform = transformStr;
      wrapper.style.transform = transformStr;
    }

    if (innerCrop && mediaEl) {
      const fit = visual.fit ?? 'contain';
      if (st.crop) {
        let srcW = 0;
        let srcH = 0;
        if (visual.kind === 'video') {
          const vid = mediaEl as HTMLVideoElement;
          if (vid.readyState >= 1 && vid.videoWidth > 0 && vid.videoHeight > 0) {
            srcW = vid.videoWidth;
            srcH = vid.videoHeight;
          }
        } else {
          const img = mediaEl as HTMLImageElement;
          if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
            srcW = img.naturalWidth;
            srcH = img.naturalHeight;
          }
        }
        if (srcW > 0 && srcH > 0) {
          const layout = computeCroppedMediaLayout(widthPx, heightPx, srcW, srcH, fit, st.crop);
          const iLeft = `${layout.cropBoxX}px`;
          const iTop = `${layout.cropBoxY}px`;
          const iW = `${layout.cropBoxW}px`;
          const iH = `${layout.cropBoxH}px`;
          if (dom.innerLeft !== iLeft) { dom.innerLeft = iLeft; innerCrop.style.left = iLeft; }
          if (dom.innerTop !== iTop) { dom.innerTop = iTop; innerCrop.style.top = iTop; }
          if (dom.innerWidth !== iW) { dom.innerWidth = iW; innerCrop.style.width = iW; }
          if (dom.innerHeight !== iH) { dom.innerHeight = iH; innerCrop.style.height = iH; }
          if (dom.innerTransform !== '') { dom.innerTransform = ''; innerCrop.style.transform = ''; }
          const mKey = `uv|${layout.mediaX.toFixed(3)}|${layout.mediaY.toFixed(3)}|${layout.mediaW.toFixed(3)}|${layout.mediaH.toFixed(3)}`;
          if (dom.mediaCropKey !== mKey) {
            dom.mediaCropKey = mKey;
            mediaEl.style.position = 'absolute';
            mediaEl.style.left = `${layout.mediaX}px`;
            mediaEl.style.top = `${layout.mediaY}px`;
            mediaEl.style.width = `${layout.mediaW}px`;
            mediaEl.style.height = `${layout.mediaH}px`;
            mediaEl.style.maxWidth = 'none';
            mediaEl.style.maxHeight = 'none';
            mediaEl.style.objectFit = 'fill';
          }
        } else {
          // Clean fallback before intrinsic media metadata loads
          if (dom.innerLeft !== '') { dom.innerLeft = ''; innerCrop.style.left = ''; }
          if (dom.innerTop !== '') { dom.innerTop = ''; innerCrop.style.top = ''; }
          if (dom.innerWidth !== '') { dom.innerWidth = ''; innerCrop.style.width = ''; }
          if (dom.innerHeight !== '') { dom.innerHeight = ''; innerCrop.style.height = ''; }
          const sx = 1 / Math.max(0.01, st.crop.width);
          const sy = 1 / Math.max(0.01, st.crop.height);
          if (dom.innerTransformOrigin !== '0 0') {
            dom.innerTransformOrigin = '0 0';
            innerCrop.style.transformOrigin = '0 0';
          }
          const innerT = `scale(${sx}, ${sy}) translate(${-st.crop.x * 100}%, ${-st.crop.y * 100}%)`;
          if (dom.innerTransform !== innerT) {
            dom.innerTransform = innerT;
            innerCrop.style.transform = innerT;
          }
          const fbKey = `fb|${fit}`;
          if (dom.mediaCropKey !== fbKey) {
            dom.mediaCropKey = fbKey;
            mediaEl.style.position = '';
            mediaEl.style.left = '';
            mediaEl.style.top = '';
            mediaEl.style.width = '';
            mediaEl.style.height = '';
            mediaEl.style.maxWidth = '';
            mediaEl.style.maxHeight = '';
            mediaEl.style.objectFit = fit;
          }
        }
      } else {
        if (dom.innerLeft !== '') { dom.innerLeft = ''; innerCrop.style.left = ''; }
        if (dom.innerTop !== '') { dom.innerTop = ''; innerCrop.style.top = ''; }
        if (dom.innerWidth !== '') { dom.innerWidth = ''; innerCrop.style.width = ''; }
        if (dom.innerHeight !== '') { dom.innerHeight = ''; innerCrop.style.height = ''; }
        if (dom.innerTransform !== '') { dom.innerTransform = ''; innerCrop.style.transform = ''; }
        const noneKey = `none|${fit}`;
        if (dom.mediaCropKey !== noneKey) {
          dom.mediaCropKey = noneKey;
          mediaEl.style.position = '';
          mediaEl.style.left = '';
          mediaEl.style.top = '';
          mediaEl.style.width = '';
          mediaEl.style.height = '';
          mediaEl.style.maxWidth = '';
          mediaEl.style.maxHeight = '';
          mediaEl.style.objectFit = fit;
        }
      }
    }

    if (visualsWithEffects.has(visual.id)) {
      const effStyleRec = effectCanvas.style as unknown as Record<string, string>;
      const effZ = String(layerStack.effectZ);
      if (dom.effZIndex !== effZ) { dom.effZIndex = effZ; effectCanvas.style.zIndex = effZ; }
      if (dom.effLeft !== leftStr) { dom.effLeft = leftStr; effectCanvas.style.left = leftStr; }
      if (dom.effTop !== topStr) { dom.effTop = topStr; effectCanvas.style.top = topStr; }
      if (dom.effWidth !== widthStr) { dom.effWidth = widthStr; effectCanvas.style.width = widthStr; }
      if (dom.effHeight !== heightStr) { dom.effHeight = heightStr; effectCanvas.style.height = heightStr; }
      if (dom.effOpacity !== opacityStr) { dom.effOpacity = opacityStr; effectCanvas.style.opacity = opacityStr; }
      if (dom.effTransform !== transformStr) { dom.effTransform = transformStr; effectCanvas.style.transform = transformStr; }
      if (dom.effClipPath !== clipCss) { dom.effClipPath = clipCss; effStyleRec.clipPath = clipCss; }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(1, Math.round(widthPx * dpr));
      const ch = Math.max(1, Math.round(heightPx * dpr));
      if (effectCanvas.width !== cw || effectCanvas.height !== ch) {
        effectCanvas.width = cw;
        effectCanvas.height = ch;
        geomVersion++;
      }
    }
    return { widthPx, heightPx, crop: st.crop };
  }

  const resolveGeometry: GeometryResolver = (effectId, target, visualId) => {
    if (visualId) {
      for (const entry of htmlPool) {
        if (entry.assignedVisualId === visualId) {
          const hit = entry.measured.get(`${visualId}:${effectId}`);
          if (hit) return hit;
        }
      }
    }
    if (target.boxes && target.boxes.length > 0) return { boxes: target.boxes, box: target.boxes[0] };
    if (target.box) return { box: target.box, boxes: [target.box] };
    return undefined;
  };

  function clearCanvasOnce(canvas: HTMLCanvasElement): void {
    if (canvas.width <= 0 || canvas.height <= 0) return;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  interface AuxCanvasSlot {
    canvas: HTMLCanvasElement;
    dirty: boolean;
    visible: boolean;
    staticKey: string;
  }

  interface RedactHostSlot {
    host: HTMLDivElement;
    lastKey: string;
  }

  interface SurfaceOverlayPool {
    auxCanvases: AuxCanvasSlot[];
    redactHosts: RedactHostSlot[];
  }

  const surfaceOverlayPools = new WeakMap<HTMLCanvasElement, SurfaceOverlayPool>();
  const createdRedactHosts = new Set<HTMLDivElement>();
  const createdAuxCanvases = new Set<HTMLCanvasElement>();

  function hideSurfaceOverlays(primaryCanvas: HTMLCanvasElement): void {
    const pool = surfaceOverlayPools.get(primaryCanvas);
    if (!pool) return;
    for (const rSlot of pool.redactHosts) {
      if (rSlot.host.style.display !== 'none') {
        rSlot.host.style.display = 'none';
        rSlot.lastKey = '';
      }
    }
    for (const cSlot of pool.auxCanvases) {
      if (cSlot.dirty) {
        clearCanvasOnce(cSlot.canvas);
        cSlot.dirty = false;
      }
      cSlot.staticKey = '';
      if (cSlot.visible) {
        cSlot.canvas.style.display = 'none';
        cSlot.visible = false;
      }
    }
  }

  function hasEffectKind(list: readonly WebVideoEffect[], kind: WebVideoEffect['kind']): boolean {
    for (let i = 0; i < list.length; i++) {
      if (list[i].kind === kind) return true;
    }
    return false;
  }

  function readEffectTheme(): { theme: EffectTheme; key: string } {
    if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') {
      return { theme: DEFAULT_EFFECT_THEME, key: 'dark' };
    }
    const cs = getComputedStyle(stageGroup);
    const rootTheme = stageGroup.closest('[data-theme]')?.getAttribute('data-theme')
      ?? document.documentElement?.getAttribute('data-theme');
    const isLight = rootTheme === 'light';
    const surface = cs.getPropertyValue('--wv-interaction-surface').trim()
      || cs.getPropertyValue('--wv-surface').trim()
      || (isLight ? 'rgba(255, 255, 255, 0.95)' : DEFAULT_EFFECT_THEME.surface);
    const ink = cs.getPropertyValue('--wv-interaction-ink').trim()
      || cs.getPropertyValue('--wv-ink').trim()
      || (isLight ? '#152234' : DEFAULT_EFFECT_THEME.ink);
    const inkMuted = cs.getPropertyValue('--wv-interaction-ink-muted').trim()
      || cs.getPropertyValue('--wv-ink-muted').trim()
      || (isLight ? 'rgba(21, 34, 52, 0.74)' : DEFAULT_EFFECT_THEME.inkMuted);
    const border = cs.getPropertyValue('--wv-interaction-border').trim()
      || cs.getPropertyValue('--wv-line').trim()
      || DEFAULT_EFFECT_THEME.border;
    const accent = cs.getPropertyValue('--wv-interaction-accent').trim()
      || cs.getPropertyValue('--wv-accent').trim()
      || DEFAULT_EFFECT_THEME.accent;
    const accentInk = cs.getPropertyValue('--wv-interaction-accent-ink').trim()
      || cs.getPropertyValue('--wv-accent-ink').trim()
      || DEFAULT_EFFECT_THEME.accentInk;
    const font = cs.getPropertyValue('--wv-interaction-font').trim()
      || cs.getPropertyValue('--wv-font').trim()
      || DEFAULT_EFFECT_THEME.font;
    const theme: EffectTheme = { surface, ink, inkMuted, border, accent, accentInk, font, isLight };
    return { theme, key: `${isLight ? 'L' : 'D'}|${surface}|${ink}|${accent}` };
  }

  function makePatternBackground(hexColor: string, cellPx: number): string {
    const clean = hexColor.replace('#', '');
    const parseChannel = (hex: string, fallback: number): number => {
      const parsed = parseInt(hex, 16);
      return Number.isNaN(parsed) ? fallback : parsed;
    };
    const r = parseChannel(clean.slice(0, 2), 15);
    const g = parseChannel(clean.slice(2, 4), 23);
    const b = parseChannel(clean.slice(4, 6), 42);
    const c1 = `rgb(${r},${g},${b})`;
    const c2 = `rgb(${Math.min(255, r + 26)},${Math.min(255, g + 30)},${Math.min(255, b + 38)})`;
    const c3 = `rgb(${Math.max(0, r - 12)},${Math.max(0, g - 12)},${Math.max(0, b - 12)})`;
    const c4 = `rgb(${Math.min(255, r + 48)},${Math.min(255, g + 52)},${Math.min(255, b + 62)})`;
    const s = Math.max(6, Math.round(cellPx));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${s * 2}" height="${s * 2}"><rect width="${s}" height="${s}" fill="${c1}"/><rect x="${s}" width="${s}" height="${s}" fill="${c2}"/><rect y="${s}" width="${s}" height="${s}" fill="${c4}"/><rect x="${s}" y="${s}" width="${s}" height="${s}" fill="${c3}"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  function syncOverlayElementGeometry(
    el: HTMLElement,
    primaryCanvas: HTMLCanvasElement,
    isStageLevel: boolean,
  ): void {
    el.style.zIndex = primaryCanvas.style.zIndex;
    if (isStageLevel) {
      el.style.inset = '0';
      el.style.width = '100%';
      el.style.height = '100%';
    } else {
      el.style.left = primaryCanvas.style.left;
      el.style.top = primaryCanvas.style.top;
      el.style.width = primaryCanvas.style.width;
      el.style.height = primaryCanvas.style.height;
      el.style.transform = primaryCanvas.style.transform;
      el.style.opacity = primaryCanvas.style.opacity;
      (el.style as unknown as Record<string, string>).clipPath =
        (primaryCanvas.style as unknown as Record<string, string>).clipPath ?? '';
    }
  }

  function paintRedactHost(
    slot: RedactHostSlot,
    primaryCanvas: HTMLCanvasElement,
    rects: readonly ResolvedRedactRect[],
    isStageLevel: boolean,
  ): void {
    const host = slot.host;
    host.style.display = 'block';
    syncOverlayElementGeometry(host, primaryCanvas, isStageLevel);

    const scale = stageReferenceScale(stagePxW, stagePxH);
    let key = `${scale.toFixed(5)}`;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      key += `|${r.key}:${r.mode}:${r.x.toFixed(4)},${r.y.toFixed(4)},${r.width.toFixed(4)},${r.height.toFixed(4)}:${r.blur}:${r.color}:${r.label ?? ''}:${r.cornerRadius}:${r.opacity.toFixed(3)}`;
    }
    if (key === slot.lastKey) return;
    slot.lastKey = key;

    host.textContent = '';
    for (const r of rects) {
      const el = document.createElement('div');
      el.className = 'wv-redact-box';
      el.dataset.effectId = r.effectId;
      el.dataset.redactMode = r.mode;
      el.style.position = 'absolute';
      el.style.left = `${r.x * 100}%`;
      el.style.top = `${r.y * 100}%`;
      el.style.width = `${r.width * 100}%`;
      el.style.height = `${r.height * 100}%`;
      el.style.borderRadius = `${Math.max(0, r.cornerRadius * scale).toFixed(1)}px`;
      el.style.opacity = String(r.opacity);
      el.style.pointerEvents = 'none';
      el.style.boxSizing = 'border-box';
      el.style.overflow = 'hidden';

      if (r.mode === 'blur') {
        const blurPx = Math.max(1, r.blur * scale).toFixed(1);
        el.style.backdropFilter = `blur(${blurPx}px)`;
        (el.style as unknown as Record<string, string>).webkitBackdropFilter = `blur(${blurPx}px)`;
        el.style.background = 'rgba(15, 23, 42, 0.18)';
      } else if (r.mode === 'pattern') {
        const cellPx = Math.max(6, Math.round(13.5 * scale));
        el.style.backgroundColor = r.color;
        el.style.backgroundImage = makePatternBackground(r.color, cellPx);
        el.style.backgroundSize = `${cellPx * 2}px ${cellPx * 2}px`;
      } else {
        el.style.background = r.color;
      }

      if (r.label) {
        el.style.display = 'flex';
        el.style.alignItems = 'center';
        el.style.justifyContent = 'center';
        el.style.padding = `0 ${Math.max(4, 9 * scale).toFixed(1)}px`;
        el.style.font = `700 ${Math.max(10, Math.round(16.5 * scale))}px/1 system-ui, -apple-system, sans-serif`;
        el.style.letterSpacing = '0.06em';
        el.style.color = '#f8fafc';
        el.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.45)';
        el.style.whiteSpace = 'nowrap';
        el.textContent = r.label;
      }
      host.appendChild(el);
    }
  }

  function hasActiveEffect(list: readonly WebVideoEffect[], nowMs: number, holdEndMs?: number): boolean {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (isIntervalActive(e.start_ms, e.end_ms, nowMs, holdEndMs)) return true;
    }
    return false;
  }

  function hasActiveCanvasEffect(list: readonly WebVideoEffect[], nowMs: number, holdEndMs?: number): boolean {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.kind !== 'redact' && isIntervalActive(e.start_ms, e.end_ms, nowMs, holdEndMs)) return true;
    }
    return false;
  }

  const resolveLoupeSource: LoupeSourceResolver = (visualId, focal) => {
    const vt = currentVisualTime();
    const nowMs = vt.nowMs;
    const holdEndMs = vt.holdEndMs;
    const extractMedia = (
      item: MediaLayerEntry | undefined,
      visualBox: { x: number; y: number; width: number; height: number },
      scale = 1,
      rotationDeg = 0,
    ) => {
      if (!item || item.dom.display === 'none') return undefined;
      const fit = item.visual.fit ?? 'contain';
      const crop = evaluatePreparedVisualState(timeline, item.prepared, nowMs).crop;
      if (item.visual.kind === 'image' || item.visual.kind === 'svg') {
        const img = item.el as HTMLImageElement;
        if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
          const isSvg = item.visual.kind === 'svg'
            || /\.svg(?:$|[?#])/i.test(img.src)
            || /^data:image\/svg\+xml/i.test(img.src);
          if (isSvg && typeof document !== 'undefined') {
            const maxDim = 2560;
            const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
            const cw = Math.max(1, Math.round(img.naturalWidth * ratio));
            const ch = Math.max(1, Math.round(img.naturalHeight * ratio));
            if (
              !item.loupeSvgCanvas
              || item.loupeSvgSrc !== img.src
              || item.loupeSvgCanvas.width !== cw
              || item.loupeSvgCanvas.height !== ch
            ) {
              const off = item.loupeSvgCanvas ?? document.createElement('canvas');
              off.width = cw;
              off.height = ch;
              const offCtx = off.getContext('2d');
              if (offCtx) {
                offCtx.clearRect(0, 0, cw, ch);
                offCtx.drawImage(img, 0, 0, cw, ch);
                item.loupeSvgCanvas = off;
                item.loupeSvgSrc = img.src;
              }
            }
            if (item.loupeSvgCanvas) {
              return {
                source: item.loupeSvgCanvas,
                naturalWidth: item.loupeSvgCanvas.width,
                naturalHeight: item.loupeSvgCanvas.height,
                visualBox,
                fit,
                crop,
                scale,
                rotationDeg,
              };
            }
          }
          return {
            source: img,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
            visualBox,
            fit,
            crop,
            scale,
            rotationDeg,
          };
        }
      } else if (item.visual.kind === 'video') {
        const vid = item.el as HTMLVideoElement;
        if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          return {
            source: vid,
            naturalWidth: vid.videoWidth,
            naturalHeight: vid.videoHeight,
            visualBox,
            fit,
            crop,
            scale,
            rotationDeg,
          };
        }
      }
      return undefined;
    };
    if (visualId) {
      return extractMedia(mediaLayers.get(visualId), { x: 0, y: 0, width: 1, height: 1 }, 1, 0);
    }
    const refW = stageEffectsCanvas.width || manifest.viewport.width || 1920;
    const refH = stageEffectsCanvas.height || manifest.viewport.height || 1080;
    const ordered = timeline.visualsOrdered;
    for (let i = ordered.length - 1; i >= 0; i--) {
      const pv = ordered[i];
      const v = pv.visual;
      if ((v.space ?? 'stage') !== 'stage') continue;
      if (!isIntervalActive(v.start_ms, v.end_ms, nowMs, holdEndMs)) continue;
      const st = evaluatePreparedVisualState(timeline, pv, nowMs);
      if (st.opacity <= 0.01) continue;
      const offsetBox = {
        x: st.box.x + st.offsetX,
        y: st.box.y + st.offsetY,
        width: st.box.width,
        height: st.box.height,
      };
      const inv = invertVisualPoint(focal, refW, refH, offsetBox, st.scale, st.rotationDeg);
      if (!inv || inv.localX < 0 || inv.localX > 1 || inv.localY < 0 || inv.localY > 1) {
        continue;
      }
      // Do not peek through foreground HTML or nested WebVideo layers
      if (v.kind === 'html' || v.kind === 'webvideo') return undefined;
      const hit = extractMedia(mediaLayers.get(v.id), offsetBox, st.scale, st.rotationDeg);
      if (hit) return hit;
    }
    return undefined;
  };

  function collectActiveRedactionsFor(
    nowMs: number,
    visualBox?: { x: number; y: number; width: number; height: number },
    visualEffects?: readonly WebVideoEffect[],
    holdEndMs?: number,
  ): ResolvedRedactRect[] | undefined {
    const out: ResolvedRedactRect[] = [];
    if (visualEffects && hasEffectKind(visualEffects, 'redact')) {
      out.push(...resolveRedactRects(visualEffects, nowMs, resolveGeometry, holdEndMs));
    }
    if (hasEffectKind(timeline.stageEffects, 'redact')) {
      const stageReds = resolveRedactRects(timeline.stageEffects, nowMs, resolveGeometry, holdEndMs);
      if (!visualBox) {
        out.push(...stageReds);
      } else if (visualBox.width > 0 && visualBox.height > 0) {
        for (const r of stageReds) {
          out.push({
            ...r,
            x: (r.x - visualBox.x) / visualBox.width,
            y: (r.y - visualBox.y) / visualBox.height,
            width: r.width / visualBox.width,
            height: r.height / visualBox.height,
          });
        }
      }
    }
    if (!visualBox) {
      // Stage-level loupe: also project any active visual-bound redactions into stage coordinates
      for (const [vid, list] of timeline.effectsByVisual.entries()) {
        if (!hasEffectKind(list, 'redact')) continue;
        const pv = timeline.visualsOrdered.find(p => p.visual.id === vid);
        if (!pv || !isIntervalActive(pv.visual.start_ms, pv.visual.end_ms, nowMs, holdEndMs)) continue;
        const vb = evaluatePreparedVisualState(timeline, pv, nowMs).box;
        const visReds = resolveRedactRects(list, nowMs, resolveGeometry, holdEndMs);
        for (const r of visReds) {
          out.push({
            ...r,
            x: vb.x + r.x * vb.width,
            y: vb.y + r.y * vb.height,
            width: r.width * vb.width,
            height: r.height * vb.height,
          });
        }
      }
    }
    return out.length > 0 ? out : undefined;
  }

  function renderEffectsOnly(nowMs: number, holdEndMs?: number): void {
    let cachedTheme: { theme: EffectTheme; key: string } | undefined;
    const getThemeFor = (list: readonly WebVideoEffect[]): { theme: EffectTheme | undefined; key: string } => {
      if (!hasEffectKind(list, 'callout') && !hasEffectKind(list, 'keys')) return { theme: undefined, key: '' };
      if (!cachedTheme) cachedTheme = readEffectTheme();
      return cachedTheme;
    };
    const makePaintOpts = (
      theme: EffectTheme | undefined,
      paintList: readonly WebVideoEffect[],
      fullSurfaceList: readonly WebVideoEffect[],
      pv?: PreparedVisual,
    ) => {
      const visualBox = pv ? evaluatePreparedVisualState(timeline, pv, nowMs).box : undefined;
      const logicalSize = visualBox
        ? {
            width: visualBox.width * manifest.viewport.width,
            height: visualBox.height * manifest.viewport.height,
          }
        : manifest.viewport;
      const activeRedactions = hasEffectKind(paintList, 'loupe')
        ? collectActiveRedactionsFor(nowMs, visualBox, pv ? fullSurfaceList : undefined, holdEndMs)
        : undefined;
      return {
        theme,
        viewport: manifest.viewport,
        logicalSize,
        resolveLoupeSource,
        activeRedactions,
        holdEndMs,
      };
    };

    const syncSurface = (
      primaryCanvas: HTMLCanvasElement,
      state: { dirty: boolean; visible: boolean; staticKey: string },
      list: readonly WebVideoEffect[] | undefined,
      isStageLevel: boolean,
      pv?: PreparedVisual,
    ): void => {
      const active = Boolean(list && list.length > 0 && hasActiveEffect(list, nowMs, holdEndMs));
      if (!active || !list) {
        hideSurfaceOverlays(primaryCanvas);
        if (state.dirty) {
          clearCanvasOnce(primaryCanvas);
          state.dirty = false;
        }
        state.staticKey = '';
        if (state.visible) {
          primaryCanvas.style.display = 'none';
          state.visible = false;
        }
        return;
      }

      // Fast path: no active redact effects on this surface -> single primary canvas, zero extra DOM
      const hasRedact = hasEffectKind(list, 'redact');
      const allRedactions = hasRedact ? resolveRedactRects(list, nowMs, resolveGeometry, holdEndMs) : [];
      if (allRedactions.length === 0) {
        hideSurfaceOverlays(primaryCanvas);
        if (hasActiveCanvasEffect(list, nowMs, holdEndMs)) {
          if (!state.visible) {
            primaryCanvas.style.display = 'block';
            state.visible = true;
          }
          const tInfo = getThemeFor(list);
          const staticKey = computeStaticEffectsKey(list, nowMs, primaryCanvas.width, primaryCanvas.height, geomVersion, tInfo.key, holdEndMs);
          if (!staticKey || staticKey !== state.staticKey || !state.dirty) {
            const ctx = primaryCanvas.getContext('2d');
            if (ctx) {
              const painted = effectRenderer.paint(ctx, primaryCanvas.width, primaryCanvas.height, list, nowMs, resolveGeometry, makePaintOpts(tInfo.theme, list, list, pv));
              effectRepaints += 1;
              state.dirty = painted;
              state.staticKey = painted && staticKey ? staticKey : '';
            }
          }
        } else {
          if (state.dirty) {
            clearCanvasOnce(primaryCanvas);
            state.dirty = false;
          }
          state.staticKey = '';
          if (state.visible) {
            primaryCanvas.style.display = 'none';
            state.visible = false;
          }
        }
        return;
      }

      // Interleaved authored-order runs of non-redact canvas effects and redact DOM overlays.
      // All runs share primaryCanvas's z-index within the same stacking context, so DOM order = exact z-order.
      type SurfaceRun =
        | { kind: 'canvas'; effects: WebVideoEffect[] }
        | { kind: 'redact'; rects: ResolvedRedactRect[] };

      const redactsByEffectId = new Map<string, ResolvedRedactRect[]>();
      for (const r of allRedactions) {
        let bucket = redactsByEffectId.get(r.effectId);
        if (!bucket) {
          bucket = [];
          redactsByEffectId.set(r.effectId, bucket);
        }
        bucket.push(r);
      }

      const runs: SurfaceRun[] = [];
      for (let i = 0; i < list.length; i++) {
        const eff = list[i];
        if (!isIntervalActive(eff.start_ms, eff.end_ms, nowMs, holdEndMs)) continue;
        if (eff.kind === 'redact') {
          const rects = redactsByEffectId.get(eff.id);
          if (!rects || rects.length === 0) continue;
          const prev = runs[runs.length - 1];
          if (prev && prev.kind === 'redact') {
            prev.rects.push(...rects);
          } else {
            runs.push({ kind: 'redact', rects: [...rects] });
          }
        } else {
          const prev = runs[runs.length - 1];
          if (prev && prev.kind === 'canvas') {
            prev.effects.push(eff);
          } else {
            runs.push({ kind: 'canvas', effects: [eff] });
          }
        }
      }

      let pool = surfaceOverlayPools.get(primaryCanvas);
      if (!pool) {
        pool = { auxCanvases: [], redactHosts: [] };
        surfaceOverlayPools.set(primaryCanvas, pool);
      }

      let primaryCanvasRunIdx = -1;
      for (let i = 0; i < runs.length; i++) {
        if (runs[i].kind === 'canvas') {
          primaryCanvasRunIdx = i;
          break;
        }
      }

      const parent = primaryCanvas.parentElement;
      const runElements: HTMLElement[] = [];
      let auxIdx = 0;
      let redactIdx = 0;

      for (let i = 0; i < runs.length; i++) {
        const run = runs[i];
        if (run.kind === 'redact') {
          let rSlot = pool.redactHosts[redactIdx];
          if (!rSlot) {
            const host = document.createElement('div');
            host.className = 'wv-redact-layer';
            host.style.position = 'absolute';
            host.style.pointerEvents = 'none';
            host.style.overflow = 'hidden';
            host.style.display = 'none';
            rSlot = { host, lastKey: '' };
            pool.redactHosts.push(rSlot);
            createdRedactHosts.add(host);
          }
          redactIdx++;
          paintRedactHost(rSlot, primaryCanvas, run.rects, isStageLevel);
          runElements.push(rSlot.host);
        } else if (i === primaryCanvasRunIdx) {
          if (!state.visible) {
            primaryCanvas.style.display = 'block';
            state.visible = true;
          }
          const tInfo = getThemeFor(run.effects);
          const staticKey = computeStaticEffectsKey(run.effects, nowMs, primaryCanvas.width, primaryCanvas.height, geomVersion, tInfo.key, holdEndMs);
          if (!staticKey || staticKey !== state.staticKey || !state.dirty) {
            const ctx = primaryCanvas.getContext('2d');
            if (ctx) {
              const painted = effectRenderer.paint(ctx, primaryCanvas.width, primaryCanvas.height, run.effects, nowMs, resolveGeometry, makePaintOpts(tInfo.theme, run.effects, list, pv));
              effectRepaints += 1;
              state.dirty = painted;
              state.staticKey = painted && staticKey ? staticKey : '';
            }
          }
          runElements.push(primaryCanvas);
        } else {
          let cSlot = pool.auxCanvases[auxIdx];
          if (!cSlot) {
            const aux = document.createElement('canvas');
            aux.className = isStageLevel ? 'wv-stage-effects' : 'wv-effect-canvas';
            aux.dataset.effectLayer = 'aux';
            aux.width = 1;
            aux.height = 1;
            aux.style.display = 'none';
            cSlot = { canvas: aux, dirty: false, visible: false, staticKey: '' };
            pool.auxCanvases.push(cSlot);
            createdAuxCanvases.add(aux);
          }
          auxIdx++;
          if (cSlot.canvas.width !== primaryCanvas.width || cSlot.canvas.height !== primaryCanvas.height) {
            cSlot.canvas.width = primaryCanvas.width;
            cSlot.canvas.height = primaryCanvas.height;
            cSlot.staticKey = '';
          }
          syncOverlayElementGeometry(cSlot.canvas, primaryCanvas, isStageLevel);
          if (!cSlot.visible) {
            cSlot.canvas.style.display = 'block';
            cSlot.visible = true;
          }
          const tInfo = getThemeFor(run.effects);
          const staticKey = computeStaticEffectsKey(run.effects, nowMs, cSlot.canvas.width, cSlot.canvas.height, geomVersion, tInfo.key, holdEndMs);
          if (!staticKey || staticKey !== cSlot.staticKey || !cSlot.dirty) {
            const ctx = cSlot.canvas.getContext('2d');
            if (ctx) {
              const painted = effectRenderer.paint(ctx, cSlot.canvas.width, cSlot.canvas.height, run.effects, nowMs, resolveGeometry, makePaintOpts(tInfo.theme, run.effects, list, pv));
              effectRepaints += 1;
              cSlot.dirty = painted;
              cSlot.staticKey = painted && staticKey ? staticKey : '';
            }
          }
          runElements.push(cSlot.canvas);
        }
      }

      if (primaryCanvasRunIdx < 0) {
        if (state.dirty) {
          clearCanvasOnce(primaryCanvas);
          state.dirty = false;
        }
        state.staticKey = '';
        if (state.visible) {
          primaryCanvas.style.display = 'none';
          state.visible = false;
        }
      }

      // Hide unused pooled redact hosts and aux canvases
      for (let i = redactIdx; i < pool.redactHosts.length; i++) {
        const rSlot = pool.redactHosts[i];
        if (rSlot.host.style.display !== 'none') {
          rSlot.host.style.display = 'none';
          rSlot.lastKey = '';
        }
      }
      for (let i = auxIdx; i < pool.auxCanvases.length; i++) {
        const cSlot = pool.auxCanvases[i];
        if (cSlot.dirty) {
          clearCanvasOnce(cSlot.canvas);
          cSlot.dirty = false;
        }
        cSlot.staticKey = '';
        if (cSlot.visible) {
          cSlot.canvas.style.display = 'none';
          cSlot.visible = false;
        }
      }

      // Align sibling DOM order around primaryCanvas so exact authored effects[] z-order holds
      if (parent) {
        const pivotIdx = primaryCanvasRunIdx >= 0 ? primaryCanvasRunIdx : runElements.length;
        for (let i = 0; i < pivotIdx; i++) {
          const el = runElements[i];
          const expectedNext = i + 1 < pivotIdx ? runElements[i + 1] : primaryCanvas;
          if (el.parentElement !== parent || el.nextSibling !== expectedNext) {
            parent.insertBefore(el, primaryCanvas);
          }
        }
        let anchor: Node = primaryCanvas;
        for (let i = pivotIdx + 1; i < runElements.length; i++) {
          const el = runElements[i];
          if (el.parentElement !== parent || el.previousSibling !== anchor) {
            parent.insertBefore(el, anchor.nextSibling);
          }
          anchor = el;
        }
      }
    };

    // 1. Stage-level effects (pre-grouped at timeline preparation)
    const stageState = {
      dirty: stageEffectsDirty,
      visible: stageEffectsVisible,
      staticKey: stageEffectsStaticKey,
    };
    syncSurface(stageEffectsCanvas, stageState, timeline.stageEffects, true);
    stageEffectsDirty = stageState.dirty;
    stageEffectsVisible = stageState.visible;
    stageEffectsStaticKey = stageState.staticKey;

    // 2. Visual-bound effects (pre-grouped at timeline preparation)
    const byVisual = timeline.effectsByVisual;
    for (const entry of htmlPool) {
      const vid = entry.assignedVisualId;
      const list = vid ? byVisual.get(vid) : undefined;
      const pv = vid ? timeline.visualsById.get(vid) : undefined;
      const state = {
        dirty: entry.effectCanvasDirty,
        visible: entry.effectCanvasVisible,
        staticKey: entry.effectStaticKey,
      };
      syncSurface(entry.effectCanvas, state, list, false, pv);
      entry.effectCanvasDirty = state.dirty;
      entry.effectCanvasVisible = state.visible;
      entry.effectStaticKey = state.staticKey;
    }
    for (const [vid, item] of mediaLayers.entries()) {
      const list = item.dom.display !== 'none' ? byVisual.get(vid) : undefined;
      const state = {
        dirty: item.effectCanvasDirty,
        visible: item.effectCanvasVisible,
        staticKey: item.effectStaticKey,
      };
      syncSurface(item.effectCanvas, state, list, false, item.prepared);
      item.effectCanvasDirty = state.dirty;
      item.effectCanvasVisible = state.visible;
      item.effectStaticKey = state.staticKey;
    }
    for (const [vid, sub] of subVideos.entries()) {
      const list = sub.dom.display !== 'none' ? byVisual.get(vid) : undefined;
      const state = {
        dirty: sub.effectCanvasDirty,
        visible: sub.effectCanvasVisible,
        staticKey: sub.effectStaticKey,
      };
      syncSurface(sub.effectCanvas, state, list, false, sub.prepared);
      sub.effectCanvasDirty = state.dirty;
      sub.effectCanvasVisible = state.visible;
      sub.effectStaticKey = state.staticKey;
    }
  }

  // A child at 2x can pause at parent time 499.5 ms. Keep fractional parent
  // times in the scan while excluding the next slice's first instant.
  function beforeEnd(endMs: number): number {
    return endMs - 1e-3;
  }

  function findEarliestInteractionPause(
    limitMs: number,
    startMsOverride?: number,
    includeStartOverride?: boolean,
  ): PauseCandidate | undefined {
    const prevMs = startMsOverride ?? lastInteractionPlayMs ?? limitMs;
    const includeStart = includeStartOverride ?? (includeInteractionStartNext || lastInteractionPlayMs === undefined);
    if (limitMs < prevMs) return undefined;

    let best: PauseCandidate | undefined;

    if (surfaceInteractions.length > 0 && host.onPauseRequest) {
      const hit = findTriggeredInteractionPause(surfaceInteractions, prevMs, limitMs, triggeredPauses, includeStart);
      if (hit) {
        const markTriggered = (): void => {
          triggeredPauses.add(hit.key);
          lastInteractionPlayMs = undefined;
          includeInteractionStartNext = false;
        };
        best = {
          pauseAtMs: hit.pauseAtMs,
          markTriggered,
          commit: () => {
            markTriggered();
            host.onPauseRequest?.(hit.pauseAtMs);
          },
        };
      }
    }

    // Recursively check nested sub-video interaction pauses within [prevMs, limitMs]
    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      const v = sub.visual;
      const playbackSegs = sub.prepared.segments && sub.prepared.segments.length > 0
        ? sub.prepared.segments
        : [{ start_ms: v.start_ms, end_ms: v.end_ms }];
      for (const pSeg of playbackSegs) {
        const segLo = Math.max(prevMs, v.start_ms, pSeg.start_ms);
        const segEndExclusive = Math.min(v.end_ms, pSeg.end_ms);
        const segHi = limitMs < segEndExclusive ? limitMs : beforeEnd(segEndExclusive);
        if (segHi < segLo) continue;
        const segIncludeStart = segLo > prevMs ? true : includeStart;
        const startClock = evaluatePreparedSubVideoClock(sub.prepared, segLo, true, 1, sub.stage.manifest.duration_ms, sub.cutIntervals);
        const endClock = evaluatePreparedSubVideoClock(sub.prepared, segHi, true, 1, sub.stage.manifest.duration_ms, sub.cutIntervals);
        if (startClock.ended) continue;
        let childCandidate: PauseCandidate | undefined;
        if (sub.cutIntervals && sub.cutIntervals.length > 0) {
          const sIdx = sub.cutIntervals.findIndex(seg => startClock.timeMs >= seg.startMs && startClock.timeMs < seg.endMs);
          const eIdx = !endClock.ended
            ? sub.cutIntervals.findIndex(seg => endClock.timeMs >= seg.startMs && endClock.timeMs < seg.endMs)
            : sub.cutIntervals.length - 1;
          if (sIdx >= 0 && eIdx >= sIdx) {
            for (let k = sIdx; k <= eIdx; k++) {
              const seg = sub.cutIntervals[k];
              const segStart = k === sIdx ? startClock.timeMs : seg.startMs;
              const segEnd = k === eIdx && !endClock.ended ? endClock.timeMs : beforeEnd(seg.endMs);
              const cand = sub.stage.findEarliestInteractionPause(segEnd, segStart, k === sIdx ? segIncludeStart : true);
              if (cand) {
                childCandidate = cand;
                break;
              }
            }
          }
        } else {
          childCandidate = sub.stage.findEarliestInteractionPause(endClock.timeMs, startClock.timeMs, segIncludeStart);
        }
        if (childCandidate) {
          const fallbackParentMs = Math.min(limitMs, Math.max(segLo, segEndExclusive - 1));
          const parentMs = mapChildTimeToParent(v, childCandidate.pauseAtMs, sub.cutIntervals, segLo) ?? fallbackParentMs;
          if (!best || parentMs < best.pauseAtMs) {
            const matchedChild = childCandidate;
            const markTriggered = (): void => {
              matchedChild.markTriggered();
              lastInteractionPlayMs = undefined;
              includeInteractionStartNext = false;
            };
            best = {
              pauseAtMs: parentMs,
              markTriggered,
              commit: () => {
                markTriggered();
                host.onPauseRequest?.(parentMs);
              },
            };
          }
          break;
        }
      }
    }

    return best;
  }

  function resolvePausePointLabel(inter: WebVideoInteraction, pauseAtMs: number): string | undefined {
    const isPureResumeCta = inter.kind === 'cta'
      && inter.action.playback === 'resume'
      && inter.action.seek === undefined
      && inter.action.reveal === undefined
      && inter.action.url === undefined;
    if (isPureResumeCta) {
      let bestTitle: string | undefined;
      let bestSpan = Infinity;
      for (const v of manifest.visuals ?? []) {
        if (v.kind !== 'html' || v.interactive_on_pause === false) continue;
        const title = v.title?.trim();
        if (!title) continue;
        if (pauseAtMs >= v.start_ms && pauseAtMs < v.end_ms) {
          const span = v.end_ms - v.start_ms;
          if (span < bestSpan) {
            bestSpan = span;
            bestTitle = title;
          }
        }
      }
      if (bestTitle) return bestTitle;
    }
    const direct = inter.label?.trim();
    if (direct) return direct;
    if (inter.kind === 'choice') {
      const joined = inter.choices.map(c => c.label.trim()).filter(Boolean).join(' / ');
      if (joined) return joined;
    }
    return undefined;
  }

  function collectInteractionPausePoints(): StageInteractionPausePoint[] {
    const points: StageInteractionPausePoint[] = [];
    for (const inter of surfaceInteractions) {
      if (!inter.pause) continue;
      const pauseAtMs = inter.pause === 'start' ? inter.start_ms : Math.max(inter.start_ms, inter.end_ms - 1);
      points.push({
        sourceMs: pauseAtMs,
        triggered: { own: [`${inter.id}:${inter.pause}`], children: {} },
        label: resolvePausePointLabel(inter, pauseAtMs),
      });
    }

    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      const childPoints = sub.stage.collectInteractionPausePoints();
      if (childPoints.length === 0) continue;
      const v = sub.visual;
      const playbackSegs = sub.prepared.segments && sub.prepared.segments.length > 0
        ? sub.prepared.segments
        : [{ start_ms: v.start_ms, end_ms: v.end_ms }];
      for (const pSeg of playbackSegs) {
        const segLo = Math.max(v.start_ms, pSeg.start_ms);
        const segEndExclusive = Math.min(v.end_ms, pSeg.end_ms);
        const segHi = beforeEnd(segEndExclusive);
        if (segHi < segLo) continue;
        const startClock = evaluatePreparedSubVideoClock(sub.prepared, segLo, true, 1, sub.stage.manifest.duration_ms, sub.cutIntervals);
        const endClock = evaluatePreparedSubVideoClock(sub.prepared, segHi, true, 1, sub.stage.manifest.duration_ms, sub.cutIntervals);
        if (startClock.ended) continue;
        let childRanges: Array<{ start: number; end: number }> = [];
        if (sub.cutIntervals && sub.cutIntervals.length > 0) {
          const sIdx = sub.cutIntervals.findIndex(seg => startClock.timeMs >= seg.startMs && startClock.timeMs < seg.endMs);
          const eIdx = !endClock.ended
            ? sub.cutIntervals.findIndex(seg => endClock.timeMs >= seg.startMs && endClock.timeMs < seg.endMs)
            : sub.cutIntervals.length - 1;
          if (sIdx >= 0 && eIdx >= sIdx) {
            for (let k = sIdx; k <= eIdx; k++) {
              const seg = sub.cutIntervals[k];
              const segStart = k === sIdx ? startClock.timeMs : seg.startMs;
              const segEnd = k === eIdx && !endClock.ended ? endClock.timeMs : beforeEnd(seg.endMs);
              if (segEnd >= segStart) childRanges.push({ start: segStart, end: segEnd });
            }
          }
        } else {
          childRanges = [{ start: startClock.timeMs, end: endClock.timeMs }];
        }
        if (childRanges.length === 0) continue;
        for (const cp of childPoints) {
          if (!childRanges.some(r => cp.sourceMs >= r.start && cp.sourceMs <= r.end)) continue;
          const parentMs = mapChildTimeToParent(v, cp.sourceMs, sub.cutIntervals, segLo);
          if (parentMs === undefined || parentMs < segLo || parentMs > segHi) continue;
          points.push({
            sourceMs: parentMs,
            triggered: { own: [], children: { [v.id]: cp.triggered } },
            label: cp.label,
          });
        }
      }
    }

    return points;
  }

  function flushInteractionPauseBefore(
    endExclusiveMs: number,
    startMsOverride?: number,
    includeStartOverride?: boolean,
  ): number | undefined {
    const best = findEarliestInteractionPause(beforeEnd(endExclusiveMs), startMsOverride, includeStartOverride);
    if (!best) return undefined;
    best.commit();
    return best.pauseAtMs;
  }

  function setInteractionClock(ms: number, includeStart = false): void {
    lastInteractionPlayMs = ms;
    includeInteractionStartNext = includeStart;
    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      const v = sub.visual;
      if (ms >= v.start_ms && ms < v.end_ms) {
        const subClock = evaluatePreparedSubVideoClock(sub.prepared, ms, true, 1, sub.stage.manifest.duration_ms, sub.cutIntervals);
        sub.lastRenderedParentMs = ms;
        sub.lastRenderedChildMs = subClock.timeMs;
        sub.stage.setInteractionClock(subClock.timeMs, includeStart);
      } else {
        sub.lastRenderedParentMs = undefined;
        sub.lastRenderedChildMs = undefined;
        sub.stage.resetInteractionClock();
      }
    }
  }

  function getTriggeredPauses(): TriggeredPausesSnapshot {
    const children: Record<string, TriggeredPausesSnapshot> = {};
    for (const [subId, sub] of subVideos.entries()) {
      if (sub.stage) children[subId] = sub.stage.getTriggeredPauses();
    }
    return { own: [...triggeredPauses], children };
  }

  function restoreTriggeredPauses(snapshot: TriggeredPausesSnapshot): void {
    triggeredPauses.clear();
    for (const k of snapshot.own) triggeredPauses.add(k);
    lastInteractionPlayMs = undefined;
    includeInteractionStartNext = false;
    for (const [subId, sub] of subVideos.entries()) {
      sub.lastRenderedParentMs = undefined;
      sub.lastRenderedChildMs = undefined;
      const childSnap = snapshot.children[subId];
      if (sub.stage && childSnap) sub.stage.restoreTriggeredPauses(childSnap);
      else sub.stage?.resetInteractionClock();
    }
  }

  function resolveInteractionGeometry(
    inter: WebVideoInteraction,
    isAttached: boolean,
    nowMs: number,
    cam: { scale: number; tx: number; ty: number },
  ): { box: NormalizedBox; rotationDeg: number; visible: boolean } {
    let box: NormalizedBox;
    if (isAttached) {
      if (inter.kind === 'hotspot' && inter.target) {
        const measureId = timeline.interactionMeasureIdById.get(inter.id) ?? `wv-inter:${inter.id}`;
        const resolved = resolveGeometry(measureId, inter.target, inter.visual);
        let measured = resolved?.box;
        if (resolved?.boxes && resolved.boxes.length > 0 && (resolved.boxes.length > 1 || !measured)) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const b of resolved.boxes) {
            minX = Math.min(minX, b.x);
            minY = Math.min(minY, b.y);
            maxX = Math.max(maxX, b.x + b.width);
            maxY = Math.max(maxY, b.y + b.height);
          }
          if (maxX > minX && maxY > minY) {
            measured = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
          }
        }
        if (!measured) {
          return { box: { x: 0, y: 0, width: 0, height: 0 }, rotationDeg: 0, visible: false };
        }
        box = measured;
      } else {
        box = { x: 0, y: 0, width: 1, height: 1 };
      }
    } else {
      const pt = inter.point ?? { x: 0.5, y: 0.5 };
      box = { x: pt.x, y: pt.y, width: 0, height: 0 };
    }
    let isFrameSpace = false;
    let rotationDeg = 0;
    if (inter.visual) {
      const pv = timeline.visualsById.get(inter.visual);
      if (pv) {
        isFrameSpace = pv.visual.space === 'frame';
        const vs = evaluatePreparedVisualState(timeline, pv, nowMs);
        const vx = vs.box.x + vs.offsetX;
        const vy = vs.box.y + vs.offsetY;
        const vw = vs.box.width;
        const vh = vs.box.height;
        const vcx = vx + vw / 2;
        const vcy = vy + vh / 2;
        const s = vs.scale;
        rotationDeg = isAttached ? vs.rotationDeg : 0;
        const bw = box.width * vw * s;
        const bh = box.height * vh * s;
        let dx = (box.x + box.width / 2 - 0.5) * vw * s;
        let dy = (box.y + box.height / 2 - 0.5) * vh * s;
        if (vs.rotationDeg !== 0) {
          const aspect = manifest.viewport.width / Math.max(1, manifest.viewport.height);
          const rad = (vs.rotationDeg * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const dxA = dx * aspect;
          dx = (dxA * cos - dy * sin) / aspect;
          dy = dxA * sin + dy * cos;
        }
        const cx = vcx + dx;
        const cy = vcy + dy;
        box = {
          x: cx - bw / 2,
          y: cy - bh / 2,
          width: bw,
          height: bh,
        };
      }
    }
    if (!isFrameSpace && (cam.scale !== 1 || cam.tx !== 0 || cam.ty !== 0)) {
      box = {
        x: 0.5 + (box.x - 0.5 + cam.tx) * cam.scale,
        y: 0.5 + (box.y - 0.5 + cam.ty) * cam.scale,
        width: box.width * cam.scale,
        height: box.height * cam.scale,
      };
    }
    return { box, rotationDeg, visible: true };
  }

  function positionInteractionElement(
    entry: {
      wrap: HTMLElement;
      isAttached: boolean;
      kind: WebVideoInteraction['kind'];
      labelEl?: HTMLElement;
      lastStyleKey: string;
    },
    geom: { box: NormalizedBox; rotationDeg: number; visible: boolean },
  ): void {
    const { box, rotationDeg, visible } = geom;
    if (entry.isAttached) {
      if (!visible) {
        if (entry.lastStyleKey !== 'hidden') {
          entry.lastStyleKey = 'hidden';
          entry.wrap.style.display = 'none';
        }
        return;
      }
      const left = `${box.x * 100}%`;
      const top = `${box.y * 100}%`;
      const width = `${box.width * 100}%`;
      const height = `${box.height * 100}%`;
      const transform = rotationDeg !== 0 ? `rotate(${rotationDeg}deg)` : '';
      const key = `${left}|${top}|${width}|${height}|${transform}`;
      if (key === entry.lastStyleKey) return;
      entry.lastStyleKey = key;
      if (entry.wrap.style.display) entry.wrap.style.display = '';
      entry.wrap.style.left = left;
      entry.wrap.style.top = top;
      entry.wrap.style.width = width;
      entry.wrap.style.height = height;
      entry.wrap.style.transformOrigin = transform ? 'center center' : '';
      entry.wrap.style.transform = transform;
    } else {
      const rawX = box.x + box.width / 2;
      const rawY = box.y + box.height / 2;
      const hostW = interactionsHost.clientWidth || stagePxW;
      const hostH = interactionsHost.clientHeight || stagePxH;
      const key = `${rawX.toFixed(5)}|${rawY.toFixed(5)}|${hostW}x${hostH}`;
      if (key === entry.lastStyleKey) return;
      if (entry.wrap.style.transform) entry.wrap.style.transform = '';
      if ((entry.kind === 'cta' || entry.kind === 'choice') && hostW > 0 && hostH > 0) {
        const w = entry.wrap.offsetWidth;
        const h = entry.wrap.offsetHeight;
        if (w > 0 && h > 0) {
          const pad = Math.min(8, hostW * 0.02, hostH * 0.02);
          const minX = Math.min(hostW / 2, w / 2 + pad);
          const maxX = Math.max(hostW / 2, hostW - w / 2 - pad);
          const minY = Math.min(hostH / 2, h / 2 + pad);
          const maxY = Math.max(hostH / 2, hostH - h / 2 - pad);
          const cx = clamp(rawX * hostW, minX, maxX);
          const cy = clamp(rawY * hostH, minY, maxY);
          entry.wrap.style.left = `${(cx / hostW) * 100}%`;
          entry.wrap.style.top = `${(cy / hostH) * 100}%`;
          entry.lastStyleKey = key;
          return;
        }
        entry.wrap.style.left = `${rawX * 100}%`;
        entry.wrap.style.top = `${rawY * 100}%`;
        return;
      }
      entry.wrap.style.left = `${rawX * 100}%`;
      entry.wrap.style.top = `${rawY * 100}%`;
      if (entry.labelEl && hostW > 0 && hostH > 0) {
        const lw = entry.labelEl.offsetWidth;
        const lh = entry.labelEl.offsetHeight;
        const bh = entry.wrap.offsetHeight || 38;
        if (lw > 0 && lh > 0) {
          const pad = Math.min(8, hostW * 0.02, hostH * 0.02);
          const cx = rawX * hostW;
          const cy = rawY * hostH;
          const minShift = pad + lw / 2 - cx;
          const maxShift = hostW - pad - lw / 2 - cx;
          const shiftX = minShift <= maxShift ? clamp(0, minShift, maxShift) : hostW / 2 - cx;
          entry.labelEl.style.setProperty('--wv-label-shift', `${Math.round(shiftX)}px`);
          if (cy + bh / 2 + 8 + lh > hostH - pad && cy - bh / 2 - 8 - lh >= pad) {
            entry.labelEl.dataset.placement = 'top';
          } else {
            delete entry.labelEl.dataset.placement;
          }
          entry.lastStyleKey = key;
        }
        return;
      }
      entry.lastStyleKey = key;
    }
  }

  function updateActiveInteractions(nowMs: number, holdEndMs?: number): void {
    // Membership is stable between boundaries, even when seeking backwards.
    // Geometry can still change on every frame.
    if (holdEndMs === undefined && activeHoldEndMs === undefined && nowMs >= activeFromMs && nowMs < activeUntilMs) return;
    if (holdEndMs !== undefined && activeHoldEndMs === holdEndMs && nowMs === holdEndMs) return;
    for (const inter of activeInteractions) {
      if (isIntervalActive(inter.start_ms, inter.end_ms, nowMs, holdEndMs)) continue;
      renderedInteractions.get(inter.id)?.wrap.remove();
      renderedInteractions.delete(inter.id);
    }
    activeInteractions.length = 0;
    activeHoldEndMs = holdEndMs;
    activeFromMs = 0;
    activeUntilMs = Infinity;
    for (const inter of surfaceInteractions) {
      if (isIntervalActive(inter.start_ms, inter.end_ms, nowMs, holdEndMs)) {
        activeFromMs = Math.max(activeFromMs, inter.start_ms);
        activeUntilMs = Math.min(activeUntilMs, inter.end_ms);
        activeInteractions.push(inter);
      } else if (nowMs < inter.start_ms) {
        activeUntilMs = Math.min(activeUntilMs, inter.start_ms);
      } else if (nowMs >= inter.end_ms) {
        activeFromMs = Math.max(activeFromMs, inter.end_ms);
      }
    }
  }

  function renderInteractions(
    nowMs: number,
    cam: { scale: number; tx: number; ty: number } = lastCam,
    holdEndMs?: number,
  ): void {
    updateActiveInteractions(nowMs, holdEndMs);
    for (let i = 0; i < activeInteractions.length; i++) {
      const inter = activeInteractions[i];
      const existing = renderedInteractions.get(inter.id);
      const isAttached = inter.kind === 'hotspot' && !inter.point && (Boolean(inter.target) || Boolean(inter.visual));
      const geom = resolveInteractionGeometry(inter, isAttached, nowMs, cam);
      if (existing && existing.isAttached === isAttached) {
        positionInteractionElement(existing, geom);
        continue;
      }
      if (existing) {
        existing.wrap.remove();
        renderedInteractions.delete(inter.id);
      }

      const wrap = document.createElement('div');
      wrap.className = isAttached ? 'wv-inter-item wv-inter-item-attached' : 'wv-inter-item';
      wrap.dataset.interactionId = inter.id;

      const runAction = (
        action: WebVideoAction,
        choice?: WebVideoInteractionChoice,
        handledByAnchor?: boolean,
      ): boolean | void => host.onInteractionAction?.(inter, action, choice, handledByAnchor);

      const createInteractiveTrigger = (
        action: WebVideoAction,
        className: string,
        choice?: WebVideoInteractionChoice,
      ): HTMLElement => {
        const linkHref = action.url ? safeHref(action.url) : undefined;
        let el: HTMLElement;
        if (linkHref) {
          const anchor = document.createElement('a');
          anchor.href = linkHref;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.className = className;
          el = anchor;
        } else {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = className;
          el = button;
        }
        el.addEventListener('click', e => {
          e.stopPropagation();
          const allowDefault = runAction(action, choice, Boolean(linkHref));
          if (linkHref && allowDefault === false) {
            e.preventDefault();
          }
        });
        return el;
      };

      let labelEl: HTMLElement | undefined;
      if (inter.kind === 'cta') {
        const btn = createInteractiveTrigger(inter.action, 'wv-inter-cta');
        btn.textContent = inter.label || 'Continue';
        wrap.appendChild(btn);
      } else if (inter.kind === 'hotspot') {
        const btn = createInteractiveTrigger(inter.action, isAttached ? 'wv-inter-hotspot-attached' : 'wv-inter-hotspot');
        btn.setAttribute('aria-label', inter.label || 'Interactive hotspot');
        if (!isAttached && inter.label) {
          const lbl = document.createElement('span');
          lbl.textContent = inter.label;
          btn.appendChild(lbl);
          labelEl = lbl;
        }
        wrap.appendChild(btn);
      } else if (inter.kind === 'choice') {
        const card = document.createElement('div');
        card.className = 'wv-inter-choice';
        card.addEventListener('click', e => e.stopPropagation());
        if (inter.label) {
          const h = document.createElement('p');
          h.className = 'wv-inter-choice-title';
          h.textContent = inter.label;
          card.appendChild(h);
        }
        const list = document.createElement('div');
        list.className = 'wv-inter-choice-list';
        for (const ch of inter.choices ?? []) {
          const btn = createInteractiveTrigger(ch.action, 'wv-inter-choice-btn', ch);
          if (ch.id) btn.dataset.choiceId = ch.id;
          btn.textContent = ch.label;
          list.appendChild(btn);
        }
        card.appendChild(list);
        wrap.appendChild(card);
      }
      const entry = { wrap, isAttached, kind: inter.kind, labelEl, lastStyleKey: '' };
      renderedInteractions.set(inter.id, entry);
      interactionsHost.insertBefore(wrap, interactionsHost.children.item(i));
      positionInteractionElement(entry, geom);
    }
  }

  function syncInteractions(
    nowMs: number,
    playing: boolean,
    cam: { scale: number; tx: number; ty: number } = lastCam,
    holdEndMs?: number,
  ): void {
    lastInteractionPlayMs = playing ? nowMs : undefined;
    includeInteractionStartNext = false;
    renderInteractions(nowMs, cam, holdEndMs);
  }

  function resize(widthPx: number, heightPx: number): boolean {
    const nextW = Math.max(1, Math.round(widthPx));
    const nextH = Math.max(1, Math.round(heightPx));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const nextCw = Math.max(1, Math.round(nextW * dpr));
    const nextCh = Math.max(1, Math.round(nextH * dpr));
    const initialized = Boolean(stageEl.style.width && stageEl.style.height);
    const sizeChanged = nextW !== stagePxW || nextH !== stagePxH;
    const canvasChanged = stageEffectsCanvas.width !== nextCw || stageEffectsCanvas.height !== nextCh;
    if (initialized && !sizeChanged && !canvasChanged) return false;

    if (sizeChanged || canvasChanged) layoutGen++;
    stagePxW = nextW;
    stagePxH = nextH;
    stageEl.style.width = `${stagePxW}px`;
    stageEl.style.height = `${stagePxH}px`;
    if (canvasChanged) {
      stageEffectsCanvas.width = nextCw;
      stageEffectsCanvas.height = nextCh;
      stageEffectsDirty = false;
      stageEffectsStaticKey = '';
      geomVersion++;
    }
    if (sizeChanged) {
      for (const entry of htmlPool) {
        if (entry.loaded && entry.assignedVisualId) {
          requestHtmlMeasurements(entry, entry.assignedVisualId);
        }
      }
    }
    return true;
  }

  function syncHtmlLayers(
    visualNowMs: number,
    isSeek: boolean,
    playing: boolean,
    playbackRate: number,
    muted: boolean,
    volume: number,
    settling: boolean,
    holdEndMs?: number,
  ): void {
    const activeChapterId = resolveChapterIdAt(visualNowMs, holdEndMs);
    const usedPool = new Set<HtmlPoolEntry>();
    for (const pv of timeline.htmlVisuals) {
      const hv = pv.visual as HtmlVisual;
      if (!isIntervalActive(hv.start_ms, hv.end_ms, visualNowMs, holdEndMs)) continue;
      const src = htmlViewUrl(hv.src);
      if (!src) continue;
      let entry = htmlPool.find(e => !usedPool.has(e) && e.src === src && e.assignedVisualId === hv.id)
        ?? htmlPool.find(e => !usedPool.has(e) && e.src === src);
      if (!entry) continue;
      usedPool.add(entry);
      const visualChanged = entry.assignedVisualId !== hv.id;
      if (visualChanged) entry.lastContext = undefined;
      entry.assignedVisualId = hv.id;
      applyLayerTransform(entry.wrapper, entry.effectCanvas, entry.dom, pv, visualNowMs);
      const htmlPlaying = settling ? true : playing;
      const allowInteractive = !htmlPlaying && hv.interactive_on_pause !== false;
      if (entry.dom.interactive !== allowInteractive) {
        entry.dom.interactive = allowInteractive;
        entry.wrapper.classList.toggle('wv-interactive', allowInteractive);
        if (!allowInteractive) releaseHtmlFrameFocus(entry);
      }

      const stepVal = evaluatePreparedHtmlStep(pv, visualNowMs);

      let mediaSync: WebVideoStepMediaSync[] | undefined;
      if (pv.htmlMedia && pv.htmlMedia.length > 0) {
        mediaSync = pv.htmlMedia.map(m => ({
          target: m.target,
          ...evaluateVideoSegmentTimeSorted(
            m.segments,
            hv.start_ms,
            visualNowMs,
            playing,
            playbackRate,
            muted,
            volume,
            holdEndMs,
          ),
        }));
      }

      const viewChanged = visualChanged || entry.lastView !== hv.view || entry.lastStep !== stepVal;
      if (viewChanged) {
        retirePendingMeasurements(entry);
        entry.measured.clear();
        entry.effectStaticKey = '';
        geomVersion++;
      }
      entry.lastView = hv.view;
      entry.lastStep = stepVal;
      if (entry.loaded || entry.ready) {
        syncHtmlEntryContext(entry, activeChapterId, visualChanged);
        postToHtmlEntry(entry, {
          type: 'webvideo:step',
          view: hv.view,
          step: stepVal,
          seek: isSeek,
          elapsedMs: visualNowMs,
          playing: htmlPlaying,
          rate: playbackRate,
          muted,
          media: mediaSync,
        });
        if (viewChanged) requestHtmlMeasurements(entry, hv.id);
      }
    }
    for (const entry of htmlPool) {
      if (!usedPool.has(entry)) {
        if (entry.assignedVisualId !== undefined) {
          suspendHtmlEntryMedia(entry, playbackRate, true);
          retirePendingMeasurements(entry);
          entry.assignedVisualId = undefined;
          entry.lastView = undefined;
          entry.lastStep = undefined;
          entry.lastContext = undefined;
          entry.suppressedBridgeKeys.length = 0;
        }
        if (entry.dom.display !== 'none') {
          entry.dom.display = 'none';
          entry.wrapper.style.display = 'none';
        }
        hideSurfaceOverlays(entry.effectCanvas);
        if (entry.effectCanvasDirty) {
          clearCanvasOnce(entry.effectCanvas);
          entry.effectCanvasDirty = false;
        }
        if (entry.effectCanvasVisible) {
          entry.effectCanvas.style.display = 'none';
          entry.effectCanvasVisible = false;
        }
        if (entry.dom.interactive) {
          entry.dom.interactive = false;
          entry.wrapper.classList.remove('wv-interactive');
        }
        releaseHtmlFrameFocus(entry);
      }
    }
  }

  function renderFrame(
    nowMs: number,
    isSeek: boolean,
    playing: boolean,
    playbackRate: number,
    muted: boolean,
    volume: number,
    settling = false,
    holdEndOverride?: number,
  ): void {
    const prevRenderedNowMs = lastRenderedNowMs;
    lastRenderedNowMs = nowMs;
    const wrappedBack = nowMs < prevRenderedNowMs;
    lastRenderedRate = playbackRate;
    lastRenderedMuted = muted;
    lastRenderedVolume = volume;
    const vt = resolveVisualTime(nowMs, holdEndOverride);
    const visualNowMs = vt.nowMs;
    const holdEndMs = vt.holdEndMs;
    lastRenderedHoldEndMs = holdEndMs;

    // Arbitrate earliest interaction pause across parent + all nested sub-videos before rendering (#2)
    if (depth === 0 && playing && !isSeek && host.onPauseRequest) {
      const earliest = findEarliestInteractionPause(visualNowMs);
      if (earliest) {
        earliest.commit();
        if (!host.getAudioState().playing) return;
      }
    }

    // 1. Stage camera
    const cam = evaluatePreparedCamera(timeline, visualNowMs, (move, atMs) => {
      if (move.target?.box) {
        if (move.visual) {
          const pv = timeline.visualsById.get(move.visual);
          if (pv) {
            const vs = evaluatePreparedVisualState(timeline, pv, atMs);
            return projectBoxThroughVisualState(move.target.box, vs, timeline.aspect);
          }
        }
        return move.target.box;
      }
      return FULL_STAGE_BOX;
    }, holdEndMs);
    lastCam = cam;
    const nextStageTransform = cam.scale !== 1
      ? `scale(${cam.scale}) translate(${cam.tx * 100}%, ${cam.ty * 100}%)`
      : '';
    if (nextStageTransform !== lastStageTransform) {
      lastStageTransform = nextStageTransform;
      stageGroup.style.transform = nextStageTransform;
    }

    // 2. Active HTML visuals -> assign to pooled iframes
    syncHtmlLayers(visualNowMs, isSeek, playing, playbackRate, muted, volume, settling, holdEndMs);

    // 3. SVG, Image, and Video layers
    for (const item of mediaLayers.values()) {
      const v = item.visual;
      const active = isIntervalActive(v.start_ms, v.end_ms, visualNowMs, holdEndMs);
      if (!active) {
        if (item.dom.display !== 'none') {
          item.dom.display = 'none';
          item.wrapper.style.display = 'none';
        }
        hideSurfaceOverlays(item.effectCanvas);
        if (item.effectCanvasDirty) {
          clearCanvasOnce(item.effectCanvas);
          item.effectCanvasDirty = false;
        }
        if (item.effectCanvasVisible) {
          item.effectCanvas.style.display = 'none';
          item.effectCanvasVisible = false;
        }
        if (v.kind === 'video') {
          const vid = item.el as HTMLVideoElement;
          if (!vid.paused) vid.pause();
          clearVideoSeekGrace(item);
          clearVideoSeekRecovery(item);
          item.lastHoldTargetSec = undefined;
          item.videoActivePlaying = false;
          item.videoWaiting = false;
          item.videoTargetSec = undefined;
          item.pendingVideoSeekSec = undefined;
          item.videoSeekTargetSec = undefined;
        }
        continue;
      }

      applyLayerTransform(item.wrapper, item.effectCanvas, item.dom, item.prepared, visualNowMs, item.inner, item.el);

      if (v.kind === 'image' && item.prepared.imageFrames && item.prepared.imageFrames.length > 0) {
        const resolved = evaluatePreparedImageFrameUrl(item.prepared, visualNowMs);
        const busted = resolved ? withCacheBust(resolved) : undefined;
        if (busted && item.lastFrameSrc !== busted) {
          item.lastFrameSrc = busted;
          (item.el as HTMLImageElement).src = busted;
        }
      } else if (v.kind === 'video') {
        const vid = item.el as HTMLVideoElement;
        const segState = evaluatePreparedVideoSegment(
          item.prepared,
          visualNowMs,
          playing,
          playbackRate,
          v.muted ?? muted,
          v.volume ?? volume,
          holdEndMs,
        );
        const segTimeSec = segState.timeMs / 1000;
        item.videoActivePlaying = segState.playing;
        item.videoTargetSec = segTimeSec;
        if (isSeek && item.videoError && item.videoErrorRecoverableOnSeek) {
          item.videoError = undefined;
          item.videoErrorRecoverableOnSeek = false;
        }
        const nextMuted = muted || segState.muted;
        if (item.lastMediaMuted !== nextMuted) {
          item.lastMediaMuted = nextMuted;
          vid.muted = nextMuted;
        }
        const nextVolume = clamp(segState.volume * volume, 0, 1);
        if (item.lastMediaVolume !== nextVolume) {
          item.lastMediaVolume = nextVolume;
          vid.volume = nextVolume;
        }
        const nextRate = clamp(segState.rate, 0.1, 16);
        if (item.lastMediaRate !== nextRate) {
          item.lastMediaRate = nextRate;
          vid.playbackRate = nextRate;
        }
        const recoveringReload = item.videoSeekRecovery?.mode === 'reloading';
        if (vid.readyState >= 1) {
          const clampedTarget = clampVideoTime(vid, segTimeSec);
          if (!recoveringReload) {
            item.pendingVideoSeekSec = undefined;
          } else {
            item.pendingVideoSeekSec = clampedTarget;
          }
          if (segState.playing) {
            item.lastHoldTargetSec = undefined;
            const drift = Math.abs(vid.currentTime - clampedTarget);
            const alreadySeekingTarget = isSeekingToTarget(item, vid, clampedTarget);
            const alreadyAtTarget = !vid.seeking && !vid.ended && drift <= VIDEO_SEEK_EPSILON_SEC;
            const recoveryOwnsSeek = Boolean(item.videoSeekRecovery)
              && Math.abs(item.videoSeekRecovery!.targetSec - clampedTarget) <= VIDEO_SEEK_EPSILON_SEC
              && (vid.seeking || recoveringReload);
            const shouldSeek = !recoveryOwnsSeek && (
              (isSeek && !alreadySeekingTarget && !alreadyAtTarget)
              || (wrappedBack && (drift > VIDEO_SEEK_EPSILON_SEC || vid.ended))
              || (!vid.seeking && drift > 0.28)
            );
            if (shouldSeek) {
              const canGraceSeek = !isSeek
                && nextMuted
                && (vid.readyState >= 3 || (vid.ended && vid.readyState >= 2))
                && isTimeBuffered(vid, clampedTarget);
              item.videoWaiting = false;
              clearVideoSeekGrace(item);
              clearVideoSeekRecovery(item);
              issueVideoSeek(item, vid, clampedTarget);
              if (canGraceSeek && vid.seeking) {
                armVideoSeekGrace(item, clampedTarget, vid.readyState < 3);
              }
            } else if (!vid.seeking && !recoveringReload) {
              item.videoSeekTargetSec = undefined;
              clearVideoSeekGrace(item);
              clearVideoSeekRecovery(item);
            }
          } else {
            clearVideoSeekGrace(item);
            clearVideoSeekRecovery(item);
            const targetChanged = item.lastHoldTargetSec === undefined
              || Math.abs(item.lastHoldTargetSec - clampedTarget) > VIDEO_SEEK_EPSILON_SEC;
            if (isSeek || targetChanged) {
              item.lastHoldTargetSec = clampedTarget;
              const alreadySeekingTarget = isSeekingToTarget(item, vid, clampedTarget);
              const alreadyAtTarget = !vid.seeking && !vid.ended && Math.abs(vid.currentTime - clampedTarget) <= VIDEO_SEEK_EPSILON_SEC;
              if (!alreadySeekingTarget && !alreadyAtTarget) {
                issueVideoSeek(item, vid, clampedTarget);
              }
            }
          }
        } else {
          clearVideoSeekGrace(item);
          if (!segState.playing) clearVideoSeekRecovery(item);
          item.lastHoldTargetSec = undefined;
          item.pendingVideoSeekSec = segTimeSec;
        }
        if (segState.playing && !item.videoError) {
          const holdPaused = Boolean(item.videoSeekRecovery?.holdPausedUntilSeeked)
            && (vid.seeking || item.pendingVideoSeekSec !== undefined);
          if (isVideoAtEnd(vid, segTimeSec)) {
            clearVideoSeekGrace(item);
            clearVideoSeekRecovery(item);
            item.videoWaiting = false;
          } else if (!holdPaused && vid.paused && !vid.ended) {
            vid.play().catch(() => {});
          }
          syncVideoSeekWatchdog(item, vid);
        } else {
          clearVideoSeekGrace(item);
          clearVideoSeekRecovery(item);
          item.videoWaiting = false;
          if (!vid.paused) {
            vid.pause();
          }
        }
      }
    }

    // 4. Nested kind: "webvideo" layers
    for (const sub of subVideos.values()) {
      const v = sub.visual;
      const active = isIntervalActive(v.start_ms, v.end_ms, visualNowMs, holdEndMs);
      if (!active) {
        if (sub.dom.display !== 'none') {
          sub.dom.display = 'none';
          sub.wrapper.style.display = 'none';
        }
        hideSurfaceOverlays(sub.effectCanvas);
        if (sub.effectCanvasDirty) {
          clearCanvasOnce(sub.effectCanvas);
          sub.effectCanvasDirty = false;
        }
        if (sub.effectCanvasVisible) {
          sub.effectCanvas.style.display = 'none';
          sub.effectCanvasVisible = false;
        }
        if (sub.lastActive && sub.stage) {
          sub.stage.suspendMedia();
        }
        sub.lastActive = false;
        sub.lastRenderedParentMs = undefined;
        sub.lastRenderedChildMs = undefined;
        sub.lastAudioParentMs = undefined;
        sub.lastAudioChildMs = undefined;
        continue;
      }
      sub.lastActive = true;
      const { widthPx, heightPx, crop } = applyLayerTransform(sub.wrapper, sub.effectCanvas, sub.dom, sub.prepared, visualNowMs);
      if (!sub.stage) continue;

      const childVp = sub.stage.manifest.viewport;
      const fit = v.fit ?? 'contain';
      const layout = computeCroppedMediaLayout(widthPx, heightPx, childVp.width, childVp.height, fit, crop);
      const iLeft = `${layout.cropBoxX}px`;
      const iTop = `${layout.cropBoxY}px`;
      const iW = `${layout.cropBoxW}px`;
      const iH = `${layout.cropBoxH}px`;
      if (sub.dom.innerLeft !== iLeft) { sub.dom.innerLeft = iLeft; sub.inner.style.left = iLeft; }
      if (sub.dom.innerTop !== iTop) { sub.dom.innerTop = iTop; sub.inner.style.top = iTop; }
      if (sub.dom.innerWidth !== iW) { sub.dom.innerWidth = iW; sub.inner.style.width = iW; }
      if (sub.dom.innerHeight !== iH) { sub.dom.innerHeight = iH; sub.inner.style.height = iH; }
      if (sub.dom.innerTransform !== '') { sub.dom.innerTransform = ''; sub.inner.style.transform = ''; }
      const subLeftStr = `${layout.mediaX}px`;
      const subTopStr = `${layout.mediaY}px`;
      if (sub.dom.subLeft !== subLeftStr) {
        sub.dom.subLeft = subLeftStr;
        sub.subStageEl.style.left = subLeftStr;
      }
      if (sub.dom.subTop !== subTopStr) {
        sub.dom.subTop = subTopStr;
        sub.subStageEl.style.top = subTopStr;
      }
      sub.stage.resize(layout.mediaW, layout.mediaH);

      const subClock = evaluatePreparedSubVideoClock(
        sub.prepared,
        visualNowMs,
        playing,
        playbackRate,
        sub.stage.manifest.duration_ms,
        sub.cutIntervals,
        holdEndMs,
      );
      let childJump = false;
      if (!isSeek && subClock.playing && sub.lastRenderedChildMs !== undefined) {
        if (subClock.timeMs < sub.lastRenderedChildMs) {
          childJump = true;
        } else if (sub.cutIntervals && sub.cutIntervals.length > 0) {
          const prevSegIdx = sub.cutIntervals.findIndex(
            seg => sub.lastRenderedChildMs! >= seg.startMs && sub.lastRenderedChildMs! < seg.endMs,
          );
          const nextSegIdx = !subClock.ended
            ? sub.cutIntervals.findIndex(seg => subClock.timeMs >= seg.startMs && subClock.timeMs < seg.endMs)
            : -1;
          if (prevSegIdx !== nextSegIdx) childJump = true;
        } else if (sub.lastRenderedParentMs !== undefined) {
          const expectedMs = sub.lastRenderedChildMs + (visualNowMs - sub.lastRenderedParentMs) * (subClock.rate / playbackRate);
          if (Math.abs(subClock.timeMs - expectedMs) > 1e-3) {
            childJump = true;
          }
        }
      }
      sub.lastRenderedParentMs = subClock.playing ? visualNowMs : undefined;
      sub.lastRenderedChildMs = subClock.playing ? subClock.timeMs : undefined;
      const childHoldEndMs = holdEndMs !== undefined && subClock.active && subClock.timeMs > 0
        ? subClock.timeMs
        : undefined;
      sub.stage.renderFrame(
        subClock.timeMs,
        isSeek || childJump,
        subClock.playing,
        subClock.rate,
        muted || subClock.muted,
        clamp(volume * subClock.volume, 0, 1),
        settling,
        childHoldEndMs,
      );
      // If a child interaction paused the player synchronously, abort this stale playing render pass
      if (playing && !host.getAudioState().playing) return;
    }

    // 5. Vector effects & stage interactions
    renderEffectsOnly(visualNowMs, holdEndMs);
    if (settling) {
      interactionsHost.hidden = true;
      interactionsHost.innerHTML = '';
    } else {
      syncInteractions(visualNowMs, playing, cam, holdEndMs);
    }
    syncVideoBufferingState();
  }

  function isSeekingToTarget(item: MediaLayerEntry, vid: HTMLVideoElement, targetSec: number): boolean {
    return vid.seeking
      && item.videoSeekTargetSec !== undefined
      && Math.abs(item.videoSeekTargetSec - targetSec) <= VIDEO_SEEK_EPSILON_SEC;
  }

  function issueVideoSeek(item: MediaLayerEntry, vid: HTMLVideoElement, targetSec: number): void {
    item.videoSeekTargetSec = targetSec;
    try { vid.currentTime = targetSec; } catch { /* ignore */ }
    if (!vid.seeking) {
      item.videoSeekTargetSec = undefined;
    }
  }

  function clearVideoSeekRecovery(item: MediaLayerEntry): void {
    const recovery = item.videoSeekRecovery;
    if (!recovery) return;
    if (recovery.timer !== undefined) clearTimeout(recovery.timer);
    item.videoSeekRecovery = undefined;
  }

  function scheduleVideoSeekRecoveryTimer(item: MediaLayerEntry, vid: HTMLVideoElement, delayMs: number): void {
    const recovery = item.videoSeekRecovery;
    if (!recovery || destroyed) return;
    if (recovery.timer !== undefined) clearTimeout(recovery.timer);
    recovery.timer = setTimeout(() => {
      if (destroyed || item.videoSeekRecovery !== recovery) return;
      recovery.timer = undefined;
      runVideoSeekRecoveryStep(item, vid);
    }, delayMs);
  }

  function failStuckVideoSeek(item: MediaLayerEntry, vid: HTMLVideoElement, targetSec: number): void {
    if (destroyed) return;
    clearVideoSeekGrace(item);
    clearVideoSeekRecovery(item);
    item.pendingVideoSeekSec = undefined;
    item.videoSeekTargetSec = undefined;
    item.videoWaiting = false;
    if (!vid.paused) {
      try { vid.pause(); } catch { /* ignore */ }
    }
    const displaySrc = sanitizeMediaErrorUrl(item.visual.src ?? '', manifestUrl);
    const message = `Video "${item.visual.id}" (${displaySrc}) stalled while seeking to ${formatSeekTimeLabel(targetSec)}. Seek again or reload to retry.`;
    item.videoError = message;
    item.videoErrorRecoverableOnSeek = true;
    syncVideoBufferingState();
    host.onMediaError?.({
      visualId: item.visual.id,
      src: displaySrc,
      message,
    });
  }

  function runVideoSeekRecoveryStep(item: MediaLayerEntry, vid: HTMLVideoElement): void {
    const recovery = item.videoSeekRecovery;
    if (!recovery || destroyed) return;
    if (!item.videoActivePlaying || item.videoError || isVideoAtEnd(vid, item.videoTargetSec)) {
      clearVideoSeekRecovery(item);
      return;
    }
    const settled = !vid.seeking
      && item.pendingVideoSeekSec === undefined
      && (vid.readyState >= 3 || isVideoAtEnd(vid, item.videoTargetSec));
    if (settled) {
      clearVideoSeekRecovery(item);
      item.videoSeekTargetSec = undefined;
      item.videoWaiting = false;
      syncVideoBufferingState();
      return;
    }

    if (recovery.mode === 'unbuffered' && recovery.attempts === 0) {
      const nextBufferedEnd = getLastBufferedEndSec(vid);
      const prevBufferedEnd = recovery.lastBufferedEndSec ?? 0;
      if (nextBufferedEnd > prevBufferedEnd + VIDEO_BUFFERED_EPSILON_SEC) {
        recovery.lastBufferedEndSec = nextBufferedEnd;
        scheduleVideoSeekRecoveryTimer(item, vid, VIDEO_UNBUFFERED_SEEK_STALL_MS);
        return;
      }
    }

    const targetSec = clampVideoTime(vid, item.videoTargetSec ?? recovery.targetSec);
    recovery.targetSec = targetSec;

    if (recovery.attempts >= VIDEO_MAX_SEEK_RECOVERY_ATTEMPTS) {
      failStuckVideoSeek(item, vid, targetSec);
      return;
    }

    recovery.attempts += 1;
    clearVideoSeekGrace(item);

    if (recovery.attempts === 1 && vid.readyState >= 1) {
      recovery.mode = 'ready';
      recovery.holdPausedUntilSeeked = true;
      const nudgedSec = computeRecoveryNudgeSec(vid, targetSec);
      if (!vid.paused) {
        try { vid.pause(); } catch { /* ignore */ }
      }
      issueVideoSeek(item, vid, nudgedSec);
      if (!vid.seeking) {
        recovery.holdPausedUntilSeeked = false;
        if (vid.readyState >= 3) {
          clearVideoSeekRecovery(item);
          item.videoWaiting = false;
          syncVideoBufferingState();
          return;
        }
        if (vid.paused && !vid.ended && (isLayerVideoBuffering(item) || (host.getAudioState().playing && !isVideoBuffering()))) {
          vid.play().catch(() => {});
        }
      }
      scheduleVideoSeekRecoveryTimer(item, vid, VIDEO_RECOVERY_RETRY_MS);
      return;
    }

    if (recovery.attempts === 2 && vid.readyState >= 1) {
      recovery.mode = 'ready';
      recovery.holdPausedUntilSeeked = false;
      issueVideoSeek(item, vid, targetSec);
      if (vid.paused && !vid.ended) {
        vid.play().catch(() => {});
      }
      if (!vid.seeking && vid.readyState >= 3) {
        clearVideoSeekRecovery(item);
        item.videoWaiting = false;
        syncVideoBufferingState();
        return;
      }
      scheduleVideoSeekRecoveryTimer(item, vid, VIDEO_RECOVERY_RETRY_MS);
      return;
    }

    recovery.attempts = VIDEO_MAX_SEEK_RECOVERY_ATTEMPTS;
    recovery.mode = 'reloading';
    recovery.holdPausedUntilSeeked = true;
    item.pendingVideoSeekSec = targetSec;
    item.videoSeekTargetSec = undefined;
    if (!vid.paused) {
      try { vid.pause(); } catch { /* ignore */ }
    }
    try { vid.load(); } catch { /* ignore */ }
    scheduleVideoSeekRecoveryTimer(item, vid, VIDEO_RECOVERY_RELOAD_MS);
  }

  function syncVideoSeekWatchdog(item: MediaLayerEntry, vid: HTMLVideoElement): void {
    if (destroyed || item.visual.kind !== 'video') return;
    if (!item.videoActivePlaying || item.videoError || isVideoAtEnd(vid, item.videoTargetSec)) {
      clearVideoSeekRecovery(item);
      return;
    }
    const hasPendingReload = item.videoSeekRecovery?.mode === 'reloading' && item.pendingVideoSeekSec !== undefined;
    if (!vid.seeking && !hasPendingReload) {
      if (item.videoSeekRecovery) clearVideoSeekRecovery(item);
      return;
    }
    if (hasActiveBufferedSeekGrace(item, vid)) {
      return;
    }

    const targetSec = clampVideoTime(vid, item.videoSeekTargetSec ?? item.videoTargetSec ?? vid.currentTime);
    const readyAndBuffered = vid.readyState >= 3 && isTimeBuffered(vid, targetSec);
    const existing = item.videoSeekRecovery;

    if (!existing) {
      const mode: VideoSeekRecovery['mode'] = readyAndBuffered ? 'ready' : 'unbuffered';
      item.videoSeekRecovery = {
        targetSec,
        attempts: 0,
        mode,
        holdPausedUntilSeeked: false,
        lastBufferedEndSec: getLastBufferedEndSec(vid),
      };
      scheduleVideoSeekRecoveryTimer(
        item,
        vid,
        readyAndBuffered ? VIDEO_READY_SEEK_STALL_MS : VIDEO_UNBUFFERED_SEEK_STALL_MS,
      );
      return;
    }

    if (existing.attempts === 0 && existing.mode === 'unbuffered' && readyAndBuffered) {
      existing.mode = 'ready';
      existing.targetSec = targetSec;
      scheduleVideoSeekRecoveryTimer(item, vid, VIDEO_READY_SEEK_STALL_MS);
      return;
    }

    if (existing.mode === 'reloading' && item.pendingVideoSeekSec === undefined && readyAndBuffered) {
      existing.mode = 'ready';
      scheduleVideoSeekRecoveryTimer(item, vid, VIDEO_RECOVERY_RETRY_MS);
    }
  }

  function clearVideoSeekGrace(item: MediaLayerEntry): void {
    const grace = item.videoSeekGrace;
    if (!grace) return;
    clearTimeout(grace.timer);
    item.videoSeekGrace = undefined;
  }

  function armVideoSeekGrace(item: MediaLayerEntry, targetSec: number, allowDecodeDrop: boolean): void {
    clearVideoSeekGrace(item);
    const timer = setTimeout(() => {
      item.videoSeekGrace = undefined;
      if (!destroyed) {
        syncVideoSeekWatchdog(item, item.el as HTMLVideoElement);
        syncVideoBufferingState();
      }
    }, VIDEO_BUFFERED_SEEK_GRACE_MS);
    item.videoSeekGrace = {
      targetSec,
      untilMs: performance.now() + VIDEO_BUFFERED_SEEK_GRACE_MS,
      allowDecodeDrop,
      timer,
    };
  }

  function hasActiveBufferedSeekGrace(item: MediaLayerEntry, vid: HTMLVideoElement): boolean {
    const grace = item.videoSeekGrace;
    if (!grace) return false;
    const minReadyState = grace.allowDecodeDrop ? 1 : 3;
    const waitingAllowed = grace.allowDecodeDrop || !item.videoWaiting;
    if (
      vid.seeking
      && vid.muted
      && vid.readyState >= minReadyState
      && waitingAllowed
      && performance.now() < grace.untilMs
      && isTimeBuffered(vid, grace.targetSec)
    ) {
      return true;
    }
    clearVideoSeekGrace(item);
    return false;
  }

  function isLayerVideoBuffering(item: MediaLayerEntry): boolean {
    if (item.visual.kind !== 'video' || !item.videoActivePlaying || item.videoError) return false;
    const vid = item.el as HTMLVideoElement;
    if (isVideoAtEnd(vid, item.videoTargetSec)) return false;
    if (hasActiveBufferedSeekGrace(item, vid)) return false;
    return Boolean(item.videoWaiting) || item.pendingVideoSeekSec !== undefined || vid.readyState < 3 || vid.seeking;
  }

  function isVideoBuffering(): boolean {
    for (const item of mediaLayers.values()) {
      if (isLayerVideoBuffering(item)) return true;
    }
    for (const sub of subVideos.values()) {
      if (sub.lastActive && sub.stage?.isVideoBuffering()) return true;
    }
    return false;
  }

  function holdForBuffering(): void {
    if (destroyed) return;
    for (const item of mediaLayers.values()) {
      if (item.visual.kind !== 'video' || !item.videoActivePlaying || item.videoError) continue;
      if (isLayerVideoBuffering(item)) continue;
      const vid = item.el as HTMLVideoElement;
      if (!vid.paused) vid.pause();
    }
    for (const entry of htmlPool) {
      if (!entry.assignedVisualId || entry.dom.display === 'none' || (!entry.loaded && !entry.ready)) continue;
      const pv = timeline.visualsById.get(entry.assignedVisualId);
      const hv = pv?.visual;
      const mediaSync: WebVideoStepMediaSync[] | undefined = hv && hv.kind === 'html' && pv.htmlMedia && pv.htmlMedia.length > 0
        ? pv.htmlMedia.map(m => ({
            target: m.target,
            ...evaluateVideoSegmentTimeSorted(
              m.segments,
              hv.start_ms,
              lastRenderedNowMs,
              false,
              lastRenderedRate,
              lastRenderedMuted,
              lastRenderedVolume,
            ),
          }))
        : undefined;
      postToHtmlEntry(entry, {
        type: 'webvideo:step',
        view: entry.lastView,
        step: entry.lastStep,
        seek: false,
        elapsedMs: lastRenderedNowMs,
        playing: false,
        rate: lastRenderedRate,
        muted: lastRenderedMuted,
        ...(mediaSync ? { media: mediaSync } : {}),
      });
    }
    for (const sub of subVideos.values()) {
      if (sub.lastActive) sub.stage?.holdForBuffering();
    }
  }

  function syncVideoBufferingState(): void {
    if (destroyed) return;
    const nextBuffering = isVideoBuffering();
    if (nextBuffering !== lastReportedVideoBuffering) {
      lastReportedVideoBuffering = nextBuffering;
      host.onVideoBufferingChange?.(nextBuffering);
    }
  }

  function stopSingleActiveSource(clipId: string): void {
    const active = activeAudioSources.get(clipId);
    if (!active) return;
    try { active.source.stop(); } catch { /* ignore */ }
    active.source.disconnect();
    active.gain.disconnect();
    active.panner?.disconnect();
    activeAudioSources.delete(clipId);
  }

  function stopFadingSources(): void {
    for (const fading of fadingAudioSources) {
      if (fading.timer !== undefined) clearTimeout(fading.timer);
      try { fading.source.stop(); } catch { /* ignore */ }
      fading.source.disconnect();
      fading.gain.disconnect();
      fading.panner?.disconnect();
    }
    fadingAudioSources.clear();
  }

  function stopAllAudio(preserveEndedPause = false): void {
    for (const active of activeAudioSources.values()) {
      try { active.source.stop(); } catch { /* ignore */ }
      active.source.disconnect();
      active.gain.disconnect();
      active.panner?.disconnect();
    }
    activeAudioSources.clear();
    endedPlaybackIds.clear();
    if (!preserveEndedPause) endedDuringPauseIds.clear();
    stopFadingSources();
    for (const sub of subVideos.values()) {
      sub.lastAudioParentMs = undefined;
      sub.lastAudioChildMs = undefined;
      sub.stage?.stopAllAudio(preserveEndedPause);
    }
  }

  function stopNonContinuingAudio(): void {
    for (const [clipId, active] of activeAudioSources.entries()) {
      if (active.pausedContinue) continue;
      try { active.source.stop(); } catch { /* ignore */ }
      active.source.disconnect();
      active.gain.disconnect();
      active.panner?.disconnect();
      activeAudioSources.delete(clipId);
    }
    endedPlaybackIds.clear();
    stopFadingSources();
    for (const sub of subVideos.values()) {
      sub.stage?.stopNonContinuingAudio();
    }
  }

  function suspendHtmlEntryMedia(entry: HtmlPoolEntry, rate = 1, onlyIfHasMedia = false): void {
    if (!entry.loaded && !entry.ready) return;
    const hv = entry.assignedVisualId ? visualsById.get(entry.assignedVisualId) : undefined;
    const mediaSync = hv && hv.kind === 'html' && hv.media && hv.media.length > 0
      ? hv.media.map(m => ({
          target: m.target,
          active: false,
          timeMs: 0,
          playing: false,
          rate: 1,
          muted: true,
          volume: 0,
        }))
      : undefined;
    if (onlyIfHasMedia && !mediaSync) return;
    postToHtmlEntry(entry, {
      type: 'webvideo:step',
      view: entry.lastView,
      step: entry.lastStep,
      seek: false,
      elapsedMs: lastRenderedNowMs,
      playing: false,
      rate,
      muted: true,
      media: mediaSync,
    });
  }

  function suspendMedia(): void {
    stopAllAudio();
    for (const item of mediaLayers.values()) {
      if (item.visual.kind === 'video') {
        const vid = item.el as HTMLVideoElement;
        if (!vid.paused) vid.pause();
        clearVideoSeekGrace(item);
        clearVideoSeekRecovery(item);
        item.videoActivePlaying = false;
        item.videoWaiting = false;
        item.videoTargetSec = undefined;
        item.videoSeekTargetSec = undefined;
      }
    }
    lastReportedVideoBuffering = false;
    for (const entry of htmlPool) {
      suspendHtmlEntryMedia(entry, 1, false);
    }
    for (const sub of subVideos.values()) {
      sub.stage?.suspendMedia();
    }
  }

  async function fetchRawAudio(url: string): Promise<ArrayBuffer | undefined> {
    if (allowedOrigin && !resolveHttpUrl(url, manifestUrl, allowedOrigin)) {
      return undefined;
    }
    const cached = rawAudioCache.get(url);
    if (cached) return cached;
    let pending = pendingAudioFetches.get(url);
    if (!pending) {
      pending = fetch(url, allowedOrigin ? { redirect: 'manual' } : undefined)
        .then(res => {
          if (allowedOrigin && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))) {
            return undefined;
          }
          return res.ok ? res.arrayBuffer() : undefined;
        })
        .then(arr => {
          if (arr && !destroyed && isUrlInRetentionWindow(url)) rawAudioCache.set(url, arr);
          return arr;
        })
        .catch(() => undefined)
        .finally(() => { pendingAudioFetches.delete(url); });
      pendingAudioFetches.set(url, pending);
    }
    return pending;
  }

  const AUDIO_READY_LEAD_MS = 2500;
  const AUDIO_LOOKAHEAD_BASE_MS = 20000;
  const AUDIO_RETAIN_BEHIND_MS = 10000;
  const AUDIO_RETAIN_HYSTERESIS_MS = 10000;
  const AUDIO_WINDOW_STEP_MS = 1000;
  const MUSIC_READY_GRACE_MS = 150;
  const AUDIO_WINDOW_CONCURRENCY = 2;

  interface AudioTimeRange {
    startMs: number;
    endMs: number;
    offsetMs: number;
  }

  let audioWindowCenterMs: number | undefined;
  let audioWindowEvictedAll = false;
  let audioWindowRetainRanges: AudioTimeRange[] = [
    { startMs: 0, endMs: AUDIO_READY_LEAD_MS + AUDIO_RETAIN_HYSTERESIS_MS, offsetMs: 0 },
  ];
  let audioWindowRate = 1;
  let audioWindowPlaying = false;
  let audioWindowCuts: readonly CutInterval[] | undefined;

  function getActiveCuts(): readonly CutInterval[] | undefined {
    const cuts = host.getActiveCutIntervals?.();
    return cuts && cuts.length > 0 ? cuts : undefined;
  }

  function projectAudioForwardRanges(
    atMs: number,
    spanMs: number,
    cuts: readonly CutInterval[] | undefined = getActiveCuts(),
  ): AudioTimeRange[] {
    if (spanMs <= 0) return [];
    if (!cuts || cuts.length === 0) {
      return [{ startMs: atMs, endMs: atMs + spanMs, offsetMs: 0 }];
    }
    const ranges: AudioTimeRange[] = [];
    let remaining = spanMs;
    let consumed = 0;
    for (const seg of cuts) {
      if (seg.endMs <= atMs) continue;
      const segStart = Math.max(atMs, seg.startMs);
      const avail = seg.endMs - segStart;
      if (avail <= 0) continue;
      const take = Math.min(avail, remaining);
      ranges.push({ startMs: segStart, endMs: segStart + take, offsetMs: consumed });
      consumed += take;
      remaining -= take;
      if (remaining <= 0) break;
    }
    return ranges;
  }

  function projectAudioBackwardRanges(
    atMs: number,
    behindMs: number,
    cuts: readonly CutInterval[] | undefined = getActiveCuts(),
  ): AudioTimeRange[] {
    if (behindMs <= 0) return [];
    if (!cuts || cuts.length === 0) {
      const startMs = Math.max(0, atMs - behindMs);
      return startMs < atMs ? [{ startMs, endMs: atMs, offsetMs: 0 }] : [];
    }
    const ranges: AudioTimeRange[] = [];
    let remaining = behindMs;
    for (let i = cuts.length - 1; i >= 0; i--) {
      const seg = cuts[i];
      if (seg.startMs >= atMs) continue;
      const segEnd = Math.min(atMs, seg.endMs);
      const avail = segEnd - seg.startMs;
      if (avail <= 0) continue;
      const take = Math.min(avail, remaining);
      ranges.push({ startMs: segEnd - take, endMs: segEnd, offsetMs: 0 });
      remaining -= take;
      if (remaining <= 0) break;
    }
    return ranges;
  }

  function computeLookaheadMs(playing: boolean, playbackRate: number): number {
    if (!playing) return AUDIO_READY_LEAD_MS;
    return Math.max(AUDIO_LOOKAHEAD_BASE_MS, Math.round(AUDIO_LOOKAHEAD_BASE_MS * Math.max(1, playbackRate)));
  }

  function updateRetentionBounds(
    atMs: number,
    playing: boolean,
    playbackRate: number,
  ): {
    lookaheadMs: number;
    immediateRanges: AudioTimeRange[];
    lookaheadRanges: AudioTimeRange[];
    retainRanges: AudioTimeRange[];
  } {
    const cuts = getActiveCuts();
    const lookaheadMs = computeLookaheadMs(playing, playbackRate);
    const immediateRanges = projectAudioForwardRanges(atMs, AUDIO_READY_LEAD_MS, cuts);
    const lookaheadRanges = projectAudioForwardRanges(atMs, lookaheadMs, cuts);
    const retainRanges = [
      ...projectAudioBackwardRanges(atMs, AUDIO_RETAIN_BEHIND_MS, cuts),
      ...projectAudioForwardRanges(atMs, lookaheadMs + AUDIO_RETAIN_HYSTERESIS_MS, cuts),
    ];
    audioWindowCenterMs = atMs;
    audioWindowEvictedAll = false;
    audioWindowPlaying = playing;
    audioWindowRate = playbackRate;
    audioWindowCuts = cuts;
    audioWindowRetainRanges = retainRanges;
    return { lookaheadMs, immediateRanges, lookaheadRanges, retainRanges };
  }

  function isIntervalInRanges(startMs: number, endMs: number, ranges: readonly AudioTimeRange[]): boolean {
    for (const r of ranges) {
      if (startMs < r.endMs && endMs > r.startMs) return true;
    }
    return false;
  }

  function minPlaybackDistanceInRanges(
    clipStartMs: number,
    clipEndMs: number,
    ranges: readonly AudioTimeRange[],
  ): number | undefined {
    let best: number | undefined;
    for (const r of ranges) {
      if (clipStartMs < r.endMs && clipEndMs > r.startMs) {
        const dist = r.offsetMs + Math.max(0, clipStartMs - r.startMs);
        if (best === undefined || dist < best) best = dist;
      }
    }
    return best;
  }

  function firstSubVideoOverlapStartMs(sub: SubVideoEntry, ranges: readonly AudioTimeRange[]): number | undefined {
    for (const r of ranges) {
      if (sub.visual.start_ms < r.endMs && sub.visual.end_ms > r.startMs) {
        return Math.max(sub.visual.start_ms, r.startMs);
      }
    }
    return undefined;
  }

  function getSubVideoAudioClock(
    sub: SubVideoEntry,
    sampleParentMs: number,
    parentRate = 1,
  ): { timeMs: number; rate: number } {
    if (!sub.stage) return { timeMs: 0, rate: parentRate };
    const clock = evaluatePreparedSubVideoClock(
      sub.prepared,
      Math.max(sampleParentMs, sub.visual.start_ms),
      true,
      parentRate,
      sub.stage.manifest.duration_ms,
      sub.cutIntervals,
    );
    return {
      timeMs: clock.timeMs,
      rate: clock.rate > 0 ? clock.rate : parentRate,
    };
  }

  function isUrlInRetentionWindow(url: string): boolean {
    for (const active of activeAudioSources.values()) {
      if (withCacheBust(active.prepared.url) === url) return true;
    }
    if (audioWindowEvictedAll) return false;
    if (audioWindowCenterMs === undefined) return true;
    for (const pc of timeline.audioClips) {
      if (pc.isMusic && !playMusic) continue;
      if (withCacheBust(pc.url) === url && isIntervalInRanges(pc.startMs, pc.endMs, audioWindowRetainRanges)) {
        return true;
      }
    }
    return false;
  }

  function evictUnusedAudioBuffers(extraKeep?: ReadonlySet<string>): void {
    if (audioBufferCache.size === 0 && rawAudioCache.size === 0) return;
    const keep = new Set<string>(extraKeep);
    for (const active of activeAudioSources.values()) {
      keep.add(withCacheBust(active.prepared.url));
    }
    for (const pc of timeline.audioClips) {
      if (pc.isMusic && !playMusic) continue;
      if (isIntervalInRanges(pc.startMs, pc.endMs, audioWindowRetainRanges)) {
        keep.add(withCacheBust(pc.url));
      }
    }
    for (const url of audioBufferCache.keys()) {
      if (!keep.has(url)) audioBufferCache.delete(url);
    }
    for (const url of rawAudioCache.keys()) {
      if (!keep.has(url) && !pendingAudioDecodes.has(url)) rawAudioCache.delete(url);
    }
  }

  function evictAllUnusedAudio(): void {
    deferredQueue = [];
    flushDeferredWaiters(true);
    audioWindowEvictedAll = true;
    audioWindowRetainRanges = [];
    const keep = new Set<string>();
    for (const active of activeAudioSources.values()) {
      keep.add(withCacheBust(active.prepared.url));
    }
    for (const url of audioBufferCache.keys()) {
      if (!keep.has(url)) audioBufferCache.delete(url);
    }
    for (const url of rawAudioCache.keys()) {
      if (!keep.has(url) && !pendingAudioDecodes.has(url)) rawAudioCache.delete(url);
    }
    for (const sub of subVideos.values()) {
      sub.stage?.evictAllUnusedAudio();
    }
  }

  function partitionWindowAudioUrls(
    immediateRanges: readonly AudioTimeRange[],
    lookaheadRanges: readonly AudioTimeRange[],
  ): {
    immediateForeground: Set<string>;
    immediateMusic: Set<string>;
    lookahead: string[];
  } {
    const immediateForeground = new Set<string>();
    const immediateMusic = new Set<string>();
    const lookaheadOrder = new Map<string, number>();

    for (const pc of timeline.audioClips) {
      if (pc.isMusic && !playMusic) continue;
      const lookaheadDist = minPlaybackDistanceInRanges(pc.startMs, pc.endMs, lookaheadRanges);
      if (lookaheadDist === undefined) continue;
      const url = withCacheBust(pc.url);
      if (isIntervalInRanges(pc.startMs, pc.endMs, immediateRanges)) {
        if (pc.isMusic) {
          if (!immediateForeground.has(url)) immediateMusic.add(url);
        } else {
          immediateForeground.add(url);
          immediateMusic.delete(url);
        }
        lookaheadOrder.delete(url);
      } else if (!immediateForeground.has(url) && !immediateMusic.has(url)) {
        const prev = lookaheadOrder.get(url);
        if (prev === undefined || lookaheadDist < prev) lookaheadOrder.set(url, lookaheadDist);
      }
    }

    const lookahead = [...lookaheadOrder.entries()]
      .sort((a, b) => a[1] - b[1])
      .map(([url]) => url);

    return { immediateForeground, immediateMusic, lookahead };
  }

  async function fetchAndDecodeUrl(url: string, ctx: BaseAudioContext | undefined): Promise<void> {
    if (audioBufferCache.has(url) || failedAudioUrls.has(url)) return;
    const arr = await fetchRawAudio(url);
    if (!arr) {
      if (!destroyed) failedAudioUrls.add(url);
      return;
    }
    if (!ctx || destroyed || !isUrlInRetentionWindow(url)) {
      if (!isUrlInRetentionWindow(url)) rawAudioCache.delete(url);
      return;
    }
    let decodePromise = pendingAudioDecodes.get(url);
    if (!decodePromise) {
      decodePromise = ctx.decodeAudioData(arr.slice(0))
        .then(decoded => {
          rawAudioCache.delete(url);
          if (!destroyed && isUrlInRetentionWindow(url)) {
            audioBufferCache.set(url, decoded);
            host.onAudioDecoded?.();
          }
        })
        .catch(() => {
          if (!destroyed) {
            failedAudioUrls.add(url);
            rawAudioCache.delete(url);
          }
        })
        .finally(() => {
          pendingAudioDecodes.delete(url);
        });
      pendingAudioDecodes.set(url, decodePromise);
    }
    await decodePromise;
  }

  let deferredQueue: string[] = [];
  let deferredCtx: BaseAudioContext | undefined;
  let activeDeferredWorkers = 0;
  let deferredWaiters: Array<() => void> = [];

  function flushDeferredWaiters(force = false): void {
    if (!force && (activeDeferredWorkers > 0 || deferredQueue.length > 0)) return;
    const waiters = deferredWaiters;
    deferredWaiters = [];
    for (const resolve of waiters) resolve();
  }

  function enqueueDeferredAudio(urls: readonly string[], ctx: BaseAudioContext | undefined): Promise<void> {
    if (destroyed) return Promise.resolve();
    if (ctx) deferredCtx = ctx;
    // Replace pending queue with the latest priority order so overlapping preload/seek calls share one bounded pool.
    deferredQueue = urls.filter(url => !audioBufferCache.has(url) && !failedAudioUrls.has(url));
    if (deferredQueue.length === 0 && activeDeferredWorkers === 0) {
      return Promise.resolve();
    }
    const waiter = new Promise<void>(resolve => { deferredWaiters.push(resolve); });
    const targetWorkers = Math.min(AUDIO_WINDOW_CONCURRENCY, deferredQueue.length);
    while (activeDeferredWorkers < targetWorkers) {
      activeDeferredWorkers++;
      void (async () => {
        try {
          while (!destroyed) {
            const url = deferredQueue.shift();
            if (!url) break;
            await fetchAndDecodeUrl(url, deferredCtx);
          }
        } finally {
          activeDeferredWorkers--;
          flushDeferredWaiters();
        }
      })();
    }
    flushDeferredWaiters();
    return waiter;
  }

  function isAudioReady(atMs?: number): boolean {
    if (typeof AudioContext === 'undefined') return true;
    const immediateRanges = atMs !== undefined ? projectAudioForwardRanges(atMs, AUDIO_READY_LEAD_MS) : undefined;
    for (const pc of timeline.audioClips) {
      if (pc.isMusic && !playMusic) continue;
      if (immediateRanges && !isIntervalInRanges(pc.startMs, pc.endMs, immediateRanges)) continue;
      const url = withCacheBust(pc.url);
      if (!audioBufferCache.has(url) && !failedAudioUrls.has(url)) return false;
    }
    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      let childAtMs: number | undefined;
      if (immediateRanges) {
        const overlapStart = firstSubVideoOverlapStartMs(sub, immediateRanges);
        if (overlapStart === undefined) continue;
        childAtMs = getSubVideoAudioClock(sub, overlapStart, 1).timeMs;
      }
      if (!sub.stage.isAudioReady(childAtMs)) return false;
    }
    return true;
  }

  function maintainAudioWindow(atMs: number, playing: boolean, playbackRate = 1, force = false): void {
    if (destroyed) return;
    const cuts = getActiveCuts();
    if (
      !force
      && !audioWindowEvictedAll
      && audioWindowCenterMs !== undefined
      && audioWindowPlaying === playing
      && audioWindowRate === playbackRate
      && audioWindowCuts === cuts
      && Math.abs(atMs - audioWindowCenterMs) < AUDIO_WINDOW_STEP_MS
    ) {
      return;
    }
    const { immediateRanges, lookaheadRanges, retainRanges } = updateRetentionBounds(atMs, playing, playbackRate);
    const { immediateForeground, immediateMusic, lookahead } = partitionWindowAudioUrls(immediateRanges, lookaheadRanges);
    const ctx = playing
      ? host.ensureAudioContext()
      : (host.getAudioDecodeContext?.() ?? host.getAudioContext?.());
    const immediateUrls = playing
      ? [...immediateForeground, ...immediateMusic]
      : [...immediateForeground];
    const keepSet = new Set<string>([...immediateUrls, ...lookahead]);
    evictUnusedAudioBuffers(keepSet);

    if (force && playing) {
      for (const url of immediateUrls) {
        if (!audioBufferCache.has(url) && !failedAudioUrls.has(url)) {
          void fetchAndDecodeUrl(url, ctx);
        }
      }
      void enqueueDeferredAudio(lookahead, ctx);
    } else {
      void enqueueDeferredAudio([...immediateUrls, ...lookahead], ctx);
    }

    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      const overlapStart = firstSubVideoOverlapStartMs(sub, lookaheadRanges);
      if (overlapStart !== undefined) {
        const childClock = getSubVideoAudioClock(sub, overlapStart, playbackRate);
        sub.stage.maintainAudioWindow(childClock.timeMs, playing, childClock.rate, force);
      } else if (!isIntervalInRanges(sub.visual.start_ms, sub.visual.end_ms, retainRanges)) {
        sub.stage.evictAllUnusedAudio();
      }
    }
  }

  async function preloadAudio(decode = false, priorityMs = 0, playbackRate = 1): Promise<void> {
    const { immediateRanges, lookaheadRanges, retainRanges } = updateRetentionBounds(priorityMs, decode, playbackRate);
    const ctx = decode
      ? host.ensureAudioContext()
      : (host.getAudioDecodeContext?.() ?? host.getAudioContext?.());
    const { immediateForeground, immediateMusic, lookahead } = partitionWindowAudioUrls(immediateRanges, lookaheadRanges);
    const immediateUrls = decode
      ? [...immediateForeground, ...immediateMusic]
      : [...immediateForeground];
    evictUnusedAudioBuffers(new Set([...immediateUrls, ...lookahead]));

    const activeSubs: Array<{ stage: WebVideoStage; childAtMs: number; childRate: number }> = [];
    const lookaheadSubs: Array<{ stage: WebVideoStage; childAtMs: number; childRate: number }> = [];
    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      const immStart = firstSubVideoOverlapStartMs(sub, immediateRanges);
      if (immStart !== undefined) {
        const childClock = getSubVideoAudioClock(sub, immStart, playbackRate);
        activeSubs.push({ stage: sub.stage, childAtMs: childClock.timeMs, childRate: childClock.rate });
      } else {
        const lookStart = firstSubVideoOverlapStartMs(sub, lookaheadRanges);
        if (lookStart !== undefined) {
          const childClock = getSubVideoAudioClock(sub, lookStart, playbackRate);
          lookaheadSubs.push({ stage: sub.stage, childAtMs: childClock.timeMs, childRate: childClock.rate });
        } else if (!isIntervalInRanges(sub.visual.start_ms, sub.visual.end_ms, retainRanges)) {
          sub.stage.evictAllUnusedAudio();
        }
      }
    }

    await Promise.all([
      ...immediateUrls.map(url => fetchAndDecodeUrl(url, ctx)),
      ...activeSubs.map(item => item.stage.preloadAudio(decode, item.childAtMs, item.childRate)),
    ]);

    if (destroyed) return;
    await Promise.all([
      enqueueDeferredAudio(lookahead, ctx),
      ...lookaheadSubs.map(item => item.stage.preloadAudio(decode, item.childAtMs, item.childRate)),
    ]);
  }

  async function prepareAudioForPlay(atMs: number, playbackRate = 1): Promise<void> {
    const { immediateRanges, lookaheadRanges, retainRanges } = updateRetentionBounds(atMs, true, playbackRate);
    const ctx = host.ensureAudioContext();
    const { immediateForeground, immediateMusic, lookahead } = partitionWindowAudioUrls(immediateRanges, lookaheadRanges);
    evictUnusedAudioBuffers(new Set([...immediateForeground, ...immediateMusic, ...lookahead]));

    const activeSubs: Array<{ stage: WebVideoStage; childAtMs: number; childRate: number }> = [];
    const lookaheadSubs: Array<{ stage: WebVideoStage; childAtMs: number; childRate: number }> = [];
    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      const immStart = firstSubVideoOverlapStartMs(sub, immediateRanges);
      if (immStart !== undefined) {
        const childClock = getSubVideoAudioClock(sub, immStart, playbackRate);
        activeSubs.push({ stage: sub.stage, childAtMs: childClock.timeMs, childRate: childClock.rate });
      } else {
        const lookStart = firstSubVideoOverlapStartMs(sub, lookaheadRanges);
        if (lookStart !== undefined) {
          const childClock = getSubVideoAudioClock(sub, lookStart, playbackRate);
          lookaheadSubs.push({ stage: sub.stage, childAtMs: childClock.timeMs, childRate: childClock.rate });
        } else if (!isIntervalInRanges(sub.visual.start_ms, sub.visual.end_ms, retainRanges)) {
          sub.stage.evictAllUnusedAudio();
        }
      }
    }

    const foregroundDone = Promise.all([
      ...[...immediateForeground].map(url => fetchAndDecodeUrl(url, ctx)),
      ...activeSubs.map(item => item.stage.prepareAudioForPlay(item.childAtMs, item.childRate)),
    ]);
    const musicDone = Promise.all([...immediateMusic].map(url => fetchAndDecodeUrl(url, ctx)));

    // Start rolling look-ahead decoding once immediate foreground clips are ready so opening clips get priority.
    void foregroundDone.then(() => {
      if (destroyed) return;
      void enqueueDeferredAudio(lookahead, ctx);
      for (const item of lookaheadSubs) {
        item.stage.maintainAudioWindow(item.childAtMs, true, item.childRate, true);
      }
    });

    await foregroundDone;
    if (destroyed || immediateMusic.size === 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      musicDone.finally(() => { if (timer !== undefined) clearTimeout(timer); }),
      new Promise<void>(resolve => { timer = setTimeout(resolve, MUSIC_READY_GRACE_MS); }),
    ]);
  }

  function hasAudibleMusic(): boolean {
    if (playMusic && timeline.hasMusic) return true;
    for (const sub of subVideos.values()) {
      if (sub.stage?.hasAudibleMusic()) return true;
    }
    return false;
  }

  function onSubStageLoaded(sub: SubVideoEntry): void {
    // A late descendant changes this branch's speech and every sibling's ducking.
    sub.childSpeech = undefined;
    projectedSpeech = undefined;
    mixedSpeech = undefined;
    for (const sibling of subVideos.values()) sibling.parentSpeech = undefined;
    host.onSubStageLoaded?.();
  }

  function getChildSpeech(sub: SubVideoEntry): readonly SpeechWindow[] {
    if (sub.childSpeech) return sub.childSpeech;
    const child = sub.stage;
    if (!child) return [];
    sub.childSpeech = projectChildSpeechWindows(
      sub.visual,
      child.manifest.audio,
      child.manifest.duration_ms,
      sub.cutIntervals,
      child.getProjectedSpeechWindows(),
    );
    return sub.childSpeech;
  }

  function getProjectedSpeechWindows(): readonly SpeechWindow[] {
    if (projectedSpeech) return projectedSpeech;
    const windows: SpeechWindow[] = [];
    for (const sub of subVideos.values()) {
      for (const w of getChildSpeech(sub)) windows.push(w);
    }
    projectedSpeech = windows;
    return windows;
  }

  function getMusicSpeech(external?: readonly SpeechWindow[]): readonly SpeechWindow[] {
    const children = getProjectedSpeechWindows();
    if (!external?.length) return children;
    if (!children.length) return external;
    if (mixedSpeech?.external !== external) {
      mixedSpeech = { external, windows: children.concat(external) };
    }
    return mixedSpeech.windows;
  }

  function getParentSpeech(
    sub: SubVideoEntry,
    nowMs: number,
    external?: readonly SpeechWindow[],
  ): readonly SpeechWindow[] | undefined {
    const child = sub.stage;
    if (!child?.hasAudibleMusic()) return undefined;
    const cutIntervals = host.getActiveCutIntervals?.();
    const cached = sub.parentSpeech;
    if (
      cached
      && cached.external === external
      && cached.cutIntervals === cutIntervals
      && nowMs >= cached.startMs
      && nowMs < cached.endMs
    ) {
      return cached.windows;
    }

    const rawSpeech = external?.length ? timeline.speechWindows.concat(external) : [...timeline.speechWindows];
    for (const sibling of subVideos.values()) {
      if (sibling === sub) continue;
      for (const w of getChildSpeech(sibling)) rawSpeech.push(w);
    }
    const speech = cutIntervals && cutIntervals.length > 0
      ? clipSpeechWindowsToCut(rawSpeech, cutIntervals)
      : rawSpeech;

    // Repeated and overlapping segments can map the same child time to different
    // parent speech. The active set is stable between consecutive boundaries.
    let startMs = sub.visual.start_ms;
    let endMs = sub.visual.end_ms;
    for (const seg of sub.prepared.segments ?? []) {
      if (seg.start_ms <= nowMs) startMs = Math.max(startMs, seg.start_ms);
      else endMs = Math.min(endMs, seg.start_ms);
      if (seg.end_ms <= nowMs) startMs = Math.max(startMs, seg.end_ms);
      else endMs = Math.min(endMs, seg.end_ms);
    }
    const windows = projectParentSpeechToChild(sub.visual, speech, child.manifest.duration_ms, sub.cutIntervals, nowMs);
    sub.parentSpeech = { external, cutIntervals, startMs, endMs, windows };
    return windows;
  }

  function startAudioClipNode(
    ctx: AudioContext,
    dest: AudioNode,
    pc: PreparedAudioClip,
    buf: AudioBuffer,
    offsetSec: number,
    initialGain: number,
    playbackRate: number,
    nowMs: number,
    pausedContinue: boolean,
  ): ActiveAudioSource {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = pc.loop;
    const trimSec = Math.max(0, (pc.clip.trim_start_ms ?? 0) / 1000);
    if (pc.loop && trimSec > 0 && trimSec < buf.duration) {
      src.loopStart = trimSec;
      src.loopEnd = buf.duration;
    }
    src.playbackRate.value = playbackRate;
    const gain = ctx.createGain();
    gain.gain.value = initialGain;
    src.connect(gain);
    const panValue = pc.pan;
    let panner: StereoPannerNode | undefined;
    if (panValue !== 0 && typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = panValue;
      gain.connect(panner);
      panner.connect(dest);
    } else {
      gain.connect(dest);
    }
    if (pc.loop || (pc.isMusic && pc.continueOnPause)) {
      src.start(0, Math.max(0, offsetSec));
    } else {
      const remainingSec = Math.max(0.01, (pc.endMs - nowMs) / 1000);
      src.start(0, Math.max(0, offsetSec), remainingSec);
    }
    const entry: ActiveAudioSource = {
      prepared: pc, source: src, gain, targetGain: initialGain, playbackRate, panner, pausedContinue,
    };
    src.onended = () => {
      const current = activeAudioSources.get(pc.clip.id);
      if (current?.source === src) {
        if (!pc.loop) {
          if (current.pausedContinue) {
            endedDuringPauseIds.add(pc.clip.id);
          } else {
            endedPlaybackIds.add(pc.clip.id);
          }
        }
        activeAudioSources.delete(pc.clip.id);
      }
    };
    activeAudioSources.set(pc.clip.id, entry);
    return entry;
  }

  function advanceChildAudioClock(
    sub: SubVideoEntry,
    parentMs: number,
    clock: EvaluatedSubVideoClock,
    parentRate: number,
  ): boolean {
    const prevParentMs = sub.lastAudioParentMs;
    const prevChildMs = sub.lastAudioChildMs;
    sub.lastAudioParentMs = clock.active ? parentMs : undefined;
    sub.lastAudioChildMs = clock.active ? clock.timeMs : undefined;
    if (!clock.active || prevParentMs === undefined || prevChildMs === undefined) return false;

    // Compare timeline coordinates directly. Even small trims
    // change the source offset permanently and must be applied at the boundary.
    const expectedMs = prevChildMs + (parentMs - prevParentMs) * (clock.rate / parentRate);
    if (Math.abs(clock.timeMs - expectedMs) > 1e-3) return true;
    return !!sub.cutIntervals && getCutIntervalContaining(sub.cutIntervals, prevChildMs)
      !== getCutIntervalContaining(sub.cutIntervals, clock.timeMs);
  }

  function syncAudio(
    nowMs: number,
    playing: boolean,
    playbackRate: number,
    forceRestart: boolean,
    volumeScale = 1,
    mutedOverride = false,
    pauseReason: StagePauseReason = 'user',
    externalSpeechWindows?: readonly SpeechWindow[],
  ): void {
    const audioState = host.getAudioState();
    const effectiveScale = mutedOverride ? 0 : clamp(volumeScale, 0, 2);

    if (!playing) {
      if (pauseReason !== 'interaction' || forceRestart) {
        stopAllAudio(false);
        return;
      }
      if (audioState.muted || audioState.musicMuted || effectiveScale <= 0) {
        stopAllAudio(true);
        return;
      }
      const ctx = host.getAudioContext?.() ?? host.ensureAudioContext();
      const dest = host.getDestinationNode();
      if (!ctx || !dest) {
        stopAllAudio();
        return;
      }
      const musicBusGain = audioState.musicMuted ? 0 : audioState.musicVolume;
      for (const pc of timeline.audioClips) {
        if (!pc.isMusic || !pc.continueOnPause || !playMusic) {
          stopSingleActiveSource(pc.clip.id);
          continue;
        }
        const inWindow = nowMs >= pc.startMs && nowMs < pc.endMs;
        if (!inWindow) {
          stopSingleActiveSource(pc.clip.id);
          continue;
        }
        const pauseGain = evaluatePreparedMusicClipPauseGain(timeline, pc, nowMs) * musicBusGain * effectiveScale;
        if (pauseGain <= 0) {
          stopSingleActiveSource(pc.clip.id);
          continue;
        }
        const existing = activeAudioSources.get(pc.clip.id);
        if (existing) {
          existing.pausedContinue = true;
          syncClipParameters(ctx, existing, 1, pauseGain);
        } else if (!endedDuringPauseIds.has(pc.clip.id)) {
          const buf = audioBufferCache.get(withCacheBust(pc.url));
          if (!buf) continue;
          const offsetSec = computeAudioClipBufferOffsetSec(pc.clip, nowMs, buf.duration, manifest.duration_ms);
          if (offsetSec === undefined) continue;
          startAudioClipNode(ctx, dest, pc, buf, offsetSec, pauseGain, 1, nowMs, true);
        }
      }
      for (const sub of subVideos.values()) {
        if (!sub.stage) continue;
        const v = sub.visual;
        const inLayer = nowMs >= v.start_ms && nowMs < v.end_ms;
        if (!inLayer || !sub.stage.hasAudibleMusic()) {
          sub.stage.stopAllAudio(true);
          continue;
        }
        const subClock = evaluatePreparedSubVideoClock(
          sub.prepared,
          nowMs,
          false,
          1,
          sub.stage.manifest.duration_ms,
          sub.cutIntervals,
        );
        const childMuted = mutedOverride || subClock.muted;
        const childVol = childMuted ? 0 : clamp(subClock.volume * effectiveScale, 0, 2);
        syncChildGain(ctx, sub, childVol);
        const discontinuity = advanceChildAudioClock(sub, nowMs, subClock, 1);
        if (subClock.active && !childMuted && childVol > 0) {
          if (discontinuity) sub.stage.stopAllAudio();
          sub.stage.syncAudio(subClock.timeMs, false, 1, false, 1, false, 'interaction');
        } else {
          sub.stage.stopAllAudio();
        }
      }
      return;
    }

    endedDuringPauseIds.clear();
    const ctx = host.ensureAudioContext();
    const dest = host.getDestinationNode();
    if (!ctx || !dest) return;

    if (forceRestart) stopNonContinuingAudio();
    maintainAudioWindow(nowMs, true, playbackRate, forceRestart);

    const cutIntervals = host.getActiveCutIntervals?.();
    const extraSpeech = timeline.hasMusic && playMusic ? getMusicSpeech(externalSpeechWindows) : undefined;
    const musicBusGain = audioState.musicMuted ? 0 : audioState.musicVolume;

    // Unified audio clips (speech, sfx, and music)
    for (const pc of timeline.audioClips) {
      const clip = pc.clip;
      if (pc.isMusic && !playMusic) {
        stopSingleActiveSource(clip.id);
        continue;
      }
      const inWindow = nowMs >= pc.startMs && nowMs < pc.endMs;
      const existing = activeAudioSources.get(clip.id);
      if (!inWindow) {
        endedPlaybackIds.delete(clip.id);
        if (existing) stopSingleActiveSource(clip.id);
        continue;
      }
      const targetClipGain = pc.isMusic
        ? evaluatePreparedMusicClipGain(timeline, pc, nowMs, extraSpeech, cutIntervals) * musicBusGain * effectiveScale
        : evaluateAudioClipGainSorted(clip, pc.gainKeyframes, nowMs, manifest.duration_ms) * effectiveScale;

      if (existing && existing.pausedContinue) {
        const buf = audioBufferCache.get(withCacheBust(pc.url));
        const masterOffsetSec = buf
          ? computeAudioClipBufferOffsetSec(clip, nowMs, buf.duration, manifest.duration_ms)
          : undefined;
        activeAudioSources.delete(clip.id);

        // Fade out the drifted interaction-pause source over ~150 ms (equal-power)
        const nowTime = ctx.currentTime;
        const fadeStart = Math.max(nowTime, existing.fadeIn?.untilSec ?? 0);
        const currentGain = existing.fadeIn && nowTime < existing.fadeIn.untilSec
          ? existing.fadeIn.targetGain
          : Math.max(0, existing.gain.gain.value);
        try {
          // Remove queued pause automation without touching an earlier fade-in.
          existing.gain.gain.cancelScheduledValues(fadeStart);
          existing.gain.gain.setValueCurveAtTime(buildEqualPowerFadeOut(currentGain), fadeStart, MUSIC_RESUME_CROSSFADE_SEC);
        } catch {
          existing.gain.gain.setValueAtTime(currentGain, fadeStart);
          existing.gain.gain.linearRampToValueAtTime(0, fadeStart + MUSIC_RESUME_CROSSFADE_SEC);
        }
        const fading: FadingAudioSource = {
          source: existing.source,
          gain: existing.gain,
          panner: existing.panner,
        };
        fading.timer = setTimeout(() => {
          fadingAudioSources.delete(fading);
          try { fading.source.stop(); } catch { /* ignore */ }
          fading.source.disconnect();
          fading.gain.disconnect();
          fading.panner?.disconnect();
        }, Math.round((fadeStart - nowTime + MUSIC_RESUME_CROSSFADE_SEC + 0.04) * 1000));
        fadingAudioSources.add(fading);

        // Start a deterministic master-clock source fading in over ~150 ms
        if (buf && masterOffsetSec !== undefined) {
          const nextEntry = startAudioClipNode(ctx, dest, pc, buf, masterOffsetSec, 0, playbackRate, nowMs, false);
          try {
            nextEntry.gain.gain.setValueCurveAtTime(buildEqualPowerFadeIn(targetClipGain), fadeStart, MUSIC_RESUME_CROSSFADE_SEC);
          } catch {
            nextEntry.gain.gain.setValueAtTime(0, fadeStart);
            nextEntry.gain.gain.linearRampToValueAtTime(targetClipGain, fadeStart + MUSIC_RESUME_CROSSFADE_SEC);
          }
          nextEntry.targetGain = targetClipGain;
          // The audio clock can advance while creating the source. A start in
          // the past is clamped by Web Audio to the actual scheduling time.
          nextEntry.fadeIn = {
            untilSec: Math.max(fadeStart, ctx.currentTime) + MUSIC_RESUME_CROSSFADE_SEC,
            targetGain: targetClipGain,
          };
        }
        continue;
      }

      if (!existing) {
        if (endedPlaybackIds.has(clip.id)) continue;
        const buf = audioBufferCache.get(withCacheBust(pc.url));
        if (!buf) continue;
        const offsetSec = computeAudioClipBufferOffsetSec(clip, nowMs, buf.duration, manifest.duration_ms);
        if (offsetSec === undefined) continue;
        startAudioClipNode(ctx, dest, pc, buf, offsetSec, targetClipGain, playbackRate, nowMs, false);
      } else {
        syncClipParameters(ctx, existing, playbackRate, targetClipGain);
      }
    }

    // Nested webvideo audio synced on shared master bus
    for (const sub of subVideos.values()) {
      if (!sub.stage) continue;
      const v = sub.visual;
      const inLayer = nowMs >= v.start_ms && nowMs < v.end_ms;
      if (!inLayer) {
        sub.stage.stopAllAudio();
        sub.lastAudioParentMs = undefined;
        sub.lastAudioChildMs = undefined;
        continue;
      }
      const subClock = evaluatePreparedSubVideoClock(
        sub.prepared,
        nowMs,
        playing,
        playbackRate,
        sub.stage.manifest.duration_ms,
        sub.cutIntervals,
      );
      const childMuted = mutedOverride || subClock.muted;
      const childVol = childMuted ? 0 : clamp(subClock.volume * effectiveScale, 0, 2);
      syncChildGain(ctx, sub, childVol);
      const childPlaying = subClock.playing && subClock.active;
      const childDiscontinuity = advanceChildAudioClock(sub, nowMs, subClock, playbackRate);
      sub.stage.syncAudio(
        subClock.timeMs,
        childPlaying,
        subClock.rate,
        forceRestart || childDiscontinuity,
        1,
        childMuted,
        pauseReason,
        childPlaying ? getParentSpeech(sub, nowMs, externalSpeechWindows) : undefined,
      );
    }
  }

  function handleWindowMessage(event: MessageEvent): boolean {
    if (destroyed) return false;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false;

    const entry = htmlPool.find(item => item.iframe.contentWindow === event.source);
    if (entry) {
      const originOk = isAllowedMessageOrigin(event.origin, entry.expectedOrigin, { allowOpaque: true })
        || Boolean(allowedProxyOrigin && event.origin === allowedProxyOrigin);
      if (!originOk) {
        return true;
      }
      const wasOpaque = isOpaqueHtmlEntry(entry);
      if (event.origin === 'null' && !entry.observedOpaqueOrigin) {
        entry.observedOpaqueOrigin = true;
        entry.lastContext = undefined;
      }
      const becameOpaque = !wasOpaque && isOpaqueHtmlEntry(entry);
      switch (msg.type) {
        case 'webvideo:applied': {
          if (!parseViewApplied(msg)) break;
          entry.ready = true;
          entry.everApplied = true;
          entry.appliedCount++;
          entry.iframe.style.opacity = '1';
          if (entry.appliedWaiters.length > 0) {
            for (const resolveApplied of entry.appliedWaiters.splice(0)) resolveApplied();
          }
          if (entry.assignedVisualId) {
            const vt = currentVisualTime();
            if (becameOpaque) {
              const st = host.getAudioState();
              syncHtmlLayers(vt.nowMs, true, st.playing, st.rate, st.muted, st.volume, false, vt.holdEndMs);
            } else {
              syncHtmlEntryContext(entry, resolveChapterIdAt(vt.nowMs, vt.holdEndMs), false);
            }
            requestHtmlMeasurements(entry, entry.assignedVisualId, true);
          }
          break;
        }
        case 'webvideo:geometry': {
          if (typeof msg.requestId !== 'string') break;
          const pending = pendingMeasureVisual.get(msg.requestId);
          if (!pending || pending.entry !== entry) break;
          pendingMeasureVisual.delete(msg.requestId);
          if (
            entry.assignedVisualId === pending.visualId
            && entry.lastView === pending.view
            && entry.lastStep === pending.step
            && pending.layoutGen === layoutGen
          ) {
            const parsedGeom = parseViewGeometry(msg, pending.targetIds);
            if (!parsedGeom) break;
            const prefix = `${pending.visualId}:`;
            for (const existingKey of [...entry.measured.keys()]) {
              if (existingKey.startsWith(prefix)) entry.measured.delete(existingKey);
            }
            for (const [key, geom] of Object.entries(parsedGeom.geometry)) {
              entry.measured.set(`${prefix}${key}`, geom);
            }
            entry.effectStaticKey = '';
            geomVersion++;
            const vt = currentVisualTime();
            renderEffectsOnly(vt.nowMs, vt.holdEndMs);
            renderInteractions(vt.nowMs, lastCam, vt.holdEndMs);
          }
          if (pendingMeasureVisual.size === 0 && geometryWaiters.length > 0) {
            for (const resolveGeom of geometryWaiters.splice(0)) resolveGeom();
          }
          break;
        }
        case 'webvideo:navigate': {
          if (!entry.assignedVisualId || !host.onNavigate) break;
          const nav = parseViewNavigate(msg);
          if (!nav) break;
          const viewMatches = (v: HtmlVisual): boolean =>
            nav.view === undefined
            || v.view === nav.view
            || (v.view !== undefined && String(v.view) === String(nav.view));
          const activeVisual = visualsById.get(entry.assignedVisualId);
          let matchingVisual: HtmlVisual | undefined;
          if (
            activeVisual
            && activeVisual.kind === 'html'
            && htmlViewUrl(activeVisual.src) === entry.src
            && viewMatches(activeVisual)
          ) {
            matchingVisual = activeVisual;
          } else {
            matchingVisual = (manifest.visuals.find(v =>
              v.kind === 'html'
              && htmlViewUrl(v.src) === entry.src
              && (nav.view === undefined || v.view === nav.view),
            ) ?? manifest.visuals.find(v =>
              v.kind === 'html'
              && htmlViewUrl(v.src) === entry.src
              && viewMatches(v),
            )) as HtmlVisual | undefined;
          }
          if (matchingVisual) {
            let targetMs = matchingVisual.start_ms;
            if (nav.step !== undefined && matchingVisual.steps) {
              const st = matchingVisual.steps.find(s => s.step === nav.step)
                ?? matchingVisual.steps.find(s => String(s.step) === String(nav.step));
              if (st) targetMs = st.at_ms;
            }
            host.onNavigate(targetMs);
          }
          break;
        }
        case 'webvideo:key': {
          if (!entry.assignedVisualId) break;
          const parsedKey = parseViewKey(msg);
          if (parsedKey && !consumeSuppressedFrameKey(entry, parsedKey.key)) {
            host.onShortcutKey?.(parsedKey.key);
          }
          break;
        }
      }
      return true;
    }

    for (const sub of subVideos.values()) {
      if (sub.stage?.handleWindowMessage(event)) return true;
    }
    return false;
  }

  function resetInteractionClock(): void {
    lastInteractionPlayMs = undefined;
    includeInteractionStartNext = false;
    for (const sub of subVideos.values()) {
      sub.lastRenderedParentMs = undefined;
      sub.lastRenderedChildMs = undefined;
      sub.stage?.resetInteractionClock();
    }
  }

  function resetInteractionPauses(): void {
    triggeredPauses.clear();
    lastInteractionPlayMs = undefined;
    includeInteractionStartNext = false;
    for (const sub of subVideos.values()) {
      sub.lastRenderedParentMs = undefined;
      sub.lastRenderedChildMs = undefined;
      sub.stage?.resetInteractionPauses();
    }
  }

  function releaseHtmlFrameFocus(entry: HtmlPoolEntry): void {
    if (typeof document === 'undefined' || document.activeElement !== entry.iframe) return;
    try {
      const innerActive = entry.iframe.contentDocument?.activeElement as { blur?: () => void } | null | undefined;
      innerActive?.blur?.();
    } catch {
      // Cross-origin iframe
    }
    stageEl.focus({ preventScroll: true });
    if (document.activeElement === entry.iframe) {
      entry.iframe.blur();
    }
  }

  const SUPPRESS_BRIDGE_KEY_MS = 500;

  function pruneSuppressedFrameKeys(entry: HtmlPoolEntry, now: number): void {
    const queue = entry.suppressedBridgeKeys;
    let write = 0;
    for (let i = 0; i < queue.length; i++) {
      if (now <= queue[i].expiresAt) queue[write++] = queue[i];
    }
    queue.length = write;
  }

  function recordHandledFrameKey(entry: HtmlPoolEntry, key: string): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    pruneSuppressedFrameKeys(entry, now);
    if (entry.suppressedBridgeKeys.length >= 16) entry.suppressedBridgeKeys.shift();
    entry.suppressedBridgeKeys.push({ key, expiresAt: now + SUPPRESS_BRIDGE_KEY_MS });
  }

  function consumeSuppressedFrameKey(entry: HtmlPoolEntry, key: string): boolean {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    pruneSuppressedFrameKeys(entry, now);
    const idx = entry.suppressedBridgeKeys.findIndex(item => item.key === key);
    if (idx < 0) return false;
    entry.suppressedBridgeKeys.splice(idx, 1);
    return true;
  }

  function bindSameOriginHtmlFrame(entry: HtmlPoolEntry): void {
    entry.frameListeners?.abort();
    entry.frameListeners = undefined;
    let win: Window | null = null;
    let doc: Document | null = null;
    try {
      win = entry.iframe.contentWindow;
      doc = entry.iframe.contentDocument;
      if (!win || !doc || doc.nodeType !== 9) return;
    } catch {
      return;
    }
    const ac = new AbortController();
    entry.frameListeners = ac;
    const { signal } = ac;

    let downState: { x: number; y: number; moved: boolean; hadSelection: boolean } | undefined;

    win.addEventListener('keydown', (e: KeyboardEvent) => {
      if (destroyed || !entry.assignedVisualId) return;
      if (e.key !== ' ' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (isEditableOrModalEvent(e, { forSpace: true })) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        recordHandledFrameKey(entry, ' ');
        host.onShortcutKey?.(' ');
      }
    }, { capture: true, signal });

    win.addEventListener('keyup', (e: KeyboardEvent) => {
      if (destroyed || !entry.assignedVisualId) return;
      if (e.key !== ' ' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (isEditableOrModalEvent(e, { forSpace: true })) return;
      e.preventDefault();
      e.stopPropagation();
    }, { capture: true, signal });

    win.addEventListener('keydown', (e: KeyboardEvent) => {
      if (destroyed || !entry.assignedVisualId) return;
      if (e.defaultPrevented || e.key === ' ' || e.isComposing || e.keyCode === 229) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const normalized = normalizeShortcutKey(e.key);
      if (!normalized) return;
      if (normalized !== 'Escape' && isEditableOrModalEvent(e)) return;
      if (normalized === 'Escape' && eventPathMatches(e, 'dialog[open], [role="dialog"], [role="alertdialog"]')) {
        return;
      }
      if ((normalized === 'ArrowLeft' || normalized === 'ArrowRight') && eventPathMatches(e, '[role="slider"], [role="spinbutton"], [role="tablist"]')) {
        return;
      }
      if (e.repeat && !['ArrowLeft', 'ArrowRight', '[', ']'].includes(normalized)) return;
      if (['ArrowLeft', 'ArrowRight', '[', ']', '/', '?'].includes(normalized)) e.preventDefault();
      recordHandledFrameKey(entry, normalized);
      host.onShortcutKey?.(normalized);
    }, { signal });

    doc.addEventListener('pointerdown', (e: PointerEvent) => {
      if (destroyed || !entry.assignedVisualId) return;
      const hadSelection = (win?.getSelection?.()?.toString().length ?? 0) > 0;
      downState = { x: e.clientX, y: e.clientY, moved: false, hadSelection };
      host.onHtmlFramePointerDown?.();
    }, { capture: true, passive: true, signal });

    doc.addEventListener('pointermove', (e: PointerEvent) => {
      if (!downState || downState.moved) return;
      if (Math.hypot(e.clientX - downState.x, e.clientY - downState.y) > 6) {
        downState.moved = true;
      }
    }, { capture: true, passive: true, signal });

    doc.addEventListener('click', (e: MouseEvent) => {
      const wasDragged = Boolean(downState?.moved) && e.detail > 0;
      const clearedSelection = Boolean(downState?.hadSelection) && e.detail > 0;
      downState = undefined;
      if (destroyed || !entry.assignedVisualId || !entry.dom.interactive) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (wasDragged) return;
      const selectedText = win?.getSelection?.()?.toString() ?? '';
      if (clearedSelection || selectedText.length > 0) {
        recordHandledFrameKey(entry, ' ');
        return;
      }
      if (doc && win && isInteractiveHtmlClickEvent(e, win, doc)) return;
      recordHandledFrameKey(entry, ' ');
      host.onHtmlStageClick?.();
    }, { signal });
  }

  function destroy(): void {
    destroyed = true;
    effectRenderer.destroy();
    for (const host of createdRedactHosts) host.remove();
    createdRedactHosts.clear();
    for (const aux of createdAuxCanvases) {
      aux.width = 0;
      aux.height = 0;
      aux.remove();
    }
    createdAuxCanvases.clear();
    retirePendingMeasurements();
    stopAllAudio();
    for (const item of htmlPool) {
      item.frameListeners?.abort();
      item.frameListeners = undefined;
      item.measured.clear();
      try { item.iframe.src = 'about:blank'; } catch { /* ignore */ }
      item.effectCanvas.width = 0;
      item.effectCanvas.height = 0;
      item.wrapper.remove();
      item.effectCanvas.remove();
    }
    htmlPool.length = 0;
    for (const item of mediaLayers.values()) {
      clearVideoSeekGrace(item);
      clearVideoSeekRecovery(item);
      item.videoAbort?.abort();
      item.videoAbort = undefined;
      item.videoWaiting = false;
      item.videoActivePlaying = false;
      item.videoTargetSec = undefined;
      item.videoSeekTargetSec = undefined;
      item.videoErrorRecoverableOnSeek = false;
      if (item.visual.kind === 'video') {
        const vid = item.el as HTMLVideoElement;
        try {
          vid.pause();
          vid.removeAttribute('src');
          vid.load();
        } catch { /* ignore */ }
      }
      if (item.loupeSvgCanvas) {
        item.loupeSvgCanvas.width = 0;
        item.loupeSvgCanvas.height = 0;
        item.loupeSvgCanvas = undefined;
      }
      item.effectCanvas.width = 0;
      item.effectCanvas.height = 0;
      item.wrapper.remove();
      item.effectCanvas.remove();
    }
    mediaLayers.clear();
    imageCache.clear();
    for (const sub of subVideos.values()) {
      sub.stage?.destroy();
      sub.gainNode?.disconnect();
      sub.effectCanvas.width = 0;
      sub.effectCanvas.height = 0;
      sub.wrapper.remove();
      sub.effectCanvas.remove();
    }
    subVideos.clear();
    projectedSpeech = undefined;
    mixedSpeech = undefined;
    triggeredPauses.clear();
    activeInteractions.length = 0;
    renderedInteractions.clear();
    deferredQueue = [];
    deferredCtx = undefined;
    flushDeferredWaiters(true);
    audioBufferCache.clear();
    rawAudioCache.clear();
    failedAudioUrls.clear();
    pendingAudioFetches.clear();
    pendingAudioDecodes.clear();
    interactionsHost.innerHTML = '';
    if (!options.stageGroup) stageGroup.remove();
    if (!options.stageEffectsCanvas) stageEffectsCanvas.remove();
    if (!options.frameGroup) frameGroup.remove();
    if (!options.interactionsHost) interactionsHost.remove();
  }

  function countActiveEffects(list: readonly WebVideoEffect[] | undefined, nowMs: number, holdEndMs?: number): number {
    if (!list || list.length === 0) return 0;
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      const fx = list[i];
      if (isIntervalActive(fx.start_ms, fx.end_ms, nowMs, holdEndMs)) count += 1;
    }
    return count;
  }

  function getPerfStats(): StagePerfSnapshot {
    const vt = currentVisualTime();
    const visualNowMs = vt.nowMs;
    const holdEndMs = vt.holdEndMs;
    const activeViews = { html: 0, svg: 0, image: 0, video: 0, webvideo: 0 };
    let activeEffects = stageEffectsVisible ? countActiveEffects(timeline.stageEffects, visualNowMs, holdEndMs) : 0;
    let totalRepaints = effectRepaints;
    let activeAudioClips = activeAudioSources.size;
    let videoFramesTotal = 0;
    let videoFramesDropped = 0;
    let hasActiveVideo = false;
    const byVisual = timeline.effectsByVisual;

    for (const entry of htmlPool) {
      if (entry.assignedVisualId && entry.dom.display !== 'none') {
        activeViews.html += 1;
        if (entry.effectCanvasVisible) {
          activeEffects += countActiveEffects(byVisual.get(entry.assignedVisualId), visualNowMs, holdEndMs);
        }
      }
    }

    for (const [vid, item] of mediaLayers.entries()) {
      if (item.dom.display === 'none') continue;
      if (item.visual.kind === 'svg') activeViews.svg += 1;
      else if (item.visual.kind === 'image') activeViews.image += 1;
      else if (item.visual.kind === 'video') {
        activeViews.video += 1;
        hasActiveVideo = true;
        const vidEl = item.el as HTMLVideoElement;
        const q = typeof vidEl.getVideoPlaybackQuality === 'function' ? vidEl.getVideoPlaybackQuality() : undefined;
        if (q) {
          videoFramesTotal += q.totalVideoFrames;
          videoFramesDropped += q.droppedVideoFrames;
        }
      }
      if (item.effectCanvasVisible) {
        activeEffects += countActiveEffects(byVisual.get(vid), visualNowMs, holdEndMs);
      }
    }

    for (const [vid, sub] of subVideos.entries()) {
      if (sub.dom.display === 'none') continue;
      activeViews.webvideo += 1;
      if (sub.effectCanvasVisible) {
        activeEffects += countActiveEffects(byVisual.get(vid), visualNowMs, holdEndMs);
      }
      if (sub.stage) {
        const child = sub.stage.getPerfStats();
        activeEffects += child.activeEffects;
        totalRepaints += child.effectRepaints;
        activeAudioClips += child.activeAudioClips;
        videoFramesTotal += child.videoFramesTotal;
        videoFramesDropped += child.videoFramesDropped;
        if (child.hasActiveVideo) hasActiveVideo = true;
      }
    }

    return {
      logicalWidth: manifest.viewport.width,
      logicalHeight: manifest.viewport.height,
      renderedWidth: stagePxW,
      renderedHeight: stagePxH,
      activeViews,
      activeEffects,
      effectRepaints: totalRepaints,
      activeAudioClips,
      videoFramesTotal,
      videoFramesDropped,
      hasActiveVideo,
    };
  }

  const geometryWaiters: Array<() => void> = [];

  function waitWithTimeout(register: (done: () => void) => () => void, ms: number): Promise<void> {
    return new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve();
      };
      const timer = setTimeout(finish, ms);
      const cleanup = register(finish);
    });
  }

  async function waitImageDecoded(img: HTMLImageElement, timeoutMs: number): Promise<void> {
    if (!img.getAttribute('src')) return;
    if (!img.complete) {
      await waitWithTimeout(done => {
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        return () => {
          img.removeEventListener('load', done);
          img.removeEventListener('error', done);
        };
      }, timeoutMs);
    }
    if (typeof img.decode === 'function') {
      await Promise.race([
        img.decode().catch(() => {}),
        new Promise<void>(r => setTimeout(r, Math.min(timeoutMs, 1000))),
      ]);
    }
  }

  async function waitVideoSettled(vid: HTMLVideoElement, targetSec: number, timeoutMs: number): Promise<void> {
    if (vid.error) return;
    if (vid.readyState < 1) {
      await waitWithTimeout(done => {
        vid.addEventListener('loadedmetadata', done, { once: true });
        vid.addEventListener('error', done, { once: true });
        return () => {
          vid.removeEventListener('loadedmetadata', done);
          vid.removeEventListener('error', done);
        };
      }, timeoutMs);
      if (vid.error) return;
    }
    const clampedTarget = Math.min(targetSec, Math.max(0, (Number.isFinite(vid.duration) ? vid.duration : targetSec) - 0.01));
    if (Math.abs(vid.currentTime - clampedTarget) > 0.005 || vid.seeking) {
      await waitWithTimeout(done => {
        vid.addEventListener('seeked', done, { once: true });
        vid.addEventListener('error', done, { once: true });
        try {
          if (Math.abs(vid.currentTime - clampedTarget) > 0.005) {
            vid.currentTime = clampedTarget;
          }
        } catch {
          done();
        }
        return () => {
          vid.removeEventListener('seeked', done);
          vid.removeEventListener('error', done);
        };
      }, timeoutMs);
    }
    if (!vid.error && vid.readyState < 2) {
      await waitWithTimeout(done => {
        vid.addEventListener('loadeddata', done, { once: true });
        vid.addEventListener('canplay', done, { once: true });
        vid.addEventListener('error', done, { once: true });
        return () => {
          vid.removeEventListener('loadeddata', done);
          vid.removeEventListener('canplay', done);
          vid.removeEventListener('error', done);
        };
      }, timeoutMs);
    }
  }

  let settleSyncSeq = 0;

  async function settleFrame(nowMs: number, timeoutMs = 4000, holdEndOverride?: number): Promise<void> {
    if (destroyed) return;
    interactionsHost.hidden = true;
    const vt = resolveVisualTime(nowMs, holdEndOverride);
    const visualNowMs = vt.nowMs;
    const holdEndMs = vt.holdEndMs;

    // Ensure active nested stages have finished loading
    const subLoads: Promise<void>[] = [];
    for (const sub of subVideos.values()) {
      if (isIntervalActive(sub.visual.start_ms, sub.visual.end_ms, visualNowMs, holdEndMs) && !sub.stage && sub.loadPromise) {
        subLoads.push(sub.loadPromise.catch(() => {}));
      }
    }
    if (subLoads.length > 0) await Promise.all(subLoads);

    const beforeHtml = new Map<HtmlPoolEntry, {
      appliedCount: number;
      assignedVisualId?: string;
      lastView?: string | number;
      lastStep?: number | string;
      loaded: boolean;
      ready: boolean;
    }>();
    for (const entry of htmlPool) {
      beforeHtml.set(entry, {
        appliedCount: entry.appliedCount,
        assignedVisualId: entry.assignedVisualId,
        lastView: entry.lastView,
        lastStep: entry.lastStep,
        loaded: entry.loaded,
        ready: entry.ready,
      });
    }

    renderFrame(nowMs, true, false, 1, true, 1, true, holdEndOverride);

    // Settle active HTML views
    const htmlPromises: Promise<void>[] = [];
    for (const entry of htmlPool) {
      if (!entry.assignedVisualId) continue;
      htmlPromises.push((async () => {
        const prev = beforeHtml.get(entry);
        const prevCount = prev?.appliedCount ?? 0;
        if (!entry.loaded && !entry.ready) {
          await waitWithTimeout(done => {
            entry.loadWaiters.push(done);
            return () => {
              const idx = entry.loadWaiters.indexOf(done);
              if (idx >= 0) entry.loadWaiters.splice(idx, 1);
            };
          }, timeoutMs);
          if (entry.appliedCount === prevCount) {
            renderFrame(nowMs, true, false, 1, true, 1, true, holdEndOverride);
          }
        }
        const needsApplied = !prev
          || !prev.loaded
          || !prev.ready
          || prev.assignedVisualId !== entry.assignedVisualId
          || prev.lastView !== entry.lastView
          || prev.lastStep !== entry.lastStep;
        if (needsApplied && entry.appliedCount <= prevCount) {
          const appliedBudget = entry.everApplied ? timeoutMs : Math.min(timeoutMs, 1500);
          await waitWithTimeout(done => {
            entry.appliedWaiters.push(done);
            return () => {
              const idx = entry.appliedWaiters.indexOf(done);
              if (idx >= 0) entry.appliedWaiters.splice(idx, 1);
            };
          }, appliedBudget);
        } else if (!needsApplied) {
          // Steady frame: flush the iframe's postMessage queue in strict FIFO order so its
          // webvideo:step listener is guaranteed to have run before awaiting its paint rAF.
          let flushedViaPostMessage = false;
          try {
            const win = entry.iframe.contentWindow;
            if (win && typeof win.addEventListener === 'function') {
              flushedViaPostMessage = true;
              const token = ++settleSyncSeq;
              const { targetOrigin } = resolveHtmlMessageTarget(entry);
              await new Promise<void>(resolveSync => {
                const timer = setTimeout(() => {
                  try { win.removeEventListener('message', onSync); } catch { /* ignore */ }
                  resolveSync();
                }, Math.min(timeoutMs, 250));
                const onSync = (ev: MessageEvent) => {
                  const data = ev.data as { type?: string; token?: number } | null;
                  if (data && typeof data === 'object' && data.type === '__webvideo_settle_sync' && data.token === token) {
                    clearTimeout(timer);
                    try { win.removeEventListener('message', onSync); } catch { /* ignore */ }
                    resolveSync();
                  }
                };
                win.addEventListener('message', onSync);
                win.postMessage({ type: '__webvideo_settle_sync', token }, targetOrigin);
              });
            }
          } catch {
            // Cross-origin iframe
          }
          if (!flushedViaPostMessage) {
            await new Promise<void>(r => setTimeout(r, 0));
          }
        }
        try {
          const win = entry.iframe.contentWindow as (Window & { __webvideoFlushWebGL?: () => void }) | null;
          if (win) {
            if (typeof win.__webvideoFlushWebGL === 'function') {
              win.__webvideoFlushWebGL();
            }
            if (typeof win.requestAnimationFrame === 'function') {
              await new Promise<void>(r => win.requestAnimationFrame(() => win.requestAnimationFrame(() => r())));
            }
          }
        } catch {
          // Cross-origin iframe
        }
        entry.ready = true;
        entry.iframe.style.opacity = '1';
        try {
          const doc = entry.iframe.contentDocument;
          if (doc) {
            if (doc.fonts && typeof doc.fonts.ready?.then === 'function') {
              await Promise.race([
                doc.fonts.ready.catch(() => {}),
                new Promise<void>(r => setTimeout(r, Math.min(timeoutMs, 1500))),
              ]);
            }
            const imgs = Array.from(doc.querySelectorAll('img'));
            if (imgs.length > 0) {
              await Promise.all(imgs.map(img => waitImageDecoded(img, timeoutMs)));
            }
          }
        } catch {
          // Cross-origin iframe
        }
      })());
    }
    if (htmlPromises.length > 0) await Promise.all(htmlPromises);

    // Wait for any pending webvideo:geometry responses triggered by view/step changes
    if (pendingMeasureVisual.size > 0) {
      await waitWithTimeout(done => {
        geometryWaiters.push(done);
        return () => {
          const idx = geometryWaiters.indexOf(done);
          if (idx >= 0) geometryWaiters.splice(idx, 1);
        };
      }, Math.min(timeoutMs, 1000));
    }

    // Settle active SVG, image, and video layers
    const mediaPromises: Promise<void>[] = [];
    for (const item of mediaLayers.values()) {
      const v = item.visual;
      if (!isIntervalActive(v.start_ms, v.end_ms, visualNowMs, holdEndMs)) continue;
      if (v.kind === 'image' || v.kind === 'svg') {
        mediaPromises.push(waitImageDecoded(item.el as HTMLImageElement, timeoutMs));
      } else if (v.kind === 'video') {
        const segState = evaluatePreparedVideoSegment(item.prepared, visualNowMs, false, 1, true, 1, holdEndMs);
        mediaPromises.push(waitVideoSettled(item.el as HTMLVideoElement, segState.timeMs / 1000, timeoutMs));
      }
    }
    if (mediaPromises.length > 0) await Promise.all(mediaPromises);

    // Settle active nested webvideo stages
    const subPromises: Promise<void>[] = [];
    for (const sub of subVideos.values()) {
      const v = sub.visual;
      if (!isIntervalActive(v.start_ms, v.end_ms, visualNowMs, holdEndMs) || !sub.stage) continue;
      const childClock = evaluatePreparedSubVideoClock(
        sub.prepared,
        visualNowMs,
        false,
        1,
        sub.stage.manifest.duration_ms,
        sub.cutIntervals,
        holdEndMs,
      );
      const childHoldEndMs = holdEndMs !== undefined && childClock.active && childClock.timeMs > 0
        ? childClock.timeMs
        : undefined;
      subPromises.push(sub.stage.settleFrame(childClock.timeMs, timeoutMs, childHoldEndMs));
    }
    if (subPromises.length > 0) await Promise.all(subPromises);

    // Wait for host document fonts and commit paint
    if (typeof document !== 'undefined' && document.fonts && typeof document.fonts.ready?.then === 'function') {
      await Promise.race([
        document.fonts.ready.catch(() => {}),
        new Promise<void>(r => setTimeout(r, Math.min(timeoutMs, 1500))),
      ]);
    }
    if (typeof requestAnimationFrame === 'function') {
      await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    }
  }

  async function getBounceStageNode(): Promise<BounceStageNode> {
    const loads: Promise<void>[] = [];
    for (const sub of subVideos.values()) {
      if (!sub.stage && sub.loadPromise) {
        loads.push(sub.loadPromise.catch(() => {}));
      }
    }
    if (loads.length > 0) await Promise.all(loads);

    const children: BounceStageNode['children'] = new Map();
    for (const [id, sub] of subVideos.entries()) {
      if (!sub.stage) continue;
      children.set(id, {
        visual: sub.visual,
        cutIntervals: sub.cutIntervals,
        node: await sub.stage.getBounceStageNode(),
      });
    }
    return {
      manifest,
      manifestUrl,
      playMusic,
      children,
    };
  }

  return {
    manifest,
    manifestUrl,
    stageEl,
    resize,
    renderFrame,
    renderEffectsOnly: (rawNowMs: number) => {
      const vt = resolveVisualTime(rawNowMs);
      renderEffectsOnly(vt.nowMs, vt.holdEndMs);
    },
    syncAudio,
    stopAllAudio,
    stopNonContinuingAudio,
    suspendMedia,
    preloadAudio,
    prepareAudioForPlay,
    maintainAudioWindow,
    evictAllUnusedAudio,
    isAudioReady,
    isVideoBuffering,
    holdForBuffering,
    hasAudibleMusic,
    handleWindowMessage,
    syncHtmlContext,
    getProjectedSpeechWindows,
    flushInteractionPauseBefore,
    findEarliestInteractionPause,
    collectInteractionPausePoints,
    setInteractionClock,
    getTriggeredPauses,
    restoreTriggeredPauses,
    resetInteractionPauses,
    resetInteractionClock,
    getPerfStats,
    settleFrame,
    getBounceStageNode,
    destroy,
  };
}
