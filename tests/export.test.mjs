import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { parseExportArgs, inferExportFormat, resolveExportWorkerCount, selectBurnedCaptionTrack } from '../dist/export.js';
import {
  buildGainCurve,
  collectSpeechWindows,
  resolveLayerSegments,
  splitChildIntoContiguousRuns,
  timeStretchChannelsWsola,
} from '../dist/audio-bounce.js';
import {
  buildFfmetadataChapters,
  buildFfmpegArgs,
  computeFrameSchedule,
  computeStaticFrameKey,
  createMp4Encoder,
  findFfmpegBinary,
  formatSrt,
  isAnimatedVisualAsset,
  readPngDimensions,
  remapCaptionCuesForCut,
  resolveExportDimensions,
  resolveExportIntervals,
  resolveVideoEncoder,
  toIso639_2,
} from '../dist/export-mp4.js';
import { buildBrowserLaunchArgs, findBrowserBinary, shouldUseSwiftShader } from '../dist/export-cdp.js';
import { prepareTimeline } from '../dist/timeline.js';

const root = resolve(import.meta.dirname, '..');
const exportBin = join(root, 'packages/export/export.js');

function buildToneWav(durationSec, freqHz = 440, sampleRate = 48000) {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 0.4;
    buf.writeInt16LE(Math.round(sample * 0x7fff), 44 + i * 2);
  }
  return buf;
}

function ffprobeJson(filePath) {
  const out = execFileSync('ffprobe', [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    '-show_chapters',
    '-count_frames',
    filePath,
  ], { encoding: 'utf8' });
  return JSON.parse(out);
}

test('export CLI argument parsing, format inference, and dimension calculation', () => {
  assert.equal(inferExportFormat('demo.mp4'), 'mp4');
  assert.equal(inferExportFormat('demo.bin', 'mp4'), 'mp4');
  assert.throws(() => inferExportFormat('demo.avi'), /Unsupported export format/);
  assert.throws(() => inferExportFormat('demo'), /Could not infer export format/);

  const parsed = parseExportArgs([
    './examples/basic',
    '--cut', 'short',
    '--lang', 'de',
    '--fps', '60',
    '--width', '3840',
    '--crf', '14',
    '--preset', 'slow',
    '--pix-fmt', 'yuv444p',
    '--burn-captions',
    '--out', 'out.mp4',
  ]);
  assert.equal(parsed.target, './examples/basic');
  assert.equal(parsed.cut, 'short');
  assert.equal(parsed.lang, 'de');
  assert.equal(parsed.fps, 60);
  assert.equal(parsed.width, 3840);
  assert.equal(parsed.crf, 14);
  assert.equal(parsed.preset, 'slow');
  assert.equal(parsed.pixFmt, 'yuv444p');
  assert.equal(parsed.burnCaptions, true);
  assert.equal(parsed.format, 'mp4');

  const defaults = parseExportArgs(['./examples/basic', '--out', 'out.mp4']);
  assert.equal(defaults.crf, 18);
  assert.equal(defaults.preset, 'medium');
  assert.equal(defaults.pixFmt, 'yuv420p');
  assert.equal(parseExportArgs(['./examples/basic', '--out', 'out.mp4', '--crf', '0']).crf, 0);
  assert.equal(parseExportArgs(['./examples/basic', '--out', 'out.mp4', '--crf', '51']).crf, 51);

  assert.throws(() => parseExportArgs(['./examples/basic']), /--out <path> is required/);
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--cut', 'c1', '--chapter', 'ch1']),
    /--cut and --chapter cannot be used together/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--fps', '120']),
    /--fps must be a number between 1 and 60/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--fps', '0.5']),
    /--fps must be a number between 1 and 60/,
  );
  assert.equal(parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--fps', '29.97']).fps, 29.97);
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--width', '0.5']),
    /--width must be an integer between 1 and 3840/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--width', '640.5']),
    /--width must be an integer between 1 and 3840/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--height', '0.5']),
    /--height must be an integer between 1 and 2160/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--crf=-1']),
    /--crf must be an integer between 0 and 51/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--crf', '52']),
    /--crf must be an integer between 0 and 51/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--crf', '18.5']),
    /--crf must be an integer between 0 and 51/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--preset', 'turbo']),
    /--preset must be one of:/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--pix-fmt', 'yuv422p']),
    /--pix-fmt must be one of: yuv420p, yuv444p/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--encoder', 'hevc']),
    /--encoder must be one of: auto, libx264, h264_nvenc, h264_videotoolbox/,
  );
  assert.equal(parseExportArgs(['./examples/basic', '--out', 'a.mp4']).encoder, 'auto');
  assert.equal(parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--encoder', 'libx264']).encoder, 'libx264');
  assert.equal(resolveVideoEncoder('/nonexistent/ffmpeg', { choice: 'libx264' }), 'libx264');
  assert.equal(resolveVideoEncoder('/nonexistent/ffmpeg', { choice: 'auto', softwareGpu: true }), 'libx264');
  assert.throws(
    () => resolveVideoEncoder('/nonexistent/ffmpeg', { choice: 'h264_nvenc' }),
    /Video encoder "h264_nvenc" is unavailable/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--workers', '0']),
    /--workers must be an integer/,
  );
  assert.throws(
    () => parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--workers', '17']),
    /--workers must be an integer/,
  );
  assert.equal(parseExportArgs(['./examples/basic', '--out', 'a.mp4', '--workers', '6']).workers, 6);
  assert.equal(resolveExportWorkerCount({ uniqueFrameCount: 900, softwareGpu: true, cpuCount: 16 }), 1);
  assert.equal(resolveExportWorkerCount({ uniqueFrameCount: 8, softwareGpu: false, cpuCount: 16 }), 1);
  assert.equal(resolveExportWorkerCount({ uniqueFrameCount: 900, outputPixels: 1280 * 720, softwareGpu: false, cpuCount: 16 }), 8);
  assert.equal(resolveExportWorkerCount({ uniqueFrameCount: 900, outputPixels: 1920 * 1080, softwareGpu: false, cpuCount: 16 }), 6);
  assert.equal(resolveExportWorkerCount({ uniqueFrameCount: 900, outputPixels: 3840 * 2160, softwareGpu: false, cpuCount: 16 }), 4);
  assert.equal(resolveExportWorkerCount({ uniqueFrameCount: 900, outputPixels: 1280 * 720, softwareGpu: false, cpuCount: 4 }), 2);
  assert.equal(resolveExportWorkerCount({ explicit: 4, uniqueFrameCount: 900, softwareGpu: true, cpuCount: 16 }), 4);

  // Explicit -f mp4 muxer, BT.709 VUI tags, quality options, and scale skip when PNG matches output size
  const ffmpegArgsScaled = buildFfmpegArgs({
    ffmpegPath: 'ffmpeg',
    outPath: '/tmp/render',
    fps: 30,
    width: 1280,
    height: 720,
  });
  assert.deepEqual(ffmpegArgsScaled.slice(-5), ['-movflags', '+faststart', '-f', 'mp4', '/tmp/render']);
  const vfScaled = ffmpegArgsScaled[ffmpegArgsScaled.indexOf('-vf') + 1];
  assert.match(vfScaled, /^scale=1280:720:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=/);
  assert.equal(ffmpegArgsScaled[ffmpegArgsScaled.indexOf('-colorspace') + 1], 'bt709');
  assert.equal(ffmpegArgsScaled[ffmpegArgsScaled.indexOf('-color_primaries') + 1], 'bt709');
  assert.equal(ffmpegArgsScaled[ffmpegArgsScaled.indexOf('-color_trc') + 1], 'bt709');
  assert.equal(ffmpegArgsScaled[ffmpegArgsScaled.indexOf('-color_range') + 1], 'tv');

  const ffmpegArgsDirect = buildFfmpegArgs({
    ffmpegPath: 'ffmpeg',
    outPath: '/tmp/render.mp4',
    fps: 60,
    width: 1920,
    height: 1080,
    inputWidth: 1920,
    inputHeight: 1080,
    crf: 14,
    preset: 'slow',
    pixFmt: 'yuv444p',
  });
  const vfDirect = ffmpegArgsDirect[ffmpegArgsDirect.indexOf('-vf') + 1];
  assert.match(vfDirect, /^scale=out_color_matrix=bt709:out_range=tv,format=yuv444p,setparams=/);
  assert.doesNotMatch(vfDirect, /flags=lanczos/);
  assert.equal(ffmpegArgsDirect[ffmpegArgsDirect.indexOf('-crf') + 1], '14');
  assert.equal(ffmpegArgsDirect[ffmpegArgsDirect.indexOf('-preset') + 1], 'slow');
  assert.equal(ffmpegArgsDirect[ffmpegArgsDirect.indexOf('-pix_fmt') + 1], 'yuv444p');

  // PNG IHDR dimension parser
  const fakePng = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fakePng, 0);
  fakePng.write('IHDR', 12, 'ascii');
  fakePng.writeUInt32BE(3840, 16);
  fakePng.writeUInt32BE(2160, 20);
  assert.deepEqual(readPngDimensions(fakePng), { width: 3840, height: 2160 });
  assert.equal(readPngDimensions(Buffer.from('not-a-png')), undefined);

  // Browser launch flags enforce sRGB color profile and disable subpixel font hinting
  const linuxGpuArgs = buildBrowserLaunchArgs({
    userDataDir: '/tmp/chrome-test',
    usePipe: true,
    platform: 'linux',
    hasHardwareGpu: true,
    env: {},
  });
  assert.ok(linuxGpuArgs.includes('--force-color-profile=srgb'));
  assert.ok(linuxGpuArgs.includes('--font-render-hinting=none'));
  assert.ok(linuxGpuArgs.includes('--use-gl=angle'));
  assert.ok(linuxGpuArgs.includes('--use-angle=default'));
  assert.ok(linuxGpuArgs.includes('--ignore-gpu-blocklist'));
  assert.ok(!linuxGpuArgs.includes('--use-angle=swiftshader'));

  // Hardware video encoder FFmpeg arg generation preserves BT.709 color tags
  const nvencArgs = buildFfmpegArgs({
    ffmpegPath: '/usr/bin/ffmpeg',
    outPath: '/tmp/out.mp4',
    fps: 60,
    width: 3840,
    height: 2160,
    inputWidth: 3840,
    inputHeight: 2160,
    crf: 14,
    preset: 'slow',
    pixFmt: 'yuv444p',
    videoEncoder: 'h264_nvenc',
  });
  assert.equal(nvencArgs[nvencArgs.indexOf('-c:v') + 1], 'h264_nvenc');
  assert.equal(nvencArgs[nvencArgs.indexOf('-preset') + 1], 'p5');
  assert.equal(nvencArgs[nvencArgs.indexOf('-cq') + 1], '14');
  assert.equal(nvencArgs[nvencArgs.indexOf('-pix_fmt') + 1], 'yuv444p');
  assert.ok(nvencArgs.includes('-bsf:v'));

  const macGpuArgs = buildBrowserLaunchArgs({
    userDataDir: '/tmp/chrome-test',
    usePipe: true,
    platform: 'darwin',
    hasHardwareGpu: true,
    env: {},
  });
  assert.ok(!macGpuArgs.includes('--use-angle=swiftshader'));
  assert.ok(!macGpuArgs.includes('--use-angle=default'));

  const swArgs = buildBrowserLaunchArgs({
    userDataDir: '/tmp/chrome-test',
    usePipe: true,
    platform: 'linux',
    hasHardwareGpu: true,
    softwareGpu: true,
    env: {},
  });
  assert.ok(swArgs.includes('--use-angle=swiftshader'));
  assert.ok(!swArgs.includes('--use-angle=default'));

  // 4K scaling on 1920x1080 uses logical 1920x1080 @ 2x DPR
  const uhd = resolveExportDimensions({ width: 1920, height: 1080 }, 3840);
  assert.deepEqual(uhd, {
    outputWidth: 3840,
    outputHeight: 2160,
    logicalWidth: 1920,
    logicalHeight: 1080,
    deviceScaleFactor: 2,
  });

  // Odd width rounds up to even for yuv420p
  const scaled = resolveExportDimensions({ width: 1280, height: 720 }, 641);
  assert.equal(scaled.outputWidth % 2, 0);
  assert.equal(scaled.outputHeight % 2, 0);

  assert.throws(
    () => resolveExportDimensions({ width: 1920, height: 1080 }, 4096),
    /exceed the maximum supported 4K resolution/,
  );
});

test('cut interval resolution, frame schedule, caption remapping, and FFMETADATA1 chapters', () => {
  const manifest = {
    version: 1,
    title: 'Cut = Demo; #1',
    duration_ms: 6000,
    viewport: { width: 1280, height: 720 },
    chapters: [
      { id: 'c1', title: 'Intro', start_ms: 0, end_ms: 2000 },
      { id: 'c2', title: 'Middle', start_ms: 2000, end_ms: 4000 },
      { id: 'c3', title: 'Outro', start_ms: 4000, end_ms: 6000 },
    ],
    cuts: [
      { id: 'short', title: 'Short', segments: [{ chapter: 'c1' }, { chapter: 'c3' }] },
    ],
    visuals: [],
  };

  const intervals = resolveExportIntervals(manifest, { cut: 'short' });
  assert.deepEqual(intervals, [
    { chapterId: 'c1', startMs: 0, endMs: 2000 },
    { chapterId: 'c3', startMs: 4000, endMs: 6000 },
  ]);

  const schedule = computeFrameSchedule(intervals, 10);
  assert.equal(schedule.totalDurationMs, 4000);
  assert.equal(schedule.frames.length, 40);
  assert.equal(schedule.frames[0].sourceMs, 0);
  assert.equal(schedule.frames[19].sourceMs, 1900);
  assert.equal(schedule.frames[20].sourceMs, 4000);
  assert.equal(schedule.frames[39].sourceMs, 5900);

  const remapped = remapCaptionCuesForCut([
    { index: 1, start_ms: 500, end_ms: 2500, text: 'First', speaker: 'Host' },
    { index: 2, start_ms: 2500, end_ms: 3500, text: 'Skipped' },
    { index: 3, start_ms: 4200, end_ms: 5800, text: 'Last' },
  ], intervals);
  assert.equal(remapped.length, 2);
  assert.deepEqual(remapped[0], { index: 1, start_ms: 500, end_ms: 2000, text: 'Host: First' });
  assert.deepEqual(remapped[1], { index: 2, start_ms: 2200, end_ms: 3800, text: 'Last' });

  const srt = formatSrt(remapped);
  assert.match(srt, /00:00:00,500 --> 00:00:02,000\nHost: First/);
  assert.match(srt, /00:00:02,200 --> 00:00:03,800\nLast/);

  const ffmeta = buildFfmetadataChapters(manifest.chapters, intervals, manifest.title);
  assert.match(ffmeta, /^;FFMETADATA1/m);
  assert.match(ffmeta, /title=Cut \\= Demo\\; \\#1/);
  assert.match(ffmeta, /START=0\nEND=2000\ntitle=Intro/);
  assert.match(ffmeta, /START=2000\nEND=4000\ntitle=Outro/);
  assert.doesNotMatch(ffmeta, /Middle/);

  assert.equal(toIso639_2('en-US'), 'eng');
  assert.equal(toIso639_2('de'), 'deu');
  assert.equal(toIso639_2('jpn'), 'jpn');
  assert.equal(toIso639_2('xx'), 'und');

  assert.throws(() => resolveExportIntervals(manifest, { cut: 'missing' }), /Available cuts: short/);
  assert.throws(() => resolveExportIntervals(manifest, { chapter: 'missing' }), /Available chapters: c1, c2, c3/);
});

test('nested audio segment overrides and WSOLA pitch preservation at non-unit video rates', () => {
  const childVisual = {
    id: 'nested-1',
    kind: 'webvideo',
    src: './child/webvideo.json',
    start_ms: 0,
    end_ms: 2000,
    muted: true,
    volume: 0,
    segments: [
      { start_ms: 0, end_ms: 500, muted: true, volume: 0 },
      { start_ms: 500, end_ms: 1500, trim_start_ms: 0, rate: 1, muted: false, volume: 0.8 },
    ],
  };
  const childManifest = {
    version: 1,
    duration_ms: 2000,
    viewport: { width: 1280, height: 720 },
    visuals: [],
    audio: [
      { id: 'c-speech', kind: 'speech', src: './s.wav', start_ms: 100, end_ms: 900, duration_ms: 1000 },
    ],
  };
  const rootNode = {
    manifest: {
      version: 1,
      duration_ms: 2000,
      viewport: { width: 1280, height: 720 },
      visuals: [childVisual],
      audio: [],
    },
    manifestUrl: new URL('http://127.0.0.1/webvideo.json'),
    playMusic: true,
    children: new Map([
      ['nested-1', {
        visual: childVisual,
        node: {
          manifest: childManifest,
          manifestUrl: new URL('http://127.0.0.1/child/webvideo.json'),
          playMusic: false,
          children: new Map(),
        },
      }],
    ]),
  };

  // Layer defaults muted:true / volume:0 must not suppress segment overrides
  const speech = collectSpeechWindows(rootNode);
  assert.deepEqual(speech, [{ start_ms: 600, end_ms: 1400 }]);

  // Active cut intervals clip both own and projected nested child speech windows for offline bounce
  const clippedSpeech = collectSpeechWindows(rootNode, [{ startMs: 0, endMs: 500 }, { startMs: 1200, endMs: 2000 }]);
  assert.deepEqual(clippedSpeech, [{ start_ms: 1200, end_ms: 1400 }]);
  const fullyExcludedSpeech = collectSpeechWindows(rootNode, [{ startMs: 0, endMs: 500 }, { startMs: 1500, endMs: 2000 }]);
  assert.deepEqual(fullyExcludedSpeech, []);

  const runs = splitChildIntoContiguousRuns(childVisual, 2000, undefined, 0, 2000, 0, 1, 1, []);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].sourceStartMs, 0);
  assert.equal(runs[0].sourceEndMs, 1000);
  assert.equal(runs[0].outputStartMs, 500);
  assert.equal(runs[0].volumeScale, 0.8);

  // WSOLA preserves 440Hz pitch while scaling duration by 1/rate
  const sampleRate = 48000;
  const freqHz = 440;
  const tone = new Float32Array(sampleRate);
  for (let i = 0; i < sampleRate; i++) {
    tone[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  const measureFreqHz = samples => {
    const start = Math.floor(samples.length * 0.15);
    const end = Math.floor(samples.length * 0.85);
    let crossings = 0;
    for (let i = start + 1; i < end; i++) {
      if (samples[i - 1] <= 0 && samples[i] > 0) crossings++;
    }
    return crossings / ((end - start) / sampleRate);
  };

  const fast = timeStretchChannelsWsola([tone], sampleRate, 2.0)[0];
  assert.equal(fast.length, sampleRate / 2);
  const fastFreq = measureFreqHz(fast);
  assert.ok(Math.abs(fastFreq - freqHz) < 15, `Expected ~440Hz at 2x rate, got ${fastFreq.toFixed(1)}Hz`);

  const slow = timeStretchChannelsWsola([tone], sampleRate, 0.5)[0];
  assert.equal(slow.length, sampleRate * 2);
  const slowFreq = measureFreqHz(slow);
  assert.ok(Math.abs(slowFreq - freqHz) < 15, `Expected ~440Hz at 0.5x rate, got ${slowFreq.toFixed(1)}Hz`);

  // Overlapping playback segments partition with first-match precedence (no double scheduling)
  const partitioned = resolveLayerSegments(
    0,
    1500,
    [
      { start_ms: 0, end_ms: 1000, muted: true, volume: 1 },
      { start_ms: 400, end_ms: 1500, muted: false, volume: 0.5 },
    ],
    false,
    1,
  );
  assert.deepEqual(partitioned, [
    { startMs: 0, endMs: 1000, rate: 1, muted: true, volume: 1 },
    { startMs: 1000, endMs: 1500, rate: 1, muted: false, volume: 0.5 },
  ]);

  // Compounded gain across nested audio buses preserves product > 2 (e.g. 2 * 2 = 4)
  const compounded = buildGainCurve(() => 2, 0, 100, 2);
  assert.ok(compounded.length >= 2);
  assert.equal(compounded[0], 4);
  assert.equal(compounded[compounded.length - 1], 4);

  // Inherited root speech windows propagate through depth-1 child to depth-2 grandchild
  const midVisual = { id: 'mid', kind: 'webvideo', src: './m.json', start_ms: 0, end_ms: 2000 };
  const grandVisual = { id: 'grand', kind: 'webvideo', src: './g.json', start_ms: 200, end_ms: 1800, music: true };
  const rootSpeech = [{ start_ms: 400, end_ms: 900 }];
  const midRuns = splitChildIntoContiguousRuns(midVisual, 2000, undefined, 0, 2000, 0, 1, 1, rootSpeech);
  assert.equal(midRuns.length, 1);
  assert.deepEqual(midRuns[0].extraSpeechWindows, rootSpeech);
  const grandRuns = splitChildIntoContiguousRuns(
    grandVisual,
    1600,
    undefined,
    200,
    1800,
    200,
    1,
    1,
    midRuns[0].extraSpeechWindows ?? [],
  );
  assert.equal(grandRuns.length, 1);
  assert.deepEqual(grandRuns[0].extraSpeechWindows, [{ start_ms: 200, end_ms: 700 }]);
});

test('early MP4 encoder exit does not trigger unhandledRejection and surfaces error on write/finish', async () => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const failingBin = existsSync('/bin/false') ? '/bin/false' : '/nonexistent-ffmpeg-binary-for-test';
    const encoder = createMp4Encoder({
      ffmpegPath: failingBin,
      outPath: '/tmp/unused.mp4',
      fps: 30,
      width: 320,
      height: 180,
    });
    // Wait long enough for the subprocess to exit/error before writeFrame/finish is called
    await new Promise(r => setTimeout(r, 150));
    assert.equal(unhandled.length, 0, `Unexpected unhandledRejection: ${unhandled[0]}`);
    await assert.rejects(() => encoder.writeFrame(Buffer.from([0x89, 0x50, 0x4e, 0x47])), /ffmpeg/i);
    await assert.rejects(() => encoder.finish(), /ffmpeg/i);
    encoder.abort();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('static frame key reuses unchanged svg/image frames and invalidates on animations, html, effects, or captions', () => {
  const manifest = {
    version: 1,
    duration_ms: 4000,
    viewport: { width: 1280, height: 720 },
    visuals: [
      { id: 'bg', kind: 'svg', src: './bg.svg', start_ms: 0, end_ms: 2000 },
      {
        id: 'slide',
        kind: 'image',
        src: './s1.png',
        start_ms: 0,
        end_ms: 2000,
        frames: [
          { at_ms: 0, src: './s1.png' },
          { at_ms: 1000, src: './s2.png' },
        ],
      },
      { id: 'html1', kind: 'html', src: './v.html', start_ms: 2000, end_ms: 3000 },
      { id: 'bg2', kind: 'svg', src: './bg.svg', start_ms: 3000, end_ms: 4000 },
    ],
    effects: [
      { id: 'fx1', kind: 'spotlight', start_ms: 3200, end_ms: 3600, target: { box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 } } },
    ],
  };
  const timeline = prepareTimeline(manifest, new URL('http://127.0.0.1/webvideo.json'));

  const k100 = computeStaticFrameKey(manifest, timeline, 100, 'Hello');
  const k500 = computeStaticFrameKey(manifest, timeline, 500, 'Hello');
  assert.ok(k100 !== null);
  assert.equal(k100, k500, 'Static svg/image frames with same caption should share key');

  // Burned caption change invalidates key
  const k500Cap = computeStaticFrameKey(manifest, timeline, 500, 'World');
  assert.notEqual(k500, k500Cap);

  // Image frame switch at 1000ms invalidates key
  const k1100 = computeStaticFrameKey(manifest, timeline, 1100, 'Hello');
  assert.ok(k1100 !== null);
  assert.notEqual(k500, k1100);

  // Active HTML visual is never statically cached
  assert.equal(computeStaticFrameKey(manifest, timeline, 2500, ''), null);

  // Active effect is never statically cached
  assert.equal(computeStaticFrameKey(manifest, timeline, 3400, ''), null);
  assert.ok(computeStaticFrameKey(manifest, timeline, 3800, '') !== null);

  // SwiftShader auto-selection respects hardware GPU availability and explicit overrides
  assert.equal(shouldUseSwiftShader({ hasHardwareGpu: true, env: {} }), false);
  assert.equal(shouldUseSwiftShader({ hasHardwareGpu: false, env: {} }), true);
  assert.equal(shouldUseSwiftShader({ hasHardwareGpu: true, softwareGpu: true, env: {} }), true);
  assert.equal(shouldUseSwiftShader({ hasHardwareGpu: true, env: { WEBVIDEO_SOFTWARE_GPU: '1' } }), true);

  // Visual-local camera target resolution: camera targeting visual's local full box must change key during zoom
  const camManifest = {
    version: 1,
    duration_ms: 2000,
    viewport: { width: 1280, height: 720 },
    visuals: [
      { id: 'card', kind: 'svg', src: './card.svg', start_ms: 0, end_ms: 2000, box: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } },
    ],
    camera: [
      {
        id: 'zoom-card',
        start_ms: 0,
        end_ms: 2000,
        visual: 'card',
        target: { box: { x: 0, y: 0, width: 1, height: 1 } },
        transition_ms: 1000,
      },
    ],
  };
  const camBase = new URL('http://127.0.0.1/webvideo.json');
  const camTimeline = prepareTimeline(camManifest, camBase);
  const camStatic = new Set([new URL('./card.svg', camBase).href]);
  const camK0 = computeStaticFrameKey(camManifest, camTimeline, 0, '', camStatic, camBase);
  const camK500 = computeStaticFrameKey(camManifest, camTimeline, 500, '', camStatic, camBase);
  assert.ok(camK0 !== null && camK500 !== null);
  assert.notEqual(camK0, camK500, 'Visual-local camera zoom must invalidate static frame key');

  // Unverified/animated image assets are excluded from static-frame reuse
  assert.equal(computeStaticFrameKey(camManifest, camTimeline, 0, '', new Set(), camBase), null);

  // Asset animation classifier covers JPEG, PNG/APNG, GIF, WebP, AVIF, and SVG
  assert.equal(isAnimatedVisualAsset(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'photo.jpg'), false);
  assert.equal(isAnimatedVisualAsset(Buffer.from('GIF89a\x01\x00\x01\x00'), 'anim.gif'), true);
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const idatChunk = Buffer.from([0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0, 0, 0, 0]);
  const actlChunk = Buffer.from([0, 0, 0, 0, 0x61, 0x63, 0x54, 0x4c, 0, 0, 0, 0]);
  assert.equal(isAnimatedVisualAsset(Buffer.concat([pngSig, idatChunk]), 'still.png'), false);
  assert.equal(isAnimatedVisualAsset(Buffer.concat([pngSig, actlChunk, idatChunk]), 'anim.png'), true);
  const webpStatic = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x00\x00\x00\x00');
  const webpAnim = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8X\x0a\x00\x00\x00\x02\x00\x00\x00');
  assert.equal(isAnimatedVisualAsset(webpStatic, 'still.webp'), false);
  assert.equal(isAnimatedVisualAsset(webpAnim, 'anim.webp'), true);
  assert.equal(isAnimatedVisualAsset(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'), 'still.svg'), false);
  assert.equal(isAnimatedVisualAsset(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect><animate attributeName="x" dur="1s"/></rect></svg>'), 'anim.svg'), true);
  assert.equal(isAnimatedVisualAsset(Buffer.from('<svg><style>@keyframes spin{to{transform:rotate(360deg)}}</style></svg>'), 'css.svg'), true);

  // SVG mask assets must also be proven static before static-frame reuse is allowed
  const maskManifest = {
    version: 1,
    duration_ms: 1000,
    viewport: { width: 1280, height: 720 },
    visuals: [
      {
        id: 'masked',
        kind: 'image',
        src: './still.png',
        start_ms: 0,
        end_ms: 1000,
        mask: { kind: 'svg', src: './mask.svg' },
      },
    ],
  };
  const maskBase = new URL('http://127.0.0.1/webvideo.json');
  const maskTimeline = prepareTimeline(maskManifest, maskBase);
  const onlyImgStatic = new Set([new URL('./still.png', maskBase).href]);
  assert.equal(computeStaticFrameKey(maskManifest, maskTimeline, 100, '', onlyImgStatic, maskBase), null);
  const bothStatic = new Set([new URL('./still.png', maskBase).href, new URL('./mask.svg', maskBase).href]);
  assert.ok(computeStaticFrameKey(maskManifest, maskTimeline, 100, '', bothStatic, maskBase) !== null);

  // Burned-caption track selection mirrors src/player.ts (first track matching default track's lang)
  const dupTracks = [
    { lang: 'en', label: 'English (first)', cues: [{ index: 1, start_ms: 0, end_ms: 500, text: 'First track' }] },
    { lang: 'en', label: 'English (default)', default: true, cues: [{ index: 1, start_ms: 0, end_ms: 1000, text: 'Second track' }] },
  ];
  const picked = selectBurnedCaptionTrack(
    [{ lang: 'en' }, { lang: 'en', default: true }],
    dupTracks,
  );
  assert.equal(picked?.label, 'English (first)');

  // Terminal hold at exact sourceMs === duration_ms evaluates keyframes at 100% completion (distinct from duration_ms - 1)
  const termManifest = {
    version: 1,
    duration_ms: 1000,
    viewport: { width: 1920, height: 1080 },
    visuals: [
      {
        id: 'slide',
        kind: 'image',
        src: './still.png',
        start_ms: 0,
        end_ms: 1000,
        motion: {
          keyframes: [
            { at_ms: 0, x: 0, y: 0 },
            { at_ms: 1000, x: 0.5, y: 0 },
          ],
        },
      },
    ],
  };
  const termTimeline = prepareTimeline(termManifest, maskBase);
  const keyAt999 = computeStaticFrameKey(termManifest, termTimeline, 999, '', onlyImgStatic, maskBase);
  const keyAt1000 = computeStaticFrameKey(termManifest, termTimeline, 1000, '', onlyImgStatic, maskBase);
  assert.ok(keyAt999 !== null && keyAt1000 !== null);
  assert.notEqual(keyAt1000, keyAt999, 'Terminal frame at duration_ms must evaluate exact keyframe state instead of clamping to duration_ms - 1');
  assert.match(keyAt1000, /,50000,/);
});

test('end-to-end MP4 export produces accurate frames, audio, soft/burned captions, and remapped chapters', async t => {
  const browser = findBrowserBinary();
  const ffmpeg = findFfmpegBinary();
  if (!browser || !ffmpeg) {
    t.skip('Chromium or ffmpeg not available in this environment');
    return;
  }

  const workDir = await mkdtemp(join(tmpdir(), 'wv-export-e2e-'));
  let remoteServer;
  try {
    // Build a deterministic 3-chapter fixture with HTML view, audio + music ducking, captions, cut, and pause interaction
    const bundleDir = join(workDir, 'bundle');
    await rm(bundleDir, { recursive: true, force: true });
    const { mkdir } = await import('node:fs/promises');
    await mkdir(bundleDir, { recursive: true });

    await writeFile(join(bundleDir, 'speech.wav'), buildToneWav(1.5, 440));
    await writeFile(join(bundleDir, 'music.wav'), buildToneWav(3.0, 220));
    await writeFile(join(bundleDir, 'view.html'), `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
  html,body{margin:0;width:100%;height:100%;display:grid;place-items:center;background:#102033;color:#f8fafc;font:700 48px system-ui,sans-serif}
</style></head>
<body>
  <div id="label">init</div>
  <script>
    let lastView, lastStep;
    window.addEventListener('message', e => {
      if (e.data && e.data.type === 'webvideo:step') {
        document.getElementById('label').textContent = 'step ' + e.data.step + ' @ ' + Math.round(e.data.elapsedMs);
        // Emit webvideo:applied only on view/step mount changes per SPEC.md (not on steady elapsedMs frames)
        if (e.data.view !== lastView || e.data.step !== lastStep) {
          lastView = e.data.view;
          lastStep = e.data.step;
          parent.postMessage({ type: 'webvideo:applied', view: e.data.view, step: e.data.step }, '*');
        }
      }
    });
  </script>
</body>
</html>`);
    await writeFile(join(bundleDir, 'captions.vtt'), [
      'WEBVTT',
      '',
      '00:00:00.100 --> 00:00:00.900',
      'Opening chapter cue',
      '',
      '00:00:01.100 --> 00:00:01.900',
      'Excluded middle cue',
      '',
      '00:00:02.100 --> 00:00:02.900',
      'Final chapter cue',
      '',
    ].join('\n'));

    await writeFile(join(bundleDir, 'slide.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#1e293b"/></svg>');

    const manifest = {
      version: 1,
      title: 'Export Fixture',
      lang: 'en',
      duration_ms: 3000,
      viewport: { width: 640, height: 360 },
      locales: [{ lang: 'fr', label: 'Français', src: './fr/webvideo.json' }],
      chapters: [
        { id: 'open', title: 'Opening', start_ms: 0, end_ms: 1000, transcript: [], notes: [], links: [] },
        { id: 'skip', title: 'Skipped', start_ms: 1000, end_ms: 2000, transcript: [], notes: [], links: [] },
        { id: 'close', title: 'Closing', start_ms: 2000, end_ms: 3000, transcript: [], notes: [], links: [] },
      ],
      cuts: [
        { id: 'brief', title: 'Brief Cut', segments: [{ chapter: 'open' }, { chapter: 'close' }] },
      ],
      visuals: [
        {
          id: 'v1',
          kind: 'html',
          src: './view.html',
          view: 'main',
          start_ms: 0,
          end_ms: 2000,
          steps: [
            { at_ms: 0, step: 1 },
            { at_ms: 1000, step: 2 },
          ],
        },
        {
          id: 'v2',
          kind: 'svg',
          src: './slide.svg',
          start_ms: 2000,
          end_ms: 3000,
        },
      ],
      audio: [
        {
          id: 'speech-1',
          kind: 'speech',
          src: './speech.wav',
          start_ms: 100,
          end_ms: 900,
          duration_ms: 1500,
          fade_in_ms: 50,
          fade_out_ms: 50,
          pan: -0.25,
        },
        {
          id: 'bgm',
          kind: 'music',
          src: './music.wav',
          start_ms: 0,
          end_ms: 3000,
          duration_ms: 3000,
          volume: 0.4,
          ducking: { gain: 0.25, attack_ms: 100, release_ms: 200 },
        },
      ],
      captions: [
        { lang: 'en', label: 'English', default: true, src: './captions.vtt' },
      ],
      interactions: [
        {
          id: 'branch-pause',
          kind: 'choice',
          start_ms: 200,
          end_ms: 900,
          pause: 'start',
          label: 'Pick one',
          choices: [
            { id: 'go', label: 'Continue', action: { seek: { chapter: 'close' } } },
          ],
        },
      ],
    };
    await writeFile(join(bundleDir, 'webvideo.json'), JSON.stringify(manifest, null, 2));

    // Subdirectory locale (`fr/`) with an animated SVG sharing the same `./slide.svg` relative path as root's static SVG
    await mkdir(join(bundleDir, 'fr'), { recursive: true });
    await writeFile(
      join(bundleDir, 'fr/slide.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#1e293b"><animate attributeName="opacity" from="0.2" to="1" dur="1s"/></rect></svg>',
    );
    await writeFile(
      join(bundleDir, 'fr/captions.vtt'),
      ['WEBVTT', '', '00:00:00.000 --> 00:00:01.000', 'Chapitre un', ''].join('\n'),
    );
    await writeFile(join(bundleDir, 'fr/webvideo.json'), JSON.stringify({
      version: 1,
      title: 'Locale Animated',
      lang: 'fr',
      duration_ms: 1000,
      viewport: { width: 640, height: 360 },
      chapters: [
        { id: 'open', title: 'Opening', start_ms: 0, end_ms: 1000, transcript: [], notes: [], links: [] },
      ],
      visuals: [{ id: 's1', kind: 'svg', src: './slide.svg', start_ms: 0, end_ms: 1000 }],
      captions: [{ lang: 'fr', label: 'Français', default: true, src: './captions.vtt' }],
    }, null, 2));

    // 1. Export cut with HTML + static SVG reuse, audio ducking, soft captions, and remapped chapters
    const cutMp4 = join(workDir, 'brief.mp4');
    const { stdout: cutOut } = await execFileAsync(process.execPath, [
      exportBin,
      bundleDir,
      '--cut', 'brief',
      '--fps', '10',
      '--width', '640',
      '--out', cutMp4,
    ], { encoding: 'utf8', timeout: 60000 });
    assert.ok(existsSync(cutMp4));
    assert.match(cutOut, /reused 9\/20 static frames/);

    const probe1 = ffprobeJson(cutMp4);
    const vStream = probe1.streams.find(s => s.codec_type === 'video');
    const aStream = probe1.streams.find(s => s.codec_type === 'audio');
    const sStream = probe1.streams.find(s => s.codec_type === 'subtitle');

    assert.ok(vStream, 'Expected video stream');
    assert.equal(vStream.codec_name, 'h264');
    assert.equal(vStream.pix_fmt, 'yuv420p');
    assert.equal(vStream.color_space, 'bt709');
    assert.equal(vStream.color_primaries, 'bt709');
    assert.equal(vStream.color_transfer, 'bt709');
    assert.equal(vStream.color_range, 'tv');
    assert.equal(vStream.width, 640);
    assert.equal(vStream.height, 360);
    assert.equal(Number(vStream.nb_read_frames), 20);

    assert.ok(aStream, 'Expected audio stream');
    assert.equal(aStream.codec_name, 'aac');
    assert.equal(Number(aStream.sample_rate), 48000);

    assert.ok(sStream, 'Expected soft mov_text subtitle stream');
    assert.equal(sStream.codec_name, 'mov_text');
    assert.equal(sStream.tags?.language, 'eng');

    const durSec = Number(probe1.format.duration);
    assert.ok(durSec >= 1.9 && durSec <= 2.15, `Expected ~2.0s duration, got ${durSec}s`);

    assert.equal(probe1.chapters.length, 2);
    assert.equal(probe1.chapters[0].tags.title, 'Opening');
    assert.equal(Number(probe1.chapters[0].start_time), 0);
    assert.equal(Number(probe1.chapters[0].end_time), 1);
    assert.equal(probe1.chapters[1].tags.title, 'Closing');
    assert.equal(Number(probe1.chapters[1].start_time), 1);
    assert.equal(Number(probe1.chapters[1].end_time), 2);

    // 2. Export subdirectory --lang fr with --burn-captions, --chapter, and yuv444p from a remote HTTP URL
    //    (also verifies asset inspection resolves ./slide.svg against /fr/ rather than root's static /slide.svg)
    const { readFile } = await import('node:fs/promises');
    remoteServer = createServer(async (req, res) => {
      const rel = (req.url || '/').replace(/^\/+/, '').split('?')[0] || 'webvideo.json';
      const target = join(bundleDir, rel);
      try {
        const data = await readFile(target);
        res.writeHead(200);
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    await new Promise(resolveListen => remoteServer.listen(0, '127.0.0.1', resolveListen));
    const port = remoteServer.address().port;

    const burnedMp4 = join(workDir, 'burned.mp4');
    const { stdout: burnedOut } = await execFileAsync(process.execPath, [
      exportBin,
      `http://127.0.0.1:${port}/webvideo.json`,
      '--lang', 'fr',
      '--chapter', 'open',
      '--fps', '10',
      '--width', '320',
      '--crf', '20',
      '--preset', 'veryfast',
      '--pix-fmt', 'yuv444p',
      '--burn-captions',
      '--out', burnedMp4,
    ], { encoding: 'utf8', timeout: 60000 });
    assert.doesNotMatch(burnedOut, /reused \d+\/\d+ static frames/);

    const probe2 = ffprobeJson(burnedMp4);
    const v2 = probe2.streams.find(s => s.codec_type === 'video');
    const s2 = probe2.streams.find(s => s.codec_type === 'subtitle');
    assert.equal(v2.width, 320);
    assert.equal(v2.height, 180);
    assert.equal(v2.pix_fmt, 'yuv444p');
    assert.equal(v2.color_space, 'bt709');
    assert.equal(v2.color_primaries, 'bt709');
    assert.equal(v2.color_transfer, 'bt709');
    assert.equal(v2.color_range, 'tv');
    assert.equal(Number(v2.nb_read_frames), 10);
    assert.equal(s2, undefined, 'Soft subtitle stream should be omitted when --burn-captions is set');
    assert.equal(probe2.chapters.length, 1);
    assert.equal(probe2.chapters[0].tags.title, 'Opening');
  } finally {
    if (remoteServer) {
      remoteServer.closeAllConnections?.();
      await new Promise(r => remoteServer.close(r));
    }
    await rm(workDir, { recursive: true, force: true });
  }
});
