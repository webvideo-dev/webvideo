import test from 'node:test';
import assert from 'node:assert/strict';
import { chapter, manifest } from './helpers/fixtures.mjs';
import { defaultViewport } from '../dist/contracts.js';
import {
  buildDashedRevealPattern,
  computeCalloutLayout,
  computeLoupeDrawRects,
  computeStaticEffectsKey,
  evaluateArrowDrawProgress,
  evaluateArrowFlowPackets,
  evaluateOutlineDrawProgress,
  formatDimensionLabel,
  invertVisualPoint,
  resolveActiveKeysStep,
  resolveRedactRects,
  sampleCursorPosition,
  sampleLaserPosition,
} from '../dist/effects.js';
import { evaluatePreparedMusicClipGain, findContainingChapterAt, prepareTimeline } from '../dist/timeline.js';
import { parseWebVtt } from '../dist/vtt.js';
import {
  clipSpeechWindowsToCut,
  resolveSubVideoNesting,
  collectCrossedCompanionCues,
  resolveActiveCompanionCueAt,
  computeCroppedMediaLayout,
  computeLayerStackOrder,
  evaluateAudioClipGain,
  evaluateAudioClipPan,
  evaluateCamera,
  evaluateMusicClipGain,
  evaluateSubVideoClock,
  evaluateVideoSegmentTime,
  evaluateVisualState,
  findTriggeredInteractionPause,
  isAudibleSpeechClip,
  isIntervalActive,
  mapChildTimeToParent,
  projectBoxThroughVisualState,
  projectChapterSlicesForCut,
  projectChildSpeechWindows,
  resolveCutIntervals,
  snapSourceTimeToCut,
  stageReferenceScale,
  computeAudioClipBufferOffsetSec,
  cutToSourceTime,
  evaluateMusicClipPauseGain,
  firstIncludedTimeForChapter,
  getCutTotalDuration,
  projectParentSpeechToChild,
  sourceToCutTime,
  validateVisualParentGraph,
} from '../dist/motion.js';

test('spring overshoot preserves positive visual dimensions', () => {
  const shrinkLayer = {
    id: 'shrink',
    start_ms: 0,
    end_ms: 1000,
    motion: {
      keyframes: [
        { at_ms: 0, box: { x: 0, y: 0, width: 1, height: 1 }, scale: 1 },
        { at_ms: 1000, box: { x: 0.5, y: 0.5, width: 0.01, height: 0.01 }, scale: 0.01, easing: 'spring' },
      ],
    },
  };
  const midShrink = evaluateVisualState(shrinkLayer, 420);
  assert.ok(midShrink.box.x > 0.5, `Expected position overshoot > 0.5, got ${midShrink.box.x}`);
  assert.ok(midShrink.box.width > 0, `Expected positive width, got ${midShrink.box.width}`);
  assert.ok(midShrink.box.height > 0, `Expected positive height, got ${midShrink.box.height}`);
  assert.ok(midShrink.scale > 0, `Expected positive scale, got ${midShrink.scale}`);
});

test('wipe and blur transitions respect entry, exit and keyframes', () => {
  const wipeLayer = {
    id: 'wipe',
    start_ms: 0,
    end_ms: 2000,
    enter: { kind: 'wipe-right', duration_ms: 400, easing: 'linear' },
    exit: { kind: 'wipe-down', duration_ms: 400, easing: 'linear' },
  };
  const enterMid = evaluateVisualState(wipeLayer, 200);
  assert.ok(enterMid.clipInset);
  assert.ok(Math.abs(enterMid.clipInset.right - 0.5) < 1e-6);
  assert.equal(enterMid.clipInset.left, 0);

  const settle = evaluateVisualState(wipeLayer, 1000);
  assert.equal(settle.clipInset, undefined);

  const exitMid = evaluateVisualState(wipeLayer, 1800);
  assert.ok(exitMid.clipInset);
  assert.ok(Math.abs(exitMid.clipInset.top - 0.5) < 1e-6);

  // Blur-dissolve enter + keyframed rack-focus blur
  const blurLayer = {
    id: 'dof',
    start_ms: 0,
    end_ms: 3000,
    filter: { blur: 2 },
    enter: { kind: 'blur', duration_ms: 500, easing: 'linear' },
    motion: {
      keyframes: [
        { at_ms: 0, blur: 10 },
        { at_ms: 2000, blur: 0, easing: [0.25, 0.1, 0.25, 1] },
      ],
    },
  };
  const atStart = evaluateVisualState(blurLayer, 0);
  assert.equal(atStart.opacity, 0);
  assert.ok(atStart.blur > 20, `Expected combined keyframe + transition blur, got ${atStart.blur}`);
  const atMid = evaluateVisualState(blurLayer, 1000);
  assert.ok(atMid.blur > 0 && atMid.blur < 10);
  const atEnd = evaluateVisualState(blurLayer, 2500);
  assert.equal(atEnd.blur, 0);
});

test('camera handoffs preserve zoom and resolve animated targets at the transition', () => {
  const moves = [
    {
      id: 'c1',
      start_ms: 0,
      end_ms: 2000,
      transition_ms: 400,
      easing: 'linear',
      target: { box: { x: 0.0, y: 0.0, width: 0.4, height: 0.4 } },
    },
    {
      id: 'c2',
      start_ms: 2000,
      end_ms: 4000,
      transition_ms: 400,
      easing: 'linear',
      target: { box: { x: 0.6, y: 0.6, width: 0.4, height: 0.4 } },
    },
    {
      id: 'c3',
      start_ms: 5000,
      end_ms: 7000,
      transition_ms: 400,
      easing: 'linear',
      target: { box: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } },
    },
  ];
  const resolveBox = m => m.target.box;

  const endOfC1 = evaluateCamera(moves, 1999, resolveBox);
  const startOfC2 = evaluateCamera(moves, 2000, resolveBox);
  const midC2 = evaluateCamera(moves, 2200, resolveBox);
  const settledC2 = evaluateCamera(moves, 2500, resolveBox);

  // Contiguous handoff starts from c1's resolved transform instead of 1x
  assert.ok(Math.abs(startOfC2.scale - endOfC1.scale) < 1e-6);
  assert.ok(Math.abs(startOfC2.tx - endOfC1.tx) < 1e-6);
  assert.ok(Math.abs(startOfC2.ty - endOfC1.ty) < 1e-6);

  // Mid-handoff stays zoomed in and pans smoothly across center
  assert.ok(midC2.scale > 1.8);
  assert.ok(Math.abs(midC2.tx) < 1e-6);
  assert.ok(Math.abs(midC2.ty) < 1e-6);
  assert.ok(settledC2.tx < 0 && settledC2.ty < 0);

  // Gap before c3 resets to 1x full stage before easing in
  const startOfC3 = evaluateCamera(moves, 5000, resolveBox);
  assert.equal(startOfC3.scale, 1);
  assert.equal(startOfC3.tx, 0);

  // Overlapping handoff also starts from outgoing camera's resolved state
  const overlapping = [
    { ...moves[0], end_ms: 2500 },
    { ...moves[1], start_ms: 2000 },
  ];
  const overlapStart = evaluateCamera(overlapping, 2000, resolveBox);
  assert.ok(Math.abs(overlapStart.scale - endOfC1.scale) < 1e-6);

  // Outgoing camera targeting an animated visual must freeze its geometry at handoff time (move.start_ms)
  const animatedResolver = (m, atMs) => m.id === 'c1'
    ? { x: atMs / 10000, y: 0, width: 0.4, height: 0.4 }
    : m.target.box;
  const handoffSeenTimestamps = [];
  evaluateCamera(moves, 2200, (m, atMs) => {
    handoffSeenTimestamps.push([m.id, atMs]);
    return animatedResolver(m, atMs);
  });
  assert.deepEqual(handoffSeenTimestamps, [['c2', 2200], ['c1', 2000]]);
});

test('child transforms follow the parent and reject cycles and cross-space parents', () => {
  const parent = {
    id: 'card',
    start_ms: 0,
    end_ms: 4000,
    box: { x: 0.1, y: 0.2, width: 0.4, height: 0.4 },
    motion: {
      keyframes: [
        { at_ms: 0, x: 0.1, y: 0.2, scale: 1, rotation_deg: 0 },
        { at_ms: 2000, x: 0.4, y: 0.3, scale: 2, rotation_deg: 90 },
      ],
    },
  };
  const callout = {
    id: 'badge',
    parent: 'card',
    start_ms: 0,
    end_ms: 4000,
    // Placed 0.1 to the right of card's base center (0.3, 0.4) => center at (0.4, 0.4)
    box: { x: 0.35, y: 0.35, width: 0.1, height: 0.1 },
  };
  const all = [parent, callout];
  validateVisualParentGraph(all);

  // At t=2000: card center moved to (0.6, 0.5), scaled 2x, rotated 90deg CW.
  // Relative vector (0.1, 0) scaled 2x => (0.2, 0), rotated 90deg => (0, 0.2) => new badge center (0.6, 0.7)
  const st = evaluateVisualState(callout, 2000, all);
  const badgeCx = st.box.x + st.offsetX + st.box.width / 2;
  const badgeCy = st.box.y + st.offsetY + st.box.height / 2;
  assert.ok(Math.abs(badgeCx - 0.6) < 1e-6, `Expected badgeCx=0.6, got ${badgeCx}`);
  assert.ok(Math.abs(badgeCy - 0.7) < 1e-6, `Expected badgeCy=0.7, got ${badgeCy}`);
  assert.equal(st.scale, 2);
  assert.equal(st.rotationDeg, 90);

  // Non-square stage (1280x720): 0.1 stage-width right (128px) rotated 90deg CW with scale 2 moves 256px (256/720) down
  const st16x9 = evaluateVisualState(callout, 2000, all, 1280 / 720);
  const badgeCx16x9 = st16x9.box.x + st16x9.offsetX + st16x9.box.width / 2;
  const badgeCy16x9 = st16x9.box.y + st16x9.offsetY + st16x9.box.height / 2;
  assert.ok(Math.abs(badgeCx16x9 - 0.6) < 1e-6);
  assert.ok(Math.abs(badgeCy16x9 - (0.5 + 0.2 * (1280 / 720))) < 1e-6);

  // Cycle rejection (direct & indirect)
  const cyclic = [
    { id: 'a', parent: 'b', start_ms: 0, end_ms: 1000 },
    { id: 'b', parent: 'a', start_ms: 0, end_ms: 1000 },
  ];
  assert.throws(() => validateVisualParentGraph(cyclic), /cycle/i);
  assert.throws(() => evaluateVisualState(cyclic[0], 500, cyclic), /cycle/i);
  // Cross-space parent rejection
  const crossSpace = [
    { id: 'stage-a', space: 'stage', start_ms: 0, end_ms: 1000 },
    { id: 'frame-b', space: 'frame', parent: 'stage-a', start_ms: 0, end_ms: 1000 },
  ];
  assert.throws(() => validateVisualParentGraph(crossSpace), /space/i);
});

test('audio fades combine with gain automation and stereo pan', () => {
  const clip = {
    id: 'sfx-1',
    kind: 'sfx',
    src: 'assets/whoosh.wav',
    start_ms: 1000,
    end_ms: 5000,
    duration_ms: 4000,
    volume: 0.8,
    fade_in_ms: 500,
    fade_out_ms: 1000,
    pan: -0.6,
    gain: [
      { at_ms: 1000, value: 1.0 },
      { at_ms: 3000, value: 0.5 },
      { at_ms: 5000, value: 1.0 },
    ],
  };
  // At start: fade-in = 0
  assert.equal(evaluateAudioClipGain(clip, 1000), 0);
  // Halfway into fade-in (t=1250): fadeIn=0.5, env=0.9375, vol=0.8 => 0.375
  assert.ok(Math.abs(evaluateAudioClipGain(clip, 1250) - 0.8 * 0.9375 * 0.5) < 1e-6);
  // Midpoint (t=3000): no fade, env=0.5, vol=0.8 => 0.4
  assert.ok(Math.abs(evaluateAudioClipGain(clip, 3000) - 0.4) < 1e-6);
  // Halfway into fade-out (t=4500): fadeOut=0.5, env=0.875, vol=0.8 => 0.35
  assert.ok(Math.abs(evaluateAudioClipGain(clip, 4500) - 0.8 * 0.875 * 0.5) < 1e-6);
  // Pan clamped to [-1, 1]
  assert.equal(evaluateAudioClipPan(clip), -0.6);
  assert.equal(evaluateAudioClipPan({ ...clip, pan: 2.5 }), 1);
});

test('nested kind: "webvideo" clock/cut mapping, cycle leaf-cutoff, depth cap, and child speech ducking', () => {
  // Cycle leaf-cutoff & depth cap
  const rootUrl = 'https://example.test/root/webvideo.json';
  const childUrl = 'https://example.test/child/webvideo.json';
  const grandUrl = 'https://example.test/grand/webvideo.json';
  const ancestors = new Set([rootUrl]);
  assert.deepEqual(resolveSubVideoNesting(childUrl, ancestors, 1), { canonicalUrl: childUrl, leafCycle: false });
  assert.deepEqual(resolveSubVideoNesting(rootUrl + '#hash', ancestors, 1), { canonicalUrl: rootUrl, leafCycle: true });
  ancestors.add(childUrl);
  assert.deepEqual(resolveSubVideoNesting(grandUrl, ancestors, 2), { canonicalUrl: grandUrl, leafCycle: false });
  assert.deepEqual(resolveSubVideoNesting(rootUrl, ancestors, 2), { canonicalUrl: rootUrl, leafCycle: true });
  assert.throws(() => resolveSubVideoNesting('https://example.test/deep/webvideo.json', ancestors, 3), /Maximum webvideo nesting depth/i);
  assert.throws(() => resolveSubVideoNesting(rootUrl, ancestors, 3), /Maximum webvideo nesting depth/i);

  // Child clock + segment rate + cut interval mapping
  const layer = {
    start_ms: 2000,
    end_ms: 10000,
    segments: [{ start_ms: 2000, end_ms: 10000, trim_start_ms: 1000, rate: 2 }],
    muted: false,
    volume: 0.8,
  };
  const cutIntervals = [
    { chapterId: 'a', startMs: 1000, endMs: 4000 }, // 3000ms
    { chapterId: 'c', startMs: 8000, endMs: 12000 }, // 4000ms
  ];
  // At parent t=2000: local = 1000ms -> inside interval 'a' at 1000 + 1000 = 2000ms
  const c0 = evaluateSubVideoClock(layer, 2000, true, 1, 15000, cutIntervals);
  assert.equal(c0.active, true);
  assert.equal(c0.playing, true);
  assert.equal(c0.timeMs, 2000);
  assert.equal(c0.rate, 2);

  // At parent t=3500: local = 1000 + 1500*2 = 4000ms -> 1000ms into interval 'c' => 9000ms
  const c1 = evaluateSubVideoClock(layer, 3500, true, 1, 15000, cutIntervals);
  assert.equal(c1.active, true);
  assert.equal(c1.timeMs, 9000);

  // Beyond total cut duration (7000ms): holds final frame of last interval at exact 12000ms and stops playing
  const cEnd = evaluateSubVideoClock(layer, 8000, true, 1, 15000, cutIntervals);
  assert.equal(cEnd.active, false);
  assert.equal(cEnd.playing, false);
  assert.equal(cEnd.timeMs, 12000);

  // Reverse mapping child time -> parent time (for interactions & webvideo:navigate)
  assert.equal(mapChildTimeToParent(layer, 2000, cutIntervals), 2000);
  assert.equal(mapChildTimeToParent(layer, 9000, cutIntervals), 3500);
  assert.equal(mapChildTimeToParent(layer, 6000, cutIntervals), undefined);
  // Repeated source ranges resolve against the active parent segment when referenceParentMs is supplied
  const repeatedSegLayer = {
    start_ms: 0,
    end_ms: 5000,
    segments: [
      { start_ms: 0, end_ms: 2000, trim_start_ms: 0, rate: 1 },
      { start_ms: 3000, end_ms: 5000, trim_start_ms: 0, rate: 1 },
    ],
  };
  assert.equal(mapChildTimeToParent(repeatedSegLayer, 1000, undefined, 3500), 4000);

  // Unmuted child speech ducks parent music; muted child does not
  const childAudio = [
    { id: 'cs1', kind: 'speech', src: 's.wav', start_ms: 2000, end_ms: 4000, duration_ms: 2000 },
    { id: 'sfx1', kind: 'sfx', src: 'x.wav', start_ms: 0, end_ms: 1000, duration_ms: 1000 },
  ];
  const speechWins = projectChildSpeechWindows(layer, childAudio, 15000, cutIntervals);
  // Child speech [2000..4000] maps to cut-local [1000..3000], and with trim=1000 rate=2 -> parent [2000..3000]
  assert.deepEqual(speechWins, [{ start_ms: 2000, end_ms: 3000 }]);

  const parentTrack = { id: 'score', kind: 'music', src: 'bed.wav', duration_ms: 12000, volume: 1, ducking: { gain: 0.25, attack_ms: 100, release_ms: 200 } };
  const duckedByChild = evaluateMusicClipGain(parentTrack, [], 2500, 12000, speechWins);
  assert.ok(Math.abs(duckedByChild - 0.25) < 1e-6);

  const mutedWins = projectChildSpeechWindows({ ...layer, muted: true }, childAudio, 15000, cutIntervals);
  assert.deepEqual(mutedWins, []);
  const unducked = evaluateMusicClipGain(parentTrack, [], 2500, 12000, mutedWins);
  assert.equal(unducked, 1);
});

test('looping and non-looping music recover the correct source offset and ducked gain', () => {
  const musicClip = {
    id: 'score',
    kind: 'music',
    src: 'bed.wav',
    duration_ms: 16000,
    volume: 0.5,
    ducking: { gain: 0.4, attack_ms: 100, release_ms: 200 },
    continue_on_pause: true,
  };
  const speech = { id: 'sp', kind: 'speech', src: 'sp.wav', start_ms: 10000, end_ms: 15000, duration_ms: 5000 };

  // Deterministic master-clock offset: 16s loop at 38.6s -> 6.6s
  const offset = computeAudioClipBufferOffsetSec(musicClip, 38600, 16, 120000);
  assert.ok(Math.abs(offset - 6.6) < 1e-6);

  // Non-looping music returns undefined after source end
  const nonLoop = { ...musicClip, loop: false };
  assert.equal(computeAudioClipBufferOffsetSec(nonLoop, 20000, 16, 120000), undefined);

  // Pause gain applies ducking.gain * clip volume
  assert.ok(Math.abs(evaluateMusicClipPauseGain(musicClip, undefined, 38600, 120000) - 0.2) < 1e-6);
  // Active speech ducks playback gain; outside speech returns full volume
  assert.ok(Math.abs(evaluateMusicClipGain(musicClip, [speech], 12000, 120000) - 0.2) < 1e-6);
  assert.ok(Math.abs(evaluateMusicClipGain(musicClip, [speech], 20000, 120000) - 0.5) < 1e-6);
});

test('cut projection, gap seeking and chapter jumps agree on included source time', () => {
  const intervals = resolveCutIntervals(
    undefined,
    { id: 'c', label: '40s', segments: [{ start_ms: 5250, end_ms: 15250 }, { start_ms: 60000, end_ms: 90000 }] },
  );
  assert.equal(getCutTotalDuration(intervals), 40000);
  assert.equal(sourceToCutTime(intervals, 5250), 0);
  assert.equal(sourceToCutTime(intervals, 62000), 12000);
  assert.equal(cutToSourceTime(intervals, 12000), 62000);
  assert.deepEqual(snapSourceTimeToCut(intervals, 25000), { timeMs: 60000, ended: false });
  assert.deepEqual(snapSourceTimeToCut(intervals, 95000), { timeMs: 90000, ended: true });
  assert.equal(firstIncludedTimeForChapter(intervals, { start_ms: 0, end_ms: 15250 }), 5250);
  assert.equal(firstIncludedTimeForChapter(intervals, { start_ms: 20000, end_ms: 40000 }), undefined);
  assert.equal(firstIncludedTimeForChapter(intervals, { start_ms: 15250, end_ms: 60000 }), undefined);
  assert.equal(firstIncludedTimeForChapter(intervals, { start_ms: 15250, end_ms: 60001 }), 60000);
  assert.equal(firstIncludedTimeForChapter(intervals, { start_ms: 90000, end_ms: 100000 }), undefined);
});

test('cut slices preserve authored order and split overlapping windows at every included boundary', () => {
  const intervals = [{ startMs: 1000, endMs: 2000 }, { startMs: 3000, endMs: 4000 }, { startMs: 4000, endMs: 5000 }];
  const chapters = [
    chapter('later', 3500, 4200),
    chapter('across', 1500, 3800),
    chapter('gap', 2000, 3000),
  ];
  const slices = projectChapterSlicesForCut(chapters, intervals);
  assert.deepEqual(slices.map(s => [s.chapter.id, s.startMs, s.endMs, s.sourceStartMs]), [
    ['across', 500, 1000, 1500],
    ['later', 1500, 2000, 3500],
    ['across', 1000, 1800, 3000],
    ['later', 2000, 2200, 4000],
  ]);
  const layer = { start_ms: 0, end_ms: 3000 };
  const speech = projectChildSpeechWindows(layer, [], 5000, intervals, chapters);
  assert.deepEqual(speech, slices.map(s => ({ start_ms: s.startMs, end_ms: s.endMs })));
  assert.deepEqual(projectParentSpeechToChild(layer, speech, 5000, intervals), [
    { start_ms: 1500, end_ms: 2000 },
    { start_ms: 3500, end_ms: 4000 },
    { start_ms: 3000, end_ms: 3800 },
    { start_ms: 4000, end_ms: 4200 },
  ]);
});

test('parent speech ducks only the matching occurrence of a child segment', () => {
  const parentSpeech = [{ start_ms: 2000, end_ms: 4000 }];
  const childWins = projectParentSpeechToChild(
    { start_ms: 0, end_ms: 10000, segments: [{ start_ms: 0, end_ms: 10000, trim_start_ms: 0, rate: 1 }] },
    parentSpeech,
    10000,
    [{ startMs: 1000, endMs: 4000 }, { startMs: 6000, endMs: 9000 }],
  );
  // Cut-local [2000..4000] splits across [1000..4000) -> [3000..4000] and [6000..9000) -> [6000..7000]
  assert.deepEqual(childWins, [{ start_ms: 3000, end_ms: 4000 }, { start_ms: 6000, end_ms: 7000 }]);

  // repeated child segment only ducks during active parent segment
  const repSegs = [
    { start_ms: 0, end_ms: 3000, trim_start_ms: 0, rate: 1 },
    { start_ms: 5000, end_ms: 8000, trim_start_ms: 0, rate: 1 },
  ];
  const repSpeech = [{ start_ms: 1000, end_ms: 2000 }];
  assert.deepEqual(
    projectParentSpeechToChild({ start_ms: 0, end_ms: 8000, segments: repSegs }, repSpeech, 3000, undefined, 1500),
    [{ start_ms: 1000, end_ms: 2000 }],
  );
  assert.deepEqual(
    projectParentSpeechToChild({ start_ms: 0, end_ms: 8000, segments: repSegs }, repSpeech, 3000, undefined, 6500),
    [],
  );
});

test('parseWebVtt parses cues, timestamps, voice speakers, notes, and skips malformed entries', () => {
  const vtt = `\uFEFFWEBVTT - Demo captions

NOTE This comment is ignored

STYLE
::cue { color: white; }

1
00:00.500 --> 00:02.250 align:center
<v Alice>Hello <b>world</b> &amp; friends</v>

00:01:03.000 --> 00:01:05.500
Line one
Line two

NOTE1
00:01:06.000 --> 00:01:07.000
Identifier starting with NOTE

STYLES
00:01:07.000 --> 00:01:08.000
Identifier starting with STYLE

REGION1
00:01:08.000 --> 00:01:09.000
Identifier starting with REGION

bad --> timestamp
Ignored cue
`;
  const cues = parseWebVtt(vtt);
  assert.equal(cues.length, 5);
  assert.deepEqual(cues[0], {
    index: 1,
    start_ms: 500,
    end_ms: 2250,
    text: 'Hello world & friends',
    speaker: 'Alice',
  });
  assert.deepEqual(cues[1], {
    index: 2,
    start_ms: 63000,
    end_ms: 65500,
    text: 'Line one\nLine two',
  });
  assert.deepEqual(cues.slice(2).map(c => c.text), [
    'Identifier starting with NOTE',
    'Identifier starting with STYLE',
    'Identifier starting with REGION',
  ]);
});

test('sampleLaserPosition honors point dwell_ms and scales overlong holds proportionally', () => {
  const pts = [
    { x: 0.1, y: 0.2, dwell_ms: 500 },
    { x: 0.9, y: 0.2, dwell_ms: 0 },
  ];
  // During the 500 ms dwell on point 0, head stays at point 0
  assert.deepEqual(sampleLaserPosition(pts, 0, 1000, 0), { x: 0.1, y: 0.2 });
  assert.deepEqual(sampleLaserPosition(pts, 0, 1000, 250), { x: 0.1, y: 0.2 });
  assert.deepEqual(sampleLaserPosition(pts, 0, 1000, 500), { x: 0.1, y: 0.2 });
  // After dwell, moves across remaining 500 ms
  const mid = sampleLaserPosition(pts, 0, 1000, 750);
  assert.ok(Math.abs(mid.x - 0.5) < 1e-6);
  assert.deepEqual(sampleLaserPosition(pts, 0, 1000, 1000), { x: 0.9, y: 0.2 });

  // Overlong holds (total dwell 2000 ms > 1000 ms duration) scale proportionally: 1500/2000 = 750ms at p0, 250ms at p1
  const overlong = [
    { x: 0.2, y: 0.2, dwell_ms: 1500 },
    { x: 0.8, y: 0.8, dwell_ms: 500 },
  ];
  assert.deepEqual(sampleLaserPosition(overlong, 0, 1000, 700), { x: 0.2, y: 0.2 });
  assert.deepEqual(sampleLaserPosition(overlong, 0, 1000, 800), { x: 0.8, y: 0.8 });
});

test('interaction pauses clamp inside the half-open interval even when frames skip past end_ms', () => {
  const interactions = [
    { id: 'i1', kind: 'cta', start_ms: 1000, end_ms: 2000, pause: 'end', label: 'Continue' },
    { id: 'i2', kind: 'cta', start_ms: 2000, end_ms: 3000, pause: 'start', label: 'Next' },
  ];
  const triggered = new Set();

  // Frame skips from 1800ms to 2200ms (e.g., 4x rate): must pause at 1999ms (still inside i1)
  const hit1 = findTriggeredInteractionPause(interactions, 1800, 2200, triggered);
  assert.ok(hit1);
  assert.equal(hit1.key, 'i1:end');
  assert.equal(hit1.pauseAtMs, 1999);
  assert.ok(hit1.pauseAtMs >= interactions[0].start_ms && hit1.pauseAtMs < interactions[0].end_ms);

  // After marking i1:end triggered and advancing past 2000ms, i2:start pauses at 2000ms
  triggered.add(hit1.key);
  const hit2 = findTriggeredInteractionPause(interactions, 1999, 2050, triggered);
  assert.ok(hit2);
  assert.equal(hit2.key, 'i2:start');
  assert.equal(hit2.pauseAtMs, 2000);
});

test('collectCrossedCompanionCues and resolveActiveCompanionCueAt evaluate cues in timeline order and skip excluded cut gaps', () => {
  const cues = [
    { at_ms: 1200, tab: 'links' },
    { at_ms: 950, tab: 'notes' },
    { at_ms: 2500, chapter: 'ch2' },
  ];
  const triggered = new Set();

  // 4x frame jump from 900ms to 1300ms crosses both 950ms and 1200ms in chronological order
  const crossed = collectCrossedCompanionCues(cues, 900, 1300, triggered);
  assert.deepEqual(crossed.map(c => c.cue.at_ms), [950, 1200]);
  for (const item of crossed) triggered.add(item.index);

  // Already-triggered cues do not fire again
  assert.deepEqual(collectCrossedCompanionCues(cues, 900, 1300, triggered), []);

  // After loop reset (clearing triggered), cues fire again
  triggered.clear();
  const replayed = collectCrossedCompanionCues(cues, 900, 1300, triggered);
  assert.deepEqual(replayed.map(c => c.cue.at_ms), [950, 1200]);

  // Deterministic seek resolution returns latest cue <= nowMs
  assert.equal(resolveActiveCompanionCueAt(cues, 900), undefined);
  assert.deepEqual(resolveActiveCompanionCueAt(cues, 1000), { at_ms: 950, tab: 'notes' });
  assert.deepEqual(resolveActiveCompanionCueAt(cues, 1300), { at_ms: 1200, tab: 'links' });
  assert.deepEqual(resolveActiveCompanionCueAt(cues, 3000), { at_ms: 2500, chapter: 'ch2' });

  // Outgoing cut flush excludes the half-open end boundary (1000ms) while incoming start includes 3000ms
  const cutCues = [
    { at_ms: 995, tab: 'notes' },
    { at_ms: 1000, note: 'excluded-gap' },
    { at_ms: 3000, tab: 'links' },
  ];
  const cutTriggered = new Set();
  assert.deepEqual(
    collectCrossedCompanionCues(cutCues, 990, 1000, cutTriggered, false, true).map(c => c.cue.at_ms),
    [995],
  );
  assert.deepEqual(
    collectCrossedCompanionCues(cutCues, 3000, 3000, cutTriggered, true).map(c => c.cue.at_ms),
    [3000],
  );
  const cutIntervals = [{ startMs: 0, endMs: 1000 }, { startMs: 3000, endMs: 4000 }];
  assert.deepEqual(resolveActiveCompanionCueAt(cutCues, 2500, cutIntervals), { at_ms: 995, tab: 'notes' });
  assert.deepEqual(resolveActiveCompanionCueAt(cutCues, 3200, cutIntervals), { at_ms: 3000, tab: 'links' });
});

test('computeLayerStackOrder preserves fractional z, equal-z order, and keeps stage effects above high-z visuals', () => {
  const order = computeLayerStackOrder([
    { id: 'high', space: 'stage', z: 1000 },
    { id: 'frac-b', space: 'stage', z: 1.5 },
    { id: 'frac-a', space: 'stage', z: 1.2 },
    { id: 'tie-1', space: 'stage', z: 1.2 },
    { id: 'frame-hud', space: 'frame', z: 0.5 },
  ]);
  const zFracA = order.byId.get('frac-a');
  const zTie1 = order.byId.get('tie-1');
  const zFracB = order.byId.get('frac-b');
  const zHigh = order.byId.get('high');
  assert.ok(zFracA && zTie1 && zFracB && zHigh);
  assert.ok(Number.isInteger(zFracA.wrapperZ) && Number.isInteger(zFracB.wrapperZ));
  assert.ok(zFracA.wrapperZ < zFracA.effectZ);
  assert.ok(zFracA.effectZ < zTie1.wrapperZ);
  assert.ok(zTie1.effectZ < zFracB.wrapperZ);
  assert.ok(zFracB.effectZ < zHigh.wrapperZ);
  assert.ok(zHigh.effectZ < order.stageEffectsZ);
});

test('zero-volume and all-zero-gain speech clips do not duck music on root or nested timelines', () => {
  const track = { id: 'score', kind: 'music', src: 'bed.wav', duration_ms: 10000, volume: 1, ducking: { gain: 0.2, attack_ms: 100, release_ms: 200 } };
  const silentVol = { id: 's0', kind: 'speech', src: 's.wav', start_ms: 1000, end_ms: 3000, duration_ms: 2000, volume: 0 };
  const silentGain = {
    id: 'sg0',
    kind: 'speech',
    src: 's.wav',
    start_ms: 1000,
    end_ms: 3000,
    duration_ms: 2000,
    volume: 1,
    gain: [{ at_ms: 1000, value: 0 }, { at_ms: 3000, value: 0 }],
  };
  const audible = { id: 's1', kind: 'speech', src: 's.wav', start_ms: 1000, end_ms: 3000, duration_ms: 2000, volume: 0.8 };

  assert.equal(isAudibleSpeechClip(silentVol), false);
  assert.equal(isAudibleSpeechClip(silentGain), false);
  assert.equal(isAudibleSpeechClip(audible), true);

  // Root music ignores silent speech
  assert.equal(evaluateMusicClipGain(track, [silentVol, silentGain], 2000, 10000), 1);
  // Audible overlapping speech still ducks
  assert.ok(Math.abs(evaluateMusicClipGain(track, [silentVol, audible], 2000, 10000) - 0.2) < 1e-6);

  // Child projection matches root eligibility
  const layer = { start_ms: 0, end_ms: 10000, muted: false, volume: 1 };
  assert.deepEqual(projectChildSpeechWindows(layer, [silentVol, silentGain], 10000), []);
  assert.deepEqual(projectChildSpeechWindows(layer, [silentVol, audible], 10000), [{ start_ms: 1000, end_ms: 3000 }]);
});

test('evaluateVideoSegmentTime holds the nearest source boundary in segment gaps with tie going to previous end', () => {
  const segments = [
    { start_ms: 0, end_ms: 1000, trim_start_ms: 0, rate: 1 },
    { start_ms: 2000, end_ms: 3000, trim_start_ms: 7000, rate: 1 },
  ];
  // Closer to previous end (1000ms) -> holds 1000ms
  const nearPrev = evaluateVideoSegmentTime(segments, 0, 1200, true, 1, false, 1);
  assert.equal(nearPrev.active, false);
  assert.equal(nearPrev.timeMs, 1000);
  assert.equal('timeSec' in nearPrev, false);
  // Exact midpoint tie (1500ms) -> holds preceding end (1000ms)
  const midTie = evaluateVideoSegmentTime(segments, 0, 1500, true, 1, false, 1);
  assert.equal(midTie.timeMs, 1000);
  // Closer to next start (2000ms) -> holds 7000ms
  const nearNext = evaluateVideoSegmentTime(segments, 0, 1999, true, 1, false, 1);
  assert.equal(nearNext.active, false);
  assert.equal(nearNext.timeMs, 7000);
  // Nested sub-video clock inherits the same nearest-boundary hold
  const subHold = evaluateSubVideoClock({ start_ms: 0, end_ms: 4000, segments }, 1999, true, 1, 10000);
  assert.equal(subHold.active, false);
  assert.equal(subHold.timeMs, 7000);
});

test('prepareTimeline registers DOM measurement targets for cursor samples', () => {
  const m = manifest({
    duration_ms: 4000,
    visuals: [{ id: 'app', kind: 'html', src: 'app.html', start_ms: 0, end_ms: 4000 }],
    effects: [
      {
        id: 'tour',
        kind: 'cursor',
        visual: 'app',
        start_ms: 0,
        end_ms: 3000,
        samples: [
          { at_ms: 0, x: 0.1, y: 0.1 },
          { at_ms: 1000, target: { selector: '#deploy-btn' }, click: true },
          { at_ms: 2000, target: { box: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 } } },
          { at_ms: 2200, target: { text: 'Status', occurrence: 0 }, click: true, click_duration_ms: 350 },
        ],
      },
    ],
  });
  const tl = prepareTimeline(m);
  const targets = tl.measureTargetsByVisual.get('app') ?? [];
  assert.deepEqual(
    targets.map(t => ({ id: t.id, selector: t.target.selector, text: t.target.text })),
    [
      { id: 'tour:sample:1', selector: '#deploy-btn', text: undefined },
      { id: 'tour:sample:3', selector: undefined, text: 'Status' },
    ],
  );
});

test('cursor sampling and arrow draw_ms/flow helpers are deterministic across seeks', () => {
  const samples = [
    { at_ms: 100, x: 0.2, y: 0.4 },
    { at_ms: 500, x: 0.6, y: 0.8 },
  ];
  assert.deepEqual(sampleCursorPosition(samples, 0), { x: 0.2, y: 0.4 });
  const midCursor = sampleCursorPosition(samples, 300);
  assert.ok(midCursor && Math.abs(midCursor.x - 0.4) < 1e-9 && Math.abs(midCursor.y - 0.6) < 1e-9);
  assert.deepEqual(sampleCursorPosition(samples, 900), { x: 0.6, y: 0.8 });

  const instantArrow = {
    id: 'a0', kind: 'arrow', start_ms: 1000, end_ms: 3000, in_ms: 0, out_ms: 0,
    from: { x: 0.1, y: 0.5 }, to: { x: 0.9, y: 0.5 }, color: '#ffffff', opacity: 1, width: 3,
    draw_ms: 0,
  };
  assert.equal(evaluateArrowDrawProgress(instantArrow, 1000), 1);
  assert.notEqual(computeStaticEffectsKey([instantArrow], 1000, 1280, 720, 1), null);

  const drawnArrow = { ...instantArrow, id: 'a1', draw_ms: 600 };
  assert.equal(evaluateArrowDrawProgress(drawnArrow, 1000), 0);
  const midProg = evaluateArrowDrawProgress(drawnArrow, 1300);
  assert.ok(midProg > 0.5 && midProg < 1, `Expected ease-out progress > 0.5, got ${midProg}`);
  assert.equal(evaluateArrowDrawProgress(drawnArrow, 1600), 1);
  assert.equal(computeStaticEffectsKey([drawnArrow], 1300, 1280, 720, 1), null);
  assert.notEqual(computeStaticEffectsKey([drawnArrow], 1700, 1280, 720, 1), null);

  const flowArrow = { ...instantArrow, id: 'a2', flow: { style: 'dots', speed: 1, count: 3 } };
  assert.equal(computeStaticEffectsKey([flowArrow], 2000, 1280, 720, 1), null);
  assert.deepEqual(
    evaluateArrowFlowPackets(3, 1, 1500, 1000, 1).map(u => Number(u.toFixed(4))),
    [0.5, 0.8333, 0.1667],
  );
  // Packets beyond current draw progress are withheld
  assert.deepEqual(
    evaluateArrowFlowPackets(3, 1, 1500, 1000, 0.4).map(u => Number(u.toFixed(4))),
    [0.1667],
  );
});

test('outline draw_ms, callout stage clamping, and zero-flash redact resolution are deterministic', () => {
  // 1. Timeline registers DOM targets for outline, callout, and redact
  const m = manifest({
    duration_ms: 4000,
    visuals: [{ id: 'app', kind: 'html', src: 'app.html', start_ms: 0, end_ms: 4000 }],
    effects: [
      { id: 'ol', kind: 'outline', visual: 'app', start_ms: 0, end_ms: 2000, target: { selector: '#card' }, color: '#38bdf8', opacity: 1, width: 3, draw_ms: 400 },
      { id: 'co', kind: 'callout', visual: 'app', start_ms: 0, end_ms: 2000, target: { selector: '#btn' }, title: 'Step 1' },
      { id: 'rd', kind: 'redact', visual: 'app', start_ms: 0, end_ms: 2000, targets: [{ selector: '.secret', box: { x: 0.1, y: 0.2, width: 0.2, height: 0.05 } }] },
    ],
  });
  const tl = prepareTimeline(m);
  const targets = tl.measureTargetsByVisual.get('app') ?? [];
  assert.deepEqual(
    targets.map(t => t.id),
    ['ol', 'co', 'rd:0'],
  );

  // 2. Outline draw progress, dashed reveal suppression, & static cache key
  const ol = { ...m.effects[0], in_ms: 0, out_ms: 0 };
  assert.equal(evaluateOutlineDrawProgress(ol, 0), 0);
  const midOl = evaluateOutlineDrawProgress(ol, 200);
  assert.ok(midOl > 0.5 && midOl < 1);
  assert.equal(evaluateOutlineDrawProgress(ol, 400), 1);
  assert.equal(computeStaticEffectsKey([ol], 200, 1280, 720, 1), null);
  assert.notEqual(computeStaticEffectsKey([ol], 500, 1280, 720, 1), null);

  // Dashed reveal ending inside a gap must still suppress the full unrevealed perimeter
  const trailingGap = buildDashedRevealPattern(13.5, 9, 20, 1000);
  assert.equal(trailingGap.length % 2, 0);
  assert.equal(trailingGap[0], 13.5);
  assert.ok(trailingGap[1] >= 1000, `Expected trailing gap >= perimeter (1000), got ${trailingGap[1]}`);
  const trailingDash = buildDashedRevealPattern(13.5, 9, 10, 1000);
  assert.deepEqual(trailingDash, [10, 1000]);

  // 3. Callout flips & clamps inside bounds near corners
  const topEdge = computeCalloutLayout(640, 20, 260, 90, 1280, 720, 'top', 24, 12);
  assert.equal(topEdge.side, 'bottom', 'Top-edge callout should flip to bottom');
  assert.ok(topEdge.y >= 12 && topEdge.y + topEdge.height <= 708);
  const rightCorner = computeCalloutLayout(1260, 40, 260, 90, 1280, 720, 'auto', 24, 12);
  assert.ok(rightCorner.x >= 12 && rightCorner.x + rightCorner.width <= 1268);
  assert.ok(rightCorner.y >= 12 && rightCorner.y + rightCorner.height <= 708);

  // 4. Redact zero-flash fail-safe: applies fallback box immediately at start_ms (opacity=1) and upgrades to measured geometry
  const rd = m.effects[2];
  const fallbackRects = resolveRedactRects([rd], 0, () => undefined);
  assert.equal(fallbackRects.length, 1);
  assert.equal(fallbackRects[0].opacity, 1);
  assert.ok(Math.abs(fallbackRects[0].x - (0.1 - 0.004)) < 1e-9);

  const measuredRects = resolveRedactRects([rd], 0, id =>
    id === 'rd:0' ? { box: { x: 0.5, y: 0.6, width: 0.2, height: 0.05 } } : undefined,
  );
  assert.equal(measuredRects.length, 1);
  assert.ok(Math.abs(measuredRects[0].x - (0.5 - 0.004)) < 1e-9);
  assert.equal(resolveRedactRects([rd], 2000, () => undefined).length, 0);
});

test('keys step resolution, dimension labels, and loupe/dimension target registration are deterministic', () => {
  const m = manifest({
    duration_ms: 4000,
    visuals: [{ id: 'app', kind: 'html', src: 'app.html', start_ms: 0, end_ms: 4000 }],
    effects: [
      {
        id: 'k1',
        kind: 'keys',
        visual: 'app',
        start_ms: 0,
        end_ms: 2000,
        in_ms: 0,
        out_ms: 0,
        target: { selector: '#cmd' },
        keys: ['Cmd', 'K'],
        label: 'Search',
      },
      {
        id: 'd1',
        kind: 'dimension',
        visual: 'app',
        start_ms: 0,
        end_ms: 2000,
        in_ms: 0,
        out_ms: 0,
        from: { target: { selector: '#left' }, anchor: 'right' },
        to: { target: { selector: '#right' }, anchor: 'left' },
        color: '#38bdf8',
      },
      {
        id: 'l1',
        kind: 'loupe',
        visual: 'app',
        start_ms: 0,
        end_ms: 2000,
        in_ms: 0,
        out_ms: 0,
        points: [{ target: { selector: '#node-a' } }, { target: { selector: '#node-b' } }],
        zoom: 2.5,
      },
    ],
  });
  const tl = prepareTimeline(m);
  const targets = tl.measureTargetsByVisual.get('app') ?? [];
  assert.deepEqual(
    targets.map(t => t.id),
    ['k1', 'd1:from', 'd1:to', 'l1:pt:0', 'l1:pt:1'],
  );

  // Single chord press progress + static key
  const singleStart = resolveActiveKeysStep(m.effects[0], 70);
  assert.deepEqual(singleStart?.keys, ['Cmd', 'K']);
  assert.ok(singleStart && Math.abs(singleStart.pressProgress - 0.5) < 1e-9);
  assert.equal(computeStaticEffectsKey([m.effects[0]], 70, 1280, 720, 1), null);
  assert.notEqual(computeStaticEffectsKey([m.effects[0]], 300, 1280, 720, 1), null);

  // Implicit-time multi-step sequence splits evenly across [start_ms, end_ms)
  const seq = {
    start_ms: 1000,
    end_ms: 3000,
    label: 'Navigate',
    steps: [{ keys: ['g'] }, { keys: ['d'], label: 'Go to definition' }],
  };
  const s0 = resolveActiveKeysStep(seq, 1200);
  assert.equal(s0?.stepIndex, 0);
  assert.deepEqual(s0?.keys, ['g']);
  assert.equal(s0?.label, 'Navigate');
  const s1 = resolveActiveKeysStep(seq, 2070);
  assert.equal(s1?.stepIndex, 1);
  assert.deepEqual(s1?.keys, ['d']);
  assert.equal(s1?.label, 'Go to definition');
  assert.ok(Math.abs((s1?.pressProgress ?? 0) - 0.5) < 1e-9);

  // Dimension label formatting
  assert.equal(formatDimensionLabel(192.4, 0.15, undefined, 'px'), '192px');
  assert.equal(formatDimensionLabel(192.4, 0.15, undefined, 'percent'), '15%');
  assert.equal(formatDimensionLabel(192.4, 0.125, undefined, 'percent'), '12.5%');
  assert.equal(formatDimensionLabel(192.4, 0.15, '--space-4', 'px'), '--space-4');

  // Dimension is static once settled; loupe stays dynamic
  assert.notEqual(computeStaticEffectsKey([m.effects[1]], 500, 1280, 720, 1), null);
  assert.equal(computeStaticEffectsKey([m.effects[2]], 500, 1280, 720, 1), null);

  // Delayed single-step keys effect stays hidden before at_ms and invalidates cache during its press window
  const delayedKeys = {
    id: 'kd',
    kind: 'keys',
    start_ms: 1000,
    end_ms: 2500,
    in_ms: 0,
    out_ms: 0,
    steps: [{ at_ms: 1500, keys: ['K'] }],
  };
  assert.equal(resolveActiveKeysStep(delayedKeys, 1200), undefined);
  assert.equal(computeStaticEffectsKey([delayedKeys], 1550, 1280, 720, 1), null);
  assert.notEqual(computeStaticEffectsKey([delayedKeys], 1700, 1280, 720, 1), null);

  // Loupe draw rect mapping respects object-fit: contain, sub-stage visualBox, and edge clamping
  const containSquare = computeLoupeDrawRects(
    1280,
    720,
    { x: 0.5, y: 0.5 },
    { x: 540, y: 260, width: 200, height: 200 },
    2,
    { naturalWidth: 500, naturalHeight: 500, visualBox: { x: 0, y: 0, width: 1, height: 1 }, fit: 'contain' },
  );
  assert.ok(containSquare);
  // Square image fitted to 720px height -> 100px canvas sample = 100*(500/720) source px on BOTH axes (no distortion)
  assert.ok(Math.abs(containSquare.sw - containSquare.sh) < 1e-6);
  assert.ok(Math.abs(containSquare.sx + containSquare.sw / 2 - 250) < 1e-6);

  const edgeClamped = computeLoupeDrawRects(
    1280,
    720,
    { x: 0.01, y: 0.5 },
    { x: 0, y: 260, width: 200, height: 200 },
    2,
    { naturalWidth: 1280, naturalHeight: 720, visualBox: { x: 0, y: 0, width: 1, height: 1 }, fit: 'fill' },
  );
  assert.ok(edgeClamped);
  assert.equal(edgeClamped.sx, 0, 'Source crop must clamp to >= 0 at left edge');
  assert.ok(edgeClamped.dx > 0, 'Destination x must shift proportionally when source crop is clamped');

  // Intrinsic UV crop-then-fit order matches stage.ts: 2000x1000 image cropped to {0,0,0.5,1} is 1000x1000 (1:1),
  // which fills 1000x1000 box under contain with zero letterboxing -> focal (0.25, 0.375) samples source (250, 375)
  const cropThenFit = computeLoupeDrawRects(
    1000,
    1000,
    { x: 0.25, y: 0.375 },
    { x: 400, y: 400, width: 200, height: 200 },
    2,
    {
      naturalWidth: 2000,
      naturalHeight: 1000,
      visualBox: { x: 0, y: 0, width: 1, height: 1 },
      fit: 'contain',
      crop: { x: 0, y: 0, width: 0.5, height: 1 },
    },
  );
  assert.ok(cropThenFit);
  assert.ok(Math.abs(cropThenFit.sx + cropThenFit.sw / 2 - 250) < 1e-6, `Expected center sx=250, got ${cropThenFit.sx + cropThenFit.sw / 2}`);
  assert.ok(Math.abs(cropThenFit.sy + cropThenFit.sh / 2 - 375) < 1e-6, `Expected center sy=375, got ${cropThenFit.sy + cropThenFit.sh / 2}`);
  assert.ok(Math.abs(cropThenFit.sh - 100) < 1e-6, `Expected sh=100, got ${cropThenFit.sh}`);

  // Stage-level loupe with visual motion offset, scale=2, and rotationDeg=90
  const invRot = invertVisualPoint(
    { x: 0.7, y: 0.5 },
    1000,
    1000,
    { x: 0.1, y: 0, width: 1, height: 1 },
    2,
    90,
  );
  assert.ok(invRot);
  // Center is (0.6, 0.5); +100px right rotated by -90deg -> (0, -100px) / scale 2 = (0, -50px) -> local (0.5, 0.45)
  assert.ok(Math.abs(invRot.localX - 0.5) < 1e-6);
  assert.ok(Math.abs(invRot.localY - 0.45) < 1e-6);

  const scaledLoupe = computeLoupeDrawRects(
    1000,
    1000,
    { x: 0.6, y: 0.5 },
    { x: 400, y: 400, width: 200, height: 200 },
    2,
    {
      naturalWidth: 1000,
      naturalHeight: 1000,
      visualBox: { x: 0.1, y: 0, width: 1, height: 1 },
      fit: 'fill',
      scale: 2,
      rotationDeg: 0,
    },
  );
  assert.ok(scaledLoupe);
  // 200px lens at zoom=2 over scale=2 visual samples 200/(2*2) = 50 source px centered at (500, 500)
  assert.ok(Math.abs(scaledLoupe.sw - 50) < 1e-6);
  assert.ok(Math.abs(scaledLoupe.sx + scaledLoupe.sw / 2 - 500) < 1e-6);
});

test('projectBoxThroughVisualState projects camera.visual targets through offset, scale, and rotationDeg', () => {
  // Visual centered at (0.5, 0.5), size 0.4x0.4 on a 1:1 stage, scaled 2x and rotated 90deg CW
  // Visual-local box x=[0.5, 1.0], y=[0.25, 0.75] -> local center (0.75, 0.5) is +0.1 right of visual center.
  // After scale=2 -> +0.2 right; after 90deg CW -> +0.2 down => stage center (0.5, 0.7),
  // local size 0.2x0.2 scaled 2x = 0.4x0.4 => x=[0.3, 0.7], y=[0.5, 0.9]
  const vs = {
    box: { x: 0.25, y: 0.25, width: 0.4, height: 0.4 },
    offsetX: 0.05,
    offsetY: 0.05,
    scale: 2,
    rotationDeg: 90,
  };
  const projSquare = projectBoxThroughVisualState({ x: 0.5, y: 0.25, width: 0.5, height: 0.5 }, vs, 1);
  assert.ok(Math.abs(projSquare.x - 0.3) < 1e-6);
  assert.ok(Math.abs(projSquare.y - 0.5) < 1e-6);
  assert.ok(Math.abs(projSquare.width - 0.4) < 1e-6);
  assert.ok(Math.abs(projSquare.height - 0.4) < 1e-6);

  // Non-square 16:9 stage: 45deg rotation produces a tight axis-aligned bounding box around the 4 rotated corners
  const aspect = 16 / 9;
  const proj45 = projectBoxThroughVisualState(
    { x: 0, y: 0, width: 1, height: 1 },
    { box: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 }, offsetX: 0, offsetY: 0, scale: 1.5, rotationDeg: 45 },
    aspect,
  );
  const expectedHalfPxX = (0.1 * 1.5 * aspect * Math.SQRT1_2 + 0.1 * 1.5 * Math.SQRT1_2) / aspect;
  const expectedHalfY = 0.1 * 1.5 * aspect * Math.SQRT1_2 + 0.1 * 1.5 * Math.SQRT1_2;
  assert.ok(Math.abs(proj45.x + proj45.width / 2 - 0.5) < 1e-6);
  assert.ok(Math.abs(proj45.y + proj45.height / 2 - 0.5) < 1e-6);
  assert.ok(Math.abs(proj45.width - expectedHalfPxX * 2) < 1e-6);
  assert.ok(Math.abs(proj45.height - expectedHalfY * 2) < 1e-6);
});

test('computeCroppedMediaLayout slices intrinsic source UV coordinates prior to fit', () => {
  // 1000x1000 square source cropped to 1000x500 (2:1 landscape) inside a 1600x900 (16:9) box under contain:
  // must fit to full 1600x800 centered vertically (y=50), never letterboxing horizontally!
  const layout = computeCroppedMediaLayout(1600, 900, 1000, 1000, 'contain', { x: 0, y: 0.25, width: 1, height: 0.5 });
  assert.ok(Math.abs(layout.cropBoxX - 0) < 1e-6);
  assert.ok(Math.abs(layout.cropBoxY - 50) < 1e-6);
  assert.ok(Math.abs(layout.cropBoxW - 1600) < 1e-6);
  assert.ok(Math.abs(layout.cropBoxH - 800) < 1e-6);
  assert.ok(Math.abs(layout.mediaW - 1600) < 1e-6);
  assert.ok(Math.abs(layout.mediaH - 1600) < 1e-6);
  assert.ok(Math.abs(layout.mediaX - 0) < 1e-6);
  assert.ok(Math.abs(layout.mediaY - (-400)) < 1e-6);

  // 1600x900 source cropped to 800x900 (8:9 portrait) inside 1600x900 box under contain:
  // cropBox is 800x900 centered at x=400; full 1600x900 media shifted left by -400 inside cropBox
  const narrow = computeCroppedMediaLayout(1600, 900, 1600, 900, 'contain', { x: 0.25, y: 0, width: 0.5, height: 1 });
  assert.ok(Math.abs(narrow.cropBoxX - 400) < 1e-6);
  assert.ok(Math.abs(narrow.cropBoxW - 800) < 1e-6);
  assert.ok(Math.abs(narrow.cropBoxH - 900) < 1e-6);
  assert.ok(Math.abs(narrow.mediaX - (-400)) < 1e-6);
});

test('1080p-reference baseline scales uniformly across 1080p, 4K, 360p, and 9:16 portrait viewports', () => {
  assert.deepEqual(defaultViewport, { width: 1920, height: 1080 });
  assert.equal(stageReferenceScale(1920, 1080), 1);
  assert.equal(stageReferenceScale(1080, 1920), 1);
  assert.equal(stageReferenceScale(3840, 2160), 2);
  assert.ok(Math.abs(stageReferenceScale(640, 360) - 1 / 3) < 1e-6);

  // Blur transition defaults to 24 in 1080p-reference px and corner_radius is unclamped >= 0
  const layer = {
    id: 'blur-card',
    start_ms: 0,
    end_ms: 2000,
    corner_radius: 48,
    enter: { kind: 'blur', duration_ms: 400 },
    exit: { kind: 'blur', duration_ms: 400 },
  };
  const atStart = evaluateVisualState(layer, 0);
  assert.equal(atStart.cornerRadius, 48);
  assert.equal(atStart.blur, 24);
  const atEnd = evaluateVisualState(layer, 2000);
  assert.equal(atEnd.blur, 24);
  assert.equal(atEnd.opacity, 0);
});

test('terminal hold keeps items ending at endBoundary active at exact t = endBoundary without -1ms freeze', () => {
  // Exact endBoundary hold includes [0, 2000) and [1000, 2000) at t=2000, excludes [0, 1500) and [2000, 4000)
  assert.equal(isIntervalActive(0, 2000, 2000, 2000), true);
  assert.equal(isIntervalActive(1000, 2000, 2000, 2000), true);
  assert.equal(isIntervalActive(0, 1500, 2000, 2000), false);
  assert.equal(isIntervalActive(2000, 4000, 2000, 2000), false);
  // Fractional sub-ms duration works cleanly
  assert.equal(isIntervalActive(0, 0.5, 0.5, 0.5), true);

  // Camera move ending at endBoundary remains active at exact endBoundary
  const cam = evaluateCamera(
    [{ id: 'c1', start_ms: 0, end_ms: 2000, target: { box: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }, padding: { x: 0, y: 0 } }],
    2000,
    m => m.target.box,
    2000,
  );
  assert.equal(cam.scale, 2);

  // Redact with out_ms=0 holds at exact endBoundary; chapter ending at cut endBoundary remains active
  const rd = {
    id: 'r1',
    kind: 'redact',
    start_ms: 0,
    end_ms: 2000,
    targets: [{ box: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 } }],
    mode: 'pattern',
  };
  assert.equal(resolveRedactRects([rd], 2000, () => undefined).length, 0);
  assert.equal(resolveRedactRects([rd], 2000, () => undefined, 2000).length, 1);
  assert.equal(resolveRedactRects([rd], 2000, () => undefined, 2000)[0].cornerRadius, 9);

  const chs = [chapter('ch1', 0, 2000), chapter('ch2', 2000, 4000)];
  assert.equal(findContainingChapterAt(chs, 2000, 2000)?.id, 'ch1');
  assert.equal(findContainingChapterAt(chs, 2000)?.id, 'ch2');

  // Contiguous video and sub-video playback segments meeting at cut endBoundary hold preceding segment's exact endpoint
  const contiguousSegs = [
    { start_ms: 0, end_ms: 1000, trim_start_ms: 0, rate: 1 },
    { start_ms: 1000, end_ms: 2000, trim_start_ms: 10000, rate: 1 },
  ];
  const segWithoutHold = evaluateVideoSegmentTime(contiguousSegs, 0, 1000, false, 1, false, 1);
  assert.equal(segWithoutHold.timeMs, 10000);
  const segAtCutEnd = evaluateVideoSegmentTime(contiguousSegs, 0, 1000, false, 1, false, 1, 1000);
  assert.equal(segAtCutEnd.active, true);
  assert.equal(segAtCutEnd.timeMs, 1000);

  const subAtCutEnd = evaluateSubVideoClock(
    { start_ms: 0, end_ms: 2000, segments: contiguousSegs },
    1000,
    false,
    1,
    15000,
    undefined,
    1000,
  );
  assert.equal(subAtCutEnd.timeMs, 1000);

  // Child with its own multi-segment cut also holds the preceding cut interval endpoint when parent holds at that boundary
  const childCutIntervals = [{ startMs: 0, endMs: 1000 }, { startMs: 3000, endMs: 4000 }];
  const subChildCutWithoutHold = evaluateSubVideoClock(
    { start_ms: 0, end_ms: 2000 },
    1000,
    false,
    1,
    5000,
    childCutIntervals,
  );
  assert.equal(subChildCutWithoutHold.timeMs, 3000);
  const subChildCutAtParentHold = evaluateSubVideoClock(
    { start_ms: 0, end_ms: 2000 },
    1000,
    false,
    1,
    5000,
    childCutIntervals,
    1000,
  );
  assert.equal(subChildCutAtParentHold.timeMs, 1000);
  assert.equal(subChildCutAtParentHold.active, true);
});

test('excluded cut intervals clip speech windows and prevent ghost music ducking near cut boundaries', () => {
  const cutIntervals = [
    { startMs: 0, endMs: 1000 },
    { startMs: 4000, endMs: 8000 },
  ];
  const musicClip = {
    id: 'score',
    kind: 'music',
    src: 'bed.wav',
    duration_ms: 8000,
    volume: 1,
    ducking: { gain: 0.2, attack_ms: 250, release_ms: 500 },
  };
  const excludedSpeech = { id: 'sp-skip', kind: 'speech', src: 'skip.wav', start_ms: 1000, end_ms: 4000, duration_ms: 3000 };
  const spanningSpeech = { id: 'sp-span', kind: 'speech', src: 'span.wav', start_ms: 3500, end_ms: 5000, duration_ms: 1500 };
  const nestedExcludedSpeech = [{ start_ms: 1050, end_ms: 3950 }];

  // Clipping removes speech strictly inside skipped cut intervals and trims spanning speech to included slices
  assert.deepEqual(clipSpeechWindowsToCut([{ start_ms: 1000, end_ms: 4000 }], cutIntervals), []);
  assert.deepEqual(
    clipSpeechWindowsToCut([{ start_ms: 3500, end_ms: 5000 }], cutIntervals),
    [{ start_ms: 4000, end_ms: 5000 }],
  );

  // Without a cut, skipped speech ducks at 900ms (attack) and 4100ms (release)
  assert.ok(evaluateMusicClipGain(musicClip, [excludedSpeech], 900, 8000) < 0.8);
  assert.ok(evaluateMusicClipGain(musicClip, [excludedSpeech], 4100, 8000) < 0.5);

  // With the active cut, neither own speech nor projected nested child speech in [1000, 4000) ducks near boundaries
  assert.equal(evaluateMusicClipGain(musicClip, [excludedSpeech], 900, 8000, nestedExcludedSpeech, cutIntervals), 1);
  assert.equal(evaluateMusicClipGain(musicClip, [excludedSpeech], 4100, 8000, nestedExcludedSpeech, cutIntervals), 1);

  // Prepared timeline music gain respects active cut intervals identically
  const tl = prepareTimeline(
    manifest({
      duration_ms: 8000,
      audio: [musicClip, excludedSpeech, spanningSpeech],
    }),
    new URL('http://127.0.0.1/webvideo.json'),
  );
  const preparedMusic = tl.audioClips.find(c => c.isMusic);
  assert.ok(preparedMusic);
  // Before cut gap (900ms): no ghost attack from excludedSpeech [1000, 4000)
  assert.equal(evaluatePreparedMusicClipGain(tl, preparedMusic, 900, nestedExcludedSpeech, cutIntervals), 1);
  // Inside included portion of spanningSpeech [4000, 5000): still ducks to 0.2
  assert.ok(Math.abs(evaluatePreparedMusicClipGain(tl, preparedMusic, 4200, nestedExcludedSpeech, cutIntervals) - 0.2) < 1e-6);
  // After spanningSpeech release (> 5500ms): returns to full gain
  assert.equal(evaluatePreparedMusicClipGain(tl, preparedMusic, 5600, nestedExcludedSpeech, cutIntervals), 1);
});
