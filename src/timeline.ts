import type {
  AudioGainKeyframe,
  EffectTarget,
  HtmlVisual,
  NormalizedBox,
  VideoPlaybackSegment,
  WebVideoAudioClip,
  WebVideoCameraMove,
  WebVideoChapter,
  WebVideoCompanionCue,
  WebVideoEffect,
  WebVideoManifest,
  WebVideoMusicClip,
  WebVideoVisual,
} from './contracts.js';
import {
  computeLayerStackOrder,
  evaluateAudioClipPan,
  evaluateCameraPrepared,
  evaluateMusicClipGainWithWindows,
  evaluateMusicClipPauseGain,
  evaluateVideoSegmentTimeSorted,
  evaluateVisualState,
  findLastAtOrBefore,
  formatMaskCss,
  isAudibleSpeechClip,
  isIntervalActive,
  resolveAudioClipBounds,
  resolveKeyframes,
  type CameraTransform,
  type CutInterval,
  type EvaluatedSubVideoClock,
  type EvaluatedVideoSegment,
  type EvaluatedVisualState,
  type LayerStackEntry,
  type LayerStackOrder,
  type ResolvedKeyframe,
  type SpeechWindow,
  mapCutLocalTime,
} from './motion.js';

export interface PreparedHtmlMediaTrack {
  readonly target: string;
  readonly segments?: readonly VideoPlaybackSegment[];
}

export interface PreparedVisual {
  readonly visual: WebVideoVisual;
  readonly stack: LayerStackEntry;
  readonly keyframes: readonly ResolvedKeyframe[];
  readonly steps?: readonly { at_ms: number; step: number | string }[];
  readonly imageFrames?: readonly { at_ms: number; src: string; url: string }[];
  readonly segments?: readonly VideoPlaybackSegment[];
  readonly htmlMedia?: readonly PreparedHtmlMediaTrack[];
  readonly maskCss: string;
  readonly staticFilterParts: readonly string[];
  readonly backdropBlur: number;
  readonly blendCss: string;
  readonly backgroundCss: string;
  readonly isStaticEffective: boolean;
  readonly staticState?: EvaluatedVisualState;
}

export interface PreparedAudioClip {
  readonly clip: WebVideoAudioClip;
  readonly url: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly loop: boolean;
  readonly isMusic: boolean;
  readonly continueOnPause: boolean;
  readonly gainKeyframes?: readonly AudioGainKeyframe[];
  readonly audibleSpeech: boolean;
  readonly pan: number;
}

export interface PreparedRevealReference {
  readonly interactionId: string;
  readonly startMs: number;
  readonly label: string;
}

export interface PreparedMeasureTarget {
  readonly id: string;
  readonly target: EffectTarget;
  readonly redact?: boolean;
}

export interface PreparedCompanionCue {
  readonly index: number;
  readonly cue: WebVideoCompanionCue;
}

export interface PreparedTimeline {
  readonly manifest: WebVideoManifest;
  readonly manifestUrl: URL;
  readonly aspect: number;
  readonly stackOrder: LayerStackOrder;
  readonly visualsOrdered: readonly PreparedVisual[];
  readonly visualsById: ReadonlyMap<string, PreparedVisual>;
  readonly rawVisualsById: ReadonlyMap<string, WebVideoVisual>;
  readonly htmlVisuals: readonly PreparedVisual[];
  readonly cameraMoves: readonly WebVideoCameraMove[];
  readonly cameraPrevIdx: readonly number[];
  readonly audioClips: readonly PreparedAudioClip[];
  readonly hasMusic: boolean;
  readonly speechWindows: readonly SpeechWindow[];
  readonly stageEffects: readonly WebVideoEffect[];
  readonly effectsByVisual: ReadonlyMap<string, readonly WebVideoEffect[]>;
  readonly visualsWithEffects: ReadonlySet<string>;
  readonly measureTargetsByVisual: ReadonlyMap<string, readonly PreparedMeasureTarget[]>;
  readonly interactionMeasureIdById: ReadonlyMap<string, string>;
  readonly chapters: readonly WebVideoChapter[];
  readonly chaptersById: ReadonlyMap<string, { chapter: WebVideoChapter; index: number }>;
  readonly companionCues: readonly PreparedCompanionCue[];
  readonly revealRefsByChapter: ReadonlyMap<string, readonly PreparedRevealReference[]>;
  readonly revealRefsByNote: ReadonlyMap<string, readonly PreparedRevealReference[]>;
  readonly revealRefsByLink: ReadonlyMap<string, readonly PreparedRevealReference[]>;
}

function needsDomMeasurement(target: EffectTarget | undefined): boolean {
  return Boolean(target && (target.selector || target.text));
}

function isLayerOwnStatic(v: WebVideoVisual): boolean {
  if (v.motion?.keyframes && v.motion.keyframes.length > 0) return false;
  if (v.enter && v.enter.duration_ms > 0) return false;
  if (v.exit && v.exit.duration_ms > 0) return false;
  return true;
}

export function prepareTimeline(manifest: WebVideoManifest, manifestUrl: URL): PreparedTimeline {
  const assetUrl = (rel: string): string => new URL(rel, manifestUrl).href;
  const aspect = manifest.viewport.width / Math.max(1, manifest.viewport.height);
  const stackOrder = computeLayerStackOrder(manifest.visuals);

  const rawVisualsById = new Map<string, WebVideoVisual>();
  for (const v of manifest.visuals) rawVisualsById.set(v.id, v);

  // Determine effective static status (own static AND entire parent chain static)
  const effectiveStaticCache = new Map<string, boolean>();
  const computeEffectiveStatic = (v: WebVideoVisual, visited = new Set<string>()): boolean => {
    const cached = effectiveStaticCache.get(v.id);
    if (cached !== undefined) return cached;
    if (!isLayerOwnStatic(v)) {
      effectiveStaticCache.set(v.id, false);
      return false;
    }
    if (!v.parent) {
      effectiveStaticCache.set(v.id, true);
      return true;
    }
    if (visited.has(v.parent)) {
      effectiveStaticCache.set(v.id, false);
      return false;
    }
    const parent = rawVisualsById.get(v.parent);
    if (!parent) {
      effectiveStaticCache.set(v.id, true);
      return true;
    }
    visited.add(v.id);
    const res = computeEffectiveStatic(parent, visited);
    effectiveStaticCache.set(v.id, res);
    return res;
  };

  // Pre-resolve keyframes for all visuals once
  const keyframesById = new Map<string, readonly ResolvedKeyframe[]>();
  for (const v of manifest.visuals) {
    keyframesById.set(v.id, resolveKeyframes(v));
  }
  const getKeyframes = (id: string) => keyframesById.get(id);

  const sortedRaw = [...manifest.visuals].sort((a, b) => {
    const sa = (a.space ?? 'stage') === 'frame' ? 1 : 0;
    const sb = (b.space ?? 'stage') === 'frame' ? 1 : 0;
    if (sa !== sb) return sa - sb;
    const za = a.z ?? 0;
    const zb = b.z ?? 0;
    if (za !== zb) return za - zb;
    return a.start_ms - b.start_ms;
  });

  const visualsOrdered: PreparedVisual[] = [];
  const visualsById = new Map<string, PreparedVisual>();
  const htmlVisuals: PreparedVisual[] = [];

  for (const v of sortedRaw) {
    const kfs = keyframesById.get(v.id) ?? [];
    const stack = stackOrder.byId.get(v.id) ?? { wrapperZ: 2, effectZ: 3 };
    const isStaticEffective = computeEffectiveStatic(v);
    const staticState = isStaticEffective
      ? evaluateVisualState(v, v.start_ms, rawVisualsById, aspect, getKeyframes)
      : undefined;

    const staticFilterParts: string[] = [];
    if (v.filter?.brightness !== undefined && v.filter.brightness !== 1) {
      staticFilterParts.push(`brightness(${v.filter.brightness})`);
    }
    if (v.filter?.contrast !== undefined && v.filter.contrast !== 1) {
      staticFilterParts.push(`contrast(${v.filter.contrast})`);
    }
    if (v.filter?.saturate !== undefined && v.filter.saturate !== 1) {
      staticFilterParts.push(`saturate(${v.filter.saturate})`);
    }
    if (v.filter?.grayscale !== undefined && v.filter.grayscale > 0) {
      staticFilterParts.push(`grayscale(${v.filter.grayscale})`);
    }

    const steps = v.kind === 'html' && v.steps && v.steps.length > 0
      ? [...v.steps].sort((a, b) => a.at_ms - b.at_ms)
      : undefined;

    const imageFrames = v.kind === 'image' && v.frames && v.frames.length > 0
      ? [...v.frames]
          .sort((a, b) => a.at_ms - b.at_ms)
          .map(f => ({ at_ms: f.at_ms, src: f.src, url: assetUrl(f.src) }))
      : undefined;

    const segments = (v.kind === 'video' || v.kind === 'webvideo') && v.segments && v.segments.length > 0
      ? [...v.segments].sort((a, b) => a.start_ms - b.start_ms)
      : undefined;

    const htmlMedia = v.kind === 'html' && v.media && v.media.length > 0
      ? v.media.map(m => ({
          target: m.target,
          segments: m.segments && m.segments.length > 0
            ? [...m.segments].sort((a, b) => a.start_ms - b.start_ms)
            : undefined,
        }))
      : undefined;

    const pv: PreparedVisual = {
      visual: v,
      stack,
      keyframes: kfs,
      steps,
      imageFrames,
      segments,
      htmlMedia,
      maskCss: formatMaskCss(v.mask, assetUrl),
      staticFilterParts,
      backdropBlur: v.backdrop_blur !== undefined && v.backdrop_blur > 0 ? v.backdrop_blur : 0,
      blendCss: v.blend && v.blend !== 'normal' ? v.blend : '',
      backgroundCss: v.background ?? 'transparent',
      isStaticEffective,
      staticState,
    };
    visualsOrdered.push(pv);
    visualsById.set(v.id, pv);
    if (v.kind === 'html') htmlVisuals.push(pv);
  }

  // Camera moves: stable sort by start_ms + precompute smooth-handoff predecessor indices
  const cameraMoves: WebVideoCameraMove[] = manifest.camera && manifest.camera.length > 0
    ? manifest.camera
        .map((m, i) => ({ m, i }))
        .sort((a, b) => a.m.start_ms - b.m.start_ms || a.i - b.i)
        .map(entry => entry.m)
    : [];
  const cameraPrevIdx: number[] = new Array(cameraMoves.length).fill(-1);
  for (let i = 0; i < cameraMoves.length; i++) {
    const startMs = cameraMoves[i].start_ms;
    for (let j = i - 1; j >= 0; j--) {
      if (cameraMoves[j].start_ms <= startMs && cameraMoves[j].end_ms >= startMs) {
        cameraPrevIdx[i] = j;
        break;
      }
    }
  }

  // Audio clips: pre-sort gain envelopes, resolve asset URLs, extract speech windows & music flags
  const audioClips: PreparedAudioClip[] = [];
  const speechWindows: SpeechWindow[] = [];
  let hasMusic = false;
  for (const clip of manifest.audio ?? []) {
    const { startMs, endMs, loop, isMusic } = resolveAudioClipBounds(clip, manifest.duration_ms);
    if (isMusic) hasMusic = true;
    const audibleSpeech = isAudibleSpeechClip(clip);
    const gainKeyframes = clip.gain && clip.gain.length > 0
      ? [...clip.gain].sort((a, b) => a.at_ms - b.at_ms)
      : undefined;
    audioClips.push({
      clip,
      url: assetUrl(clip.src),
      startMs,
      endMs,
      loop,
      isMusic,
      continueOnPause: clip.kind === 'music' && Boolean(clip.continue_on_pause),
      gainKeyframes,
      audibleSpeech,
      pan: evaluateAudioClipPan(clip),
    });
    if (audibleSpeech) {
      speechWindows.push({ start_ms: startMs, end_ms: endMs });
    }
  }

  // Effects: group once into stage effects and per-visual effects, and pre-extract DOM measurement targets
  const stageEffects: WebVideoEffect[] = [];
  const effectsByVisualMut = new Map<string, WebVideoEffect[]>();
  const visualsWithEffects = new Set<string>();
  const measureTargetsMut = new Map<string, PreparedMeasureTarget[]>();

  for (const eff of manifest.effects ?? []) {
    if (eff.visual) {
      visualsWithEffects.add(eff.visual);
      let arr = effectsByVisualMut.get(eff.visual);
      if (!arr) {
        arr = [];
        effectsByVisualMut.set(eff.visual, arr);
      }
      arr.push(eff);

      let targets = measureTargetsMut.get(eff.visual);
      const isRedact = eff.kind === 'redact';
      const pushTarget = (id: string, target: EffectTarget | undefined) => {
        if (!needsDomMeasurement(target)) return;
        if (!targets) {
          targets = [];
          measureTargetsMut.set(eff.visual!, targets);
        }
        targets.push(isRedact ? { id, target: target!, redact: true } : { id, target: target! });
      };
      if ('target' in eff) pushTarget(eff.id, eff.target);
      if ('targets' in eff) eff.targets.forEach((t, idx) => pushTarget(`${eff.id}:${idx}`, t));
      if ('from' in eff && eff.from && 'target' in eff.from) pushTarget(`${eff.id}:from`, eff.from.target);
      if ('to' in eff && eff.to && 'target' in eff.to) pushTarget(`${eff.id}:to`, eff.to.target);
      if ('points' in eff && eff.points) {
        eff.points.forEach((pt, idx) => {
          if ('target' in pt) pushTarget(`${eff.id}:pt:${idx}`, pt.target);
        });
      }
      if (eff.kind === 'cursor') {
        eff.samples.forEach((s, idx) => {
          if ('target' in s) pushTarget(`${eff.id}:sample:${idx}`, s.target);
        });
      }
    } else {
      stageEffects.push(eff);
    }
  }

  // Chapters index (normalize optional transcript, notes, links to empty arrays)
  const chapters: WebVideoChapter[] = (manifest.chapters ?? []).map(chapter => ({
    ...chapter,
    transcript: chapter.transcript ?? [],
    notes: chapter.notes ?? [],
    links: chapter.links ?? [],
  }));
  const chaptersById = new Map<string, { chapter: WebVideoChapter; index: number }>();
  chapters.forEach((chapter, index) => chaptersById.set(chapter.id, { chapter, index }));

  // Companion cues stable-sorted once
  const companionCues: PreparedCompanionCue[] = manifest.companion?.cues && manifest.companion.cues.length > 0
    ? manifest.companion.cues
        .map((cue, index) => ({ cue, index }))
        .sort((a, b) => a.cue.at_ms - b.cue.at_ms || a.index - b.index)
    : [];

  // Derive reverse scene-jump references for Companion chapters, notes, and links from reveal interactions
  const revealRefsByChapter = new Map<string, PreparedRevealReference[]>();
  const revealRefsByNote = new Map<string, PreparedRevealReference[]>();
  const revealRefsByLink = new Map<string, PreparedRevealReference[]>();
  const addRevealRef = (
    map: Map<string, PreparedRevealReference[]>,
    targetId: string,
    ref: PreparedRevealReference,
  ): void => {
    let list = map.get(targetId);
    if (!list) {
      list = [];
      map.set(targetId, list);
    }
    if (!list.some(item => item.startMs === ref.startMs && item.label === ref.label)) {
      list.push(ref);
    }
  };
  const interactionMeasureIdById = new Map<string, string>();
  for (const inter of manifest.interactions ?? []) {
    if (inter.kind === 'hotspot' && inter.visual && needsDomMeasurement(inter.target)) {
      let targets = measureTargetsMut.get(inter.visual);
      if (!targets) {
        targets = [];
        measureTargetsMut.set(inter.visual, targets);
      }
      const used = new Set(targets.map(item => item.id));
      let measureId = `wv-inter:${inter.id}`;
      for (let suffix = 2; used.has(measureId); suffix++) {
        measureId = `wv-inter:${inter.id}#${suffix}`;
      }
      interactionMeasureIdById.set(inter.id, measureId);
      targets.push({
        id: measureId,
        target: inter.target!,
      });
    }
    const recordRevealAction = (
      reveal: { chapter?: string; note?: string; link?: string } | undefined,
      label: string,
    ) => {
      if (!reveal) return;
      if (reveal.chapter) {
        addRevealRef(revealRefsByChapter, reveal.chapter, {
          interactionId: inter.id,
          startMs: inter.start_ms,
          label,
        });
      } else if (reveal.note) {
        addRevealRef(revealRefsByNote, reveal.note, {
          interactionId: inter.id,
          startMs: inter.start_ms,
          label,
        });
      } else if (reveal.link) {
        addRevealRef(revealRefsByLink, reveal.link, {
          interactionId: inter.id,
          startMs: inter.start_ms,
          label,
        });
      }
    };
    if (inter.kind === 'choice') {
      for (const ch of inter.choices) {
        recordRevealAction(ch.action.reveal, inter.label?.trim() || ch.label);
      }
    } else {
      recordRevealAction(inter.action.reveal, inter.label?.trim() || inter.id);
    }
  }
  for (const list of revealRefsByChapter.values()) list.sort((a, b) => a.startMs - b.startMs);
  for (const list of revealRefsByNote.values()) list.sort((a, b) => a.startMs - b.startMs);
  for (const list of revealRefsByLink.values()) list.sort((a, b) => a.startMs - b.startMs);

  return {
    manifest,
    manifestUrl,
    aspect,
    stackOrder,
    visualsOrdered,
    visualsById,
    rawVisualsById,
    htmlVisuals,
    cameraMoves,
    cameraPrevIdx,
    audioClips,
    hasMusic,
    speechWindows,
    stageEffects,
    effectsByVisual: effectsByVisualMut,
    visualsWithEffects,
    measureTargetsByVisual: measureTargetsMut,
    interactionMeasureIdById,
    chapters,
    chaptersById,
    companionCues,
    revealRefsByChapter,
    revealRefsByNote,
    revealRefsByLink,
  };
}

export function evaluatePreparedVisualState(
  timeline: PreparedTimeline,
  pv: PreparedVisual,
  elapsedMs: number,
): EvaluatedVisualState {
  if (pv.isStaticEffective && pv.staticState) {
    return pv.staticState;
  }
  return evaluateVisualState(
    pv.visual,
    elapsedMs,
    timeline.rawVisualsById,
    timeline.aspect,
    id => timeline.visualsById.get(id)?.keyframes,
  );
}

export function evaluatePreparedHtmlStep(pv: PreparedVisual, elapsedMs: number): number | string | undefined {
  const hv = pv.visual as HtmlVisual;
  if (!hv.steps || hv.steps.length === 0) return 0;
  const sorted = pv.steps!;
  const idx = findLastAtOrBefore(sorted, elapsedMs, s => s.at_ms);
  return idx >= 0 ? sorted[idx].step : undefined;
}

export function evaluatePreparedImageFrameUrl(pv: PreparedVisual, elapsedMs: number): string | undefined {
  const frames = pv.imageFrames;
  if (!frames || frames.length === 0) return undefined;
  const idx = findLastAtOrBefore(frames, elapsedMs, f => f.at_ms);
  return frames[Math.max(0, idx)].url;
}

export function evaluatePreparedCamera(
  timeline: PreparedTimeline,
  elapsedMs: number,
  resolveBox: (move: WebVideoCameraMove, atMs: number) => NormalizedBox,
  holdEndMs?: number,
): CameraTransform {
  return evaluateCameraPrepared(timeline.cameraMoves, timeline.cameraPrevIdx, elapsedMs, resolveBox, holdEndMs);
}

export function evaluatePreparedVideoSegment(
  pv: PreparedVisual,
  elapsedMs: number,
  isPlaying: boolean,
  masterRate: number,
  defaultMuted: boolean,
  defaultVolume: number,
  holdEndMs?: number,
): EvaluatedVideoSegment {
  return evaluateVideoSegmentTimeSorted(
    pv.segments,
    pv.visual.start_ms,
    elapsedMs,
    isPlaying,
    masterRate,
    defaultMuted,
    defaultVolume,
    holdEndMs,
  );
}

export function evaluatePreparedSubVideoClock(
  pv: PreparedVisual,
  elapsedMs: number,
  isPlaying: boolean,
  masterRate: number,
  childDurationMs: number,
  cutIntervals?: readonly CutInterval[],
  holdEndMs?: number,
): EvaluatedSubVideoClock {
  const v = pv.visual as Extract<WebVideoVisual, { kind: 'webvideo' }>;
  const seg = evaluateVideoSegmentTimeSorted(
    pv.segments,
    v.start_ms,
    elapsedMs,
    isPlaying,
    masterRate,
    v.muted ?? false,
    v.volume ?? 1,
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

export function evaluatePreparedMusicClipGain(
  timeline: PreparedTimeline,
  prepared: PreparedAudioClip,
  elapsedMs: number,
  extraSpeechWindows?: readonly SpeechWindow[],
  cutIntervals?: readonly CutInterval[],
): number {
  if (prepared.clip.kind !== 'music') return 0;
  return evaluateMusicClipGainWithWindows(
    prepared.clip as WebVideoMusicClip,
    prepared.gainKeyframes,
    timeline.speechWindows,
    elapsedMs,
    timeline.manifest.duration_ms,
    extraSpeechWindows,
    cutIntervals,
  );
}

export function evaluatePreparedMusicClipPauseGain(
  timeline: PreparedTimeline,
  prepared: PreparedAudioClip,
  elapsedMs: number,
): number {
  if (prepared.clip.kind !== 'music') return 0;
  return evaluateMusicClipPauseGain(
    prepared.clip as WebVideoMusicClip,
    prepared.gainKeyframes,
    elapsedMs,
    timeline.manifest.duration_ms,
  );
}

const disjointSortedChaptersCache = new WeakMap<readonly WebVideoChapter[], boolean>();

function isSortedNonOverlappingChapters(chapters: readonly WebVideoChapter[]): boolean {
  const cached = disjointSortedChaptersCache.get(chapters);
  if (cached !== undefined) return cached;
  let ok = true;
  for (let i = 1; i < chapters.length; i++) {
    if (chapters[i].start_ms < chapters[i - 1].end_ms || chapters[i].start_ms < chapters[i - 1].start_ms) {
      ok = false;
      break;
    }
  }
  disjointSortedChaptersCache.set(chapters, ok);
  return ok;
}

export function findChapterIndexAt(
  chapters: readonly WebVideoChapter[],
  elapsedMs: number,
  holdEndMs?: number,
): number {
  if (chapters.length === 0) return -1;
  if (isSortedNonOverlappingChapters(chapters)) {
    if (holdEndMs !== undefined && elapsedMs === holdEndMs) {
      for (let i = chapters.length - 1; i >= 0; i--) {
        if (chapters[i].start_ms < holdEndMs && chapters[i].end_ms >= holdEndMs) return i;
      }
      return chapters.length - 1;
    }
    const idx = findLastAtOrBefore(chapters, elapsedMs, ch => ch.start_ms);
    if (idx >= 0 && elapsedMs < chapters[idx].end_ms) return idx;
    return chapters.length - 1;
  }
  for (let i = 0; i < chapters.length; i++) {
    if (isIntervalActive(chapters[i].start_ms, chapters[i].end_ms, elapsedMs, holdEndMs)) return i;
  }
  return chapters.length - 1;
}

export function findContainingChapterAt(
  chapters: readonly WebVideoChapter[],
  elapsedMs: number,
  holdEndMs?: number,
): WebVideoChapter | undefined {
  const idx = findChapterIndexAt(chapters, elapsedMs, holdEndMs);
  if (idx < 0) return undefined;
  const ch = chapters[idx];
  return isIntervalActive(ch.start_ms, ch.end_ms, elapsedMs, holdEndMs) ? ch : undefined;
}
