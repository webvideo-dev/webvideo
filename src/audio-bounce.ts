import type {
  VideoPlaybackSegment,
  WebVideoManifest,
  WebVideoMusicClip,
  WebVideoSubVisual,
  VideoVisual,
} from './contracts.js';
import {
  clamp,
  clipSpeechWindowsToCut,
  computeAudioClipBufferOffsetSec,
  evaluateAudioClipGainSorted,
  evaluateAudioClipPan,
  evaluateMusicClipGainWithWindows,
  evaluateSubVideoClock,
  evaluateVideoSegmentTime,
  getCutTotalDuration,
  isAudibleSpeechClip,
  projectChildSpeechWindows,
  projectParentSpeechToChild,
  resolveAudioClipBounds,
  type CutInterval,
  type SpeechWindow,
} from './motion.js';

export interface BounceStageNode {
  manifest: WebVideoManifest;
  manifestUrl: URL;
  playMusic: boolean;
  children: Map<string, {
    visual: WebVideoSubVisual;
    cutIntervals?: CutInterval[];
    node: BounceStageNode;
  }>;
}

interface ScheduledInterval {
  sourceStartMs: number;
  sourceEndMs: number;
  outputStartMs: number;
  rate: number;
  volumeScale: number;
  extraSpeechWindows?: readonly SpeechWindow[];
}

const GAIN_SAMPLE_STEP_MS = 10;

export function collectSpeechWindows(
  node: BounceStageNode,
  cutIntervals?: readonly CutInterval[],
): SpeechWindow[] {
  const own: SpeechWindow[] = [];
  for (const clip of node.manifest.audio ?? []) {
    if (clip.kind !== 'music' && isAudibleSpeechClip(clip)) {
      own.push({ start_ms: clip.start_ms, end_ms: clip.end_ms });
    }
  }
  for (const child of node.children.values()) {
    const childSpeech = collectSpeechWindows(child.node, child.cutIntervals);
    if (childSpeech.length === 0) continue;
    const projected = projectChildSpeechWindows(
      child.visual,
      undefined,
      child.node.manifest.duration_ms,
      child.cutIntervals,
      childSpeech,
    );
    for (const w of projected) own.push(w);
  }
  return cutIntervals && cutIntervals.length > 0
    ? clipSpeechWindowsToCut(own, cutIntervals)
    : own;
}

export function buildGainCurve(
  evaluate: (sourceMs: number) => number,
  loMs: number,
  hiMs: number,
  volumeScale: number,
): Float32Array {
  const spanMs = Math.max(1, hiMs - loMs);
  const steps = Math.max(2, Math.ceil(spanMs / GAIN_SAMPLE_STEP_MS) + 1);
  const curve = new Float32Array(steps);
  const safeScale = Math.max(0, volumeScale);
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const ms = i === steps - 1 ? Math.max(loMs, hiMs - 0.001) : loMs + t * spanMs;
    curve[i] = Math.max(0, evaluate(ms) * safeScale);
  }
  return curve;
}

export function resolveLayerSegments(
  layerStartMs: number,
  layerEndMs: number,
  segments: readonly VideoPlaybackSegment[] | undefined,
  defaultMuted: boolean,
  defaultVolume: number,
): Array<{
  startMs: number;
  endMs: number;
  rate: number;
  muted: boolean;
  volume: number;
}> {
  if (!segments || segments.length === 0) {
    return [{
      startMs: layerStartMs,
      endMs: layerEndMs,
      rate: 1,
      muted: defaultMuted,
      volume: defaultVolume,
    }];
  }
  const sorted = [...segments].sort((a, b) => a.start_ms - b.start_ms);
  const points = new Set<number>();
  for (const seg of sorted) {
    const startMs = Math.max(layerStartMs, seg.start_ms);
    const endMs = Math.min(layerEndMs, seg.end_ms);
    if (endMs <= startMs) continue;
    points.add(startMs);
    points.add(endMs);
  }
  const boundaries = [...points].sort((a, b) => a - b);
  const out: Array<{
    startMs: number;
    endMs: number;
    rate: number;
    muted: boolean;
    volume: number;
    _segIdx: number;
  }> = [];

  for (let b = 0; b + 1 < boundaries.length; b++) {
    const t0 = boundaries[b];
    const t1 = boundaries[b + 1];
    if (t1 <= t0) continue;
    // First-match precedence matching evaluateVideoSegmentTimeSorted()
    let winnerIdx = -1;
    for (let i = 0; i < sorted.length; i++) {
      const seg = sorted[i];
      if (seg.start_ms > t0) break;
      if (t0 < seg.end_ms) {
        winnerIdx = i;
        break;
      }
    }
    if (winnerIdx < 0) continue;
    const seg = sorted[winnerIdx];
    const prev = out[out.length - 1];
    if (prev && prev._segIdx === winnerIdx && prev.endMs === t0) {
      prev.endMs = t1;
    } else {
      out.push({
        startMs: t0,
        endMs: t1,
        rate: seg.rate ?? 1,
        muted: seg.muted ?? defaultMuted,
        volume: clamp(seg.volume ?? defaultVolume, 0, 2),
        _segIdx: winnerIdx,
      });
    }
  }
  return out.map(({ startMs, endMs, rate, muted, volume }) => ({
    startMs,
    endMs,
    rate,
    muted,
    volume,
  }));
}

export function splitChildIntoContiguousRuns(
  visual: WebVideoSubVisual,
  childDurationMs: number,
  childCutIntervals: readonly CutInterval[] | undefined,
  parentLoMs: number,
  parentHiMs: number,
  parentOutputStartMs: number,
  parentRate: number,
  parentVolumeScale: number,
  parentSpeechWindows: readonly SpeechWindow[],
): ScheduledInterval[] {
  const results: ScheduledInterval[] = [];
  const segs = resolveLayerSegments(
    visual.start_ms,
    visual.end_ms,
    visual.segments,
    visual.muted ?? false,
    visual.volume ?? 1,
  );
  for (const seg of segs) {
    if (seg.muted || seg.volume <= 0 || seg.rate <= 0) continue;
    const lo = Math.max(parentLoMs, seg.startMs);
    const hi = Math.min(parentHiMs, seg.endMs);
    if (hi <= lo) continue;

    const effRate = parentRate * seg.rate;
    const effVol = parentVolumeScale * seg.volume;

    // Project parent speech into child time for this segment
    const projectedParentSpeech = projectParentSpeechToChild(
      visual,
      parentSpeechWindows,
      childDurationMs,
      childCutIntervals,
      lo,
    );

    if (!childCutIntervals || childCutIntervals.length === 0) {
      const startClock = evaluateSubVideoClock(visual, lo, true, 1, childDurationMs, undefined);
      if (startClock.ended) continue;
      const runChildStart = startClock.timeMs;
      const maxChildSpan = Math.max(0, childDurationMs - runChildStart);
      const actualChildSpan = Math.min((hi - lo) * seg.rate, maxChildSpan);
      if (actualChildSpan <= 0) continue;
      results.push({
        sourceStartMs: runChildStart,
        sourceEndMs: runChildStart + actualChildSpan,
        outputStartMs: parentOutputStartMs + (lo - parentLoMs) / parentRate,
        rate: effRate,
        volumeScale: effVol,
        extraSpeechWindows: projectedParentSpeech,
      });
      continue;
    }

    // Walk child cut intervals in local time
    const segStartClock = evaluateVideoSegmentTime(visual.segments, visual.start_ms, lo, true, 1, false, 1);
    const localStart = segStartClock.timeMs;
    const localEnd = localStart + (hi - lo) * seg.rate;
    let cutCursor = 0;
    for (const cSeg of childCutIntervals) {
      const cSpan = Math.max(0, cSeg.endMs - cSeg.startMs);
      const cutLo = Math.max(localStart, cutCursor);
      const cutHi = Math.min(localEnd, cutCursor + cSpan);
      if (cutHi > cutLo) {
        const parentOffsetMs = (cutLo - localStart) / seg.rate;
        results.push({
          sourceStartMs: cSeg.startMs + (cutLo - cutCursor),
          sourceEndMs: cSeg.startMs + (cutHi - cutCursor),
          outputStartMs: parentOutputStartMs + (lo - parentLoMs + parentOffsetMs) / parentRate,
          rate: effRate,
          volumeScale: effVol,
          extraSpeechWindows: projectedParentSpeech,
        });
      }
      cutCursor += cSpan;
    }
  }
  return results;
}

/**
 * Pitch-preserving WSOLA (Waveform Similarity Overlap-Add) time-stretch for
 * unmuted native `<video>` audio segments played at non-unit rates, matching
 * HTMLMediaElement's default `preservesPitch = true` behavior in live playback.
 */
export function timeStretchChannelsWsola(
  channels: readonly Float32Array[],
  sampleRate: number,
  rate: number,
): Float32Array[] {
  const numCh = channels.length;
  if (numCh === 0) return [];
  const inLen = channels[0].length;
  const safeRate = clamp(rate, 0.1, 16);
  const outLen = Math.max(1, Math.round(inLen / safeRate));
  if (inLen === 0 || Math.abs(safeRate - 1) <= 0.001) {
    return channels.map(ch => ch.slice());
  }

  let winLen = Math.max(64, Math.round(sampleRate * 0.04));
  if (winLen % 2 !== 0) winLen++;
  if (winLen > inLen) {
    winLen = Math.max(4, inLen - (inLen % 2));
  }
  const synHop = Math.max(2, winLen >> 1);
  const searchRadius = Math.max(8, Math.min(Math.round(sampleRate * 0.01), Math.max(8, inLen - winLen)));

  const hann = new Float32Array(winLen);
  for (let i = 0; i < winLen; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winLen));
  }

  const out = channels.map(() => new Float32Array(outLen));
  const norm = new Float32Array(outLen);
  const ref = channels[0];
  const corrStride = Math.max(1, Math.floor(synHop / 256));
  const maxInStart = Math.max(0, inLen - winLen);

  let prevBestIn = 0;
  for (let outPos = 0, frameIdx = 0; outPos < outLen; outPos += synHop, frameIdx++) {
    const targetIn = Math.min(maxInStart, Math.round(outPos * safeRate));
    let bestIn = targetIn;

    if (frameIdx > 0 && maxInStart > 0) {
      const naturalContinuation = prevBestIn + synHop;
      if (naturalContinuation + synHop <= inLen) {
        const minCand = Math.max(0, targetIn - searchRadius);
        const maxCand = Math.min(maxInStart, targetIn + searchRadius);
        let bestScore = -Infinity;
        for (let cand = minCand; cand <= maxCand; cand += 2) {
          let dot = 0;
          let energy = 1e-12;
          for (let i = 0; i < synHop; i += corrStride) {
            const a = ref[naturalContinuation + i];
            const b = ref[cand + i];
            dot += a * b;
            energy += b * b;
          }
          const score = dot / Math.sqrt(energy);
          if (score > bestScore) {
            bestScore = score;
            bestIn = cand;
          }
        }
      }
    }

    const copyLen = Math.min(winLen, outLen - outPos, inLen - bestIn);
    for (let i = 0; i < copyLen; i++) {
      const w = hann[i];
      norm[outPos + i] += w;
      for (let ch = 0; ch < numCh; ch++) {
        out[ch][outPos + i] += channels[ch][bestIn + i] * w;
      }
    }
    prevBestIn = bestIn;
  }

  for (let i = 0; i < outLen; i++) {
    const n = norm[i];
    if (n > 1e-6) {
      const inv = 1 / n;
      for (let ch = 0; ch < numCh; ch++) {
        out[ch][i] *= inv;
      }
    }
  }
  return out;
}

export function encodeWavPcm16(buffer: AudioBuffer): Uint8Array {
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i] ?? 0));
      view.setInt16(offset, sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff), true);
      offset += 2;
    }
  }
  return new Uint8Array(out);
}

export async function renderOfflineAudioMix(
  rootNode: BounceStageNode,
  cutIntervals: readonly CutInterval[],
  options: { sampleRate?: number; channels?: number } = {},
): Promise<Uint8Array | null> {
  const sampleRate = options.sampleRate ?? 48000;
  const channels = options.channels ?? 2;

  const intervals: CutInterval[] = cutIntervals.length > 0
    ? [...cutIntervals]
    : rootNode.manifest.duration_ms > 0
      ? [{ startMs: 0, endMs: rootNode.manifest.duration_ms }]
      : [];

  const totalDurationMs = getCutTotalDuration(intervals);
  if (totalDurationMs <= 0) return null;

  const totalSamples = Math.max(1, Math.ceil((totalDurationMs / 1000) * sampleRate));
  const offlineCtx = new OfflineAudioContext(channels, totalSamples, sampleRate);
  const decodedCache = new Map<string, Promise<AudioBuffer | null>>();

  const loadAudioBuffer = (rawSrc: string, baseUrl: URL): Promise<AudioBuffer | null> => {
    let resolvedHref: string;
    try {
      resolvedHref = new URL(rawSrc, baseUrl).href;
    } catch {
      return Promise.resolve(null);
    }
    let promise = decodedCache.get(resolvedHref);
    if (!promise) {
      promise = (async () => {
        try {
          const res = await fetch(resolvedHref);
          if (!res.ok) return null;
          const arrayBuf = await res.arrayBuffer();
          if (arrayBuf.byteLength === 0) return null;
          return await offlineCtx.decodeAudioData(arrayBuf.slice(0));
        } catch {
          return null;
        }
      })();
      decodedCache.set(resolvedHref, promise);
    }
    return promise;
  };

  let scheduledCount = 0;

  const scheduleNode = async (
    node: BounceStageNode,
    runs: readonly ScheduledInterval[],
    nodeCutIntervals?: readonly CutInterval[],
  ): Promise<void> => {
    const manifest = node.manifest;
    const speechWindows = collectSpeechWindows(node, nodeCutIntervals);
    const clips = manifest.audio ?? [];

    for (const clip of clips) {
      if (clip.kind === 'music' && !node.playMusic) continue;
      const { startMs: clipStart, endMs: clipEnd, loop, isMusic } = resolveAudioClipBounds(clip, manifest.duration_ms);
      if (endMsIsEmpty(clipStart, clipEnd)) continue;

      const overlappingRuns: Array<{ run: ScheduledInterval; lo: number; hi: number }> = [];
      for (const run of runs) {
        const lo = Math.max(clipStart, run.sourceStartMs);
        const hi = Math.min(clipEnd, run.sourceEndMs);
        if (hi > lo) overlappingRuns.push({ run, lo, hi });
      }
      if (overlappingRuns.length === 0) continue;

      const buffer = await loadAudioBuffer(clip.src, node.manifestUrl);
      if (!buffer || buffer.duration <= 0) continue;

      const sortedGain = clip.gain && clip.gain.length > 0
        ? [...clip.gain].sort((a, b) => a.at_ms - b.at_ms)
        : undefined;
      const panVal = evaluateAudioClipPan(clip);
      const trimSec = Math.max(0, (clip.trim_start_ms ?? 0) / 1000);

      for (const { run, lo, hi } of overlappingRuns) {
        const offsetSec = computeAudioClipBufferOffsetSec(clip, lo, buffer.duration, manifest.duration_ms);
        if (offsetSec === undefined) continue;

        const outStartSec = (run.outputStartMs + (lo - run.sourceStartMs) / run.rate) / 1000;
        const rawDurSec = (hi - lo) / 1000 / run.rate;
        const maxDurSec = loop ? rawDurSec : Math.max(0, (buffer.duration - offsetSec) / run.rate);
        const playDurSec = Math.min(rawDurSec, maxDurSec);
        if (playDurSec <= 0.0005) continue;

        const srcNode = offlineCtx.createBufferSource();
        srcNode.buffer = buffer;
        srcNode.playbackRate.value = run.rate;
        if (loop) {
          srcNode.loop = true;
          srcNode.loopStart = Math.min(trimSec, Math.max(0, buffer.duration - 0.001));
          srcNode.loopEnd = buffer.duration;
        }

        const gainNode = offlineCtx.createGain();
        const evalGain = (ms: number): number => (
          isMusic
            ? evaluateMusicClipGainWithWindows(
              clip as WebVideoMusicClip,
              sortedGain,
              speechWindows,
              ms,
              manifest.duration_ms,
              run.extraSpeechWindows,
              nodeCutIntervals,
            )
            : evaluateAudioClipGainSorted(clip, sortedGain, ms, manifest.duration_ms)
        );
        const effectiveHi = lo + playDurSec * 1000 * run.rate;
        const curve = buildGainCurve(evalGain, lo, effectiveHi, run.volumeScale);
        gainNode.gain.setValueCurveAtTime(curve, Math.max(0, outStartSec), playDurSec);

        if (panVal !== 0 && typeof offlineCtx.createStereoPanner === 'function') {
          const panner = offlineCtx.createStereoPanner();
          panner.pan.value = panVal;
          srcNode.connect(gainNode);
          gainNode.connect(panner);
          panner.connect(offlineCtx.destination);
        } else {
          srcNode.connect(gainNode);
          gainNode.connect(offlineCtx.destination);
        }

        srcNode.start(Math.max(0, outStartSec), offsetSec, playDurSec * run.rate);
        scheduledCount++;
      }
    }

    // Unmuted video layers with embedded audio tracks
    for (const v of manifest.visuals) {
      if (v.kind !== 'video') continue;
      const vid = v as VideoVisual;
      const segs = resolveLayerSegments(vid.start_ms, vid.end_ms, vid.segments, vid.muted ?? false, vid.volume ?? 1);
      const audibleSegs = segs.filter(s => !s.muted && s.volume > 0 && s.rate > 0);
      if (audibleSegs.length === 0) continue;

      const overlapping: Array<{ run: ScheduledInterval; seg: typeof audibleSegs[number]; lo: number; hi: number }> = [];
      for (const run of runs) {
        for (const seg of audibleSegs) {
          const lo = Math.max(seg.startMs, run.sourceStartMs);
          const hi = Math.min(seg.endMs, run.sourceEndMs);
          if (hi > lo) overlapping.push({ run, seg, lo, hi });
        }
      }
      if (overlapping.length === 0) continue;

      const buffer = await loadAudioBuffer(vid.src, node.manifestUrl);
      if (!buffer || buffer.duration <= 0) continue;

      for (const { run, seg, lo, hi } of overlapping) {
        const evalVid = evaluateVideoSegmentTime(vid.segments, vid.start_ms, lo, true, 1, false, seg.volume);
        const offsetSec = evalVid.timeMs / 1000;
        if (offsetSec >= buffer.duration) continue;
        const effRate = run.rate * seg.rate;
        const outStartSec = (run.outputStartMs + (lo - run.sourceStartMs) / run.rate) / 1000;
        const rawDurSec = (hi - lo) / 1000 / run.rate;
        const maxDurSec = Math.max(0, (buffer.duration - offsetSec) / effRate);
        const playDurSec = Math.min(rawDurSec, maxDurSec);
        if (playDurSec <= 0.0005) continue;

        const srcNode = offlineCtx.createBufferSource();
        const gainNode = offlineCtx.createGain();
        gainNode.gain.value = Math.max(0, clamp(seg.volume, 0, 2) * Math.max(0, run.volumeScale));
        srcNode.connect(gainNode);
        gainNode.connect(offlineCtx.destination);

        if (Math.abs(effRate - 1) > 0.001) {
          const startSample = Math.max(0, Math.floor(offsetSec * buffer.sampleRate));
          const sliceSamples = Math.min(
            buffer.length - startSample,
            Math.max(1, Math.ceil(playDurSec * effRate * buffer.sampleRate)),
          );
          const rawChannels: Float32Array[] = [];
          for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
            rawChannels.push(buffer.getChannelData(ch).subarray(startSample, startSample + sliceSamples));
          }
          const stretched = timeStretchChannelsWsola(rawChannels, buffer.sampleRate, effRate);
          const stretchedBuf = offlineCtx.createBuffer(
            stretched.length,
            stretched[0].length,
            buffer.sampleRate,
          );
          for (let ch = 0; ch < stretched.length; ch++) {
            stretchedBuf.copyToChannel(stretched[ch] as Float32Array<ArrayBuffer>, ch);
          }
          srcNode.buffer = stretchedBuf;
          srcNode.playbackRate.value = 1;
          srcNode.start(Math.max(0, outStartSec), 0, playDurSec);
        } else {
          srcNode.buffer = buffer;
          srcNode.playbackRate.value = 1;
          srcNode.start(Math.max(0, outStartSec), offsetSec, playDurSec);
        }
        scheduledCount++;
      }
    }

    // Nested kind: "webvideo" layers
    for (const child of node.children.values()) {
      const childRuns: ScheduledInterval[] = [];
      for (const run of runs) {
        const lo = Math.max(child.visual.start_ms, run.sourceStartMs);
        const hi = Math.min(child.visual.end_ms, run.sourceEndMs);
        if (hi <= lo) continue;
        const combinedParentSpeech = run.extraSpeechWindows && run.extraSpeechWindows.length > 0
          ? [...speechWindows, ...run.extraSpeechWindows]
          : speechWindows;
        const subRuns = splitChildIntoContiguousRuns(
          child.visual,
          child.node.manifest.duration_ms,
          child.cutIntervals,
          lo,
          hi,
          run.outputStartMs + (lo - run.sourceStartMs) / run.rate,
          run.rate,
          run.volumeScale,
          combinedParentSpeech,
        );
        for (const r of subRuns) childRuns.push(r);
      }
      if (childRuns.length > 0) {
        await scheduleNode(child.node, childRuns, child.cutIntervals);
      }
    }
  };

  let outCursorMs = 0;
  const rootRuns: ScheduledInterval[] = [];
  for (const seg of intervals) {
    const span = Math.max(0, seg.endMs - seg.startMs);
    if (span <= 0) continue;
    rootRuns.push({
      sourceStartMs: seg.startMs,
      sourceEndMs: seg.endMs,
      outputStartMs: outCursorMs,
      rate: 1,
      volumeScale: 1,
    });
    outCursorMs += span;
  }

  await scheduleNode(rootNode, rootRuns, cutIntervals.length > 0 ? intervals : undefined);
  if (scheduledCount === 0) return null;

  const rendered = await offlineCtx.startRendering();
  return encodeWavPcm16(rendered);
}

function endMsIsEmpty(startMs: number, endMs: number): boolean {
  return endMs <= startMs;
}
