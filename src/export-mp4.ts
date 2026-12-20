import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import type {
  Viewport,
  WebVideoCaptionCue,
  WebVideoChapter,
  WebVideoManifest,
} from './contracts.js';
import {
  cutToSourceTime,
  FULL_STAGE_BOX,
  getCutTotalDuration,
  projectChapterSlicesForCut,
  resolveCutIntervals,
  type CutInterval,
} from './motion.js';
import {
  evaluatePreparedCamera,
  evaluatePreparedImageFrameUrl,
  evaluatePreparedVisualState,
  type PreparedTimeline,
} from './timeline.js';

export const MAX_EXPORT_WIDTH = 3840;
export const MAX_EXPORT_HEIGHT = 2160;
export const DEFAULT_EXPORT_FPS = 30;
export const MAX_EXPORT_FPS = 60;
export const DEFAULT_EXPORT_CRF = 18;
export const MIN_EXPORT_CRF = 0;
export const MAX_EXPORT_CRF = 51;
export const EXPORT_PRESETS = [
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow',
] as const;
export type ExportPreset = typeof EXPORT_PRESETS[number];
export const DEFAULT_EXPORT_PRESET: ExportPreset = 'medium';
export const EXPORT_PIX_FMTS = ['yuv420p', 'yuv444p'] as const;
export type ExportPixFmt = typeof EXPORT_PIX_FMTS[number];
export const DEFAULT_EXPORT_PIX_FMT: ExportPixFmt = 'yuv420p';

export function readPngDimensions(png: Uint8Array): { width: number; height: number } | undefined {
  if (
    png.length < 24
    || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47
    || png[4] !== 0x0d || png[5] !== 0x0a || png[6] !== 0x1a || png[7] !== 0x0a
    || png[12] !== 0x49 || png[13] !== 0x48 || png[14] !== 0x44 || png[15] !== 0x52
  ) {
    return undefined;
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

export interface ExportDimensions {
  outputWidth: number;
  outputHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  deviceScaleFactor: number;
}

function toEven(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export function resolveExportDimensions(
  manifestViewport: Viewport,
  widthOpt?: number,
  heightOpt?: number,
): ExportDimensions {
  const baseW = Math.max(2, Math.round(manifestViewport.width || 1920));
  const baseH = Math.max(2, Math.round(manifestViewport.height || 1080));
  const aspect = baseW / baseH;

  let outW: number;
  let outH: number;
  if (widthOpt !== undefined && heightOpt !== undefined) {
    outW = toEven(widthOpt);
    outH = toEven(heightOpt);
  } else if (widthOpt !== undefined) {
    outW = toEven(widthOpt);
    outH = toEven(outW / aspect);
  } else if (heightOpt !== undefined) {
    outH = toEven(heightOpt);
    outW = toEven(outH * aspect);
  } else {
    outW = toEven(baseW);
    outH = toEven(baseH);
  }

  if (outW > MAX_EXPORT_WIDTH || outH > MAX_EXPORT_HEIGHT) {
    throw new Error(
      `Export dimensions ${outW}x${outH} exceed the maximum supported 4K resolution (${MAX_EXPORT_WIDTH}x${MAX_EXPORT_HEIGHT})`,
    );
  }

  // Use integer deviceScaleFactor when output is an exact integer multiple of logical viewport
  // so responsive CSS and captions scale crisply (e.g. 1920x1080 @ 2x -> 3840x2160).
  const scaleX = outW / baseW;
  const scaleY = outH / baseH;
  if (
    Number.isInteger(scaleX)
    && scaleX >= 1
    && scaleX <= 4
    && scaleX === scaleY
  ) {
    return {
      outputWidth: outW,
      outputHeight: outH,
      logicalWidth: baseW,
      logicalHeight: baseH,
      deviceScaleFactor: scaleX,
    };
  }

  return {
    outputWidth: outW,
    outputHeight: outH,
    logicalWidth: outW,
    logicalHeight: outH,
    deviceScaleFactor: 1,
  };
}

export function resolveExportIntervals(
  manifest: WebVideoManifest,
  options: { cut?: string; chapter?: string },
): CutInterval[] {
  if (options.cut && options.chapter) {
    throw new Error('--cut and --chapter cannot be used together');
  }
  if (options.cut) {
    const cuts = manifest.cuts ?? [];
    const cut = cuts.find(c => c.id === options.cut);
    if (!cut) {
      const available = cuts.map(c => c.id).join(', ');
      throw new Error(
        available
          ? `Cut "${options.cut}" not found. Available cuts: ${available}`
          : `Cut "${options.cut}" not found (manifest defines no cuts)`,
      );
    }
    const intervals = resolveCutIntervals(manifest.chapters, cut);
    if (intervals.length === 0) {
      throw new Error(`Cut "${options.cut}" resolves to an empty timeline`);
    }
    return intervals;
  }
  if (options.chapter) {
    const chapters = manifest.chapters ?? [];
    const ch = chapters.find(c => c.id === options.chapter);
    if (!ch) {
      const available = chapters.map(c => c.id).join(', ');
      throw new Error(
        available
          ? `Chapter "${options.chapter}" not found. Available chapters: ${available}`
          : `Chapter "${options.chapter}" not found (manifest defines no chapters)`,
      );
    }
    if (ch.end_ms <= ch.start_ms) {
      throw new Error(`Chapter "${options.chapter}" has zero duration`);
    }
    return [{ chapterId: ch.id, startMs: ch.start_ms, endMs: ch.end_ms }];
  }
  if (manifest.duration_ms <= 0) {
    throw new Error('Manifest duration_ms must be greater than 0');
  }
  return [{ startMs: 0, endMs: manifest.duration_ms }];
}

export interface ScheduledFrame {
  frameIndex: number;
  outMs: number;
  sourceMs: number;
}

export function computeFrameSchedule(
  intervals: readonly CutInterval[],
  fps: number,
): { totalDurationMs: number; frames: ScheduledFrame[] } {
  const totalDurationMs = getCutTotalDuration(intervals);
  if (totalDurationMs <= 0) return { totalDurationMs: 0, frames: [] };
  const frameCount = Math.max(1, Math.round((totalDurationMs / 1000) * fps));
  const frames: ScheduledFrame[] = [];
  for (let i = 0; i < frameCount; i++) {
    const outMs = Math.min(totalDurationMs, Math.round((i * 1000) / fps));
    const sourceMs = cutToSourceTime(intervals, outMs);
    frames.push({ frameIndex: i, outMs, sourceMs });
  }
  return { totalDurationMs, frames };
}

function roundKey(n: number): number {
  return Math.round(n * 1e5);
}

function hasAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Inspects image or SVG asset bytes to detect native animations (GIF, APNG,
 * animated WebP, animated AVIF, or SVG with SMIL / CSS keyframes / script).
 * Unknown formats conservatively return `true` so only proven-static assets
 * participate in static-frame reuse.
 */
export function isAnimatedVisualAsset(bytes: Uint8Array, urlOrPath = ''): boolean {
  if (bytes.length < 4) return true;

  // JPEG (FF D8): never animated
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return false;

  // GIF (GIF87a / GIF89a): conservatively treat as potentially animated
  if (hasAscii(bytes, 0, 'GIF87a') || hasAscii(bytes, 0, 'GIF89a')) return true;

  // PNG: static unless an acTL chunk appears before IDAT (APNG)
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    let offset = 8;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (offset + 8 <= bytes.length) {
      const len = view.getUint32(offset, false);
      if (hasAscii(bytes, offset + 4, 'acTL')) return true;
      if (hasAscii(bytes, offset + 4, 'IDAT')) return false;
      offset += 12 + len;
    }
    return false;
  }

  // WebP (RIFF....WEBP): animated when VP8X animation flag (0x02) is set
  if (bytes.length >= 12 && hasAscii(bytes, 0, 'RIFF') && hasAscii(bytes, 8, 'WEBP')) {
    if (bytes.length >= 21 && hasAscii(bytes, 12, 'VP8X')) {
      return (bytes[20] & 0x02) !== 0;
    }
    return false;
  }

  // AVIF (ISO BMFF ftyp box): animated if compatible brands include "avis"
  if (bytes.length >= 16 && hasAscii(bytes, 4, 'ftyp')) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxSize = Math.min(bytes.length, view.getUint32(0, false));
    for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
      if (hasAscii(bytes, offset, 'avis')) return true;
    }
    return false;
  }

  // SVG: check for SMIL animations, CSS animations/keyframes, or inline scripts
  const ext = urlOrPath.split(/[?#]/)[0]?.toLowerCase() ?? '';
  const headText = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 512))).trimStart();
  if (ext.endsWith('.svg') || headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    const svgText = new TextDecoder().decode(bytes);
    return /<(?:animate|animateTransform|animateMotion|animateColor|set|script)\b|@keyframes\b|animation(?:-name)?\s*:/i.test(svgText);
  }

  // Unknown asset type: conservatively assume potentially animated
  return true;
}

/**
 * Computes a deterministic cache key for a frame whose rendered pixels depend
 * strictly on declarative static `image`/`svg` layers, camera transform, and
 * optional burned caption text. Returns `null` whenever any `html`, `video`,
 * `webvideo`, `effect`, `interaction`, or unverified/animated image asset is
 * active at `sourceMs`, ensuring dynamic frames are always freshly captured.
 */
export function computeStaticFrameKey(
  manifest: WebVideoManifest,
  timeline: PreparedTimeline,
  sourceMs: number,
  burnedCaptionText?: string,
  staticAssetUrls?: ReadonlySet<string>,
  manifestUrl?: URL,
): string | null {
  const visualNowMs = manifest.duration_ms > 0 && sourceMs >= manifest.duration_ms
    ? Math.max(0, manifest.duration_ms - 1)
    : Math.max(0, sourceMs);

  for (const eff of manifest.effects ?? []) {
    if (visualNowMs >= eff.start_ms && visualNowMs < eff.end_ms) return null;
  }
  for (const inter of manifest.interactions ?? []) {
    if (visualNowMs >= inter.start_ms && visualNowMs < inter.end_ms) return null;
  }

  const layers: unknown[] = [];
  for (const pv of timeline.visualsOrdered) {
    const v = pv.visual;
    if (visualNowMs < v.start_ms || visualNowMs >= v.end_ms) continue;
    if (v.kind === 'html' || v.kind === 'video' || v.kind === 'webvideo') return null;

    const frameUrl = v.kind === 'image' ? evaluatePreparedImageFrameUrl(pv, visualNowMs) : undefined;
    if (staticAssetUrls) {
      let activeUrl = frameUrl;
      if (!activeUrl && v.src) {
        try {
          activeUrl = manifestUrl ? new URL(v.src, manifestUrl).href : v.src;
        } catch {
          activeUrl = undefined;
        }
      }
      if (!activeUrl || !staticAssetUrls.has(activeUrl)) return null;
      if (v.mask?.kind === 'svg') {
        let maskUrl: string | undefined;
        try {
          maskUrl = v.mask.src ? (manifestUrl ? new URL(v.mask.src, manifestUrl).href : v.mask.src) : undefined;
        } catch {
          maskUrl = undefined;
        }
        if (!maskUrl || !staticAssetUrls.has(maskUrl)) return null;
      }
    }

    const st = evaluatePreparedVisualState(timeline, pv, visualNowMs);
    layers.push([
      v.id,
      v.kind,
      v.space ?? 'stage',
      v.z ?? 0,
      roundKey(st.box.x),
      roundKey(st.box.y),
      roundKey(st.box.width),
      roundKey(st.box.height),
      roundKey(st.opacity),
      roundKey(st.rotationDeg),
      roundKey(st.scale),
      roundKey(st.radius),
      roundKey(st.offsetX),
      roundKey(st.offsetY),
      roundKey(st.blur),
      st.crop
        ? [
          roundKey(st.crop.x),
          roundKey(st.crop.y),
          roundKey(st.crop.width),
          roundKey(st.crop.height),
        ]
        : 0,
      st.clipInset
        ? [
          roundKey(st.clipInset.top),
          roundKey(st.clipInset.right),
          roundKey(st.clipInset.bottom),
          roundKey(st.clipInset.left),
        ]
        : 0,
      frameUrl ?? '',
    ]);
  }

  // Mirror src/stage.ts camera target resolution (visual-local target.box mapping)
  const cam = evaluatePreparedCamera(timeline, visualNowMs, (move, atMs) => {
    if (move.target?.box) {
      if (move.visual) {
        const pv = timeline.visualsById.get(move.visual);
        if (pv) {
          const vs = evaluatePreparedVisualState(timeline, pv, atMs);
          return {
            x: vs.box.x + vs.offsetX + move.target.box.x * vs.box.width,
            y: vs.box.y + vs.offsetY + move.target.box.y * vs.box.height,
            width: move.target.box.width * vs.box.width,
            height: move.target.box.height * vs.box.height,
          };
        }
      }
      return move.target.box;
    }
    return FULL_STAGE_BOX;
  });

  return JSON.stringify([
    roundKey(cam.scale),
    roundKey(cam.tx),
    roundKey(cam.ty),
    burnedCaptionText ?? '',
    layers,
  ]);
}

export interface ExportCaptionTrack {
  lang: string;
  label?: string;
  default?: boolean;
  cues: WebVideoCaptionCue[];
}

export function remapCaptionCuesForCut(
  cues: readonly WebVideoCaptionCue[],
  intervals: readonly CutInterval[],
): WebVideoCaptionCue[] {
  const out: WebVideoCaptionCue[] = [];
  let cursorMs = 0;
  for (const seg of intervals) {
    const span = Math.max(0, seg.endMs - seg.startMs);
    for (const cue of cues) {
      const lo = Math.max(cue.start_ms, seg.startMs);
      const hi = Math.min(cue.end_ms, seg.endMs);
      if (hi <= lo) continue;
      out.push({
        index: out.length + 1,
        start_ms: cursorMs + (lo - seg.startMs),
        end_ms: cursorMs + (hi - seg.startMs),
        text: cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text,
      });
    }
    cursorMs += span;
  }
  return out;
}

function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3600000);
  const minutes = Math.floor((clamped % 3600000) / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)},${pad3(millis)}`;
}

export function formatSrt(cues: readonly WebVideoCaptionCue[]): string {
  return cues
    .map((cue, idx) => [
      String(idx + 1),
      `${formatSrtTimestamp(cue.start_ms)} --> ${formatSrtTimestamp(cue.end_ms)}`,
      cue.text,
      '',
    ].join('\n'))
    .join('\n');
}

function escapeFfmetadata(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/=/g, '\\=')
    .replace(/;/g, '\\;')
    .replace(/#/g, '\\#')
    .replace(/\r?\n/g, '\\\n');
}

export function buildFfmetadataChapters(
  chapters: readonly WebVideoChapter[] | undefined,
  intervals: readonly CutInterval[],
  title?: string,
): string {
  const lines: string[] = [';FFMETADATA1'];
  if (title?.trim()) {
    lines.push(`title=${escapeFfmetadata(title.trim())}`);
  }
  const slices = chapters && chapters.length > 0
    ? projectChapterSlicesForCut(chapters, intervals)
    : [];
  for (const slice of slices) {
    const start = Math.max(0, Math.round(slice.startMs));
    const end = Math.max(start + 1, Math.round(slice.endMs));
    lines.push('');
    lines.push('[CHAPTER]');
    lines.push('TIMEBASE=1/1000');
    lines.push(`START=${start}`);
    lines.push(`END=${end}`);
    lines.push(`title=${escapeFfmetadata(slice.chapter.title || slice.chapter.id)}`);
  }
  return lines.join('\n') + '\n';
}

const ISO639_2_MAP: Record<string, string> = {
  ar: 'ara', de: 'deu', en: 'eng', es: 'spa', fr: 'fra', hi: 'hin',
  it: 'ita', ja: 'jpn', ko: 'kor', nl: 'nld', pl: 'pol', pt: 'por',
  ru: 'rus', sv: 'swe', tr: 'tur', uk: 'ukr', zh: 'zho',
};

export function toIso639_2(bcp47: string): string {
  const primary = bcp47.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  if (primary.length === 3 && /^[a-z]{3}$/.test(primary)) return primary;
  return ISO639_2_MAP[primary] ?? 'und';
}

export function findFfmpegBinary(
  explicitPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (explicitPath) {
    if (!existsSync(explicitPath)) {
      throw new Error(`ffmpeg binary not found at "${explicitPath}"`);
    }
    return explicitPath;
  }
  const fromEnv = env.FFMPEG_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  try {
    const cmd = platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['ffmpeg'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first && existsSync(first) ? first : undefined;
  } catch {
    return undefined;
  }
}

export type VideoEncoderName = 'libx264' | 'h264_nvenc' | 'h264_videotoolbox';

export const EXPORT_VIDEO_ENCODERS = ['auto', 'libx264', 'h264_nvenc', 'h264_videotoolbox'] as const;
export type ExportVideoEncoderChoice = (typeof EXPORT_VIDEO_ENCODERS)[number];
export const DEFAULT_EXPORT_ENCODER: ExportVideoEncoderChoice = 'auto';

const NVENC_PRESET_MAP: Record<ExportPreset, string> = {
  ultrafast: 'p1',
  superfast: 'p2',
  veryfast: 'p3',
  faster: 'p3',
  fast: 'p4',
  medium: 'p4',
  slow: 'p5',
  slower: 'p6',
  veryslow: 'p7',
};

export function probeVideoEncoder(
  ffmpegPath: string,
  encoder: VideoEncoderName,
  pixFmt: ExportPixFmt = DEFAULT_EXPORT_PIX_FMT,
): boolean {
  const probe = spawnSync(
    ffmpegPath,
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'lavfi',
      '-i', 'color=c=black:s=256x256:d=0.04:r=25',
      '-frames:v', '1',
      '-c:v', encoder,
      '-pix_fmt', pixFmt,
      '-f', 'null',
      '-',
    ],
    { stdio: 'ignore', timeout: 5000 },
  );
  return probe.status === 0;
}

/**
 * Probes for a working hardware H.264 encoder for the target pixel format,
 * falling back to CPU `libx264` when unavailable or unsupported.
 */
export function detectHardwareVideoEncoder(
  ffmpegPath: string,
  options: { pixFmt?: ExportPixFmt; platform?: NodeJS.Platform } = {},
): VideoEncoderName {
  const pixFmt = options.pixFmt ?? DEFAULT_EXPORT_PIX_FMT;
  const platform = options.platform ?? process.platform;
  const candidates: VideoEncoderName[] = platform === 'darwin'
    ? (pixFmt === 'yuv444p' ? [] : ['h264_videotoolbox'])
    : ['h264_nvenc'];

  for (const candidate of candidates) {
    if (probeVideoEncoder(ffmpegPath, candidate, pixFmt)) return candidate;
  }
  return 'libx264';
}

export function resolveVideoEncoder(
  ffmpegPath: string,
  options: {
    choice?: ExportVideoEncoderChoice;
    pixFmt?: ExportPixFmt;
    softwareGpu?: boolean;
    platform?: NodeJS.Platform;
  } = {},
): VideoEncoderName {
  const choice = options.choice ?? DEFAULT_EXPORT_ENCODER;
  const pixFmt = options.pixFmt ?? DEFAULT_EXPORT_PIX_FMT;
  if (choice === 'libx264') return 'libx264';
  if (choice === 'h264_nvenc' || choice === 'h264_videotoolbox') {
    if (!probeVideoEncoder(ffmpegPath, choice, pixFmt)) {
      throw new Error(
        `Video encoder "${choice}" is unavailable or does not support --pix-fmt ${pixFmt} with ffmpeg at "${ffmpegPath}"`,
      );
    }
    return choice;
  }
  if (options.softwareGpu) return 'libx264';
  return detectHardwareVideoEncoder(ffmpegPath, { pixFmt, platform: options.platform });
}

export interface Mp4SubtitleInput {
  path: string;
  lang: string;
  label?: string;
  default?: boolean;
}

export interface Mp4EncoderOptions {
  ffmpegPath: string;
  outPath: string;
  fps: number;
  width: number;
  height: number;
  inputWidth?: number;
  inputHeight?: number;
  crf?: number;
  preset?: ExportPreset;
  pixFmt?: ExportPixFmt;
  videoEncoder?: VideoEncoderName;
  audioWavPath?: string;
  metadataPath?: string;
  subtitles?: readonly Mp4SubtitleInput[];
}

export interface Mp4Encoder {
  writeFrame(png: Buffer): Promise<void>;
  finish(): Promise<void>;
  abort(): void;
}

export function buildFfmpegArgs(options: Mp4EncoderOptions): string[] {
  const args: string[] = [
    '-y',
    '-loglevel', 'error',
    '-f', 'image2pipe',
    '-vcodec', 'png',
    '-framerate', String(options.fps),
    '-i', 'pipe:0',
  ];

  let nextInputIdx = 1;
  let audioIdx: number | undefined;
  let metaIdx: number | undefined;
  const subIndices: number[] = [];

  if (options.audioWavPath) {
    audioIdx = nextInputIdx++;
    args.push('-i', options.audioWavPath);
  }

  if (options.metadataPath) {
    metaIdx = nextInputIdx++;
    args.push('-i', options.metadataPath);
  }

  for (const sub of options.subtitles ?? []) {
    subIndices.push(nextInputIdx++);
    args.push('-i', sub.path);
  }

  args.push('-map', '0:v:0');
  if (audioIdx !== undefined) args.push('-map', `${audioIdx}:a:0`);
  for (const sIdx of subIndices) args.push('-map', `${sIdx}:0`);
  if (metaIdx !== undefined) {
    args.push('-map_metadata', String(metaIdx));
    args.push('-map_chapters', String(metaIdx));
  }

  const crf = options.crf ?? DEFAULT_EXPORT_CRF;
  const preset = options.preset ?? DEFAULT_EXPORT_PRESET;
  const pixFmt = options.pixFmt ?? DEFAULT_EXPORT_PIX_FMT;
  const videoEncoder = options.videoEncoder ?? 'libx264';
  const needsScale = options.inputWidth !== options.width || options.inputHeight !== options.height;
  const scaleFilter = needsScale
    ? `scale=${options.width}:${options.height}:flags=lanczos:out_color_matrix=bt709:out_range=tv`
    : 'scale=out_color_matrix=bt709:out_range=tv';
  const vf = `${scaleFilter},format=${pixFmt},setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv`;

  if (videoEncoder === 'h264_nvenc') {
    const nvencPreset = NVENC_PRESET_MAP[preset] ?? 'p4';
    const rcArgs = crf === 0
      ? ['-rc', 'constqp', '-qp', '0']
      : ['-rc', 'vbr', '-cq', String(crf), '-b:v', '0'];
    args.push(
      '-c:v', 'h264_nvenc',
      '-pix_fmt', pixFmt,
      '-preset', nvencPreset,
      ...rcArgs,
      '-vf', vf,
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-color_range', 'tv',
      '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
    );
  } else if (videoEncoder === 'h264_videotoolbox') {
    const qv = Math.round(Math.max(1, Math.min(100, 100 - crf * 1.6)));
    args.push(
      '-c:v', 'h264_videotoolbox',
      '-pix_fmt', pixFmt,
      '-q:v', String(qv),
      '-vf', vf,
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-color_range', 'tv',
      '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0',
    );
  } else {
    args.push(
      '-c:v', 'libx264',
      '-pix_fmt', pixFmt,
      '-preset', preset,
      '-crf', String(crf),
      '-vf', vf,
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-color_range', 'tv',
    );
  }

  if (audioIdx !== undefined) {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
  }

  if (subIndices.length > 0) {
    args.push('-c:s', 'mov_text');
    const subs = options.subtitles ?? [];
    for (let i = 0; i < subs.length; i++) {
      const sub = subs[i];
      args.push(`-metadata:s:s:${i}`, `language=${toIso639_2(sub.lang)}`);
      if (sub.label) {
        args.push(`-metadata:s:s:${i}`, `title=${sub.label}`);
      }
      if (sub.default) {
        args.push(`-disposition:s:${i}`, 'default');
      }
    }
  }

  args.push('-movflags', '+faststart', '-f', 'mp4', options.outPath);
  return args;
}

export function createMp4Encoder(options: Mp4EncoderOptions): Mp4Encoder {
  const args = buildFfmpegArgs(options);
  const proc: ChildProcess = spawn(options.ffmpegPath, args, {
    stdio: ['pipe', 'ignore', 'pipe'],
  });

  let stderr = '';
  proc.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });

  let exitError: Error | undefined;
  const exitPromise = new Promise<void>((resolve, reject) => {
    const fail = (err: Error) => {
      if (!exitError) exitError = err;
      reject(exitError);
    };
    proc.once('error', err => fail(new Error(`Failed to run ffmpeg: ${err.message}`)));
    proc.once('close', (code, signal) => {
      if (code === 0) resolve();
      else fail(new Error(`ffmpeg exited with ${signal ? `signal ${signal}` : `code ${code}`}${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
    });
  });
  // Prevent unhandledRejection if ffmpeg exits before finish() is awaited
  exitPromise.catch(() => {});

  const stdin = proc.stdin!;
  let stdinError: Error | undefined;
  stdin.on('error', err => {
    stdinError = err;
  });

  async function writeFrame(png: Buffer): Promise<void> {
    if (exitError) throw exitError;
    if (stdinError) throw stdinError;
    if (!stdin.write(png)) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          stdin.off('error', onErr);
          resolve();
        };
        const onErr = (err: Error) => {
          stdin.off('drain', onDrain);
          reject(exitError ?? err);
        };
        stdin.once('drain', onDrain);
        stdin.once('error', onErr);
      });
      if (exitError) throw exitError;
    }
  }

  async function finish(): Promise<void> {
    if (exitError) throw exitError;
    stdin.end();
    await exitPromise;
  }

  function abort(): void {
    try { stdin.destroy(); } catch { /* ignore */ }
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }
  }

  return { writeFrame, finish, abort };
}
