import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { WebVideoCaptionCue, WebVideoManifest } from './contracts.js';
import { findBrowserBinary, launchCdpBrowser } from './export-cdp.js';
import {
  buildFfmetadataChapters,
  computeFrameSchedule,
  computeStaticFrameKey,
  createMp4Encoder,
  DEFAULT_EXPORT_CRF,
  DEFAULT_EXPORT_FPS,
  DEFAULT_EXPORT_PIX_FMT,
  DEFAULT_EXPORT_PRESET,
  EXPORT_PIX_FMTS,
  EXPORT_PRESETS,
  findFfmpegBinary,
  formatSrt,
  isAnimatedVisualAsset,
  MAX_EXPORT_CRF,
  MAX_EXPORT_FPS,
  MAX_EXPORT_HEIGHT,
  MAX_EXPORT_WIDTH,
  MIN_EXPORT_CRF,
  readPngDimensions,
  remapCaptionCuesForCut,
  resolveExportDimensions,
  resolveExportIntervals,
  type ExportCaptionTrack,
  type ExportPixFmt,
  type ExportPreset,
  type Mp4Encoder,
  type Mp4SubtitleInput,
} from './export-mp4.js';
import {
  localWebVideo,
  normalizeRemoteWebVideoUrl,
  serveWebVideo,
} from './server.js';
import { prepareTimeline } from './timeline.js';

export type ExportFormat = 'mp4';

export const EXPORT_CLI_USAGE = [
  'Usage: webvideo-export [directory | webvideo.json | https://host/video/webvideo.json] --out <file> [options]',
  '',
  'Options:',
  '  -o, --out <path>       Output file path (required; format inferred from extension)',
  '  --format <mp4>         Output format override (default: inferred from --out)',
  '  --cut <id>             Export a named cut from manifest.cuts[]',
  '  --chapter <id>         Export a single chapter from manifest.chapters[]',
  '  --lang <code>          Export a localized manifest from manifest.locales[]',
  '  --fps <number>         Frames per second (default: 30, max: 60)',
  '  --width <pixels>       Output width in pixels (max: 3840; preserves aspect ratio if --height omitted)',
  '  --height <pixels>      Output height in pixels (max: 2160; preserves aspect ratio if --width omitted)',
  '  --crf <0..51>          H.264 constant rate factor, lower is higher quality (default: 18)',
  '  --preset <name>        x264 speed/compression preset: ultrafast..veryslow (default: medium)',
  '  --pix-fmt <fmt>        Pixel format: yuv420p or yuv444p (default: yuv420p)',
  '  --burn-captions        Render active caption cues in-frame',
  '  --software-gpu         Force SwiftShader software WebGL/compositing',
  '  --browser <path>       Path to Chrome, Chromium, or Edge executable',
  '  --ffmpeg <path>        Path to ffmpeg executable',
  '  -q, --quiet            Suppress progress output',
  '  -h, --help             Show this help message',
].join('\n');

export interface ParsedExportArgs {
  help: boolean;
  target: string;
  outPath: string;
  format: ExportFormat;
  cut?: string;
  chapter?: string;
  lang?: string;
  fps: number;
  width?: number;
  height?: number;
  crf: number;
  preset: ExportPreset;
  pixFmt: ExportPixFmt;
  burnCaptions: boolean;
  softwareGpu: boolean;
  browser?: string;
  ffmpeg?: string;
  quiet: boolean;
}

export function inferExportFormat(outPath: string, explicitFormat?: string): ExportFormat {
  const raw = (explicitFormat?.trim() || extname(outPath).replace(/^\./, '')).toLowerCase();
  if (raw === 'mp4') return 'mp4';
  if (!raw) {
    throw new Error(`Could not infer export format from "${outPath}". Use a .mp4 extension or pass --format mp4.`);
  }
  throw new Error(`Unsupported export format "${raw}". Supported formats: mp4`);
}

function parseFps(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const num = Number(trimmed);
  if (!trimmed || !Number.isFinite(num) || num < 1 || num > MAX_EXPORT_FPS) {
    throw new Error(`--fps must be a number between 1 and ${MAX_EXPORT_FPS}`);
  }
  return num;
}

function parsePositiveInt(raw: string | undefined, name: string, max: number): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const num = Number(trimmed);
  if (!trimmed || !Number.isInteger(num) || num < 1 || num > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return num;
}

function parseCrf(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_EXPORT_CRF;
  const trimmed = raw.trim();
  const num = Number(trimmed);
  if (!trimmed || !Number.isInteger(num) || num < MIN_EXPORT_CRF || num > MAX_EXPORT_CRF) {
    throw new Error(`--crf must be an integer between ${MIN_EXPORT_CRF} and ${MAX_EXPORT_CRF}`);
  }
  return num;
}

function parsePreset(raw: string | undefined): ExportPreset {
  if (raw === undefined) return DEFAULT_EXPORT_PRESET;
  const normalized = raw.trim().toLowerCase();
  if ((EXPORT_PRESETS as readonly string[]).includes(normalized)) {
    return normalized as ExportPreset;
  }
  throw new Error(`--preset must be one of: ${EXPORT_PRESETS.join(', ')}`);
}

function parsePixFmt(raw: string | undefined): ExportPixFmt {
  if (raw === undefined) return DEFAULT_EXPORT_PIX_FMT;
  const normalized = raw.trim().toLowerCase();
  if ((EXPORT_PIX_FMTS as readonly string[]).includes(normalized)) {
    return normalized as ExportPixFmt;
  }
  throw new Error(`--pix-fmt must be one of: ${EXPORT_PIX_FMTS.join(', ')}`);
}

export function parseExportArgs(argv: string[]): ParsedExportArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string', short: 'o' },
      format: { type: 'string' },
      cut: { type: 'string' },
      chapter: { type: 'string' },
      lang: { type: 'string' },
      fps: { type: 'string' },
      width: { type: 'string' },
      height: { type: 'string' },
      crf: { type: 'string' },
      preset: { type: 'string' },
      'pix-fmt': { type: 'string' },
      'burn-captions': { type: 'boolean', default: false },
      'software-gpu': { type: 'boolean', default: false },
      browser: { type: 'string' },
      ffmpeg: { type: 'string' },
      quiet: { type: 'boolean', short: 'q', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    return {
      help: true,
      target: '.',
      outPath: '',
      format: 'mp4',
      fps: DEFAULT_EXPORT_FPS,
      crf: DEFAULT_EXPORT_CRF,
      preset: DEFAULT_EXPORT_PRESET,
      pixFmt: DEFAULT_EXPORT_PIX_FMT,
      burnCaptions: false,
      softwareGpu: false,
      quiet: Boolean(values.quiet),
    };
  }

  if (positionals.length > 1) {
    throw new Error(EXPORT_CLI_USAGE);
  }
  const outRaw = values.out?.trim();
  if (!outRaw) {
    throw new Error('--out <path> is required\n\n' + EXPORT_CLI_USAGE);
  }

  const cut = values.cut?.trim() || undefined;
  const chapter = values.chapter?.trim() || undefined;
  if (cut && chapter) {
    throw new Error('--cut and --chapter cannot be used together');
  }

  const fps = parseFps(values.fps) ?? DEFAULT_EXPORT_FPS;
  const width = parsePositiveInt(values.width, '--width', MAX_EXPORT_WIDTH);
  const height = parsePositiveInt(values.height, '--height', MAX_EXPORT_HEIGHT);
  const crf = parseCrf(values.crf);
  const preset = parsePreset(values.preset);
  const pixFmt = parsePixFmt(values['pix-fmt']);
  const format = inferExportFormat(outRaw, values.format);

  return {
    help: false,
    target: positionals[0] ?? '.',
    outPath: resolve(outRaw),
    format,
    cut,
    chapter,
    lang: values.lang?.trim() || undefined,
    fps,
    width,
    height,
    crf,
    preset,
    pixFmt,
    burnCaptions: Boolean(values['burn-captions']),
    softwareGpu: Boolean(values['software-gpu']),
    browser: values.browser?.trim() || undefined,
    ffmpeg: values.ffmpeg?.trim() || undefined,
    quiet: Boolean(values.quiet),
  };
}

export interface ExportCliDeps {
  log?: (line: string) => void;
  loadScripts?: () => { player: string; embed: string };
}

export interface ExportResult {
  outPath: string;
  format: ExportFormat;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  reusedFrames: number;
  durationMs: number;
  hasAudio: boolean;
  subtitleTracks: number;
  chapters: number;
}

export function selectBurnedCaptionTrack(
  manifestTracks: readonly { lang: string; default?: boolean }[] | undefined,
  loadedTracks: readonly ExportCaptionTrack[],
): ExportCaptionTrack | undefined {
  if (loadedTracks.length === 0) return undefined;
  const tracks = manifestTracks && manifestTracks.length > 0 ? manifestTracks : loadedTracks;
  const selectedLang = (tracks.find(t => t.default) ?? tracks[0])?.lang;
  return (selectedLang !== undefined ? loadedTracks.find(t => t.lang === selectedLang) : undefined) ?? loadedTracks[0];
}

export async function resolveActiveManifestUrl(
  pageUrl: string,
  initialBundle: string,
  lang?: string,
): Promise<URL> {
  const initialUrl = new URL(initialBundle || './webvideo.json', pageUrl);
  if (!lang) return initialUrl;
  try {
    const res = await fetch(initialUrl);
    if (!res.ok) return initialUrl;
    const finalInitialUrl = new URL(res.url || initialUrl.href);
    const rootManifest = (await res.json()) as Partial<WebVideoManifest>;
    if ((rootManifest.lang ?? '').toLowerCase() === lang.toLowerCase()) {
      return finalInitialUrl;
    }
    const targetLocale = rootManifest.locales?.find(l => l.lang.toLowerCase() === lang.toLowerCase());
    if (!targetLocale?.src) return finalInitialUrl;
    const localeUrl = new URL(targetLocale.src, finalInitialUrl);
    const locRes = await fetch(localeUrl, { method: 'HEAD' }).catch(() => undefined);
    return new URL(locRes?.url || localeUrl.href);
  } catch {
    return initialUrl;
  }
}

export async function runExportCli(argv: string[], deps: ExportCliDeps = {}): Promise<ExportResult | undefined> {
  const log = deps.log ?? (line => console.log(line));
  const parsed = parseExportArgs(argv);
  if (parsed.help) {
    log(EXPORT_CLI_USAGE);
    return undefined;
  }

  const loadScripts = deps.loadScripts ?? (() => ({
    player: readFileSync(new URL('./player.js', import.meta.url), 'utf8'),
    embed: readFileSync(new URL('./embed.js', import.meta.url), 'utf8'),
  }));

  const remote = /^https?:\/\//i.test(parsed.target);
  const source = remote ? normalizeRemoteWebVideoUrl(parsed.target) : localWebVideo(parsed.target);
  if (!source) {
    throw new Error(`No webvideo.json found at ${parsed.target}`);
  }

  const browserPath = findBrowserBinary({ explicitPath: parsed.browser });
  if (!browserPath) {
    throw new Error('Could not find Chrome, Chromium, or Edge. Install a Chromium-based browser or pass --browser <path>.');
  }

  const ffmpegPath = findFfmpegBinary(parsed.ffmpeg);
  if (!ffmpegPath) {
    throw new Error('Could not find ffmpeg on PATH. Install ffmpeg or pass --ffmpeg <path>.');
  }

  const workDir = await mkdtemp(join(tmpdir(), 'webvideo-export-'));
  const serverAbort = new AbortController();
  let serverPromise: Promise<void> | undefined;
  let cdp: Awaited<ReturnType<typeof launchCdpBrowser>> | undefined;

  try {
    const boundUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
      serverPromise = serveWebVideo(
        remote
          ? { kind: 'remote', ...(source as { baseUrl: string; bundleUrl: string }) }
          : { kind: 'local', ...(source as { rootDir: string; bundlePath: string }) },
        0,
        '127.0.0.1',
        url => resolveUrl(url),
        () => loadScripts(),
        { signal: serverAbort.signal },
      );
      serverPromise.catch(rejectUrl);
    });

    const pageUrl = new URL(boundUrl);
    pageUrl.searchParams.set('controls', 'hidden');
    pageUrl.searchParams.set('captions', parsed.burnCaptions ? '1' : '0');
    if (parsed.lang) pageUrl.searchParams.set('lang', parsed.lang);
    if (parsed.cut) pageUrl.searchParams.set('cut', parsed.cut);

    cdp = await launchCdpBrowser(browserPath, { softwareGpu: parsed.softwareGpu });
    const { sessionId, errors } = await cdp.openPage(pageUrl.href);

    // Wait for player to mount and expose its controller
    const { manifest, initialBundle } = await cdp.evaluate<{ manifest: WebVideoManifest; initialBundle: string }>(
      sessionId,
      `(async () => {
        const deadline = Date.now() + 20000;
        while (!window.__webvideoReady && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 20));
        }
        if (!window.__webvideoReady) throw new Error('Timed out waiting for WebVideo player to initialize');
        const ctrl = await window.__webvideoReady;
        if (!ctrl) throw new Error('WebVideo player failed to mount');
        window.__webvideoExportCtrl = ctrl;
        const rootEl = document.getElementById('webvideo-root');
        return {
          manifest: ctrl.getManifest(),
          initialBundle: (rootEl && rootEl.dataset && rootEl.dataset.bundle) || './webvideo.json',
        };
      })()`,
      30000,
    );

    if (parsed.lang && (manifest.lang ?? '').toLowerCase() !== parsed.lang.toLowerCase()) {
      const available = [manifest.lang, ...(manifest.locales ?? []).map(l => l.lang)].filter(Boolean).join(', ');
      throw new Error(
        available
          ? `Locale "${parsed.lang}" not found. Available locales: ${available}`
          : `Locale "${parsed.lang}" not found in manifest`,
      );
    }

    const intervals = resolveExportIntervals(manifest, { cut: parsed.cut, chapter: parsed.chapter });
    const dims = resolveExportDimensions(manifest.viewport, parsed.width, parsed.height);
    const { totalDurationMs, frames } = computeFrameSchedule(intervals, parsed.fps);

    await cdp.setViewport(sessionId, dims.logicalWidth, dims.logicalHeight, dims.deviceScaleFactor);

    // Trigger resize settlement on the stage
    await cdp.evaluate(
      sessionId,
      `(async () => {
        window.dispatchEvent(new Event('resize'));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      })()`,
    );

    if (!parsed.quiet) {
      log(`Exporting ${dims.outputWidth}x${dims.outputHeight} @ ${parsed.fps}fps (${frames.length} frames, ${(totalDurationMs / 1000).toFixed(2)}s) -> ${parsed.outPath}`);
    }

    // 1. Bounce sample-accurate audio offline inside Chromium's OfflineAudioContext
    const wavByteLength = await cdp.evaluate<number>(
      sessionId,
      `(async () => {
        const ctrl = window.__webvideoExportCtrl;
        const wav = await ctrl.renderOfflineAudio(${JSON.stringify(intervals)}, { sampleRate: 48000 });
        if (!wav || wav.byteLength === 0) {
          window.__webvideoExportWav = null;
          return 0;
        }
        window.__webvideoExportWav = wav;
        return wav.byteLength;
      })()`,
      120000,
    );

    let audioWavPath: string | undefined;
    if (wavByteLength > 0) {
      audioWavPath = join(workDir, 'audio.wav');
      const chunkSize = 1024 * 1024;
      const chunks: Buffer[] = [];
      for (let offset = 0; offset < wavByteLength; offset += chunkSize) {
        const end = Math.min(wavByteLength, offset + chunkSize);
        const b64 = await cdp.evaluate<string>(
          sessionId,
          `(() => {
            const wav = window.__webvideoExportWav;
            const slice = wav.subarray(${offset}, ${end});
            let bin = '';
            const step = 0x8000;
            for (let i = 0; i < slice.length; i += step) {
              bin += String.fromCharCode(...slice.subarray(i, Math.min(slice.length, i + step)));
            }
            return btoa(bin);
          })()`,
          30000,
        );
        chunks.push(Buffer.from(b64, 'base64'));
      }
      await cdp.evaluate(sessionId, `(() => { window.__webvideoExportWav = null; })()`);
      await writeFile(audioWavPath, Buffer.concat(chunks));
    }

    // 2. Load captions (either for soft MP4 subtitle tracks or static-frame tracking when burned in-frame)
    const subtitleInputs: Mp4SubtitleInput[] = [];
    let burnedCaptionCues: WebVideoCaptionCue[] | undefined;
    if ((manifest.captions?.length ?? 0) > 0) {
      const loadedTracks = await cdp.evaluate<ExportCaptionTrack[]>(
        sessionId,
        `window.__webvideoExportCtrl.loadCaptionTracks()`,
        30000,
      );
      if (parsed.burnCaptions) {
        burnedCaptionCues = selectBurnedCaptionTrack(manifest.captions, loadedTracks)?.cues;
      } else {
        for (let i = 0; i < loadedTracks.length; i++) {
          const track = loadedTracks[i];
          const remapped = remapCaptionCuesForCut(track.cues, intervals);
          if (remapped.length === 0) continue;
          const srtPath = join(workDir, `captions-${i}.srt`);
          await writeFile(srtPath, formatSrt(remapped), 'utf8');
          subtitleInputs.push({
            path: srtPath,
            lang: track.lang,
            label: track.label,
            default: Boolean(track.default) || (loadedTracks.length === 1),
          });
        }
      }
    }

    // 3. Build FFMETADATA1 chapters file remapped to the cut timeline
    const ffmetaText = buildFfmetadataChapters(manifest.chapters, intervals, manifest.title);
    const metadataPath = join(workDir, 'chapters.ffmeta');
    await writeFile(metadataPath, ffmetaText, 'utf8');

    // 4. Stream settled frames to ffmpeg with static-frame reuse & write pipelining
    await mkdir(dirname(parsed.outPath), { recursive: true });
    let encoder: Mp4Encoder | undefined;
    const ensureEncoder = (firstPng: Buffer): Mp4Encoder => {
      if (!encoder) {
        const pngDims = readPngDimensions(firstPng);
        encoder = createMp4Encoder({
          ffmpegPath,
          outPath: parsed.outPath,
          fps: parsed.fps,
          width: dims.outputWidth,
          height: dims.outputHeight,
          inputWidth: pngDims?.width,
          inputHeight: pngDims?.height,
          crf: parsed.crf,
          preset: parsed.preset,
          pixFmt: parsed.pixFmt,
          audioWavPath,
          metadataPath,
          subtitles: subtitleInputs,
        });
      }
      return encoder;
    };

    const manifestBaseUrl = await resolveActiveManifestUrl(boundUrl, initialBundle, parsed.lang);
    const timeline = prepareTimeline(manifest, manifestBaseUrl);

    // Inspect image/svg assets once so only proven-static assets participate in frame reuse
    const staticAssetUrls = new Set<string>();
    const candidateAssetUrls = new Set<string>();
    for (const v of manifest.visuals) {
      if (v.kind !== 'image' && v.kind !== 'svg') continue;
      if (v.src) {
        try { candidateAssetUrls.add(new URL(v.src, manifestBaseUrl).href); } catch { /* ignore */ }
      }
      if (v.kind === 'image' && Array.isArray(v.frames)) {
        for (const f of v.frames) {
          if (f.src) {
            try { candidateAssetUrls.add(new URL(f.src, manifestBaseUrl).href); } catch { /* ignore */ }
          }
        }
      }
      if (v.mask?.kind === 'svg' && v.mask.src) {
        try { candidateAssetUrls.add(new URL(v.mask.src, manifestBaseUrl).href); } catch { /* ignore */ }
      }
    }
    await Promise.all([...candidateAssetUrls].map(async assetHref => {
      try {
        const res = await fetch(assetHref);
        if (!res.ok) return;
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!isAnimatedVisualAsset(bytes, assetHref)) {
          staticAssetUrls.add(assetHref);
        }
      } catch {
        // Conservatively omit unfetchable assets from static reuse
      }
    }));

    const resolveBurnedCaptionAt = (sourceMs: number): string | undefined => {
      if (!parsed.burnCaptions || !burnedCaptionCues || burnedCaptionCues.length === 0) return undefined;
      const clampedMs = Math.min(Math.max(0, sourceMs), manifest.duration_ms);
      const cue = burnedCaptionCues.find(c => clampedMs >= c.start_ms && clampedMs < c.end_ms);
      return cue ? (cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text) : '';
    };

    let lastStaticKey: string | null = null;
    let lastPng: Buffer | undefined;
    let reusedFrames = 0;
    let pendingWrite: Promise<void> = Promise.resolve();
    let writeError: Error | undefined;
    const enqueueWrite = (png: Buffer): Promise<void> => {
      const enc = ensureEncoder(png);
      const prev = pendingWrite;
      const next = prev.then(() => enc.writeFrame(png));
      next.catch(err => {
        if (!writeError) writeError = err instanceof Error ? err : new Error(String(err));
      });
      pendingWrite = next;
      return prev;
    };

    const startedMs = performance.now();
    let lastProgressMs = startedMs;

    try {
      for (let i = 0; i < frames.length; i++) {
        if (writeError) throw writeError;
        const frame = frames[i];
        const staticKey = computeStaticFrameKey(
          manifest,
          timeline,
          frame.sourceMs,
          resolveBurnedCaptionAt(frame.sourceMs),
          staticAssetUrls,
          manifestBaseUrl,
        );
        if (staticKey !== null && staticKey === lastStaticKey && lastPng !== undefined) {
          reusedFrames++;
          await enqueueWrite(lastPng);
        } else {
          await cdp.evaluate(
            sessionId,
            `window.__webvideoExportCtrl.settleFrame(${frame.sourceMs})`,
            30000,
          );
          const png = await cdp.capturePng(sessionId, 30000);
          lastStaticKey = staticKey;
          lastPng = png;
          await enqueueWrite(png);
        }
        if (!parsed.quiet) {
          const now = performance.now();
          if (i + 1 === frames.length || now - lastProgressMs >= 2000) {
            lastProgressMs = now;
            const elapsedSec = Math.max(0.001, (now - startedMs) / 1000);
            const pct = Math.round(((i + 1) / frames.length) * 100);
            const rate = ((i + 1) / elapsedSec).toFixed(1);
            const reuseNote = reusedFrames > 0 ? `, ${reusedFrames} reused` : '';
            log(`Progress: ${i + 1}/${frames.length} frames (${pct}%, ${rate} fps${reuseNote})`);
          }
        }
      }
      await pendingWrite;
      if (writeError) throw writeError;
      await encoder?.finish();
    } catch (err) {
      encoder?.abort();
      throw err;
    }

    if (errors.length > 0) {
      throw new Error(`Page errors occurred during export:\n${errors.join('\n')}`);
    }

    const chapterCount = (ffmetaText.match(/^\[CHAPTER\]$/gm) ?? []).length;
    if (!parsed.quiet) {
      const reuseSummary = reusedFrames > 0 ? ` (reused ${reusedFrames}/${frames.length} static frames)` : '';
      log(`Wrote ${parsed.outPath}${reuseSummary}`);
    }

    return {
      outPath: parsed.outPath,
      format: parsed.format,
      width: dims.outputWidth,
      height: dims.outputHeight,
      fps: parsed.fps,
      frameCount: frames.length,
      reusedFrames,
      durationMs: totalDurationMs,
      hasAudio: Boolean(audioWavPath),
      subtitleTracks: subtitleInputs.length,
      chapters: chapterCount,
    };
  } finally {
    await cdp?.close().catch(() => {});
    serverAbort.abort();
    await serverPromise?.catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
