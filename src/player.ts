import type {
  WebVideoCaptionCue,
  WebVideoCaptionTrack,
  WebVideoChapter,
  WebVideoCut,
  WebVideoManifest,
  WebVideoPlayerState,
} from './contracts.js';
import { isWebVideoManifest, validateWebVideoManifest } from './contracts.js';
import {
  canonicalManifestUrl,
  clamp,
  collectCrossedCompanionCues,
  cutToSourceTime,
  firstIncludedTimeForChapter,
  getChapterIndex,
  getCutIntervalContaining,
  getCutTotalDuration,
  isIntervalActive,
  isTimeInCutIntervals,
  resolveActiveCompanionCueAt,
  resolveCutIntervals,
  snapSourceTimeToCut,
  sourceToCutTime,
  validateVisualParentGraph,
  type CutInterval,
} from './motion.js';
import { renderOfflineAudioMix } from './audio-bounce.js';
import { parseWebVtt } from './vtt.js';
import { createWebVideoStage, type StagePauseReason, type TriggeredPausesSnapshot, type WebVideoStage } from './stage.js';
import { createPerfHud, type PerfHudContext } from './perf-hud.js';
import { findContainingChapterAt, prepareTimeline } from './timeline.js';
import { asDomElement, isAllowedMessageOrigin, isEditableOrModalEvent, parseExpectedOrigin, parseHostCommand } from './bridge.js';
import { companionCss, copyText, formatTimeMs, mountCompanionPanel, mountScrubber, type CompanionController, type CompanionInteractionPoint, type CompanionTab, type ScrubberController, type ScrubberPauseMarker } from './companion.js';
import { findDisallowedManifestResource, normalizeHexColor, parsePlaybackQuery, resolveHttpUrl, safeHref } from './urls.js';
import { buildShareUrl, isLoopbackUrl, renderQrSvg } from './share.js';

const ICONS = {
  play: 'M6 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  prev: 'M5 5v14M19 5L8 12l11 7z',
  next: 'M19 5v14M5 5l11 7-11 7z',
  sound: 'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8M19 5q7 7 0 14',
  muted: 'M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6',
  music: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-2-2.83M21 16a3 3 0 1 1-2-2.83',
  cc: 'M2 5h20v14H2zM10 10H7v4h3m7-4h-3v4h3',
  panel: 'M3 4h18v16H3zM14 4v16M17 8h1m-1 4h1',
  full: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  stageFull: 'M3 7V4h3m12 0h3v3m0 10v3h-3M6 20H3v-3M7 8h10v8H7z',
  exitFull: 'M9 4v5H4m16 0h-5V4m0 16v-5h5M4 15h5v5',
  share: 'M4 13v6a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6M16 6l-4-4-4 4M12 2v13',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16v-4M12 8h.01',
  settings: 'M4 7h6m4 0h6M4 17h10m4 0h2M10 5h4v4h-4zM14 15h4v4h-4z',
};

function iconSvg(name: keyof typeof ICONS): string {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="${ICONS[name]}"/></svg>`;
}

const BRAND_LOGO_SVG = '<svg class="wv-brand-mark" viewBox="0 0 160 100" width="16" height="10" aria-hidden="true"><path class="wv-brand-brackets" d="M2 50 43 9 56 22 28 50 56 78 43 91Z M158 50 117 9 104 22 132 50 104 78 117 91Z"/><path fill="#00A572" d="M64 19 115 50 64 81Z"/></svg>';

const playerCss = `
:root { --wv-surface:#151d28; --wv-ink:#f1f5f9; --wv-ink-muted:color-mix(in srgb,var(--wv-ink) 74%,transparent); --wv-canvas:#0b0f19; --wv-line:#8996aa42; --wv-accent:#60a5fa; --wv-accent-ink:#0b0f19; --wv-footer-scrim:linear-gradient(to top,rgba(6,10,18,0.72) 0%,rgba(6,10,18,0.34) 62%,transparent 100%); --wv-font:system-ui,-apple-system,sans-serif; --wv-radius-sm:8px; --wv-radius-md:12px; --wv-radius-pill:999px; --wv-border-width:1px; --wv-shadow-sm:0 8px 20px rgba(0,0,0,0.35); --wv-shadow-md:0 12px 36px rgba(0,0,0,0.45); --wv-panel-width:clamp(300px,34vw,380px); --wv-interaction-surface:color-mix(in srgb,var(--wv-surface) 94%,transparent); --wv-interaction-surface-subtle:color-mix(in srgb,var(--wv-ink) 8%,var(--wv-surface)); --wv-interaction-surface-hover:color-mix(in srgb,var(--wv-ink) 14%,var(--wv-surface)); --wv-interaction-ink:var(--wv-ink); --wv-interaction-ink-muted:var(--wv-ink-muted); --wv-interaction-accent:var(--wv-accent); --wv-interaction-accent-ink:var(--wv-accent-ink); --wv-interaction-border:color-mix(in srgb,var(--wv-line) 100%,var(--wv-ink) 12%); --wv-interaction-border-width:var(--wv-border-width); --wv-interaction-font:var(--wv-font); --wv-interaction-radius:var(--wv-radius-md); --wv-interaction-control-radius:var(--wv-radius-sm); --wv-interaction-pill-radius:var(--wv-radius-pill); --wv-interaction-shadow:var(--wv-shadow-md), 0 0 0 1px rgba(0,0,0,0.24); --wv-interaction-shadow-sm:var(--wv-shadow-sm), 0 0 0 1px rgba(0,0,0,0.18); --wv-interaction-focus-ring:var(--wv-interaction-accent); --wv-interaction-padding:12px 14px; --wv-interaction-gap:8px }
:root[data-theme=light] { color-scheme:light; --wv-surface:#ffffff; --wv-ink:#152234; --wv-canvas:#e6ecf2; --wv-line:#64748b38; --wv-shadow-sm:0 8px 20px rgba(15,23,42,0.16); --wv-shadow-md:0 12px 32px rgba(15,23,42,0.22); --wv-interaction-surface:color-mix(in srgb,var(--wv-surface) 95%,transparent); --wv-interaction-surface-subtle:color-mix(in srgb,var(--wv-ink) 6%,var(--wv-surface)); --wv-interaction-surface-hover:color-mix(in srgb,var(--wv-ink) 11%,var(--wv-surface)); --wv-interaction-border:color-mix(in srgb,var(--wv-line) 100%,var(--wv-ink) 10%); --wv-interaction-shadow:var(--wv-shadow-md), 0 0 0 1px rgba(15,23,42,0.08); --wv-interaction-shadow-sm:var(--wv-shadow-sm), 0 0 0 1px rgba(15,23,42,0.08) }
* { box-sizing:border-box }
html, body { margin:0; width:100%; height:100%; overflow:hidden; background:#0b0f19; color:var(--wv-ink); font-family:var(--wv-font) }
html.wv-transparent, .wv-transparent body, .wv-transparent #wv-workspace, .wv-transparent #wv-stage-col, .wv-transparent #wv-stage-wrap { background:transparent }
#webvideo-root { position:relative; width:100%; height:100%; display:grid; grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr) }
html.wv-mobile-browser, html.wv-mobile-browser body { height:auto; min-height:calc(100vh + 64px); min-height:calc(100lvh + 64px); overflow-x:hidden; overflow-y:auto; overscroll-behavior-y:none }
html.wv-mobile-browser #webvideo-root { position:fixed; inset:0; width:100%; height:100vh; height:100dvh }
html.wv-pseudo-fs:not(.wv-mobile-browser), html.wv-pseudo-fs:not(.wv-mobile-browser) body { overflow:hidden; overscroll-behavior:none }
#webvideo-root.wv-pseudo-fullscreen { position:fixed; inset:0; width:100%; height:100%; height:100dvh; z-index:2147483647; background:#0b0f19 }
#wv-lvh-probe { position:fixed; top:0; left:0; width:0; height:100vh; height:100lvh; pointer-events:none; visibility:hidden }
#wv-fs-swipe-hint { position:absolute; top:max(14px,calc(env(safe-area-inset-top,0px) + 10px)); left:50%; transform:translateX(-50%); z-index:69; display:inline-flex; align-items:center; gap:7px; max-width:calc(100% - 136px); padding:8px 14px; border:var(--wv-interaction-border-width) solid var(--wv-interaction-border); border-radius:var(--wv-interaction-pill-radius); color:var(--wv-interaction-ink); background:var(--wv-interaction-surface); box-shadow:var(--wv-interaction-shadow-sm); backdrop-filter:blur(8px); font:600 12px/1.25 var(--wv-interaction-font); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; pointer-events:none; opacity:0; transition:opacity .22s ease }
#wv-fs-swipe-hint.wv-visible { opacity:1 }
#wv-fs-swipe-hint[hidden] { display:none }
#wv-fs-swipe-hint svg { width:15px; height:15px; flex:none; color:var(--wv-interaction-accent); animation:wv-swipe-nudge 1.1s ease-in-out infinite }
@keyframes wv-swipe-nudge { 0%,100% { transform:translateY(2px) } 50% { transform:translateY(-2px) } }
@media (prefers-reduced-motion:reduce) { #wv-fs-swipe-hint svg { animation:none } }
#wv-fs-exit { display:none }
#webvideo-root.wv-pseudo-fullscreen #wv-fs-exit { display:grid; place-items:center; position:absolute; top:max(12px,calc(env(safe-area-inset-top,0px) + 8px)); right:max(12px,calc(env(safe-area-inset-right,0px) + 8px)); z-index:70; width:44px; height:44px; padding:0; border:var(--wv-interaction-border-width) solid var(--wv-interaction-border); border-radius:var(--wv-interaction-pill-radius); color:var(--wv-interaction-ink); background:var(--wv-interaction-surface); box-shadow:var(--wv-interaction-shadow-sm); backdrop-filter:blur(8px); cursor:pointer; transition:opacity .25s ease }
#webvideo-root.wv-pseudo-fullscreen.wv-idle #wv-fs-exit { opacity:0; pointer-events:none }
#webvideo-root.wv-pseudo-fullscreen #wv-fs-exit:focus-visible { outline:2px solid var(--wv-interaction-focus-ring); outline-offset:2px }
#wv-fs-exit svg { width:20px; height:20px }
#wv-workspace { position:relative; display:grid; grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr); min-height:0; min-width:0; overflow:hidden }
#wv-workspace.panel-open { grid-template-columns:minmax(0,1fr) 6px var(--wv-panel-width) }
#wv-stage-col { position:relative; display:grid; grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr); min-width:0; min-height:0 }
#webvideo-root.wv-stage-fullscreen #wv-footer { display:none!important }
#webvideo-root:not(.wv-stage-fullscreen).wv-idle #wv-footer { opacity:0; transform:translateY(8px); pointer-events:none }
#wv-chrome-wake, #wv-fs-exit-wake { display:none; position:absolute; z-index:44 }
#webvideo-root:not(.wv-stage-fullscreen):not(.wv-controls-hidden).wv-idle #wv-chrome-wake { display:block; left:0; right:0; bottom:0; height:calc(24px + env(safe-area-inset-bottom,0px)) }
#webvideo-root.wv-pseudo-fullscreen.wv-idle #wv-fs-exit-wake { display:block; top:0; right:0; width:calc(68px + env(safe-area-inset-right,0px)); height:calc(68px + env(safe-area-inset-top,0px)) }
#wv-divider { width:6px; cursor:col-resize; background:transparent; position:relative; z-index:55; touch-action:none }
#wv-divider::after { content:''; position:absolute; top:50%; left:2px; width:2px; height:36px; transform:translateY(-50%); border-radius:99px; background:#8996aa55; transition:background .15s, height .15s }
#wv-divider:hover::after, #wv-divider:focus-visible::after, #wv-divider.dragging::after { background:var(--wv-accent); height:56px }
#wv-divider:focus-visible { outline:none }
#wv-workspace:not(.panel-open) #wv-divider { display:none }
#wv-stage-wrap { position:relative; display:flex; align-items:center; justify-content:center; min-width:0; min-height:0; overflow:hidden; background:#0b0f19; user-select:none }
#wv-stage { position:relative; overflow:hidden; background:#0b0f19; box-shadow:0 8px 32px #0006; user-select:none; outline:none }
#wv-stage-group, #wv-frame-group, #wv-interactions, .wv-stage-group, .wv-frame-group, .wv-interactions { position:absolute; inset:0; overflow:hidden }
#wv-stage-group, .wv-stage-group { transform-origin:50% 50%; will-change:transform; isolation:isolate; z-index:1 }
#wv-frame-group, .wv-frame-group { pointer-events:none; isolation:isolate; z-index:2 }
#wv-interactions, .wv-interactions { container-type:size; pointer-events:none; z-index:45 }
.wv-substage { position:absolute; overflow:hidden; background:#0b0f19 }
.wv-layer { position:absolute; overflow:hidden; transform-origin:center center; will-change:transform,opacity; pointer-events:none }
.wv-layer.wv-shadow { box-shadow:0 12px 36px rgba(0,0,0,0.45) }
.wv-layer.wv-interactive { pointer-events:auto }
.wv-layer > iframe, .wv-layer-crop > img, .wv-layer-crop > video { display:block; width:100%; height:100%; border:0 }
.wv-layer > iframe { color-scheme:normal }
.wv-layer-crop { position:absolute; left:0; top:0; width:100%; height:100%; overflow:hidden }
.wv-effect-canvas { position:absolute; pointer-events:none; top:0; left:0; width:100%; height:100%; transform-origin:center center }
#wv-stage-effects, .wv-stage-effects { position:absolute; inset:0; width:100%; height:100%; pointer-events:none }
#wv-captions { position:absolute; left:50%; bottom:max(16px,calc(env(safe-area-inset-bottom,0px) + 10px)); transform:translateX(-50%); max-width:88%; padding:6px 14px; border-radius:8px; background:rgba(11,15,25,0.82); color:#f8fafc; font:500 clamp(13px,1.8vw,19px)/1.4 system-ui,sans-serif; text-align:center; pointer-events:none; z-index:50; backdrop-filter:blur(4px); transition:bottom .25s ease }
#webvideo-root:not(.wv-stage-fullscreen):not(.wv-idle):not(.wv-controls-hidden) #wv-captions { bottom:calc(68px + env(safe-area-inset-bottom,0px)) }
#wv-captions[hidden] { display:none }
#wv-buffering { position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); display:inline-flex; align-items:center; gap:8px; padding:8px 14px; border-radius:var(--wv-interaction-pill-radius); background:var(--wv-interaction-surface); color:var(--wv-interaction-ink); border:var(--wv-interaction-border-width) solid var(--wv-interaction-border); box-shadow:var(--wv-interaction-shadow-sm); backdrop-filter:blur(8px); font:600 12px/1.2 var(--wv-interaction-font); pointer-events:none; z-index:49 }
#wv-buffering[hidden] { display:none }
#wv-buffering::before { content:''; width:14px; height:14px; border-radius:50%; border:2px solid color-mix(in srgb,var(--wv-interaction-ink) 24%,transparent); border-top-color:var(--wv-interaction-accent); animation:wv-spin .8s linear infinite }
@keyframes wv-spin { to { transform:rotate(360deg) } }
#wv-media-error { position:absolute; top:max(12px,env(safe-area-inset-top,0px)); left:50%; transform:translateX(-50%); max-width:min(520px,calc(100% - 24px)); display:flex; align-items:flex-start; gap:10px; padding:10px 12px; border-radius:var(--wv-interaction-radius); background:color-mix(in srgb,#7f1d1d 88%,var(--wv-surface)); color:#fef2f2; border:1px solid #f8717188; box-shadow:var(--wv-shadow-md); backdrop-filter:blur(8px); font:500 12px/1.4 var(--wv-font); z-index:51; pointer-events:auto }
#wv-media-error[hidden] { display:none }
#wv-media-error-text { flex:1; word-break:break-word }
#wv-media-error-close { appearance:none; border:0; background:transparent; color:inherit; cursor:pointer; font:700 16px/1 system-ui,sans-serif; padding:0 4px; opacity:.8; border-radius:4px }
#wv-media-error-close:hover { opacity:1; background:rgba(255,255,255,0.14) }
#wv-perf-hud { position:absolute; top:max(10px,env(safe-area-inset-top,0px)); left:max(10px,env(safe-area-inset-left,0px)); z-index:52; display:flex; flex-direction:column; gap:2px; padding:7px 10px; border-radius:9px; background:color-mix(in srgb,var(--wv-surface) 84%,transparent); color:var(--wv-ink); border:1px solid var(--wv-line); box-shadow:0 8px 24px rgba(0,0,0,0.32); backdrop-filter:blur(6px); font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; font-variant-numeric:tabular-nums; pointer-events:none; user-select:none; max-width:calc(100% - 20px) }
#wv-perf-hud[hidden] { display:none }
.wv-perf-row { display:grid; grid-template-columns:44px minmax(0,1fr); gap:8px; align-items:baseline }
.wv-perf-row[hidden] { display:none }
.wv-perf-key { opacity:.68 }
.wv-perf-val { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
#wv-poster { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; pointer-events:none; z-index:47; background:#0b0f19 }
#wv-poster[hidden] { display:none }
#wv-hero { position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:14px; padding:24px; background:radial-gradient(circle at 50% 45%, rgba(11,15,25,0.22), rgba(11,15,25,0.58)); border:0; cursor:pointer; z-index:48; transition:opacity .2s; color:#f8fafc }
#wv-hero[hidden] { display:none }
#wv-hero-btn { width:72px; height:72px; border-radius:50%; background:var(--wv-accent); color:var(--wv-accent-ink); display:flex; align-items:center; justify-content:center; box-shadow:0 12px 34px rgba(0,0,0,0.48); transition:transform .16s ease }
#wv-hero:hover #wv-hero-btn { transform:scale(1.06) }
#wv-hero-btn svg { width:32px; height:32px; margin-left:3px }
#wv-hero-title { font:700 clamp(16px,2.4vw,24px)/1.2 system-ui,sans-serif; text-shadow:0 2px 12px rgba(0,0,0,0.65); max-width:80%; text-align:center }
#wv-hero-meta { font:500 12px/1.3 var(--wv-interaction-font); padding:5px 12px; border-radius:var(--wv-interaction-pill-radius); background:var(--wv-interaction-surface); border:var(--wv-interaction-border-width) solid var(--wv-interaction-border); color:var(--wv-interaction-ink); box-shadow:var(--wv-interaction-shadow-sm); backdrop-filter:blur(8px) }
#wv-hero-title:empty, #wv-hero-meta:empty { display:none }
.wv-inter-item { position:absolute; pointer-events:auto; z-index:46 }
.wv-inter-item:not(.wv-inter-item-attached) { width:max-content; max-width:calc(100cqw - 16px); transform:translate(-50%,-50%) }
.wv-inter-item-attached { box-sizing:border-box }
.wv-inter-cta { appearance:none; display:inline-flex; align-items:center; justify-content:center; gap:6px; max-width:100%; min-height:40px; padding:10px 18px; border:var(--wv-interaction-border-width) solid color-mix(in srgb,var(--wv-interaction-accent-ink) 14%,transparent); border-radius:var(--wv-interaction-pill-radius); background:var(--wv-interaction-accent); color:var(--wv-interaction-accent-ink); font:600 14px/1.25 var(--wv-interaction-font); text-align:center; text-decoration:none; cursor:pointer; box-shadow:var(--wv-interaction-shadow-sm); transition:filter .14s ease, transform .12s ease, box-shadow .14s ease }
.wv-inter-cta:hover { filter:brightness(1.07); transform:translateY(-1px) }
.wv-inter-cta:active { filter:brightness(0.95); transform:translateY(0) scale(0.98) }
.wv-inter-cta:focus-visible { outline:2px solid var(--wv-interaction-focus-ring); outline-offset:3px; box-shadow:0 0 0 3px var(--wv-interaction-surface), var(--wv-interaction-shadow-sm) }
.wv-inter-cta:disabled { opacity:.45; cursor:default; pointer-events:none }
.wv-inter-hotspot { position:relative; appearance:none; width:38px; height:38px; padding:0; border-radius:50%; border:2px solid var(--wv-interaction-accent); background:color-mix(in srgb,var(--wv-interaction-accent) 24%,var(--wv-interaction-surface)); color:var(--wv-interaction-ink); text-decoration:none; cursor:pointer; display:flex; align-items:center; justify-content:center; box-shadow:0 0 0 4px color-mix(in srgb,var(--wv-interaction-accent) 22%,transparent), var(--wv-interaction-shadow-sm); animation:wv-pulse 1.8s ease-in-out infinite; transition:background .14s ease, transform .12s ease }
.wv-inter-hotspot::before { content:''; width:10px; height:10px; border-radius:50%; background:var(--wv-interaction-accent); box-shadow:0 0 0 2px var(--wv-interaction-surface); transition:transform .14s ease }
.wv-inter-hotspot:hover { background:color-mix(in srgb,var(--wv-interaction-accent) 36%,var(--wv-interaction-surface)) }
.wv-inter-hotspot:hover::before { transform:scale(1.18) }
.wv-inter-hotspot:active::before { transform:scale(0.92) }
.wv-inter-hotspot:focus-visible { outline:2px solid var(--wv-interaction-focus-ring); outline-offset:3px; box-shadow:0 0 0 3px var(--wv-interaction-surface), var(--wv-interaction-shadow-sm) }
.wv-inter-hotspot:disabled { opacity:.45; cursor:default; pointer-events:none; animation:none }
.wv-inter-hotspot span { position:absolute; top:calc(100% + 8px); left:50%; transform:translateX(calc(-50% + var(--wv-label-shift, 0px))); white-space:nowrap; max-width:min(240px,calc(100cqw - 16px)); overflow:hidden; text-overflow:ellipsis; padding:5px 10px; border-radius:var(--wv-interaction-control-radius); background:var(--wv-interaction-surface); color:var(--wv-interaction-ink); border:var(--wv-interaction-border-width) solid var(--wv-interaction-border); box-shadow:var(--wv-interaction-shadow-sm); backdrop-filter:blur(8px); font:600 12px/1.25 var(--wv-interaction-font); pointer-events:none }
.wv-inter-hotspot span[data-placement=top] { top:auto; bottom:calc(100% + 8px) }
.wv-inter-hotspot-attached { position:relative; width:100%; height:100%; padding:0; border:0; border-radius:var(--wv-interaction-control-radius); background:transparent; text-decoration:none; cursor:pointer; display:block }
.wv-inter-hotspot-attached:focus-visible { outline:2px solid var(--wv-interaction-focus-ring); outline-offset:2px; box-shadow:0 0 0 4px color-mix(in srgb,var(--wv-interaction-accent) 22%,transparent) }
.wv-inter-hotspot-attached:disabled { opacity:.45; cursor:default; pointer-events:none }
@keyframes wv-pulse { 0%,100% { box-shadow:0 0 0 4px color-mix(in srgb,var(--wv-interaction-accent) 25%,transparent), var(--wv-interaction-shadow-sm) } 50% { box-shadow:0 0 0 11px color-mix(in srgb,var(--wv-interaction-accent) 6%,transparent), var(--wv-interaction-shadow-sm) } }
.wv-inter-choice { min-width:min(220px,calc(100cqw - 16px)); max-width:min(340px,calc(100cqw - 16px)); max-height:calc(100cqh - 16px); overflow-y:auto; padding:var(--wv-interaction-padding); border-radius:var(--wv-interaction-radius); background:var(--wv-interaction-surface); color:var(--wv-interaction-ink); border:var(--wv-interaction-border-width) solid var(--wv-interaction-border); box-shadow:var(--wv-interaction-shadow); backdrop-filter:blur(10px); font-family:var(--wv-interaction-font) }
.wv-inter-choice-title { font:600 14px/1.35 var(--wv-interaction-font); color:var(--wv-interaction-ink); margin:0 0 10px; overflow-wrap:break-word }
.wv-inter-choice-list { display:flex; flex-direction:column; gap:var(--wv-interaction-gap) }
.wv-inter-choice-btn { appearance:none; display:block; width:100%; min-height:38px; border:var(--wv-interaction-border-width) solid var(--wv-interaction-border); background:var(--wv-interaction-surface-subtle); color:var(--wv-interaction-ink); padding:9px 12px; border-radius:var(--wv-interaction-control-radius); text-decoration:none; cursor:pointer; font:600 13px/1.35 var(--wv-interaction-font); text-align:left; overflow-wrap:break-word; transition:background .12s ease, color .12s ease, border-color .12s ease, transform .1s ease }
.wv-inter-choice-btn:hover, .wv-inter-choice-btn[aria-pressed=true], .wv-inter-choice-btn[aria-selected=true], .wv-inter-choice-btn.active { background:var(--wv-interaction-accent); color:var(--wv-interaction-accent-ink); border-color:var(--wv-interaction-accent) }
.wv-inter-choice-btn:active { background:var(--wv-interaction-accent); color:var(--wv-interaction-accent-ink); border-color:var(--wv-interaction-accent); filter:brightness(0.94); transform:translateY(1px) }
.wv-inter-choice-btn:focus-visible { outline:2px solid var(--wv-interaction-focus-ring); outline-offset:2px }
.wv-inter-choice-btn:disabled { opacity:.45; cursor:default; pointer-events:none }
#wv-footer { min-width:0; position:absolute; left:0; right:0; bottom:0; padding:10px max(12px,env(safe-area-inset-right,0px)) max(8px,env(safe-area-inset-bottom,0px)) max(12px,env(safe-area-inset-left,0px)); background:var(--wv-footer-scrim); color:#f1f5f9; border-top:0; z-index:60; transition:opacity .25s ease, transform .25s ease }
#wv-footer[hidden] { display:none }
#wv-bar { display:flex; overflow-x:auto; align-items:center; gap:4px; flex-wrap:nowrap; color-scheme:dark }
#wv-bar .wv-spacer { flex:1 }
#wv-footer :is(button, select) { cursor:pointer; font:13px/1.2 system-ui,sans-serif; border:0; color:inherit; background:transparent; border-radius:8px; padding:0 8px; min-height:36px }
#wv-footer option { color:CanvasText; background:Canvas }
#wv-footer button svg { display:block; width:19px; height:19px; margin:auto }
#wv-footer button:not(.alt) svg + svg, #wv-footer button.alt svg:first-child { display:none }
#wv-footer button:hover, #wv-footer select:hover { background:#8596ad2c }
#wv-footer button:disabled { opacity:.35; cursor:default; pointer-events:none }
#wv-play-btn { width:36px; border-radius:50%!important; background:var(--wv-accent)!important; color:var(--wv-accent-ink)!important; flex:none }
#wv-footer button[aria-pressed=true] { background:var(--wv-accent); color:var(--wv-accent-ink) }
#wv-panel-btn { position:relative; display:inline-flex; align-items:center; gap:6px }
#wv-panel-btn[hidden] { display:none }
#wv-panel-btn[data-resources=true]::after { content:''; position:absolute; top:6px; right:6px; width:6px; height:6px; border-radius:50%; background:var(--wv-accent) }
#wv-panel-btn[aria-pressed=true]::after { background:var(--wv-accent-ink) }
.wv-btn-label { display:none; font-weight:600; font-size:12px }
@media (min-width:1200px) {
  .wv-btn-label { display:inline }
  #wv-panel-btn[data-resources=true]::after { top:7px; right:4px }
}
#wv-chapter-pill { max-width:22vw; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600 }
#wv-time { font:12px/1 ui-monospace,monospace; font-variant-numeric:tabular-nums; opacity:.85; white-space:nowrap; margin:0 4px }
#wv-footer #wv-interaction-pill { display:inline-flex; align-items:center; gap:6px; flex:none; min-height:26px; height:26px; padding:0 10px; margin:0 2px; border-radius:var(--wv-radius-pill); border:1px solid color-mix(in srgb,var(--wv-accent) 42%,transparent); background:color-mix(in srgb,var(--wv-accent) 16%,transparent); color:#f1f5f9; font:600 12px/1 var(--wv-font); white-space:nowrap; transition:background .14s ease, border-color .14s ease }
#wv-footer #wv-interaction-pill[hidden] { display:none }
#wv-footer #wv-interaction-pill:hover { background:color-mix(in srgb,var(--wv-accent) 26%,transparent); border-color:color-mix(in srgb,var(--wv-accent) 68%,transparent) }
#wv-footer #wv-interaction-pill:focus-visible { outline:2px solid var(--wv-accent); outline-offset:2px }
.wv-interaction-dot { width:7px; height:7px; border-radius:50%; background:var(--wv-accent); flex:none; box-shadow:0 0 0 0 color-mix(in srgb,var(--wv-accent) 55%,transparent); animation:wv-interaction-pulse 1.8s ease-in-out infinite }
@keyframes wv-interaction-pulse { 0%,100% { box-shadow:0 0 0 0 color-mix(in srgb,var(--wv-accent) 55%,transparent); opacity:1 } 50% { box-shadow:0 0 0 4px color-mix(in srgb,var(--wv-accent) 0%,transparent); opacity:.68 } }
#wv-volume { width:72px; accent-color:var(--wv-accent); vertical-align:middle }
.wv-select-pill { background:#8596ad1f!important; font-size:12px!important; padding:0 6px!important; max-width:130px }
.wv-brand-mark { display:block; flex:none }
.wv-brand-brackets { fill:#60a5fa }
:root[data-theme=light] .wv-menu-brand .wv-brand-brackets { fill:#2563eb }
#wv-info-menu { width:min(304px,calc(100vw - 24px)); gap:8px }
.wv-info-media { position:relative; width:100%; aspect-ratio:16/9; max-height:156px; border-radius:8px; overflow:hidden; background:#0b0f19; border:1px solid var(--wv-line) }
.wv-info-media img { display:block; width:100%; height:100%; object-fit:cover }
.wv-info-badge { position:absolute; right:7px; bottom:7px; padding:2px 7px; border-radius:6px; background:rgba(11,15,25,0.84); color:#f8fafc; font:600 11px/1.3 ui-monospace,monospace; font-variant-numeric:tabular-nums; backdrop-filter:blur(4px) }
.wv-info-head { display:flex; flex-direction:column; gap:3px; padding:0 2px }
.wv-info-title { font:700 13.5px/1.3 var(--wv-font); overflow-wrap:break-word }
.wv-info-desc { font:400 12px/1.42 var(--wv-font); color:var(--wv-ink-muted); display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:break-word }
.wv-info-specs { margin:0; padding:7px 2px 2px; border-top:1px solid var(--wv-line); display:grid; grid-template-columns:auto minmax(0,1fr); gap:5px 12px; font:12px/1.35 var(--wv-font); align-items:baseline }
.wv-info-specs dt { color:var(--wv-ink-muted); font-weight:500; white-space:nowrap }
.wv-info-specs dd { margin:0; font-weight:600; text-align:right; overflow-wrap:break-word; font-variant-numeric:tabular-nums }
.wv-info-cta { display:flex; align-items:center; gap:9px; margin-top:2px; padding:8px 10px; border-radius:9px; border:1px solid color-mix(in srgb,var(--wv-accent) 34%,var(--wv-line)); background:color-mix(in srgb,var(--wv-accent) 10%,var(--wv-canvas)); color:inherit; text-decoration:none; transition:background .14s ease, border-color .14s ease }
.wv-info-cta:hover { background:color-mix(in srgb,var(--wv-accent) 18%,var(--wv-canvas)); border-color:color-mix(in srgb,var(--wv-accent) 60%,var(--wv-line)) }
.wv-info-cta:focus-visible { outline:2px solid var(--wv-accent); outline-offset:2px }
.wv-info-cta-logo { width:28px; height:28px; border-radius:7px; background:#0b0f19; border:1px solid #8996aa33; display:grid; place-items:center; flex:none }
.wv-info-cta-copy { display:flex; flex-direction:column; gap:1px; min-width:0; flex:1 }
.wv-info-cta-title { font:700 12.5px/1.25 var(--wv-font); color:var(--wv-ink) }
.wv-info-cta-sub { font:500 11px/1.25 var(--wv-font); color:var(--wv-ink-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.wv-info-cta-arrow { font:700 13px/1 system-ui,sans-serif; color:var(--wv-accent); flex:none }
.wv-menu { position:absolute; right:max(12px,env(safe-area-inset-right,0px)); bottom:calc(52px + env(safe-area-inset-bottom,0px)); width:min(280px,calc(100vw - 24px)); max-height:calc(100vh - 64px); overflow-y:auto; background:var(--wv-surface); color:var(--wv-ink); border:1px solid var(--wv-line); border-radius:12px; padding:10px; box-shadow:0 12px 36px rgba(0,0,0,0.45); z-index:70; display:flex; flex-direction:column; gap:6px }
.wv-menu > * { flex-shrink:0 }
.wv-menu[hidden] { display:none }
.wv-menu label { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:13px; padding:4px 6px }
.wv-menu label[hidden], .wv-menu label:has(select[hidden]) { display:none }
.wv-menu input[type=text] { width:100%; padding:6px 8px; border-radius:7px; border:1px solid var(--wv-line); background:var(--wv-canvas); color:inherit; font:12px/1.4 ui-monospace,monospace }
.wv-menu input[type=range] { width:120px; accent-color:var(--wv-accent) }
.wv-menu input[type=color] { width:32px; height:26px; border:1px solid var(--wv-line); border-radius:6px; background:transparent; padding:1px; cursor:pointer }
.wv-menu-primary { width:100%; background:var(--wv-accent)!important; color:var(--wv-accent-ink)!important; font-weight:700!important }
.wv-share-qr { display:flex; flex-direction:column; align-items:center; gap:6px; margin-top:2px; padding:10px 8px; border-radius:10px; background:var(--wv-canvas); border:1px solid var(--wv-line) }
.wv-share-qr[hidden] { display:none }
.wv-share-qr-code { width:144px; height:144px; padding:6px; border-radius:8px; background:#ffffff; display:flex; align-items:center; justify-content:center }
.wv-share-qr-code svg { width:100%; height:100%; display:block }
.wv-share-qr-caption { font:500 11px/1.3 system-ui,sans-serif; opacity:.78; text-align:center }
.wv-share-qr-hint { font:500 11px/1.35 system-ui,sans-serif; opacity:.75; text-align:center; padding:4px 6px; border-radius:6px; background:color-mix(in srgb,var(--wv-accent) 12%,transparent) }
.wv-share-qr-hint[hidden] { display:none }
.wv-menu-brand { display:flex; align-items:center; justify-content:center; gap:6px; margin-top:4px; padding:8px 6px 2px; border-top:1px solid var(--wv-line); color:inherit; text-decoration:none; font:600 12px/1 system-ui,sans-serif; opacity:.72; transition:opacity .12s }
.wv-menu-brand:hover { opacity:1 }
.wv-info-media[hidden], .wv-info-desc[hidden], .wv-info-specs[hidden], .wv-info-cta[hidden], .wv-menu-brand[hidden] { display:none }
#wv-guide { background:var(--wv-surface); color:var(--wv-ink); border:1px solid var(--wv-line); border-radius:14px; padding:18px 20px; width:min(420px,calc(100vw - 32px)); box-shadow:0 20px 50px rgba(0,0,0,0.55) }
#wv-guide::backdrop { background:rgba(5,9,18,0.65); backdrop-filter:blur(3px) }
#wv-guide h2 { margin:0 0 12px; font:700 16px/1.3 system-ui,sans-serif; display:flex; align-items:center; justify-content:space-between }
#wv-guide dl { margin:0; display:grid; grid-template-columns:auto 1fr; gap:8px 16px; font:13px/1.4 system-ui,sans-serif; align-items:center }
#wv-guide dt { display:flex; gap:4px }
#wv-guide dt[hidden], #wv-guide dd[hidden] { display:none }
#wv-guide dd { margin:0; opacity:.86 }
#wv-guide kbd { padding:2px 7px; border-radius:6px; border:1px solid var(--wv-line); background:var(--wv-canvas); font:600 11px/1.4 ui-monospace,monospace }
#wv-companion-host { min-width:0; min-height:0; overflow:hidden; background:var(--wv-surface); padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) 0 }
#wv-workspace:not(.panel-open) #wv-companion-host { display:none }
#wv-error { max-width:520px; margin:auto; padding:24px; color:#f1f5f9; font:14px/1.55 system-ui,sans-serif; display:flex; flex-direction:column; gap:12px }
#wv-error-title { margin:0; font:700 16px/1.3 system-ui,sans-serif; color:#fca5a5 }
#wv-error-msg { margin:0; opacity:.85; word-break:break-word }
#wv-error-cmd { display:flex; align-items:center; gap:8px; padding:8px 10px; border-radius:8px; background:var(--wv-surface); color:var(--wv-ink); border:1px solid var(--wv-line); font:12px/1.4 ui-monospace,monospace }
#wv-error-cmd code { flex:1; overflow:auto; white-space:nowrap }
#wv-error-cmd button { border:0; border-radius:6px; padding:5px 10px; background:var(--wv-accent); color:var(--wv-accent-ink); font:600 12px/1 system-ui,sans-serif; cursor:pointer }
#wv-error a { color:var(--wv-accent); font-weight:600; text-decoration:none }
#wv-error a:hover { text-decoration:underline }
@media (max-width:960px) and (orientation:landscape) {
  :root { --wv-panel-width:42vw }
  #wv-workspace.panel-open { grid-template-columns:minmax(0,1fr) 6px min(var(--wv-panel-width),55vw); grid-template-rows:minmax(0,1fr) }
}
@media (max-width:960px) and (orientation:portrait) {
  #wv-workspace.panel-open { grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr) minmax(0,1fr) }
  #wv-companion-host { padding:0 env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px) }
  #wv-divider { display:none }
  #wv-footer :is(button, select) { min-height:44px }
  #wv-workspace.panel-open #wv-footer { padding-bottom:8px }
  #wv-captions { font-size:13px; padding:4px 10px; bottom:max(10px,calc(env(safe-area-inset-bottom,0px) + 6px)) }
  #webvideo-root:not(.wv-stage-fullscreen):not(.wv-idle):not(.wv-controls-hidden) #wv-captions { bottom:calc(76px + env(safe-area-inset-bottom,0px)) }
  #wv-workspace.panel-open #wv-captions { bottom:10px }
  #webvideo-root:not(.wv-stage-fullscreen):not(.wv-idle):not(.wv-controls-hidden) #wv-workspace.panel-open #wv-captions { bottom:76px }
}
@media (max-width:860px) {
  #wv-chapter-pill { display:none }
}
@media (max-width:560px) {
  #wv-footer { padding-inline:max(8px,env(safe-area-inset-left,0px)) max(8px,env(safe-area-inset-right,0px)) }
  #wv-bar { gap:2px }
  #wv-bar .wv-select-pill { min-width:44px; max-width:76px; flex:1 }
  #wv-footer :is(button, select) { padding:0 5px }
  #wv-footer #wv-interaction-pill { width:26px; padding:0; justify-content:center }
  #wv-interaction-pill .wv-interaction-label { display:none }
  #wv-prev-btn, #wv-next-btn, #wv-fs-stage-btn { display:none }
}
@media (max-width:560px), (hover:none) and (pointer:coarse) {
  #wv-share-qr-block { display:none }
}
@media (max-width:440px) {
  #wv-bar:has(.wv-select-pill:not([hidden])) #wv-time { display:none }
}
@container (max-width:460px) {
  .wv-inter-choice { min-width:min(200px,calc(100cqw - 16px)); max-width:calc(100cqw - 16px); padding:10px 12px; border-radius:var(--wv-interaction-radius) }
  .wv-inter-choice-title { font-size:13px; line-height:1.3; margin:0 0 7px }
  .wv-inter-choice-list { gap:5px }
  .wv-inter-choice-btn { font-size:12px; line-height:1.3; padding:7px 10px; min-height:34px }
  .wv-inter-cta { font-size:13px; padding:8px 14px; min-height:36px }
  .wv-inter-hotspot span { font-size:11px; padding:4px 8px }
}
@container (max-height:240px) {
  .wv-inter-choice { padding:8px 10px }
  .wv-inter-choice-title { font-size:12px; margin:0 0 5px }
  .wv-inter-choice-list { gap:4px }
  .wv-inter-choice-btn { font-size:12px; padding:5px 9px; min-height:30px }
}
@media (pointer:coarse) {
  #webvideo-root:not(.wv-stage-fullscreen):not(.wv-controls-hidden).wv-idle #wv-chrome-wake { left:30%; right:30%; height:calc(18px + env(safe-area-inset-bottom,0px)) }
  @container (min-height:280px) {
    .wv-inter-cta, .wv-inter-choice-btn { min-height:44px }
    .wv-inter-hotspot { width:44px; height:44px }
  }
}
@media (prefers-reduced-motion:reduce) {
  .wv-inter-hotspot, #wv-buffering::before, .wv-interaction-dot { animation:none }
  .wv-inter-cta, .wv-inter-choice-btn, .wv-inter-hotspot, .wv-inter-hotspot::before, #wv-footer #wv-interaction-pill { transition:none }
}
${companionCss}
`;

export interface WebVideoDirectPlayerState extends WebVideoPlayerState {
  status: 'ready' | 'playing' | 'buffering' | 'paused';
  pauseReason?: StagePauseReason;
  panelOpen: boolean;
  autoOpenCompanion: boolean;
}

export interface WebVideoPlayerController {
  replaceManifest(
    nextManifest: unknown,
    nextUrl?: URL | string,
    options?: { cacheBust?: string; preserveTime?: boolean; preserveLocales?: boolean },
  ): void;
  reload(options?: { cacheBust?: string; preserveTime?: boolean }): Promise<void>;
  getRevisionId(): number;
  getElapsedMs(): number;
  isPlaying(): boolean;
  getPauseReason(): StagePauseReason | undefined;
  getState(): WebVideoDirectPlayerState;
  getShareUrl(options?: {
    baseHref?: string;
    includeTime?: boolean;
    includePanel?: boolean;
    includeCaptions?: boolean;
  }): string;
  getManifest(): WebVideoManifest;
  settleFrame(ms: number, timeoutMs?: number): Promise<void>;
  renderOfflineAudio(intervals: readonly CutInterval[], options?: { sampleRate?: number }): Promise<Uint8Array | null>;
  loadCaptionTracks(): Promise<Array<{ lang: string; label?: string; default?: boolean; cues: WebVideoCaptionCue[] }>>;
  seek(ms: number): void;
  play(): void;
  pause(): void;
  restart(): void;
  setRate(rate: number): void;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  setChapter(chapterId: string): void;
  setCut(cutId: string): void;
  setLang(lang: string): Promise<void>;
  setPanel(open: boolean): void;
  setAutoOpenCompanion(enabled: boolean): void;
  reveal(
    target: { note: string } | { link: string } | { chapter: string } | { tab: CompanionTab },
    options?: { open?: boolean; userInitiated?: boolean },
  ): void;
  destroy(): void;
}

export async function mountWebVideoPlayer(root: HTMLElement): Promise<WebVideoPlayerController | undefined> {
  if (!document.getElementById('wv-player-style')) {
    const style = document.createElement('style');
    style.id = 'wv-player-style';
    style.textContent = playerCss;
    document.head.appendChild(style);
  }

  const query = parsePlaybackQuery(location.search);
  if (query.theme) document.documentElement.dataset.theme = query.theme;
  if (query.background === 'transparent') document.documentElement.classList.add('wv-transparent');

  const initialBundleRaw = query.url || root.dataset.bundle || './webvideo.json';
  const sameOriginOnly = root.dataset.sameOrigin === 'true';
  const lockBundle = root.dataset.lockBundle === 'true';
  const shareUrlDisabled = root.dataset.shareUrl === 'false';
  const runtimeOrigin = typeof window !== 'undefined' ? window.origin : undefined;
  const defaultBundleUrl = runtimeOrigin !== 'null' && typeof location !== 'undefined'
    ? resolveHttpUrl(root.dataset.bundle || './webvideo.json', new URL(location.href))?.href
    : undefined;
  const allowedOrigin = sameOriginOnly ? location.origin : undefined;
  const proxyOrigin = sameOriginOnly ? undefined : parseExpectedOrigin(root.dataset.proxyOrigin);
  let manifestUrl!: URL;
  let requestedManifestHref: string | undefined;
  let manifest!: WebVideoManifest;
  let activeLang: string | undefined = query.lang;

  const ancestorOrigin = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins?.[0];
  const expectedParentOrigin = ancestorOrigin && ancestorOrigin !== 'null' ? ancestorOrigin : undefined;

  function emitParent(
    type: string,
    detail: Record<string, unknown>,
    options?: { cancelable?: boolean },
  ): boolean {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type, detail }, expectedParentOrigin ?? '*');
    }
    return root.dispatchEvent(new CustomEvent(type, {
      detail,
      bubbles: true,
      composed: true,
      cancelable: Boolean(options?.cancelable),
    }));
  }

  async function fetchManifest(url: URL, cacheMode?: RequestCache): Promise<{ manifest: WebVideoManifest; finalUrl: URL }> {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`Unsupported manifest URL protocol: ${url.protocol}`);
    }
    if (allowedOrigin && url.origin !== allowedOrigin) {
      throw new Error(`Playback on ${allowedOrigin} is restricted to same-origin WebVideo manifests.`);
    }
    const fetchInit: RequestInit = {
      ...(cacheMode ? { cache: cacheMode } : {}),
      ...(sameOriginOnly ? { redirect: 'manual' } : {}),
    };
    const res = await fetch(url.href, fetchInit);
    if (sameOriginOnly && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))) {
      throw new Error(`Redirected manifest URLs are not allowed in same-origin playback mode: ${url.href}`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url.href}`);
    const finalUrl = res.url ? resolveHttpUrl(res.url, url, allowedOrigin) : url;
    if (!finalUrl) throw new Error(`Unsupported redirected manifest URL: ${res.url}`);
    const data: unknown = await res.json();
    const validationErr = validateWebVideoManifest(data);
    if (validationErr || !isWebVideoManifest(data)) {
      throw new Error(`Invalid WebVideo 1.0 manifest: ${validationErr ?? 'failed validation'}`);
    }
    if (allowedOrigin) {
      const badRes = findDisallowedManifestResource(data, finalUrl, allowedOrigin);
      if (badRes) {
        throw new Error(`Cross-origin resource "${badRes.ref}" (${badRes.field}) is not allowed on ${allowedOrigin}.`);
      }
    }
    validateVisualParentGraph(data.visuals);
    return { manifest: data, finalUrl };
  }

  interface KnownLocaleEntry {
    lang: string;
    label: string;
    src: string;
    baseUrl: URL;
  }
  const knownLocales = new Map<string, KnownLocaleEntry>();

  function recordManifestLocales(m: WebVideoManifest, mUrl: URL): void {
    const declared = m.locales ?? [];
    const hasAny = declared.length > 0 || knownLocales.size > 0;
    const selfLang = m.lang?.trim();
    if (hasAny && selfLang) {
      const selfKey = selfLang.toLowerCase();
      const selfDeclared = declared.some(l => l.lang.toLowerCase() === selfKey);
      if (!selfDeclared && !knownLocales.has(selfKey)) {
        knownLocales.set(selfKey, {
          lang: selfLang,
          label: selfLang,
          src: mUrl.href,
          baseUrl: mUrl,
        });
      }
    }
    for (const loc of declared) {
      const key = loc.lang.toLowerCase();
      const resolved = resolveHttpUrl(loc.src, mUrl, allowedOrigin);
      knownLocales.set(key, {
        lang: loc.lang,
        label: loc.label,
        src: resolved ? resolved.href : loc.src,
        baseUrl: mUrl,
      });
    }
  }

  try {
    const pageUrl = new URL(location.href);
    if (lockBundle && root.dataset.bundle) {
      const boundUrl = resolveHttpUrl(root.dataset.bundle, pageUrl, allowedOrigin);
      if (!boundUrl) {
        throw new Error(`Unsupported bound manifest URL: ${root.dataset.bundle}`);
      }
      if (query.url) {
        const requestedUrl = resolveHttpUrl(query.url, pageUrl, allowedOrigin);
        if (!requestedUrl || requestedUrl.origin !== boundUrl.origin || requestedUrl.pathname !== boundUrl.pathname) {
          throw new Error(`This page is bound to ${boundUrl.pathname} and cannot load "${query.url}".`);
        }
      }
      manifestUrl = boundUrl;
    } else if (sameOriginOnly) {
      const resolvedInitial = resolveHttpUrl(initialBundleRaw, pageUrl, allowedOrigin);
      if (!resolvedInitial) {
        throw new Error(`Playback on ${location.origin} is restricted to same-origin WebVideo manifests.`);
      }
      manifestUrl = resolvedInitial;
    } else {
      manifestUrl = new URL(initialBundleRaw, pageUrl);
    }

    const loaded = await fetchManifest(manifestUrl);
    manifest = loaded.manifest;
    manifestUrl = loaded.finalUrl;
    recordManifestLocales(manifest, manifestUrl);
    // If ?lang= was requested and matches a sibling locale, load that locale immediately
    if (activeLang && manifest.locales && activeLang.toLowerCase() !== (manifest.lang ?? '').toLowerCase()) {
      const targetLocale = manifest.locales.find(l => l.lang.toLowerCase() === activeLang!.toLowerCase());
      if (targetLocale) {
        const nextUrl = resolveHttpUrl(targetLocale.src, manifestUrl, allowedOrigin);
        if (!nextUrl) throw new Error(`Unsupported locale manifest URL: ${targetLocale.src}`);
        const nextLoaded = await fetchManifest(nextUrl);
        manifestUrl = nextLoaded.finalUrl;
        manifest = nextLoaded.manifest;
        recordManifestLocales(manifest, manifestUrl);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const displayHref = (manifestUrl as URL | undefined)?.href ?? requestedManifestHref ?? initialBundleRaw;
    const box = document.createElement('div');
    box.id = 'wv-error';
    const heading = document.createElement('h2');
    heading.id = 'wv-error-title';
    heading.textContent = 'Could not load WebVideo';
    const msgEl = document.createElement('p');
    msgEl.id = 'wv-error-msg';
    msgEl.textContent = message;
    const hint = document.createElement('p');
    hint.style.margin = '0';
    hint.textContent = sameOriginOnly
      ? 'To play a WebVideo hosted on another domain, self-host @webvideo/player on that domain or preview it locally with:'
      : 'If this manifest is blocked by CORS or opened from a local file, play it locally with:';
    const cmdWrap = document.createElement('div');
    cmdWrap.id = 'wv-error-cmd';
    const cmdText = `npx @webvideo/play ${displayHref}`;
    const codeEl = document.createElement('code');
    codeEl.textContent = cmdText;
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      void copyText(cmdText).then(ok => {
        copyBtn.textContent = ok ? 'Copied' : 'Copy';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
      });
    });
    cmdWrap.append(codeEl, copyBtn);
    box.append(heading, msgEl, hint, cmdWrap);
    const safeLink = resolveHttpUrl(displayHref, new URL(location.href));
    if (safeLink) {
      const openLink = document.createElement('a');
      openLink.href = safeLink.href;
      openLink.target = '_blank';
      openLink.rel = 'noopener noreferrer';
      openLink.textContent = 'Open manifest URL ↗';
      box.append(openLink);
    }
    root.replaceChildren(box);
    emitParent('webvideo:error', { message });
    return undefined;
  }

  let currentCacheBust: string | undefined;
  const assetUrl = (rel: string): string => {
    const u = resolveHttpUrl(rel, manifestUrl, allowedOrigin);
    if (!u) return '';
    if (currentCacheBust && u.origin === manifestUrl.origin) u.searchParams.set('_wv_rev', currentCacheBust);
    return u.href;
  };

  // Build Player DOM
  root.innerHTML = `<div id="wv-workspace">
    <div id="wv-stage-col">
      <div id="wv-stage-wrap">
        <div id="wv-stage" tabindex="-1">
          <div id="wv-stage-group"><canvas id="wv-stage-effects"></canvas></div>
          <div id="wv-frame-group"></div>
          <div id="wv-interactions"></div>
          <div id="wv-captions" role="region" aria-live="polite" aria-label="Captions" hidden></div>
          <div id="wv-buffering" role="status" aria-live="polite" hidden>Buffering…</div>
          <div id="wv-media-error" role="alert" hidden>
            <span id="wv-media-error-text"></span>
            <button id="wv-media-error-close" type="button" aria-label="Dismiss error">×</button>
          </div>
          <img id="wv-poster" alt="" hidden>
          <button id="wv-hero" type="button" aria-label="Play video">
            <span id="wv-hero-btn">${iconSvg('play')}</span>
            <span id="wv-hero-title"></span>
            <span id="wv-hero-meta"></span>
          </button>
        </div>
        <div id="wv-lvh-probe" aria-hidden="true"></div>
        <div id="wv-fs-swipe-hint" role="status" aria-live="polite" hidden><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg><span>Swipe up to hide address bar</span></div>
        <button id="wv-fs-exit" type="button" title="Exit fullscreen" aria-label="Exit fullscreen">${iconSvg('exitFull')}</button>
      </div>
      <div id="wv-chrome-wake" aria-hidden="true"></div>
      <div id="wv-fs-exit-wake" aria-hidden="true"></div>
      <footer id="wv-footer">
        <div id="wv-scrub-host"></div>
        <div id="wv-bar" role="region" aria-label="Playback controls">
          <button id="wv-play-btn" type="button" title="Play (Space)" aria-label="Play">${iconSvg('play')}${iconSvg('pause')}</button>
          <button id="wv-prev-btn" type="button" title="Previous chapter ([)" aria-label="Previous chapter">${iconSvg('prev')}</button>
          <button id="wv-chapter-pill" type="button" title="Open chapters">Chapters</button>
          <button id="wv-next-btn" type="button" title="Next chapter (])" aria-label="Next chapter">${iconSvg('next')}</button>
          <span id="wv-time">0:00 / 0:00</span>
          <button id="wv-interaction-pill" type="button" title="Resume playback (Space)" aria-label="Paused for interaction — resume playback" hidden><span class="wv-interaction-dot" aria-hidden="true"></span><span class="wv-interaction-label">Paused · Interact</span></button>
          <span class="wv-spacer"></span>
          <select id="wv-lang-select" class="wv-select-pill" aria-label="Language" hidden></select>
          <button id="wv-music-btn" type="button" title="Background music" aria-label="Background music" aria-expanded="false" hidden>${iconSvg('music')}</button>
          <button id="wv-mute-btn" type="button" title="Mute (M)" aria-label="Mute">${iconSvg('sound')}${iconSvg('muted')}</button>
          <input id="wv-volume" type="range" min="0" max="1" step="0.01" value="1" aria-label="Volume">
          <select id="wv-rate-select" aria-label="Playback speed">
            <option value="0.5">0.5×</option><option value="0.75">0.75×</option><option value="1" selected>1×</option>
            <option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option>
          </select>
          <select id="wv-cc-select" class="wv-select-pill" aria-label="Caption track" hidden></select>
          <button id="wv-cc-btn" type="button" title="Captions (C)" aria-label="Captions" aria-pressed="false">${iconSvg('cc')}</button>
          <button id="wv-panel-btn" type="button" title="Companion (T)" aria-label="Companion" aria-pressed="false">${iconSvg('panel')}<span class="wv-btn-label">Companion</span></button>
          <button id="wv-share-btn" type="button" title="Share" aria-label="Share" aria-expanded="false">${iconSvg('share')}</button>
          <button id="wv-info-btn" type="button" title="About this video" aria-label="About this video" aria-expanded="false">${iconSvg('info')}</button>
          <button id="wv-settings-btn" type="button" title="Settings" aria-label="Settings" aria-expanded="false">${iconSvg('settings')}</button>
          <button id="wv-fs-stage-btn" type="button" title="Stage fullscreen (S)" aria-label="Stage fullscreen">${iconSvg('stageFull')}${iconSvg('exitFull')}</button>
          <button id="wv-fs-btn" type="button" title="Fullscreen (F)" aria-label="Fullscreen">${iconSvg('full')}${iconSvg('exitFull')}</button>
        </div>
        <div id="wv-music-menu" class="wv-menu" hidden>
          <label><span>Music volume</span><input id="wv-music-vol" type="range" min="0" max="1" step="0.01" value="1" aria-label="Music volume"></label>
          <label><input id="wv-music-mute" type="checkbox"> <span>Mute music</span></label>
        </div>
        <div id="wv-info-menu" class="wv-menu" hidden>
          <div id="wv-info-media" class="wv-info-media" hidden>
            <img id="wv-info-poster" alt="">
            <span id="wv-info-duration" class="wv-info-badge"></span>
          </div>
          <div class="wv-info-head">
            <div id="wv-info-title" class="wv-info-title"></div>
            <div id="wv-info-desc" class="wv-info-desc" hidden></div>
          </div>
          <dl id="wv-info-specs" class="wv-info-specs"></dl>
          <a id="wv-info-cta" class="wv-info-cta" href="https://webvideo.dev/" target="_blank" rel="noopener noreferrer">
            <span class="wv-info-cta-logo">${BRAND_LOGO_SVG}</span>
            <span class="wv-info-cta-copy">
              <span class="wv-info-cta-title">Create your WebVideo</span>
              <span class="wv-info-cta-sub">Open HTML, vector &amp; audio video</span>
            </span>
            <span class="wv-info-cta-arrow" aria-hidden="true">↗</span>
          </a>
        </div>
        <div id="wv-share-menu" class="wv-menu" hidden>
          <label>Chapter <select id="wv-share-chapter" aria-label="Share chapter" hidden></select></label>
          <label><input id="wv-share-time" type="checkbox"> <span id="wv-share-time-label">Start at 0:00</span></label>
          <label><input id="wv-share-panel" type="checkbox"> <span>Open companion</span></label>
          <label id="wv-share-captions-row"><input id="wv-share-captions" type="checkbox"> <span>Enable captions</span></label>
          <label>Cut <select id="wv-share-cut" aria-label="Share cut" hidden></select></label>
          <div id="wv-share-qr-block" class="wv-share-qr">
            <div id="wv-share-qr" class="wv-share-qr-code" role="img" aria-label="QR code for shareable link">
              <svg id="wv-share-qr-svg" viewBox="0 0 1 1" shape-rendering="crispEdges" aria-hidden="true"><rect fill="#ffffff"/><path fill="#000000"/></svg>
            </div>
            <div class="wv-share-qr-caption">Scan to open on phone</div>
            <div id="wv-share-qr-hint" class="wv-share-qr-hint" hidden>Loopback URLs (localhost / 127.0.0.1) cannot be opened on a phone until published or served on LAN.</div>
          </div>
          <input id="wv-share-url" type="text" readonly aria-label="Shareable URL">
          <button id="wv-share-copy" class="wv-menu-primary" type="button">Copy link</button>
        </div>
        <div id="wv-settings-menu" class="wv-menu" hidden>
          <button id="wv-restart-btn" type="button">Restart from beginning</button>
          <label><input id="wv-cinema-check" type="checkbox" checked> <span>Auto-hide controls</span></label>
          <label data-companion-setting><input id="wv-auto-open-companion-check" type="checkbox" checked> <span>Auto-open companion</span></label>
          <label><input id="wv-perf-check" type="checkbox"> <span>Performance HUD</span></label>
          <label>Theme <select id="wv-theme-select"><option value="dark">Dark</option><option value="light">Light</option></select></label>
          <label>Accent <input id="wv-accent-input" type="color" value="#60a5fa" aria-label="Accent color"></label>
          <button id="wv-guide-btn" type="button">Keyboard shortcuts (?)</button>
          <a class="wv-menu-brand" href="https://webvideo.dev/" target="_blank" rel="noopener noreferrer" aria-label="WebVideo">
            ${BRAND_LOGO_SVG}
            <span>WebVideo</span>
          </a>
        </div>
      </footer>
    </div>
    <div id="wv-divider" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize companion panel"></div>
    <div id="wv-companion-host"></div>
  </div>
  <dialog id="wv-guide" aria-label="Keyboard shortcuts">
    <h2><span>Keyboard shortcuts</span><button id="wv-guide-close" type="button" aria-label="Close">×</button></h2>
    <dl>
      <dt><kbd>Space</kbd></dt><dd>Play / pause (across player controls)</dd>
      <dt><kbd>Enter</kbd></dt><dd>Activate focused control</dd>
      <dt><kbd>←</kbd><kbd>→</kbd></dt><dd>Seek 5 seconds</dd>
      <dt><kbd>[</kbd><kbd>]</kbd></dt><dd>Previous / next chapter</dd>
      <dt><kbd>M</kbd></dt><dd>Mute / unmute</dd>
      <dt><kbd>C</kbd></dt><dd>Toggle captions</dd>
      <dt data-companion-shortcut><kbd>T</kbd></dt><dd data-companion-shortcut>Toggle companion panel</dd>
      <dt data-companion-shortcut><kbd>/</kbd></dt><dd data-companion-shortcut>Search companion</dd>
      <dt><kbd>F</kbd></dt><dd>Fullscreen</dd>
      <dt><kbd>S</kbd></dt><dd>Stage fullscreen</dd>
      <dt><kbd>?</kbd></dt><dd>Show shortcuts</dd>
    </dl>
  </dialog>`;

  const workspace = root.querySelector('#wv-workspace') as HTMLElement;
  const stageCol = root.querySelector('#wv-stage-col') as HTMLElement;
  const stageWrap = root.querySelector('#wv-stage-wrap') as HTMLElement;
  const stageEl = root.querySelector('#wv-stage') as HTMLElement;
  const stageGroup = root.querySelector('#wv-stage-group') as HTMLElement;
  const frameGroup = root.querySelector('#wv-frame-group') as HTMLElement;
  const stageEffectsCanvas = root.querySelector('#wv-stage-effects') as HTMLCanvasElement;
  const interactionsHost = root.querySelector('#wv-interactions') as HTMLElement;
  const captionsEl = root.querySelector('#wv-captions') as HTMLElement;
  const bufferingEl = root.querySelector('#wv-buffering') as HTMLElement;
  const mediaErrorEl = root.querySelector('#wv-media-error') as HTMLElement;
  const mediaErrorTextEl = root.querySelector('#wv-media-error-text') as HTMLElement;
  const mediaErrorCloseBtn = root.querySelector('#wv-media-error-close') as HTMLButtonElement;
  const posterImg = root.querySelector('#wv-poster') as HTMLImageElement;
  const heroBtn = root.querySelector('#wv-hero') as HTMLButtonElement;
  const heroTitleEl = root.querySelector('#wv-hero-title') as HTMLElement;
  const heroMetaEl = root.querySelector('#wv-hero-meta') as HTMLElement;
  const dividerEl = root.querySelector('#wv-divider') as HTMLElement;
  const companionHost = root.querySelector('#wv-companion-host') as HTMLElement;
  const footer = root.querySelector('#wv-footer') as HTMLElement;
  const scrubHost = root.querySelector('#wv-scrub-host') as HTMLElement;
  const playBtn = root.querySelector('#wv-play-btn') as HTMLButtonElement;
  const prevBtn = root.querySelector('#wv-prev-btn') as HTMLButtonElement;
  const nextBtn = root.querySelector('#wv-next-btn') as HTMLButtonElement;
  const chapterPill = root.querySelector('#wv-chapter-pill') as HTMLButtonElement;
  const timeLabel = root.querySelector('#wv-time') as HTMLElement;
  const interactionPill = root.querySelector('#wv-interaction-pill') as HTMLButtonElement;
  const langSelect = root.querySelector('#wv-lang-select') as HTMLSelectElement;
  const musicBtn = root.querySelector('#wv-music-btn') as HTMLButtonElement;
  const musicMenu = root.querySelector('#wv-music-menu') as HTMLElement;
  const musicVolInput = root.querySelector('#wv-music-vol') as HTMLInputElement;
  const musicMuteCheck = root.querySelector('#wv-music-mute') as HTMLInputElement;
  const muteBtn = root.querySelector('#wv-mute-btn') as HTMLButtonElement;
  const volumeInput = root.querySelector('#wv-volume') as HTMLInputElement;
  const rateSelect = root.querySelector('#wv-rate-select') as HTMLSelectElement;
  const ccSelect = root.querySelector('#wv-cc-select') as HTMLSelectElement;
  const ccBtn = root.querySelector('#wv-cc-btn') as HTMLButtonElement;
  const panelBtn = root.querySelector('#wv-panel-btn') as HTMLButtonElement;
  const shareBtn = root.querySelector('#wv-share-btn') as HTMLButtonElement;
  const infoBtn = root.querySelector('#wv-info-btn') as HTMLButtonElement;
  const settingsBtn = root.querySelector('#wv-settings-btn') as HTMLButtonElement;
  const fsStageBtn = root.querySelector('#wv-fs-stage-btn') as HTMLButtonElement;
  const fsBtn = root.querySelector('#wv-fs-btn') as HTMLButtonElement;
  const fsExitBtn = root.querySelector('#wv-fs-exit') as HTMLButtonElement;
  const lvhProbeEl = root.querySelector('#wv-lvh-probe') as HTMLElement;
  const fsSwipeHintEl = root.querySelector('#wv-fs-swipe-hint') as HTMLElement;
  const chromeWakeEl = root.querySelector('#wv-chrome-wake') as HTMLElement;
  const fsExitWakeEl = root.querySelector('#wv-fs-exit-wake') as HTMLElement;
  const shareMenu = root.querySelector('#wv-share-menu') as HTMLElement;
  const shareChapterSelect = root.querySelector('#wv-share-chapter') as HTMLSelectElement;
  const shareTimeCheck = root.querySelector('#wv-share-time') as HTMLInputElement;
  const shareTimeLabel = root.querySelector('#wv-share-time-label') as HTMLElement;
  const sharePanelCheck = root.querySelector('#wv-share-panel') as HTMLInputElement;
  const shareCaptionsRow = root.querySelector('#wv-share-captions-row') as HTMLElement;
  const shareCaptionsCheck = root.querySelector('#wv-share-captions') as HTMLInputElement;
  const shareCutSelect = root.querySelector('#wv-share-cut') as HTMLSelectElement;
  const shareQrBlock = root.querySelector('#wv-share-qr-block') as HTMLElement;
  const shareQrSvg = root.querySelector('#wv-share-qr-svg') as SVGSVGElement;
  const shareQrBg = shareQrSvg.querySelector('rect') as SVGRectElement;
  const shareQrPath = shareQrSvg.querySelector('path') as SVGPathElement;
  const shareQrHint = root.querySelector('#wv-share-qr-hint') as HTMLElement;
  const shareUrlInput = root.querySelector('#wv-share-url') as HTMLInputElement;
  const shareCopyBtn = root.querySelector('#wv-share-copy') as HTMLButtonElement;
  const infoMenu = root.querySelector('#wv-info-menu') as HTMLElement;
  const infoMedia = root.querySelector('#wv-info-media') as HTMLElement;
  const infoPosterImg = root.querySelector('#wv-info-poster') as HTMLImageElement;
  const infoDurationBadge = root.querySelector('#wv-info-duration') as HTMLElement;
  const infoTitleEl = root.querySelector('#wv-info-title') as HTMLElement;
  const infoDescEl = root.querySelector('#wv-info-desc') as HTMLElement;
  const infoSpecsEl = root.querySelector('#wv-info-specs') as HTMLElement;
  const infoCtaLink = root.querySelector('#wv-info-cta') as HTMLAnchorElement;
  const settingsMenu = root.querySelector('#wv-settings-menu') as HTMLElement;
  const restartBtn = root.querySelector('#wv-restart-btn') as HTMLButtonElement;
  const cinemaCheck = root.querySelector('#wv-cinema-check') as HTMLInputElement;
  const autoOpenCompanionCheck = root.querySelector('#wv-auto-open-companion-check') as HTMLInputElement;
  const perfCheck = root.querySelector('#wv-perf-check') as HTMLInputElement;
  const perfHud = createPerfHud(stageWrap, getPerfContext);
  const themeSelect = root.querySelector('#wv-theme-select') as HTMLSelectElement;
  const accentInput = root.querySelector('#wv-accent-input') as HTMLInputElement;
  const guideBtn = root.querySelector('#wv-guide-btn') as HTMLButtonElement;
  const menuBrandLink = root.querySelector('.wv-menu-brand') as HTMLAnchorElement;
  const guideDialog = root.querySelector('#wv-guide') as HTMLDialogElement;
  const guideCloseBtn = root.querySelector('#wv-guide-close') as HTMLButtonElement;

  const lifecycleAbort = new AbortController();
  const listenerSignal = lifecycleAbort.signal;

  if (query.branding === false) {
    infoCtaLink.hidden = true;
    menuBrandLink.hidden = true;
  }

  const hasCompanion = query.panel !== 'none' && !(query.controls === 'hidden' && query.panel === undefined);
  if (query.controls === 'hidden') {
    footer.hidden = true;
    root.classList.add('wv-controls-hidden');
  }
  if (!hasCompanion) {
    panelBtn.hidden = true;
    const autoOpenRow = autoOpenCompanionCheck.closest('label');
    if (autoOpenRow) autoOpenRow.hidden = true;
    const sharePanelRow = sharePanelCheck.closest('label');
    if (sharePanelRow) sharePanelRow.hidden = true;
    for (const el of Array.from(guideDialog.querySelectorAll<HTMLElement>('[data-companion-shortcut]'))) {
      el.hidden = true;
    }
  }
  if (query.theme) themeSelect.value = query.theme;

  // In embedded players, move dropdown controls into Settings so the bar never overflows.
  // In standalone mode, relocate Volume + Speed into Settings on narrow viewports (<=720px).
  const isEmbedded = Boolean(query.embed) || window.self !== window.top;
  const themeRow = themeSelect.closest('label');
  if (isEmbedded) {
    volumeInput.hidden = true;
    const moveIntoSettings = (labelText: string, sel: HTMLSelectElement) => {
      const row = document.createElement('label');
      row.append(document.createTextNode(`${labelText} `), sel);
      settingsMenu.insertBefore(row, themeRow);
    };
    moveIntoSettings('Speed', rateSelect);
    moveIntoSettings('Language', langSelect);
    moveIntoSettings('Captions', ccSelect);
  } else {
    const narrowVolRow = document.createElement('label');
    narrowVolRow.hidden = true;
    narrowVolRow.append(document.createTextNode('Volume '));
    const narrowRateRow = document.createElement('label');
    narrowRateRow.hidden = true;
    narrowRateRow.append(document.createTextNode('Speed '));
    settingsMenu.insertBefore(narrowVolRow, themeRow);
    settingsMenu.insertBefore(narrowRateRow, themeRow);

    const compactMq = window.matchMedia('(max-width: 720px)');
    const syncCompactControls = () => {
      if (compactMq.matches) {
        narrowVolRow.append(volumeInput);
        narrowRateRow.append(rateSelect);
        narrowVolRow.hidden = false;
        narrowRateRow.hidden = false;
      } else {
        muteBtn.insertAdjacentElement('afterend', volumeInput);
        volumeInput.insertAdjacentElement('afterend', rateSelect);
        narrowVolRow.hidden = true;
        narrowRateRow.hidden = true;
      }
    };
    syncCompactControls();
    compactMq.addEventListener?.('change', syncCompactControls, { signal: listenerSignal });
  }

  // Saved user preferences (localStorage, ignored when embedded or restricted)
  const PREFS_KEY = 'webvideo:prefs';
  interface SavedPrefs {
    theme?: 'dark' | 'light';
    accent?: string;
    volume?: number;
    musicVolume?: number;
    musicMuted?: boolean;
    rate?: number;
    captions?: boolean;
    panelWidth?: number;
    autoOpenCompanion?: boolean;
  }
  const loadPrefs = (): SavedPrefs => {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      return raw ? JSON.parse(raw) as SavedPrefs : {};
    } catch { return {}; }
  };
  const savePrefs = (patch: Partial<SavedPrefs>): void => {
    try {
      const next = { ...loadPrefs(), ...patch };
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch { /* ignore storage errors */ }
  };
  const prefs = isEmbedded ? {} : loadPrefs();

  if (!query.theme && prefs.theme) {
    document.documentElement.dataset.theme = prefs.theme;
    themeSelect.value = prefs.theme;
  }

  // Player state
  const BUFFERING_PILL_DELAY_MS = 200;
  let playing = false;
  let pauseReason: StagePauseReason = 'user';
  let pendingInitialDeepLinkPause = !query.autoplay && (query.startSec !== undefined || Boolean(query.chapter));
  let pendingLocalePauseRestore: {
    revisionId: number;
    keyOccurrences: ReadonlyMap<string, number>;
    chapterId?: string;
  } | undefined;
  let waitingForAudio = false;
  let waitingForVideo = false;
  let scrubDragging = false;
  let bufferingPillTimer: ReturnType<typeof setTimeout> | undefined;
  const clearBufferingPillTimer = (): void => {
    if (bufferingPillTimer !== undefined) {
      clearTimeout(bufferingPillTimer);
      bufferingPillTimer = undefined;
    }
  };
  const isActivelyPlaying = (): boolean => playing && !waitingForAudio && !waitingForVideo && !scrubDragging && !destroyed;
  const isBuffering = (): boolean => playing && !scrubDragging && (waitingForAudio || waitingForVideo);
  const currentPlaybackStatus = (): 'playing' | 'buffering' | 'paused' => (
    playing ? (!scrubDragging && (waitingForAudio || waitingForVideo) ? 'buffering' : 'playing') : 'paused'
  );
  const updateBufferingUi = (): void => {
    const active = isBuffering();
    if (active) {
      root.dataset.buffering = 'true';
      if (bufferingEl.hidden && bufferingPillTimer === undefined) {
        bufferingPillTimer = setTimeout(() => {
          bufferingPillTimer = undefined;
          if (!destroyed && isBuffering()) {
            bufferingEl.hidden = false;
          }
        }, BUFFERING_PILL_DELAY_MS);
      }
    } else {
      clearBufferingPillTimer();
      bufferingEl.hidden = true;
      delete root.dataset.buffering;
    }
  };
  const updateInteractionPauseUi = (): void => {
    interactionPill.hidden = !(!playing && pauseReason === 'interaction');
  };
  const showMediaError = (message: string): void => {
    mediaErrorTextEl.textContent = message;
    mediaErrorEl.hidden = false;
  };
  const clearMediaErrors = (): void => {
    mediaErrorTextEl.textContent = '';
    mediaErrorEl.hidden = true;
  };
  mediaErrorEl.addEventListener('click', e => e.stopPropagation());
  mediaErrorCloseBtn.addEventListener('click', e => {
    e.stopPropagation();
    clearMediaErrors();
  });
  let elapsedMs = 0;
  let playbackRate = query.rate ?? prefs.rate ?? 1;
  let muted = query.muted ?? false;
  let volume = query.volume ?? prefs.volume ?? 1;
  let musicVolume = prefs.musicVolume ?? 1;
  let musicMuted = prefs.musicMuted ?? false;
  let customAccent: string | undefined = query.accent ?? prefs.accent;
  let activeAccent = '#60a5fa';
  const getActiveTheme = (): 'dark' | 'light' => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const syncThemeMeta = (): void => {
    if (isEmbedded || query.background === 'transparent') return;
    const color = '#0b0f19';
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    if (meta.content !== color) meta.content = color;
  };
  syncThemeMeta();
  const reducedMotionMq = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : undefined;
  let reducedMotion = Boolean(reducedMotionMq?.matches);
  reducedMotionMq?.addEventListener?.('change', e => {
    reducedMotion = e.matches;
    rootStage?.syncHtmlContext();
  }, { signal: listenerSignal });
  let cinemaMode = true;
  root.classList.add('wv-cinema');
  let fullscreenActive = false;
  let activeStageFullscreen = false;
  let userToggledPanel = false;
  let initialCompanionInitialized = false;
  let footerHovered = false;
  let fsExitHovered = false;
  let idleTimer: number | undefined;
  let loop = query.loop ?? false;
  let captionsEnabled = query.captions ?? prefs.captions ?? false;
  let autoOpenCompanion = typeof prefs.autoOpenCompanion === 'boolean' ? prefs.autoOpenCompanion : true;
  let selectedCaptionLang: string | undefined;
  const loadedVttCues = new Map<string, WebVideoCaptionCue[] | null>();
  const pendingVttLoads = new Set<string>();
  let activeCut: WebVideoCut | undefined;
  interface PlayerPauseMarker extends ScrubberPauseMarker {
    readonly triggered: TriggeredPausesSnapshot;
  }
  let activeCutIntervals: CutInterval[] = [];
  let activePauseMarkers: PlayerPauseMarker[] = [];
  let navigableChapters: readonly WebVideoChapter[] = [];
  const cutChapters = new Map<string, { position: number; startMs: number }>();
  let savedReturnPauses: TriggeredPausesSnapshot | undefined;
  const triggeredCompanionCues = new Set<number>();
  let suppressedBoundaryTargetAtMs: number | undefined;
  let lastCompanionPlayMs: number | undefined;
  let includeCompanionStartNext = false;
  let lastChapterId: string | undefined;
  let lastTimeText = '';
  let lastChapterPillText = '';
  let lastPrevDisabled: boolean | undefined;
  let lastNextDisabled: boolean | undefined;
  let lastCaptionHidden = true;
  let lastCaptionText = '';
  type PlaybackClockSource = 'audio' | 'perf';
  interface PlaybackClockAnchor {
    elapsedMs: number;
    timeSec: number;
    source: PlaybackClockSource;
  }
  const FALLBACK_TIMER_INTERVAL_MS = 200;
  const FALLBACK_RAF_STALE_MS = 150;
  let readyEmitted = false;
  let rafId = 0;
  let fallbackTimer: ReturnType<typeof setInterval> | undefined;
  let lastStepPerfMs = 0;
  let clockAnchor: PlaybackClockAnchor | undefined;
  let playSessionId = 0;
  let revisionId = 1;
  let reloadSeq = 0;
  let destroyed = false;
  let preparedTimeline = prepareTimeline(manifest, manifestUrl);
  let rootStage: WebVideoStage | undefined;

  rateSelect.value = String(playbackRate);
  volumeInput.value = String(volume);
  musicVolInput.value = String(musicVolume);
  musicMuteCheck.checked = musicMuted;
  autoOpenCompanionCheck.checked = autoOpenCompanion;
  muteBtn.classList.toggle('alt', muted);
  if (prefs.panelWidth && prefs.panelWidth >= 300) {
    workspace.style.setProperty('--wv-panel-width', `${prefs.panelWidth}px`);
  }

  // Web Audio master bus (shared across root & nested kind: "webvideo" stages)
  let audioCtx: AudioContext | undefined;
  let offlineDecodeCtx: OfflineAudioContext | undefined;
  let masterGain: GainNode | undefined;
  let masterGainTarget = muted ? 0 : volume;

  function getAudioDecodeContext(): BaseAudioContext | undefined {
    if (audioCtx) return audioCtx;
    if (offlineDecodeCtx) return offlineDecodeCtx;
    if (typeof OfflineAudioContext !== 'undefined') {
      try {
        offlineDecodeCtx = new OfflineAudioContext(1, 1, 48000);
      } catch {
        offlineDecodeCtx = undefined;
      }
    }
    return offlineDecodeCtx;
  }

  function updateMasterGain(): void {
    const target = muted ? 0 : volume;
    if (target === masterGainTarget) return;
    if (masterGain && audioCtx) masterGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.015);
    masterGainTarget = target;
  }

  function ensureAudioContext(): AudioContext | undefined {
    if (typeof AudioContext === 'undefined') return undefined;
    // On iOS/iPadOS Safari, Web Audio defaults to an ambient session that is muted by
    // Silent Mode. Opt into the media playback session so narration and music stay audible.
    const audioSession = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (audioSession && audioSession.type !== 'playback') {
      try { audioSession.type = 'playback'; } catch { /* ignore */ }
    }
    if (!audioCtx) {
      audioCtx = new AudioContext();
      offlineDecodeCtx = undefined;
      masterGain = audioCtx.createGain();
      masterGain.gain.value = masterGainTarget;
      masterGain.connect(audioCtx.destination);
    }
    if (audioCtx.state !== 'running') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function readRunningAudioClockSec(): number | undefined {
    if (audioCtx && audioCtx.state === 'running' && audioCtx.currentTime > 0) {
      return audioCtx.currentTime;
    }
    return undefined;
  }

  function anchorPlaybackClock(atMs: number, nowPerfMs = performance.now()): void {
    const audioSec = readRunningAudioClockSec();
    if (audioSec !== undefined) {
      clockAnchor = { elapsedMs: atMs, timeSec: audioSec, source: 'audio' };
    } else {
      clockAnchor = { elapsedMs: atMs, timeSec: nowPerfMs / 1000, source: 'perf' };
    }
  }

  function samplePlaybackClock(rate: number, nowPerfMs = performance.now()): number {
    if (!clockAnchor) return elapsedMs;
    const audioSec = readRunningAudioClockSec();
    if (clockAnchor.source === 'audio') {
      if (audioSec !== undefined) {
        return clockAnchor.elapsedMs + Math.max(0, audioSec - clockAnchor.timeSec) * 1000 * rate;
      }
      const finalAudioSec = audioCtx ? audioCtx.currentTime : clockAnchor.timeSec;
      const handedOffMs = clockAnchor.elapsedMs + Math.max(0, finalAudioSec - clockAnchor.timeSec) * 1000 * rate;
      clockAnchor = { elapsedMs: handedOffMs, timeSec: nowPerfMs / 1000, source: 'perf' };
      return handedOffMs;
    }
    const perfSec = nowPerfMs / 1000;
    const currentMs = clockAnchor.elapsedMs + Math.max(0, perfSec - clockAnchor.timeSec) * 1000 * rate;
    if (audioSec !== undefined) {
      clockAnchor = { elapsedMs: currentMs, timeSec: audioSec, source: 'audio' };
    }
    return currentMs;
  }

  function stopPlaybackLoop(): void {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (fallbackTimer !== undefined) {
      clearInterval(fallbackTimer);
      fallbackTimer = undefined;
    }
    clockAnchor = undefined;
  }

  function onFallbackTimer(): void {
    if (!isActivelyPlaying()) {
      stopPlaybackLoop();
      return;
    }
    const nowPerf = performance.now();
    if (nowPerf - lastStepPerfMs < FALLBACK_RAF_STALE_MS) return;
    stepPlayback(nowPerf, false);
  }

  function startPlaybackLoopSchedule(): void {
    stopPlaybackLoop();
    if (!isActivelyPlaying()) return;
    anchorPlaybackClock(elapsedMs);
    lastStepPerfMs = performance.now();
    rafId = requestAnimationFrame(tick);
    fallbackTimer = setInterval(onFallbackTimer, FALLBACK_TIMER_INTERVAL_MS);
  }

  let lastAudioMs: number | undefined;

  function stopAllAudio(): void {
    lastAudioMs = undefined;
    rootStage?.stopAllAudio();
  }

  function syncAudio(nowMs: number, forceRestart = false): void {
    const activePlaying = playing && !waitingForAudio && !waitingForVideo && !scrubDragging;
    if (!activePlaying && pauseReason !== 'interaction') {
      stopAllAudio();
      return;
    }
    const ctx = activePlaying ? ensureAudioContext() : (audioCtx ?? undefined);
    if (!ctx || !masterGain) {
      if (!activePlaying) stopAllAudio();
      return;
    }
    // An incoming pause can commit before the first playing frame of a cut slice.
    // Only carry over a running source when it belongs to that same slice.
    if (!activePlaying && lastAudioMs !== undefined && activeCutIntervals.length > 0
      && getCutIntervalContaining(activeCutIntervals, lastAudioMs) !== getCutIntervalContaining(activeCutIntervals, nowMs)) {
      stopAllAudio();
    }
    lastAudioMs = nowMs;
    rootStage?.syncAudio(nowMs, activePlaying, playbackRate, forceRestart, 1, false, pauseReason);
  }

  // Resolve static chapter thumbnail (explicit chapter.thumbnail, or static image/svg visual fallback)
  const resolveChapterThumbnail = (ch: { start_ms: number; thumbnail?: string }): string | undefined => {
    if (ch.thumbnail) return assetUrl(ch.thumbnail);
    const vis = manifest.visuals.find(v => ch.start_ms >= v.start_ms && ch.start_ms < v.end_ms && (v.kind === 'image' || v.kind === 'svg'));
    if (!vis) return undefined;
    if (vis.kind === 'svg') return assetUrl(vis.src);
    if (vis.kind === 'image') {
      const src = vis.src ?? vis.frames?.[0]?.src;
      return src ? assetUrl(src) : undefined;
    }
    return undefined;
  };

  // Scrubber & Companion
  const setScrubDragging = (active: boolean): void => {
    if (scrubDragging === active || destroyed) return;
    scrubDragging = active;
    if (active) {
      if (playing) {
        stopPlaybackLoop();
        waitingForVideo = false;
        stopAllAudio();
        updateBufferingUi();
      }
      return;
    }
    if (playing && !waitingForAudio) {
      renderFrame(elapsedMs, false);
      if (!playing || waitingForVideo || scrubDragging || destroyed) return;
      syncAudio(elapsedMs, true);
      updateBufferingUi();
      if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
      emitState(currentPlaybackStatus());
      startPlaybackLoopSchedule();
    }
  };
  const scrubber: ScrubberController = mountScrubber(
    scrubHost,
    ms => seek(ms),
    resolveChapterThumbnail,
    setScrubDragging,
    marker => jumpToInteractionPause(marker as PlayerPauseMarker),
  );
  const companion: CompanionController = mountCompanionPanel(companionHost, {
    onSeek: ms => {
      const marker = activePauseMarkers.find(m => Math.abs(m.sourceMs - ms) < 1);
      if (marker) {
        jumpToInteractionPause(marker, true);
      } else {
        seek(ms, { fromCompanion: true });
      }
    },
    onInteractionSeek: ms => {
      heroBtn.hidden = true;
      seek(ms, { fromCompanion: true });
    },
    onReturn: ms => {
      const snapshot = savedReturnPauses;
      savedReturnPauses = undefined;
      seek(ms, { restoreInteractionPauses: snapshot, preserveInteractionPauses: true, fromCompanion: true });
    },
    onPauseMarkerSelect: marker => jumpToInteractionPause(marker as PlayerPauseMarker, true),
    onChapterSelect: ch => {
      const idx = preparedTimeline.chaptersById.get(ch.id)?.index ?? 0;
      emitParent('webvideo:chapter', {
        chapterId: ch.id,
        index: getChapterIndex(ch, idx),
        title: ch.title,
        startMs: ch.start_ms,
      });
    },
    onCutSelect: cutId => setCut(cutId),
    onManualTabSelect: () => {
      if (!playing) suppressedBoundaryTargetAtMs = elapsedMs;
    },
    onCopy: (note, chapterId) => emitParent('webvideo:copy', {
      chapterId,
      kind: note.kind,
      label: note.label,
      language: note.kind === 'note' ? undefined : note.language,
    }),
    onLink: (link, chapterId) => {
      if (playing || pauseReason === 'interaction') pause('user');
      return emitParent('webvideo:link', { chapterId, label: link.label, url: link.url, source: 'companion' }, { cancelable: true });
    },
    onClose: () => {
      recordViewerPanelToggle();
      setPanelOpen(false);
    },
    resolveThumbnail: resolveChapterThumbnail,
  });

  function recordViewerPanelToggle(): void {
    userToggledPanel = true;
  }

  function setPanelOpen(open: boolean): void {
    const nextOpen = hasCompanion ? open : false;
    const prevOpen = workspace.classList.contains('panel-open');
    const focusWasInCompanion = !nextOpen && typeof document !== 'undefined' && companionHost.contains(document.activeElement);
    workspace.classList.toggle('panel-open', nextOpen);
    panelBtn.setAttribute('aria-pressed', nextOpen ? 'true' : 'false');
    companion.setVisible?.(nextOpen);
    if (focusWasInCompanion) {
      (activeStageFullscreen || footer.hidden || panelBtn.hidden || root.classList.contains('wv-idle') ? stageEl : panelBtn).focus({ preventScroll: true });
    }
    requestAnimationFrame(resizeStage);
    if (readyEmitted && prevOpen !== nextOpen) {
      emitState(currentPlaybackStatus());
    }
  }

  function setAutoOpenCompanion(enabled: boolean): void {
    const next = Boolean(enabled);
    const changed = autoOpenCompanion !== next;
    autoOpenCompanion = next;
    autoOpenCompanionCheck.checked = next;
    savePrefs({ autoOpenCompanion: next });
    if (readyEmitted && changed) {
      emitState(currentPlaybackStatus());
    }
  }

  function revealCompanionTarget(
    target: { note?: string; link?: string; chapter?: string; tab?: CompanionTab },
    options?: { open?: boolean; userInitiated?: boolean },
  ): void {
    if (!hasCompanion) return;
    const shouldOpen = options?.open ?? true;
    const userInitiated = options?.userInitiated ?? true;
    if (userInitiated) {
      recordViewerPanelToggle();
      if (!playing) suppressedBoundaryTargetAtMs = elapsedMs;
    }
    if (shouldOpen) {
      setPanelOpen(true);
    }
    companion.reveal({
      tab: target.tab,
      chapter: target.chapter,
      note: target.note,
      link: target.link,
      focus: userInitiated && shouldOpen,
      preserveSearch: !userInitiated,
    });
  }

  function setPanelWidth(px: number): void {
    const maxPx = Math.max(300, Math.round(window.innerWidth * 0.55));
    const clamped = clamp(Math.round(px), 300, maxPx);
    workspace.style.setProperty('--wv-panel-width', `${clamped}px`);
    savePrefs({ panelWidth: clamped });
    requestAnimationFrame(resizeStage);
  }

  let dividerDragging = false;
  dividerEl.addEventListener('pointerdown', (e: PointerEvent) => {
    dividerDragging = true;
    dividerEl.classList.add('dragging');
    dividerEl.setPointerCapture(e.pointerId);
  });
  dividerEl.addEventListener('pointermove', (e: PointerEvent) => {
    if (!dividerDragging) return;
    const rect = workspace.getBoundingClientRect();
    setPanelWidth(rect.right - e.clientX);
  });
  dividerEl.addEventListener('pointerup', () => {
    dividerDragging = false;
    dividerEl.classList.remove('dragging');
  });
  dividerEl.addEventListener('pointercancel', () => {
    dividerDragging = false;
    dividerEl.classList.remove('dragging');
  });
  dividerEl.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const curW = companionHost.getBoundingClientRect().width || 360;
    setPanelWidth(curW + (e.key === 'ArrowLeft' ? 24 : -24));
  });

  if (hasCompanion && query.panel === 'open') setPanelOpen(true);

  // Stage sizing (aspect-ratio preserved)
  let resizeRafId: number | undefined;
  function scheduleResize(): void {
    if (resizeRafId !== undefined) return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = undefined;
      resizeStage();
    });
  }

  function getPerfContext(): PerfHudContext {
    return {
      playing,
      waitingForAudio: waitingForAudio || waitingForVideo,
      audioState: audioCtx ? audioCtx.state : 'idle',
      audioSampleRate: audioCtx?.sampleRate,
      dpr: typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1,
      stage: rootStage?.getPerfStats(),
    };
  }

  function resizeStage(): void {
    const rect = stageWrap.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const aspect = manifest.viewport.width / manifest.viewport.height;
    let w = rect.width;
    let h = w / aspect;
    if (h > rect.height) {
      h = rect.height;
      w = h * aspect;
    }
    if (rootStage && !rootStage.resize(w, h)) return;
    renderFrame(elapsedMs, false);
    if (perfHud.isEnabled()) perfHud.refresh(getPerfContext());
  }

  const ro = new ResizeObserver(scheduleResize);
  ro.observe(stageWrap);
  if (typeof window !== 'undefined' && window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleResize, { signal: listenerSignal });
  }

  function applyAccent(): void {
    const accent = normalizeHexColor(customAccent) ?? normalizeHexColor(query.accent) ?? normalizeHexColor(manifest.accent);
    const resolved = accent ?? '#60a5fa';
    activeAccent = resolved.toLowerCase();
    const style = document.documentElement.style;
    style.setProperty('--wv-accent', accent ?? '');
    accentInput.value = resolved;
    const [r, g, b] = [1, 3, 5].map(i => {
      const value = parseInt(resolved.slice(i, i + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    style.setProperty('--wv-accent-ink', luminance < 0.18 ? '#fff' : '#0b0f19');
  }

  let htmlFrameDismissedMenu = false;

  function hasOpenMenu(): boolean {
    return !shareMenu.hidden || !infoMenu.hidden || !settingsMenu.hidden || !musicMenu.hidden;
  }

  function closeMenus(): void {
    shareMenu.hidden = true;
    infoMenu.hidden = true;
    settingsMenu.hidden = true;
    musicMenu.hidden = true;
    shareBtn.setAttribute('aria-expanded', 'false');
    infoBtn.setAttribute('aria-expanded', 'false');
    settingsBtn.setAttribute('aria-expanded', 'false');
    musicBtn.setAttribute('aria-expanded', 'false');
  }

  const hasAutoHideChrome = (): boolean => cinemaMode || fullscreenActive;
  const canIdleHideChrome = (): boolean => (
    hasAutoHideChrome()
    && (playing || pauseReason === 'interaction')
    && !hasOpenMenu()
    && !guideDialog.open
    && !scrubber.isDragging()
  );

  function hideChromeImmediatelyIfEligible(): void {
    if (!canIdleHideChrome()) return;
    const focusInFooter = typeof document !== 'undefined'
      && (footer.contains(document.activeElement) || document.activeElement === fsExitBtn);
    if (footerHovered || fsExitHovered || focusInFooter) {
      resetIdleTimer();
      return;
    }
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    root.classList.add('wv-idle');
  }

  function resetIdleTimer(): void {
    root.classList.remove('wv-idle');
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (!canIdleHideChrome()) return;
    idleTimer = window.setTimeout(() => {
      if (canIdleHideChrome() && !footerHovered && !fsExitHovered) {
        root.classList.add('wv-idle');
      }
    }, 2200);
  }

  function setCinemaMode(on: boolean): void {
    cinemaMode = on;
    cinemaCheck.checked = on;
    root.classList.toggle('wv-cinema', on);
    if (!on && !fullscreenActive) {
      root.classList.remove('wv-idle');
    } else if (playing || pauseReason === 'interaction') {
      hideChromeImmediatelyIfEligible();
    } else {
      resetIdleTimer();
    }
    requestAnimationFrame(resizeStage);
  }

  footer.addEventListener('pointerenter', () => {
    footerHovered = true;
    resetIdleTimer();
  }, { passive: true });
  footer.addEventListener('pointermove', () => {
    footerHovered = true;
  }, { passive: true });
  footer.addEventListener('pointerleave', () => {
    footerHovered = false;
    if (canIdleHideChrome()) resetIdleTimer();
  }, { passive: true });
  fsExitBtn.addEventListener('pointerenter', () => {
    fsExitHovered = true;
    resetIdleTimer();
  }, { passive: true });
  fsExitBtn.addEventListener('pointermove', () => {
    fsExitHovered = true;
  }, { passive: true });
  fsExitBtn.addEventListener('pointerleave', () => {
    fsExitHovered = false;
    if (canIdleHideChrome()) resetIdleTimer();
  }, { passive: true });

  const wakeChromeFromEdge = (e: PointerEvent): void => {
    if (!hasAutoHideChrome()) return;
    resetIdleTimer();
    const fRect = footer.getBoundingClientRect();
    if (
      fRect.width > 0 && fRect.height > 0
      && e.clientX >= fRect.left && e.clientX <= fRect.right
      && e.clientY >= fRect.top && e.clientY <= fRect.bottom
    ) {
      footerHovered = true;
    }
    const xRect = fsExitBtn.getBoundingClientRect();
    if (
      xRect.width > 0 && xRect.height > 0
      && e.clientX >= xRect.left && e.clientX <= xRect.right
      && e.clientY >= xRect.top && e.clientY <= xRect.bottom
    ) {
      fsExitHovered = true;
    }
  };
  for (const sentinel of [chromeWakeEl, fsExitWakeEl]) {
    sentinel.addEventListener('pointerenter', wakeChromeFromEdge, { passive: true });
    sentinel.addEventListener('pointermove', wakeChromeFromEdge, { passive: true });
    sentinel.addEventListener('pointerdown', wakeChromeFromEdge, { passive: true });
    sentinel.addEventListener('click', e => e.stopPropagation());
  }

  const onStageColPointerActivity = (e: PointerEvent): void => {
    if (!hasAutoHideChrome()) return;
    const target = asDomElement(e.target);
    if (target && (footer.contains(target) || fsExitBtn.contains(target))) {
      resetIdleTimer();
      return;
    }
    // Ignore pointer interaction with stage overlays (cta, hotspot, choice) and interactive HTML views
    if (target && (target.closest('.wv-inter-item') || target.closest('.wv-layer.wv-interactive'))) {
      return;
    }
    if (e.type === 'pointerdown' && e.pointerType === 'touch') {
      resetIdleTimer();
      return;
    }
    const rect = stageCol.getBoundingClientRect();
    if (rect.height <= 0 || rect.width <= 0) return;
    const inBottomRevealStrip = !activeStageFullscreen && (rect.bottom - e.clientY <= 24);
    const inFsExitCorner = pseudoFullscreen && (e.clientY - rect.top <= 68) && (rect.right - e.clientX <= 68);
    if (inBottomRevealStrip || inFsExitCorner) {
      resetIdleTimer();
    }
  };
  stageCol.addEventListener('pointermove', onStageColPointerActivity, { passive: true });
  stageCol.addEventListener('pointerdown', onStageColPointerActivity, { passive: true });
  root.addEventListener('focusin', (e: FocusEvent) => {
    const target = asDomElement(e.target);
    if (target && (footer.contains(target) || target === fsExitBtn)) {
      resetIdleTimer();
    }
  }, { passive: true });

  // Host & HTML postMessage bridges (verified by source window, origin, shape, and session)
  window.addEventListener('message', (event: MessageEvent) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    // 1. Embed host commands from <webvideo-player>
    if (window.parent !== window && event.source === window.parent && msg.type === 'webvideo:cmd') {
      if (!isAllowedMessageOrigin(event.origin, expectedParentOrigin, { allowOpaque: true })) return;
      const cmd = parseHostCommand(msg);
      if (!cmd) return;
      switch (cmd.command) {
        case 'setAppearance':
          if (cmd.theme !== undefined) {
            themeSelect.value = cmd.theme;
            document.documentElement.dataset.theme = themeSelect.value;
            syncThemeMeta();
          }
          if ('accent' in cmd) {
            customAccent = typeof cmd.accent === 'string' ? normalizeHexColor(cmd.accent) : undefined;
            query.accent = customAccent;
            applyAccent();
          }
          rootStage?.syncHtmlContext();
          break;
        case 'play': play(); break;
        case 'pause': pause(); break;
        case 'restart': restart(); break;
        case 'seek': seek(cmd.ms); break;
        case 'setRate': setRate(cmd.rate); break;
        case 'setMuted': setMuted(cmd.muted); break;
        case 'setVolume': setVolume(cmd.volume); break;
        case 'setChapter': jumpToChapter(cmd.chapterId); break;
        case 'setCut': setCut(cmd.cutId); break;
        case 'setLang': void switchLocale(cmd.lang); break;
        case 'setPanel':
          if (hasCompanion) {
            recordViewerPanelToggle();
            setPanelOpen(cmd.open);
          }
          break;
        case 'reveal':
          revealCompanionTarget(cmd, { open: true, userInitiated: true });
          break;
      }
      return;
    }

    // 2. HTML layer iframe bridge messages (routed recursively through rootStage)
    rootStage?.handleWindowMessage(event);
  }, { signal: listenerSignal });

  function resetControlCaches(): void {
    lastTimeText = '';
    lastChapterPillText = '';
    lastPrevDisabled = undefined;
    lastNextDisabled = undefined;
    lastCaptionHidden = Boolean(captionsEl.hidden);
    lastCaptionText = captionsEl.textContent ?? '';
  }

  function collectScopedPauseKeys(
    snapshot: TriggeredPausesSnapshot,
    prefix = '',
    out: string[] = [],
  ): string[] {
    for (const key of snapshot.own) {
      out.push(prefix ? `${prefix}/${key}` : key);
    }
    for (const [childId, childSnap] of Object.entries(snapshot.children)) {
      const childPrefix = prefix ? `${prefix}/${childId}` : childId;
      collectScopedPauseKeys(childSnap, childPrefix, out);
    }
    return out;
  }

  function collectMarkerScopedKeyOccurrences(
    markers: readonly PlayerPauseMarker[],
    targetMarker: PlayerPauseMarker,
    chapter?: WebVideoChapter,
  ): Map<string, number> {
    const counts = new Map<string, number>();
    const targetKeys = new Set(collectScopedPauseKeys(targetMarker.triggered));
    const result = new Map<string, number>();
    for (const m of markers) {
      if (chapter && (m.sourceMs < chapter.start_ms || m.sourceMs >= chapter.end_ms)) continue;
      const keys = new Set(collectScopedPauseKeys(m.triggered));
      if (m === targetMarker) {
        for (const k of targetKeys) {
          result.set(k, counts.get(k) ?? 0);
        }
        break;
      }
      for (const k of keys) {
        if (targetKeys.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    return result;
  }

  function findMatchingLocalePauseMarker(
    keyOccurrences: ReadonlyMap<string, number>,
    targetChapter?: WebVideoChapter,
  ): PlayerPauseMarker | undefined {
    const seen = new Map<string, number>();
    let fallback: PlayerPauseMarker | undefined;
    for (const m of activePauseMarkers) {
      if (targetChapter && (m.sourceMs < targetChapter.start_ms || m.sourceMs >= targetChapter.end_ms)) continue;
      const keys = new Set(collectScopedPauseKeys(m.triggered));
      for (const k of keys) {
        const wantOcc = keyOccurrences.get(k);
        if (wantOcc === undefined) continue;
        const curOcc = seen.get(k) ?? 0;
        seen.set(k, curOcc + 1);
        if (curOcc === wantOcc) return m;
        fallback = m;
      }
    }
    return fallback;
  }

  function mergeTriggeredPausesSnapshots(
    target: TriggeredPausesSnapshot,
    incoming: TriggeredPausesSnapshot,
  ): void {
    for (const key of incoming.own) {
      if (!target.own.includes(key)) target.own.push(key);
    }
    for (const [childId, childSnap] of Object.entries(incoming.children)) {
      const existing = target.children[childId];
      if (existing) {
        mergeTriggeredPausesSnapshots(existing, childSnap);
      } else {
        const cloned: TriggeredPausesSnapshot = { own: [], children: {} };
        mergeTriggeredPausesSnapshots(cloned, childSnap);
        target.children[childId] = cloned;
      }
    }
  }

  function refreshPauseMarkers(): void {
    const markersByRoundedMs = new Map<number, { displayMs: number; sourceMs: number; triggered: TriggeredPausesSnapshot; label?: string }>();
    for (const point of rootStage?.collectInteractionPausePoints() ?? []) {
      const pauseAtMs = point.sourceMs;
      if (activeCutIntervals.length > 0 && !isTimeInCutIntervals(activeCutIntervals, pauseAtMs)) continue;
      const displayMs = activeCutIntervals.length > 0 ? sourceToCutTime(activeCutIntervals, pauseAtMs) : pauseAtMs;
      const rounded = Math.round(displayMs);
      const existing = markersByRoundedMs.get(rounded);
      if (existing) {
        mergeTriggeredPausesSnapshots(existing.triggered, point.triggered);
        if (!existing.label && point.label) existing.label = point.label;
      } else {
        const triggered: TriggeredPausesSnapshot = { own: [], children: {} };
        mergeTriggeredPausesSnapshots(triggered, point.triggered);
        markersByRoundedMs.set(rounded, { displayMs, sourceMs: pauseAtMs, triggered, label: point.label });
      }
    }
    activePauseMarkers = [...markersByRoundedMs.values()].sort((a, b) => a.displayMs - b.displayMs);

    const interactionPoints: CompanionInteractionPoint[] = [];
    for (const m of activePauseMarkers) {
      const ownIds = m.triggered.own.map(k => k.replace(/:(start|end)$/, ''));
      interactionPoints.push({
        id: `pause:${Math.round(m.sourceMs)}`,
        interactionIds: ownIds.length > 0 ? ownIds : undefined,
        sourceMs: m.sourceMs,
        label: m.label?.trim() || 'Interactive pause',
        kind: 'pause',
        pauseMarker: m,
      });
    }
    for (const inter of manifest.interactions ?? []) {
      if (inter.pause) continue;
      if (inter.kind !== 'hotspot' && inter.kind !== 'choice') continue;
      let targetMs = inter.start_ms;
      if (activeCutIntervals.length > 0) {
        const overlappingSeg = activeCutIntervals.find(
          seg => Math.min(inter.end_ms, seg.endMs) > Math.max(inter.start_ms, seg.startMs),
        );
        if (!overlappingSeg) continue;
        targetMs = Math.max(inter.start_ms, overlappingSeg.startMs);
      }
      const label = inter.label?.trim()
        || (inter.kind === 'choice'
          ? inter.choices.map(c => c.label.trim()).filter(Boolean).join(' / ')
          : '')
        || (inter.kind === 'hotspot' ? 'Interactive hotspot' : 'Interactive choice');
      interactionPoints.push({
        id: inter.id,
        interactionIds: [inter.id],
        sourceMs: targetMs,
        label,
        kind: inter.kind,
      });
    }
    interactionPoints.sort((a, b) => a.sourceMs - b.sourceMs);

    const interactiveChapterIds = new Set<string>();
    for (const pt of interactionPoints) {
      const ch = findContainingChapterAt(preparedTimeline.chapters, pt.sourceMs);
      if (ch) interactiveChapterIds.add(ch.id);
    }
    for (const v of manifest.visuals ?? []) {
      if (v.kind !== 'html' || v.interactive_on_pause === false) continue;
      const effectiveEndMs = Math.max(v.start_ms + 1, v.end_ms - (v.exit?.duration_ms ?? 0));
      for (const ch of preparedTimeline.chapters) {
        const lo = Math.max(v.start_ms, ch.start_ms);
        const hi = Math.min(effectiveEndMs, ch.end_ms);
        if (hi <= lo) continue;
        if (
          activeCutIntervals.length > 0
          && !activeCutIntervals.some(seg => Math.min(hi, seg.endMs) > Math.max(lo, seg.startMs))
        ) {
          continue;
        }
        interactiveChapterIds.add(ch.id);
      }
    }
    companion.setInteractions?.(interactionPoints, interactiveChapterIds);
  }

  function applyCut(cutId: string | undefined): void {
    const cuts = manifest.cuts ?? [];
    activeCut = cuts.find(c => c.id === cutId);
    activeCutIntervals = resolveCutIntervals(preparedTimeline.chapters, activeCut);
    cutChapters.clear();
    navigableChapters = preparedTimeline.chapters;
    if (activeCutIntervals.length > 0) {
      const included: WebVideoChapter[] = [];
      for (const ch of preparedTimeline.chapters) {
        const startMs = firstIncludedTimeForChapter(activeCutIntervals, ch);
        if (startMs === undefined) continue;
        cutChapters.set(ch.id, { position: included.length, startMs });
        included.push(ch);
      }
      navigableChapters = included;
    }
    companion.setCuts(cuts, activeCut?.id);
    refreshPauseMarkers();
  }

  function buildLayers(cutId: string | undefined): void {
    const buildRev = revisionId;
    rootStage?.destroy();
    rootStage = undefined;
    savedReturnPauses = undefined;
    resetControlCaches();
    applyAccent();
    rootStage = createWebVideoStage({
      manifest,
      manifestUrl,
      prepared: preparedTimeline,
      cacheBust: currentCacheBust,
      proxyOrigin,
      allowedOrigin,
      stageEl,
      stageGroup,
      frameGroup,
      stageEffectsCanvas,
      interactionsHost,
      ancestorUrls: new Set([canonicalManifestUrl(manifestUrl.href)]),
      depth: 0,
      playMusic: true,
      allowReveal: hasCompanion,
      host: {
        ensureAudioContext,
        getAudioContext: () => audioCtx,
        getAudioDecodeContext,
        getActiveCutId: () => activeCut?.id,
        getActiveCutIntervals: () => activeCutIntervals,
        getRuntimeContext: () => ({
          theme: getActiveTheme(),
          accent: activeAccent,
          captionsEnabled: captionsEnabled && (manifest.captions?.length ?? 0) > 0,
          reducedMotion,
          pageUrl: runtimeOrigin !== 'null' && typeof location !== 'undefined' ? location.href : undefined,
          runtimeOrigin,
          defaultBundleUrl,
          shareUrlDisabled,
          rootCutId: activeCut?.id,
          rootLang: manifest.lang,
        }),
        getDestinationNode: () => {
          ensureAudioContext();
          return masterGain;
        },
        onAudioDecoded: () => {
          if (buildRev !== revisionId) return;
          if ((playing && !waitingForAudio && !waitingForVideo && !scrubDragging) || (!playing && pauseReason === 'interaction')) {
            syncAudio(elapsedMs, false);
          }
        },
        onVideoBufferingChange: buffering => {
          if (buildRev !== revisionId || destroyed) return;
          if (buffering) {
            if (!playing || scrubDragging) return;
            const changed = !waitingForVideo;
            waitingForVideo = true;
            stopPlaybackLoop();
            stopAllAudio();
            rootStage?.holdForBuffering();
            updateBufferingUi();
            if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
            if (changed) emitState('buffering');
            return;
          }
          if (!waitingForVideo) return;
          waitingForVideo = false;
          updateBufferingUi();
          if (playing && !waitingForAudio && !scrubDragging) {
            renderFrame(elapsedMs, false);
            if (!playing || waitingForVideo || scrubDragging || buildRev !== revisionId) return;
            syncAudio(elapsedMs, true);
            if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
            emitState('playing');
            startPlaybackLoopSchedule();
          } else if (perfHud.isEnabled()) {
            perfHud.refresh(getPerfContext(), true);
          }
        },
        onMediaError: err => {
          if (buildRev !== revisionId || destroyed) return;
          showMediaError(err.message);
          emitParent('webvideo:error', {
            message: err.message,
            visualId: err.visualId,
            src: err.src,
          });
        },
        getAudioState: () => ({
          elapsedMs,
          playing: playing && !waitingForAudio && !waitingForVideo && !scrubDragging,
          rate: playbackRate,
          muted,
          volume,
          musicMuted,
          musicVolume,
        }),
        onInteractionAction: (inter, action, choice, handledByAnchor) => {
          if (buildRev !== revisionId) return false;
          const effectiveAction = choice?.action ?? action;
          emitParent('webvideo:interaction', {
            id: inter.id,
            kind: inter.kind,
            label: inter.label,
            action: effectiveAction,
            ...(choice ? {
              choice: { ...(choice.id !== undefined ? { id: choice.id } : {}), label: choice.label },
              ...(choice.id !== undefined ? { choiceId: choice.id } : {}),
            } : {}),
          });
          const seekAct = effectiveAction.seek;
          const resumeAct = effectiveAction.playback === 'resume';
          const pauseAct = effectiveAction.playback === 'pause';
          const revealAct = effectiveAction.reveal;
          const linkUrl = effectiveAction.url;
          const returnMs = elapsedMs;
          const returnPauses = revealAct ? rootStage?.getTriggeredPauses() : undefined;

          if ((pauseAct || linkUrl) && (playing || pauseReason === 'interaction')) {
            pause('user');
          }
          if (seekAct) {
            if (seekAct.chapter !== undefined) jumpToChapter(seekAct.chapter, { enterInteractionPause: false });
            else seek(seekAct.at_ms);
          }
          if (!pauseAct && !linkUrl) {
            if (seekAct) {
              if (!playing) play();
            } else if (resumeAct) {
              if (elapsedMs >= inter.end_ms - 40) {
                const targetEnd = Math.min(manifest.duration_ms, inter.end_ms);
                if (activeCutIntervals.length > 0) {
                  const snapped = snapSourceTimeToCut(activeCutIntervals, targetEnd);
                  elapsedMs = snapped.timeMs;
                  rootStage?.resetInteractionClock();
                  lastCompanionPlayMs = undefined;
                  includeCompanionStartNext = false;
                } else {
                  elapsedMs = targetEnd;
                }
              }
              play();
            }
          }
          if (revealAct && hasCompanion) {
            recordViewerPanelToggle();
            if (!playing) suppressedBoundaryTargetAtMs = elapsedMs;
            savedReturnPauses = returnPauses;
            setPanelOpen(true);
            companion.reveal({
              note: revealAct.note,
              link: revealAct.link,
              chapter: revealAct.chapter,
              tab: revealAct.tab,
              returnMs,
            });
          }
          if (linkUrl) {
            const href = safeHref(linkUrl);
            if (!href) return false;
            const allowDefault = emitParent('webvideo:link', {
              interactionId: inter.id,
              label: choice?.label || inter.label || href,
              url: href,
              source: 'stage',
            }, { cancelable: true });
            if (!allowDefault) return false;
            if (!handledByAnchor) {
              window.open(href, '_blank', 'noopener,noreferrer');
            }
          }
          return true;
        },
        onPauseRequest: pauseAtMs => {
          if (buildRev !== revisionId) return;
          if (typeof pauseAtMs === 'number') {
            const clampedMs = clamp(pauseAtMs, 0, manifest.duration_ms);
            if (playing && !waitingForAudio && !waitingForVideo) syncCompanionCues(clampedMs, false, false);
            elapsedMs = clampedMs;
          }
          pause('interaction');
        },
        onNavigate: targetMs => {
          if (buildRev !== revisionId) return;
          const keepPause = !playing && pauseReason === 'interaction';
          seek(targetMs, keepPause ? { preserveInteractionPauses: true, keepInteractionPause: true } : undefined);
        },
        onShortcutKey: key => {
          if (buildRev !== revisionId) return;
          if (guideDialog.open && key !== 'Escape') return;
          handleShortcutKey(key);
        },
        onHtmlFramePointerDown: () => {
          if (buildRev !== revisionId) return;
          htmlFrameDismissedMenu = hasOpenMenu();
          if (htmlFrameDismissedMenu) closeMenus();
        },
        onHtmlStageClick: () => {
          if (buildRev !== revisionId) return;
          const dismissed = htmlFrameDismissedMenu || hasOpenMenu();
          htmlFrameDismissedMenu = false;
          closeMenus();
          if (dismissed) return;
          if (playing) pause();
          else if (pauseReason !== 'interaction') play();
        },
        onSubStageLoaded: () => {
          if (buildRev !== revisionId) return;
          musicBtn.hidden = !(rootStage?.hasAudibleMusic() ?? false);
          refreshPauseMarkers();
          if (pendingLocalePauseRestore && pendingLocalePauseRestore.revisionId === revisionId && !playing) {
            const restoreTargetChapter = pendingLocalePauseRestore.chapterId
              ? preparedTimeline.chaptersById.get(pendingLocalePauseRestore.chapterId)?.chapter
              : undefined;
            const marker = findMatchingLocalePauseMarker(
              pendingLocalePauseRestore.keyOccurrences,
              restoreTargetChapter,
            );
            if (marker) {
              pendingLocalePauseRestore = undefined;
              jumpToInteractionPause(marker);
              return;
            }
          }
          if (pendingInitialDeepLinkPause && !playing) {
            const marker = activePauseMarkers.find(m => Math.abs(m.sourceMs - elapsedMs) < 1);
            if (marker) {
              const enteredLate = pauseReason !== 'interaction' || !heroBtn.hidden;
              heroBtn.hidden = true;
              rootStage?.restoreTriggeredPauses(marker.triggered);
              pauseReason = 'interaction';
              updateInteractionPauseUi();
              hideChromeImmediatelyIfEligible();
              renderFrame(elapsedMs, true);
              if (enteredLate && readyEmitted) emitState('paused');
              return;
            }
          }
          renderFrame(elapsedMs, true);
        },
      },
    });

    // Companion chapters & hero metadata
    const chapters = [...preparedTimeline.chapters];
    companion.setChapters(chapters, manifest.duration_ms);
    companion.setRevealRefs(
      preparedTimeline.revealRefsByNote,
      preparedTimeline.revealRefsByLink,
      preparedTimeline.revealRefsByChapter,
    );
    const hasResources = chapters.some(c => (c.notes?.length ?? 0) > 0 || (c.links?.length ?? 0) > 0);
    panelBtn.dataset.resources = hasResources ? 'true' : 'false';
    musicBtn.hidden = !(rootStage?.hasAudibleMusic() ?? false);
    triggeredCompanionCues.clear();
    suppressedBoundaryTargetAtMs = undefined;
    lastCompanionPlayMs = undefined;
    if (hasCompanion) {
      if (!initialCompanionInitialized) {
        if (query.panel === 'open') setPanelOpen(true);
        else if (query.panel === 'closed') setPanelOpen(false);
        else if (query.note || query.link) setPanelOpen(true);
        else if (autoOpenCompanion && typeof manifest.companion?.open === 'boolean') {
          setPanelOpen(manifest.companion.open);
        }
      } else if (!userToggledPanel && autoOpenCompanion && query.panel === undefined && !query.note && !query.link && typeof manifest.companion?.open === 'boolean') {
        setPanelOpen(manifest.companion.open);
      }
    }

    heroTitleEl.textContent = manifest.title ?? '';
    if (manifest.poster && query.startSec === undefined && !query.chapter && !query.autoplay) {
      posterImg.src = assetUrl(manifest.poster);
      posterImg.hidden = false;
    } else {
      posterImg.hidden = true;
    }
    const metaParts: string[] = [formatTimeMs(manifest.duration_ms)];
    if (chapters.length > 0) metaParts.push(`${chapters.length} chapters`);
    if (hasCompanion) {
      if (chapters.some(c => (c.transcript?.length ?? 0) > 0)) metaParts.push('Transcript (/)');
      if (chapters.some(c => (c.notes?.length ?? 0) > 0)) metaParts.push('Notes');
      if (chapters.some(c => (c.links?.length ?? 0) > 0)) metaParts.push('Links');
    }
    heroMetaEl.textContent = metaParts.join(' · ');
    const hasChapters = (manifest.chapters?.length ?? 0) > 0;
    prevBtn.hidden = !hasChapters;
    nextBtn.hidden = !hasChapters;
    chapterPill.hidden = !hasChapters;
    chapterPill.disabled = !hasCompanion;

    // Captions tracks
    const tracks = manifest.captions ?? [];
    ccBtn.hidden = tracks.length === 0;
    ccSelect.hidden = tracks.length <= 1;
    ccSelect.innerHTML = '';
    if (tracks.length > 0) {
      const defTrack = tracks.find(t => t.default) ?? tracks[0];
      selectedCaptionLang = defTrack.lang;
      for (const t of tracks) {
        const opt = document.createElement('option');
        opt.value = t.lang;
        opt.textContent = t.label;
        opt.selected = t.lang === selectedCaptionLang;
        ccSelect.appendChild(opt);
      }
      ccBtn.setAttribute('aria-pressed', captionsEnabled ? 'true' : 'false');
    }

    // Chapters & Cuts selectors in Share menu
    const cuts = manifest.cuts ?? [];
    applyCut(cutId);
    shareCaptionsRow.hidden = (manifest.captions ?? []).length === 0;
    shareCutSelect.hidden = cuts.length === 0;
    shareCutSelect.innerHTML = '';
    if (cuts.length > 0) {
      const fullOpt = document.createElement('option');
      fullOpt.value = '';
      fullOpt.textContent = 'Full';
      shareCutSelect.appendChild(fullOpt);
      for (const c of cuts) {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = c.label;
        shareCutSelect.appendChild(opt);
      }
      shareCutSelect.value = activeCut?.id ?? '';
    }
    populateShareChapters(activeCut);

    // Locales selector (uses merged catalog retained across switches)
    const locales = [...knownLocales.values()];
    const currentLangKey = (manifest.lang ?? activeLang ?? '').toLowerCase();
    langSelect.hidden = locales.length === 0;
    langSelect.innerHTML = '';
    if (locales.length > 0) {
      for (const loc of locales) {
        const opt = document.createElement('option');
        opt.value = loc.lang;
        opt.textContent = loc.label;
        opt.selected = loc.lang.toLowerCase() === currentLangKey;
        langSelect.appendChild(opt);
      }
    }
    if (!infoMenu.hidden) updateInfoMenu();
  }

  function resolveTrackCues(track: WebVideoCaptionTrack): WebVideoCaptionCue[] | undefined {
    if (track.cues && track.cues.length > 0) {
      return track.cues;
    }
    if (!track.src) return undefined;
    const vttUrl = assetUrl(track.src);
    if (!vttUrl) return undefined;
    if (loadedVttCues.has(vttUrl)) {
      return loadedVttCues.get(vttUrl) ?? undefined;
    }
    if (!pendingVttLoads.has(vttUrl)) {
      const fetchRev = revisionId;
      pendingVttLoads.add(vttUrl);
      const vttInit: RequestInit = {
        ...(currentCacheBust ? { cache: 'no-store' } : {}),
        ...(sameOriginOnly ? { redirect: 'manual' } : {}),
      };
      void fetch(vttUrl, vttInit)
        .then(res => {
          if (sameOriginOnly && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))) {
            return Promise.reject(new Error('Redirected VTT URL is not allowed'));
          }
          return res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`));
        })
        .then(text => {
          if (fetchRev !== revisionId) return;
          loadedVttCues.set(vttUrl, parseWebVtt(text));
        })
        .catch(() => {
          if (fetchRev !== revisionId) return;
          loadedVttCues.set(vttUrl, null);
        })
        .finally(() => {
          if (fetchRev !== revisionId) return;
          pendingVttLoads.delete(vttUrl);
          renderCaptions(elapsedMs);
        });
    }
    return undefined;
  }

  function renderCaptions(nowMs: number, holdEndMs?: number): void {
    const tracks = manifest.captions ?? [];
    if (!captionsEnabled || tracks.length === 0) {
      if (!lastCaptionHidden) {
        lastCaptionHidden = true;
        captionsEl.hidden = true;
      }
      return;
    }
    const track: WebVideoCaptionTrack = tracks.find(t => t.lang === selectedCaptionLang) ?? tracks[0];
    const cues = resolveTrackCues(track);
    const cue = (cues ?? []).find(c => isIntervalActive(c.start_ms, c.end_ms, nowMs, holdEndMs));
    if (!cue) {
      if (!lastCaptionHidden) {
        lastCaptionHidden = true;
        captionsEl.hidden = true;
      }
      return;
    }
    const nextText = cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text;
    if (lastCaptionHidden) {
      lastCaptionHidden = false;
      captionsEl.hidden = false;
    }
    if (lastCaptionText !== nextText) {
      lastCaptionText = nextText;
      captionsEl.textContent = nextText;
    }
  }

  function applyCompanionTarget(
    target: { tab?: CompanionTab; chapter?: string; note?: string; link?: string } | undefined,
    options?: { preserveSearch?: boolean },
  ): boolean {
    if (!hasCompanion || !target) return false;
    if (target.note || target.link || target.chapter) {
      companion.reveal({
        note: target.note,
        link: target.link,
        chapter: target.chapter,
        focus: false,
        preserveSearch: options?.preserveSearch ?? true,
      });
      return true;
    }
    if (target.tab) {
      companion.setTab(target.tab);
      return true;
    }
    return false;
  }

  function markTriggeredCompanionCuesBefore(atMs: number): void {
    const cues = manifest.companion?.cues;
    if (!cues || cues.length === 0) return;
    for (let i = 0; i < cues.length; i++) {
      if (cues[i].at_ms < atMs) {
        triggeredCompanionCues.add(i);
      }
    }
  }

  function syncDeterministicCompanionTarget(atMs: number): void {
    if (!hasCompanion) return;
    markTriggeredCompanionCuesBefore(atMs);
    const activeCue = resolveActiveCompanionCueAt(manifest.companion?.cues, atMs, activeCutIntervals);
    if (activeCue) {
      applyCompanionTarget(activeCue, { preserveSearch: true });
      return;
    }
    if (manifest.companion && (manifest.companion.note || manifest.companion.link || manifest.companion.chapter || manifest.companion.tab)) {
      applyCompanionTarget(manifest.companion, { preserveSearch: true });
      return;
    }
    if (manifest.companion?.cues && manifest.companion.cues.length > 0) {
      companion.setTab('transcript');
    }
  }

  function flushCompanionCuesInRange(
    startMs: number,
    endMs: number,
    includeStart: boolean,
    excludeEnd: boolean,
  ): void {
    if (!hasCompanion) return;
    const cues = manifest.companion?.cues;
    if (!cues || cues.length === 0 || endMs < startMs) return;
    const crossed = collectCrossedCompanionCues(cues, startMs, endMs, triggeredCompanionCues, includeStart, excludeEnd);
    for (const item of crossed) {
      triggeredCompanionCues.add(item.index);
      if (autoOpenCompanion && typeof item.cue.open === 'boolean') {
        setPanelOpen(item.cue.open);
      }
      if (item.cue.tab !== undefined || item.cue.chapter !== undefined || item.cue.note !== undefined || item.cue.link !== undefined) {
        if (suppressedBoundaryTargetAtMs !== undefined && item.cue.at_ms === suppressedBoundaryTargetAtMs) {
          continue;
        }
        suppressedBoundaryTargetAtMs = undefined;
        applyCompanionTarget(item.cue, { preserveSearch: true });
      }
    }
    if (suppressedBoundaryTargetAtMs !== undefined && endMs > suppressedBoundaryTargetAtMs) {
      suppressedBoundaryTargetAtMs = undefined;
    }
  }

  function syncCompanionCues(nowMs: number, isSeek: boolean, excludeEndBoundary = false): void {
    const cues = manifest.companion?.cues;
    if (!playing) {
      lastCompanionPlayMs = undefined;
      includeCompanionStartNext = false;
      return;
    }
    if (isSeek) {
      lastCompanionPlayMs = nowMs;
      includeCompanionStartNext = false;
      return;
    }
    const prevMs = lastCompanionPlayMs ?? nowMs;
    const includeStart = includeCompanionStartNext || lastCompanionPlayMs === undefined;
    includeCompanionStartNext = false;
    lastCompanionPlayMs = nowMs;
    if (!cues || cues.length === 0) return;
    flushCompanionCuesInRange(prevMs, nowMs, includeStart, excludeEndBoundary);
  }

  function renderFrame(nowMs: number, isSeek: boolean): void {
    // Hold the final frame at exact endBoundary instead of dropping to a blank stage
    const lastCutEnd = activeCutIntervals.length > 0 ? activeCutIntervals[activeCutIntervals.length - 1].endMs : manifest.duration_ms;
    const endBoundary = Math.min(manifest.duration_ms, lastCutEnd);
    const holdEndMs = endBoundary > 0 && nowMs >= endBoundary ? endBoundary : undefined;
    const visualNowMs = holdEndMs ?? Math.max(0, nowMs);

    const mediaPlaying = playing && !waitingForAudio && !scrubDragging;
    const wasPlaying = mediaPlaying;
    const wasWaitingForVideo = waitingForVideo;
    rootStage?.renderFrame(visualNowMs, isSeek, mediaPlaying, playbackRate, muted, volume);
    // If an interaction pause rewound and paused playback synchronously, pause() already rendered the updated clock
    if (wasPlaying && !playing) return;
    if (wasWaitingForVideo && waitingForVideo) rootStage?.holdForBuffering();
    renderCaptions(visualNowMs, holdEndMs);
    scrubber.update(nowMs, manifest.duration_ms, manifest.chapters, activeCutIntervals, activePauseMarkers);
    companion.setActiveTime(visualNowMs, mediaPlaying && !waitingForVideo, holdEndMs);
    if (!waitingForAudio && !waitingForVideo && !scrubDragging) syncCompanionCues(nowMs, isSeek);
    const displayElapsedMs = activeCutIntervals.length > 0 ? sourceToCutTime(activeCutIntervals, nowMs) : nowMs;
    const displayTotalMs = activeCutIntervals.length > 0 ? getCutTotalDuration(activeCutIntervals) : manifest.duration_ms;
    const nextTimeText = `${formatTimeMs(displayElapsedMs)} / ${formatTimeMs(displayTotalMs)}`;
    if (lastTimeText !== nextTimeText) {
      lastTimeText = nextTimeText;
      timeLabel.textContent = nextTimeText;
    }

    const ch = companion.getActiveChapter();
    const nextChapterId = ch?.id;
    if (nextChapterId !== lastChapterId) {
      lastChapterId = nextChapterId;
      if (ch && readyEmitted) {
        const chAllIdx = preparedTimeline.chaptersById.get(ch.id)?.index ?? 0;
        const displayIdx = getChapterIndex(ch, chAllIdx);
        emitParent('webvideo:chapter', { chapterId: ch.id, index: displayIdx, title: ch.title, startMs: ch.start_ms });
      }
    }
    if (ch) {
      const chAllIdx = preparedTimeline.chaptersById.get(ch.id)?.index ?? 0;
      const displayIdx = getChapterIndex(ch, chAllIdx);
      const idxStr = String(displayIdx).padStart(2, '0');
      const totalStr = String(preparedTimeline.chapters.length).padStart(2, '0');
      const nextPillText = `${idxStr}/${totalStr} · ${ch.title} ▾`;
      if (lastChapterPillText !== nextPillText) {
        lastChapterPillText = nextPillText;
        chapterPill.textContent = nextPillText;
      }
      const navPos = activeCut ? (cutChapters.get(ch.id)?.position ?? -1) : chAllIdx;
      const nextPrevDisabled = navPos <= 0;
      const nextNextDisabled = navPos < 0 || navPos >= navigableChapters.length - 1;
      if (lastPrevDisabled !== nextPrevDisabled) {
        lastPrevDisabled = nextPrevDisabled;
        prevBtn.disabled = nextPrevDisabled;
      }
      if (lastNextDisabled !== nextNextDisabled) {
        lastNextDisabled = nextNextDisabled;
        nextBtn.disabled = nextNextDisabled;
      }
    } else {
      if (lastChapterPillText !== 'Chapters') {
        lastChapterPillText = 'Chapters';
        chapterPill.textContent = 'Chapters';
      }
      if (lastPrevDisabled !== true) {
        lastPrevDisabled = true;
        prevBtn.disabled = true;
      }
      if (lastNextDisabled !== true) {
        lastNextDisabled = true;
        nextBtn.disabled = true;
      }
    }
  }

  function getStateSnapshot(
    status: WebVideoDirectPlayerState['status'] = readyEmitted ? currentPlaybackStatus() : 'ready',
  ): WebVideoDirectPlayerState {
    return {
      status,
      pauseReason: status === 'paused' ? pauseReason : undefined,
      elapsedMs: Math.round(elapsedMs),
      durationMs: manifest.duration_ms,
      chapterId: lastChapterId,
      cutId: activeCut?.id,
      lang: manifest.lang,
      rate: playbackRate,
      muted,
      panelOpen: hasCompanion && workspace.classList.contains('panel-open'),
      autoOpenCompanion,
    };
  }

  function emitState(status: WebVideoDirectPlayerState['status']): void {
    emitParent('webvideo:state', { ...getStateSnapshot(status) });
  }

  function tick(ts: number): void {
    rafId = 0;
    if (!isActivelyPlaying()) return;
    stepPlayback(ts, true);
  }

  function stepPlayback(ts: number, fromRaf: boolean): void {
    if (!isActivelyPlaying()) return;
    lastStepPerfMs = performance.now();
    const prevElapsedMs = elapsedMs;
    elapsedMs = Math.max(prevElapsedMs, samplePlaybackClock(playbackRate, ts));

    let forceAudioRestart = false;
    let reanchorClock = false;

    if (activeCutIntervals.length > 0) {
      const prevSegIdx = activeCutIntervals.findIndex(seg => prevElapsedMs >= seg.startMs && prevElapsedMs < seg.endMs);
      const next = snapSourceTimeToCut(activeCutIntervals, elapsedMs);
      const nextSegIdx = next.ended
        ? -1
        : activeCutIntervals.findIndex(seg => next.timeMs >= seg.startMs && next.timeMs < seg.endMs);

      if (next.ended) {
        if (prevSegIdx >= 0) {
          const prevSeg = activeCutIntervals[prevSegIdx];
          const pausedAt = rootStage?.flushInteractionPauseBefore(prevSeg.endMs);
          if (pausedAt !== undefined) return;
          syncCompanionCues(prevSeg.endMs, false, true);
          for (let k = prevSegIdx + 1; k < activeCutIntervals.length; k++) {
            const seg = activeCutIntervals[k];
            lastCompanionPlayMs = seg.startMs;
            includeCompanionStartNext = true;
            const midPaused = rootStage?.flushInteractionPauseBefore(seg.endMs, seg.startMs, true);
            if (midPaused !== undefined) return;
            flushCompanionCuesInRange(seg.startMs, seg.endMs, true, true);
          }
        }
        if (loop) {
          elapsedMs = activeCutIntervals[0].startMs;
          rootStage?.resetInteractionPauses();
          triggeredCompanionCues.clear();
          suppressedBoundaryTargetAtMs = undefined;
          lastCompanionPlayMs = undefined;
          syncDeterministicCompanionTarget(elapsedMs);
          forceAudioRestart = true;
          reanchorClock = true;
        } else {
          const lastEnd = activeCutIntervals[activeCutIntervals.length - 1].endMs;
          elapsedMs = lastEnd;
          rootStage?.resetInteractionClock();
          lastCompanionPlayMs = elapsedMs;
          includeCompanionStartNext = false;
          renderFrame(elapsedMs, true);
          if (!playing) return;
          pause('ended');
          emitParent('webvideo:ended', { elapsedMs: Math.round(elapsedMs) });
          return;
        }
      } else if (next.timeMs !== elapsedMs || (prevSegIdx >= 0 && nextSegIdx !== prevSegIdx)) {
        if (prevSegIdx >= 0) {
          const prevSeg = activeCutIntervals[prevSegIdx];
          const pausedAt = rootStage?.flushInteractionPauseBefore(prevSeg.endMs);
          if (pausedAt !== undefined) return;
          syncCompanionCues(prevSeg.endMs, false, true);
          if (nextSegIdx > prevSegIdx) {
            for (let k = prevSegIdx + 1; k < nextSegIdx; k++) {
              const midSeg = activeCutIntervals[k];
              lastCompanionPlayMs = midSeg.startMs;
              includeCompanionStartNext = true;
              const midPaused = rootStage?.flushInteractionPauseBefore(midSeg.endMs, midSeg.startMs, true);
              if (midPaused !== undefined) return;
              flushCompanionCuesInRange(midSeg.startMs, midSeg.endMs, true, true);
            }
          }
        }
        if (next.timeMs !== elapsedMs) {
          elapsedMs = next.timeMs;
          rootStage?.resetInteractionClock();
          lastCompanionPlayMs = undefined;
          includeCompanionStartNext = false;
          reanchorClock = true;
        } else if (nextSegIdx >= 0) {
          const nextSeg = activeCutIntervals[nextSegIdx];
          rootStage?.setInteractionClock(nextSeg.startMs, true);
          lastCompanionPlayMs = nextSeg.startMs;
          includeCompanionStartNext = true;
        }
        forceAudioRestart = true;
      }
    } else if (elapsedMs >= manifest.duration_ms) {
      if (rootStage?.flushInteractionPauseBefore(manifest.duration_ms) !== undefined) return;
      if (loop) {
        elapsedMs = 0;
        rootStage?.resetInteractionPauses();
        triggeredCompanionCues.clear();
        suppressedBoundaryTargetAtMs = undefined;
        lastCompanionPlayMs = undefined;
        syncDeterministicCompanionTarget(0);
        forceAudioRestart = true;
        reanchorClock = true;
      } else {
        elapsedMs = manifest.duration_ms;
        renderFrame(elapsedMs, false);
        if (!playing) return;
        pause('ended');
        emitParent('webvideo:ended', { elapsedMs: Math.round(elapsedMs) });
        return;
      }
    }

    if (reanchorClock) {
      anchorPlaybackClock(elapsedMs, ts);
    }

    const hudActive = fromRaf && perfHud.isEnabled();
    const frameStart = hudActive ? performance.now() : 0;
    renderFrame(elapsedMs, false);
    if (!isActivelyPlaying()) return;
    syncAudio(elapsedMs, forceAudioRestart);
    if (hudActive) perfHud.recordFrame(ts, performance.now() - frameStart, getPerfContext());
    if (fromRaf && !rafId) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function play(): void {
    const endLimit = activeCutIntervals.length > 0
      ? activeCutIntervals[activeCutIntervals.length - 1].endMs
      : manifest.duration_ms;
    const resumingFromInteraction = pauseReason === 'interaction' && elapsedMs < endLimit;
    if (elapsedMs >= endLimit) {
      elapsedMs = activeCutIntervals[0]?.startMs ?? 0;
      rootStage?.resetInteractionPauses();
      triggeredCompanionCues.clear();
      suppressedBoundaryTargetAtMs = undefined;
      syncDeterministicCompanionTarget(elapsedMs);
    } else if (activeCutIntervals.length > 0) {
      const snapped = snapSourceTimeToCut(activeCutIntervals, elapsedMs);
      elapsedMs = snapped.ended ? activeCutIntervals[0].startMs : snapped.timeMs;
    }
    const session = ++playSessionId;
    pendingInitialDeepLinkPause = false;
    pendingLocalePauseRestore = undefined;
    lastCompanionPlayMs = undefined;
    pauseReason = 'user';
    scrubDragging = false;
    playing = true;
    posterImg.hidden = true;
    const hiddenControlFocused = typeof document !== 'undefined'
      && (document.activeElement === heroBtn || document.activeElement === interactionPill);
    heroBtn.hidden = true;
    updateInteractionPauseUi();
    if (hiddenControlFocused) stageEl.focus({ preventScroll: true });
    playBtn.classList.add('alt');
    playBtn.setAttribute('aria-label', 'Pause');
    ensureAudioContext();
    const startPlaybackLoop = (): void => {
      if (!playing || session !== playSessionId) return;
      waitingForAudio = false;
      waitingForVideo = false;
      renderFrame(elapsedMs, false);
      if (!playing || session !== playSessionId) return;
      if (!waitingForVideo && rootStage?.isVideoBuffering()) {
        waitingForVideo = true;
        rootStage.holdForBuffering();
      }
      updateBufferingUi();
      if (waitingForVideo) {
        stopPlaybackLoop();
        stopAllAudio();
        if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
        emitState('buffering');
        resetIdleTimer();
        return;
      }
      syncAudio(elapsedMs, !resumingFromInteraction);
      if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
      emitState('playing');
      hideChromeImmediatelyIfEligible();
      startPlaybackLoopSchedule();
    };
    if (rootStage && !rootStage.isAudioReady(elapsedMs)) {
      stopPlaybackLoop();
      waitingForAudio = true;
      updateBufferingUi();
      if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
      emitState('buffering');
      void rootStage.prepareAudioForPlay(elapsedMs, playbackRate).then(startPlaybackLoop);
    } else {
      rootStage?.maintainAudioWindow(elapsedMs, true, playbackRate, true);
      startPlaybackLoop();
    }
  }

  function pause(reason: StagePauseReason = 'user'): void {
    playSessionId++;
    pendingInitialDeepLinkPause = false;
    pendingLocalePauseRestore = undefined;
    waitingForAudio = false;
    waitingForVideo = false;
    scrubDragging = false;
    playing = false;
    pauseReason = reason;
    lastCompanionPlayMs = undefined;
    playBtn.classList.remove('alt');
    playBtn.setAttribute('aria-label', 'Play');
    stopPlaybackLoop();
    updateBufferingUi();
    updateInteractionPauseUi();
    if (reason === 'interaction') {
      syncAudio(elapsedMs, false);
    } else {
      stopAllAudio();
    }
    renderFrame(elapsedMs, false);
    if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
    if (reason === 'interaction') {
      if (root.classList.contains('wv-idle')) {
        hideChromeImmediatelyIfEligible();
      } else {
        resetIdleTimer();
      }
    } else {
      resetIdleTimer();
    }
    emitState('paused');
  }

  function seek(
    ms: number,
    options?: {
      preserveInteractionPauses?: boolean;
      restoreInteractionPauses?: TriggeredPausesSnapshot;
      enterInteractionPause?: boolean;
      keepInteractionPause?: boolean;
      fromCompanion?: boolean;
    },
  ): void {
    pendingInitialDeepLinkPause = false;
    pendingLocalePauseRestore = undefined;
    posterImg.hidden = true;
    let targetMs = clamp(ms, 0, manifest.duration_ms);
    if (activeCutIntervals.length > 0) {
      targetMs = snapSourceTimeToCut(activeCutIntervals, targetMs).timeMs;
    }
    elapsedMs = targetMs;
    if (options?.enterInteractionPause) {
      playSessionId++;
      waitingForAudio = false;
      waitingForVideo = false;
      scrubDragging = false;
      playing = false;
      pauseReason = 'interaction';
      playBtn.classList.remove('alt');
      playBtn.setAttribute('aria-label', 'Play');
      stopPlaybackLoop();
    }
    if (options?.restoreInteractionPauses) {
      rootStage?.restoreTriggeredPauses(options.restoreInteractionPauses);
    } else if (options?.preserveInteractionPauses) {
      rootStage?.resetInteractionClock();
    } else {
      rootStage?.resetInteractionPauses();
    }
    triggeredCompanionCues.clear();
    lastCompanionPlayMs = undefined;
    includeCompanionStartNext = false;
    if (options?.fromCompanion) {
      markTriggeredCompanionCuesBefore(elapsedMs);
      suppressedBoundaryTargetAtMs = elapsedMs;
    } else {
      suppressedBoundaryTargetAtMs = undefined;
      syncDeterministicCompanionTarget(elapsedMs);
    }
    renderFrame(elapsedMs, true);
    const keepPause = !playing
      && Boolean(options?.keepInteractionPause)
      && pauseReason === 'interaction'
      && Boolean(stageEl.querySelector('.wv-layer.wv-interactive'));
    if (options?.enterInteractionPause) {
      syncAudio(elapsedMs, false);
      rootStage?.maintainAudioWindow(elapsedMs, false, playbackRate, true);
      if (root.classList.contains('wv-idle')) {
        hideChromeImmediatelyIfEligible();
      } else {
        resetIdleTimer();
      }
    } else if (isActivelyPlaying()) {
      syncAudio(elapsedMs, true);
      anchorPlaybackClock(elapsedMs);
    } else if (keepPause) {
      syncAudio(elapsedMs, false);
      rootStage?.maintainAudioWindow(elapsedMs, false, playbackRate, true);
    } else {
      if (!playing) {
        pauseReason = 'user';
        if (options?.keepInteractionPause) rootStage?.resetInteractionPauses();
      }
      stopAllAudio();
      rootStage?.maintainAudioWindow(elapsedMs, playing && !waitingForVideo && !scrubDragging, playbackRate, true);
    }
    updateBufferingUi();
    updateInteractionPauseUi();
    if (perfHud.isEnabled()) perfHud.refresh(getPerfContext(), true);
    emitState(currentPlaybackStatus());
  }

  function setRate(rate: number): void {
    if (isActivelyPlaying()) {
      const currentMs = samplePlaybackClock(playbackRate);
      anchorPlaybackClock(currentMs);
    }
    playbackRate = clamp(rate, 0.25, 4);
    rateSelect.value = String(playbackRate);
    savePrefs({ rate: playbackRate });
    if (playing) syncAudio(elapsedMs, false);
    emitState(currentPlaybackStatus());
  }

  function setMuted(nextMuted: boolean): void {
    muted = nextMuted;
    muteBtn.classList.toggle('alt', muted);
    updateMasterGain();
    if (!playing && pauseReason === 'interaction') {
      syncAudio(elapsedMs, false);
    }
    renderFrame(elapsedMs, false);
    emitState(currentPlaybackStatus());
  }

  function setVolume(nextVol: number): void {
    volume = clamp(nextVol, 0, 1);
    volumeInput.value = String(volume);
    savePrefs({ volume });
    if (volume > 0 && muted) setMuted(false);
    else updateMasterGain();
  }

  function chapterTargetMs(chapterId: string): number | undefined {
    return cutChapters.get(chapterId)?.startMs
      ?? preparedTimeline.chaptersById.get(chapterId)?.chapter.start_ms
      ?? preparedTimeline.rawVisualsById.get(chapterId)?.start_ms;
  }

  function jumpToInteractionPause(marker: PlayerPauseMarker, fromCompanion = false): void {
    closeMenus();
    heroBtn.hidden = true;
    seek(marker.sourceMs, {
      restoreInteractionPauses: marker.triggered,
      enterInteractionPause: true,
      fromCompanion,
    });
  }

  function jumpToChapter(chapterId: string, options?: { enterInteractionPause?: boolean }): void {
    const targetMs = chapterTargetMs(chapterId);
    if (targetMs === undefined) return;
    const enterPause = options?.enterInteractionPause ?? true;
    const marker = enterPause ? activePauseMarkers.find(m => Math.abs(m.sourceMs - targetMs) < 1) : undefined;
    if (marker) {
      jumpToInteractionPause(marker);
    } else {
      seek(targetMs);
    }
  }

  function stepChapter(dir: -1 | 1): void {
    const chs = navigableChapters;
    if (chs.length === 0) return;
    let idx = chs.findIndex(c => elapsedMs >= c.start_ms && elapsedMs < c.end_ms);
    if (idx < 0) idx = 0;
    const nextIdx = clamp(idx + dir, 0, chs.length - 1);
    jumpToChapter(chs[nextIdx].id);
  }

  function setCut(cutId: string): void {
    pendingLocalePauseRestore = undefined;
    applyCut(cutId);
    if (activeCutIntervals.length > 0) {
      const snapped = snapSourceTimeToCut(activeCutIntervals, elapsedMs);
      if (snapped.ended || snapped.timeMs !== elapsedMs) {
        seek(snapped.ended ? activeCutIntervals[0].startMs : snapped.timeMs);
      } else {
        renderFrame(elapsedMs, false);
      }
    } else {
      renderFrame(elapsedMs, false);
    }
    if (!infoMenu.hidden) updateInfoMenu();
    emitState(currentPlaybackStatus());
  }

  function replaceManifest(
    nextManifestData: unknown,
    nextUrl?: URL | string,
    options?: { cacheBust?: string; preserveTime?: boolean; preserveLocales?: boolean },
  ): void {
    if (destroyed) return;
    // 1. Validate and prepare the replacement revision before touching active playback
    const validationErr = validateWebVideoManifest(nextManifestData);
    if (validationErr || !isWebVideoManifest(nextManifestData)) {
      throw new Error(`Invalid WebVideo 1.0 manifest: ${validationErr ?? 'failed validation'}`);
    }
    validateVisualParentGraph(nextManifestData.visuals);
    const resolvedUrl = nextUrl
      ? (nextUrl instanceof URL ? nextUrl : new URL(nextUrl, manifestUrl))
      : manifestUrl;
    const nextPrepared = prepareTimeline(nextManifestData, resolvedUrl);

    // 2. Capture live playback state and advance revision guard to ignore late async results
    const wasPlaying = playing;
    const prevElapsedMs = elapsedMs;
    const prevCutId = activeCut?.id;
    const prevCaptionLang = selectedCaptionLang;

    playSessionId++;
    reloadSeq++;
    waitingForAudio = false;
    waitingForVideo = false;
    scrubDragging = false;
    playing = false;
    stopPlaybackLoop();
    updateBufferingUi();
    updateInteractionPauseUi();
    clearMediaErrors();
    stopAllAudio();

    revisionId++;
    pendingLocalePauseRestore = undefined;
    loadedVttCues.clear();
    pendingVttLoads.clear();
    failedInfoPosterUrls.clear();
    lastChapterId = undefined;

    // 3. Commit validated revision as a unit and release superseded stage resources
    manifest = nextManifestData;
    manifestUrl = resolvedUrl;
    currentCacheBust = options?.cacheBust ?? String(revisionId);
    activeLang = manifest.lang ?? (options?.preserveLocales ? activeLang : undefined);
    if (!options?.preserveLocales) knownLocales.clear();
    recordManifestLocales(manifest, manifestUrl);
    preparedTimeline = nextPrepared;

    // Preserve the live cut selection, including Full.
    buildLayers(prevCutId);
    if (perfHud.isEnabled()) perfHud.reset();

    if (prevCaptionLang && (manifest.captions ?? []).some(t => t.lang === prevCaptionLang)) {
      selectedCaptionLang = prevCaptionLang;
      ccSelect.value = prevCaptionLang;
    }

    resizeStage();
    const targetMs = options?.preserveTime === false
      ? 0
      : clamp(prevElapsedMs, 0, manifest.duration_ms);
    seek(targetMs);
    if (wasPlaying) play();
  }

  async function reload(options?: { cacheBust?: string; preserveTime?: boolean }): Promise<void> {
    if (destroyed) return;
    const expectedRev = revisionId;
    const reqSeq = ++reloadSeq;
    const bust = options?.cacheBust ?? String(revisionId + 1);
    const fetchUrl = new URL(manifestUrl.href);
    fetchUrl.searchParams.set('_wv_rev', bust);
    const loaded = await fetchManifest(fetchUrl, 'no-store');
    if (destroyed || expectedRev !== revisionId || reqSeq !== reloadSeq) return;
    // Strip internal cache-bust param when keeping canonical manifestUrl
    const cleanUrl = new URL(loaded.finalUrl.href);
    cleanUrl.searchParams.delete('_wv_rev');
    replaceManifest(loaded.manifest, cleanUrl, {
      cacheBust: bust,
      preserveTime: options?.preserveTime ?? true,
    });
  }

  async function switchLocale(lang: string): Promise<void> {
    if (destroyed) return;
    const key = lang.toLowerCase();
    const target = knownLocales.get(key);
    if (!target) return;
    const nextUrl = resolveHttpUrl(target.src, target.baseUrl, allowedOrigin);
    if (!nextUrl) {
      emitParent('webvideo:error', { message: `Unsupported locale manifest URL: ${target.src}` });
      return;
    }
    const expectedRev = revisionId;
    const reqSeq = ++reloadSeq;
    const prevElapsedMs = elapsedMs;
    const wasInteractionPaused = !playing && pauseReason === 'interaction';
    const prevChapterId = lastChapterId;
    const prevChapter = prevChapterId ? preparedTimeline.chaptersById.get(prevChapterId)?.chapter : undefined;
    const prevPausedMarker = wasInteractionPaused
      ? activePauseMarkers.find(m => Math.abs(m.sourceMs - prevElapsedMs) < 1)
      : undefined;
    const prevPauseKeyOccurrences = prevPausedMarker
      ? collectMarkerScopedKeyOccurrences(activePauseMarkers, prevPausedMarker, prevChapter)
      : undefined;
    const prevChapterSpan = prevChapter ? Math.max(1, prevChapter.end_ms - prevChapter.start_ms) : 0;
    const prevChapterFrac = prevChapter
      ? clamp((prevElapsedMs - prevChapter.start_ms) / prevChapterSpan, 0, 1)
      : 0;
    const wasBeforeChapterEnd = prevChapter ? prevElapsedMs < prevChapter.end_ms : false;
    try {
      const nextLoaded = await fetchManifest(nextUrl);
      if (destroyed || expectedRev !== revisionId || reqSeq !== reloadSeq) return;
      const shouldResume = playing;
      if (playing) pause();
      replaceManifest(nextLoaded.manifest, nextLoaded.finalUrl, {
        preserveTime: false,
        preserveLocales: true,
      });
      activeLang = manifest.lang ?? target.lang;
      if (langSelect.value.toLowerCase() !== activeLang.toLowerCase()) {
        const matchOpt = [...langSelect.options].find(o => o.value.toLowerCase() === activeLang!.toLowerCase());
        if (matchOpt) langSelect.value = matchOpt.value;
      }
      if (prevChapterId) {
        const targetChapter = preparedTimeline.chaptersById.get(prevChapterId)?.chapter;
        const matchingPauseMarker = wasInteractionPaused && prevPauseKeyOccurrences && prevPauseKeyOccurrences.size > 0
          ? findMatchingLocalePauseMarker(prevPauseKeyOccurrences, targetChapter)
          : undefined;
        if (matchingPauseMarker) {
          jumpToInteractionPause(matchingPauseMarker);
        } else if (targetChapter) {
          const targetSpan = Math.max(0, targetChapter.end_ms - targetChapter.start_ms);
          let targetMs = targetChapter.start_ms + prevChapterFrac * targetSpan;
          if (wasBeforeChapterEnd && targetSpan > 0 && targetMs >= targetChapter.end_ms) {
            targetMs = Math.max(targetChapter.start_ms, targetChapter.end_ms - 1);
          } else {
            targetMs = clamp(targetMs, targetChapter.start_ms, targetChapter.end_ms);
          }
          if (activeCutIntervals.length > 0) {
            const snapped = snapSourceTimeToCut(activeCutIntervals, targetMs);
            if (snapped.ended || snapped.timeMs < targetChapter.start_ms || snapped.timeMs >= targetChapter.end_ms) {
              const firstInChapter = firstIncludedTimeForChapter(activeCutIntervals, targetChapter);
              targetMs = firstInChapter !== undefined
                ? firstInChapter
                : (snapped.ended ? activeCutIntervals[0].startMs : snapped.timeMs);
            } else {
              targetMs = snapped.timeMs;
            }
          }
          const marker = !shouldResume
            ? activePauseMarkers.find(m => Math.abs(m.sourceMs - targetMs) < 1)
            : undefined;
          if (marker) {
            jumpToInteractionPause(marker);
          } else {
            seek(targetMs);
          }
          if (
            wasInteractionPaused
            && !shouldResume
            && prevPauseKeyOccurrences
            && [...prevPauseKeyOccurrences.keys()].some(k => k.includes('/'))
          ) {
            pendingLocalePauseRestore = {
              revisionId,
              keyOccurrences: prevPauseKeyOccurrences,
              chapterId: prevChapterId,
            };
          }
        } else {
          jumpToChapter(prevChapterId, { enterInteractionPause: !shouldResume });
        }
      } else {
        seek(0);
      }
      if (shouldResume) play();
    } catch (err) {
      if (destroyed || expectedRev !== revisionId || reqSeq !== reloadSeq) return;
      emitParent('webvideo:error', { message: err instanceof Error ? err.message : String(err) });
    }
  }

  // Wire UI controls
  heroBtn.addEventListener('click', e => {
    e.stopPropagation();
    closeMenus();
    play();
  });
  stageWrap.addEventListener('click', () => {
    const dismissed = hasOpenMenu();
    closeMenus();
    stageEl.focus({ preventScroll: true });
    if (dismissed) return;
    if (playing) pause();
    else play();
  });
  playBtn.addEventListener('click', () => (playing ? pause() : play()));
  interactionPill.addEventListener('click', () => {
    closeMenus();
    play();
  });
  prevBtn.addEventListener('click', () => stepChapter(-1));
  nextBtn.addEventListener('click', () => stepChapter(1));
  chapterPill.addEventListener('click', () => {
    if (!hasCompanion) return;
    recordViewerPanelToggle();
    if (!playing) suppressedBoundaryTargetAtMs = elapsedMs;
    setPanelOpen(true);
    companion.setTab('chapters');
  });
  musicBtn.addEventListener('click', e => {
    e.stopPropagation();
    const nextHidden = !musicMenu.hidden;
    closeMenus();
    musicMenu.hidden = nextHidden;
    musicBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
  });
  musicVolInput.addEventListener('input', () => {
    musicVolume = clamp(Number(musicVolInput.value), 0, 1);
    if (musicVolume > 0 && musicMuted) {
      musicMuted = false;
      musicMuteCheck.checked = false;
    }
    savePrefs({ musicVolume, musicMuted });
    if (playing || pauseReason === 'interaction') syncAudio(elapsedMs, false);
  });
  musicMuteCheck.addEventListener('change', () => {
    musicMuted = musicMuteCheck.checked;
    savePrefs({ musicMuted });
    if (playing || pauseReason === 'interaction') syncAudio(elapsedMs, false);
  });
  muteBtn.addEventListener('click', () => setMuted(!muted));
  volumeInput.addEventListener('input', () => setVolume(Number(volumeInput.value)));
  rateSelect.addEventListener('change', () => setRate(Number(rateSelect.value)));
  ccBtn.addEventListener('click', () => {
    captionsEnabled = !captionsEnabled;
    ccBtn.setAttribute('aria-pressed', captionsEnabled ? 'true' : 'false');
    savePrefs({ captions: captionsEnabled });
    renderCaptions(elapsedMs);
    rootStage?.syncHtmlContext();
  });
  ccSelect.addEventListener('change', () => {
    selectedCaptionLang = ccSelect.value;
    captionsEnabled = true;
    ccBtn.setAttribute('aria-pressed', 'true');
    savePrefs({ captions: true });
    renderCaptions(elapsedMs);
    rootStage?.syncHtmlContext();
  });
  langSelect.addEventListener('change', () => void switchLocale(langSelect.value));
  panelBtn.addEventListener('click', () => {
    if (!hasCompanion) return;
    const nextOpen = !workspace.classList.contains('panel-open');
    recordViewerPanelToggle();
    setPanelOpen(nextOpen);
  });

  let fullscreenBusy = false;
  let fullscreenBusyTimer: number | undefined;
  let pendingFullscreenEnter = false;
  let pendingFullscreenTimer: number | undefined;
  let fullscreenEnterSeq = 0;
  let stageOnlyFullscreen = false;
  // Viewport-filling fallback for browsers without a usable Element Fullscreen API (for example
  // iPadOS/iOS WebKit views such as Brave, or iframes without fullscreen permission).
  let pseudoFullscreen = false;
  const clearPendingFullscreenEnter = (): void => {
    pendingFullscreenEnter = false;
    if (pendingFullscreenTimer !== undefined) {
      clearTimeout(pendingFullscreenTimer);
      pendingFullscreenTimer = undefined;
    }
  };
  const clearFullscreenBusy = (): void => {
    fullscreenBusy = false;
    if (fullscreenBusyTimer !== undefined) {
      clearTimeout(fullscreenBusyTimer);
      fullscreenBusyTimer = undefined;
    }
  };
  type FullscreenDocument = Document & {
    webkitFullscreenElement?: Element | null;
    webkitCurrentFullScreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
    webkitCancelFullScreen?: () => Promise<void> | void;
    webkitFullscreenEnabled?: boolean;
  };
  type FullscreenElement = HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
    webkitRequestFullScreen?: () => Promise<void> | void;
  };
  const getFullscreenElement = (): Element | null | undefined => {
    const doc = document as FullscreenDocument;
    return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? doc.webkitCurrentFullScreenElement;
  };
  const isFullscreenActive = (): boolean => pseudoFullscreen || Boolean(getFullscreenElement());
  const syncFullscreenButtons = (): void => {
    clearFullscreenBusy();
    if (getFullscreenElement()) {
      clearPendingFullscreenEnter();
      if (pseudoFullscreen) {
        setPseudoFullscreen(false);
        return;
      }
    }
    const active = isFullscreenActive();
    fullscreenActive = active;
    if (!active) stageOnlyFullscreen = false;
    const inStageOnly = active && stageOnlyFullscreen;
    const enteringStageOnly = inStageOnly && !activeStageFullscreen;
    activeStageFullscreen = inStageOnly;
    root.classList.toggle('wv-fullscreen', active);
    root.classList.toggle('wv-stage-fullscreen', inStageOnly);
    fsBtn.classList.toggle('alt', active && !stageOnlyFullscreen);
    fsBtn.title = active && !stageOnlyFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)';
    fsBtn.setAttribute('aria-label', active && !stageOnlyFullscreen ? 'Exit fullscreen' : 'Fullscreen');
    fsStageBtn.classList.toggle('alt', inStageOnly);
    fsStageBtn.title = inStageOnly ? 'Exit stage fullscreen (S)' : 'Stage fullscreen (S)';
    fsStageBtn.setAttribute('aria-label', inStageOnly ? 'Exit stage fullscreen' : 'Stage fullscreen');
    if (enteringStageOnly && typeof document !== 'undefined' && footer.contains(document.activeElement)) {
      stageEl.focus({ preventScroll: true });
    }
    if (!active && !cinemaMode) {
      root.classList.remove('wv-idle');
    } else if (playing || pauseReason === 'interaction') {
      hideChromeImmediatelyIfEligible();
    } else {
      resetIdleTimer();
    }
    scheduleResize();
    window.setTimeout(scheduleResize, 120);
  };
  const canUseNativeFullscreen = (): boolean => {
    const doc = document as FullscreenDocument;
    const el = root as FullscreenElement;
    const hasEnter = Boolean(el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen);
    const hasExit = Boolean(doc.exitFullscreen || doc.webkitExitFullscreen || doc.webkitCancelFullScreen);
    const hasElementProp = 'fullscreenElement' in doc
      || 'webkitFullscreenElement' in doc
      || 'webkitCurrentFullScreenElement' in doc;
    const fsEnabled = doc.fullscreenEnabled === true
      || doc.webkitFullscreenEnabled === true
      || (doc.fullscreenEnabled === undefined && doc.webkitFullscreenEnabled === undefined);
    return hasEnter && hasExit && hasElementProp && fsEnabled;
  };
  const isMobileBrowserWithoutNativeFs = (() => {
    if (isEmbedded || query.background === 'transparent' || typeof window === 'undefined' || typeof navigator === 'undefined') {
      return false;
    }
    const nav = navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches) {
      return false;
    }
    if (!window.matchMedia?.('(pointer: coarse)').matches) {
      return false;
    }
    if (!/\b(?:Safari|CriOS|FxiOS|EdgiOS|OPiOS)\//i.test(navigator.userAgent ?? '')) {
      return false;
    }
    return !canUseNativeFullscreen();
  })();
  if (isMobileBrowserWithoutNativeFs) {
    document.documentElement.classList.add('wv-mobile-browser');
  }
  const isMobileToolbarExpanded = (): boolean => {
    if (!isMobileBrowserWithoutNativeFs || typeof window === 'undefined') return false;
    const lvh = lvhProbeEl.getBoundingClientRect().height;
    const visibleH = window.visualViewport?.height ?? window.innerHeight;
    return lvh > 0 && visibleH > 0 && (lvh - visibleH) >= 24;
  };
  let swipeHintHideTimer: number | undefined;
  let swipeHintRemoveTimer: number | undefined;
  const clearSwipeHintTimers = (): void => {
    if (swipeHintHideTimer !== undefined) {
      clearTimeout(swipeHintHideTimer);
      swipeHintHideTimer = undefined;
    }
    if (swipeHintRemoveTimer !== undefined) {
      clearTimeout(swipeHintRemoveTimer);
      swipeHintRemoveTimer = undefined;
    }
  };
  const hideMobileSwipeHint = (immediate = false): void => {
    clearSwipeHintTimers();
    if (fsSwipeHintEl.hidden) return;
    fsSwipeHintEl.classList.remove('wv-visible');
    if (immediate) {
      fsSwipeHintEl.hidden = true;
      return;
    }
    swipeHintRemoveTimer = window.setTimeout(() => {
      swipeHintRemoveTimer = undefined;
      fsSwipeHintEl.hidden = true;
    }, 240);
  };
  const showMobileSwipeHintIfNeeded = (): void => {
    if (!pseudoFullscreen || !isMobileToolbarExpanded()) {
      hideMobileSwipeHint(true);
      return;
    }
    clearSwipeHintTimers();
    fsSwipeHintEl.hidden = false;
    void fsSwipeHintEl.offsetWidth;
    fsSwipeHintEl.classList.add('wv-visible');
    swipeHintHideTimer = window.setTimeout(() => {
      swipeHintHideTimer = undefined;
      hideMobileSwipeHint(false);
    }, 2400);
  };
  if (isMobileBrowserWithoutNativeFs) {
    const onMobileViewportChange = (): void => {
      if (!fsSwipeHintEl.hidden && (!pseudoFullscreen || !isMobileToolbarExpanded())) {
        hideMobileSwipeHint(false);
      }
    };
    window.addEventListener('scroll', onMobileViewportChange, { passive: true, signal: listenerSignal });
    window.addEventListener('resize', onMobileViewportChange, { passive: true, signal: listenerSignal });
    window.visualViewport?.addEventListener('resize', onMobileViewportChange, { passive: true, signal: listenerSignal });
  }
  const nudgeMobileToolbarCollapse = (): void => {
    if (isMobileBrowserWithoutNativeFs && typeof window !== 'undefined' && window.scrollY < 1) {
      try { window.scrollTo(0, 1); } catch { /* ignore */ }
    }
  };
  const setPseudoFullscreen = (on: boolean): void => {
    clearPendingFullscreenEnter();
    if (on && getFullscreenElement()) {
      syncFullscreenButtons();
      return;
    }
    if (pseudoFullscreen === on) {
      syncFullscreenButtons();
      return;
    }
    pseudoFullscreen = on;
    root.classList.toggle('wv-pseudo-fullscreen', on);
    document.documentElement.classList.toggle('wv-pseudo-fs', on);
    if (on) {
      nudgeMobileToolbarCollapse();
      showMobileSwipeHintIfNeeded();
    } else {
      hideMobileSwipeHint(true);
    }
    // Lets an embedding <webvideo-player> grow its iframe to the viewport as well.
    emitParent('webvideo:fullscreen', { active: on });
    syncFullscreenButtons();
  };
  const onFullscreenError = (): void => {
    if (pendingFullscreenEnter) {
      setPseudoFullscreen(true);
      return;
    }
    syncFullscreenButtons();
  };
  const runFullscreenOp = (
    fn: (() => Promise<void> | void) | undefined,
    onFail?: () => void,
    onResolve?: () => void,
  ): boolean => {
    if (!fn) {
      onFail?.();
      return false;
    }
    try {
      const res = fn() as unknown;
      if (res === false) {
        onFail?.();
        return false;
      }
      if (res && typeof (res as Promise<void>).then === 'function') {
        void (res as Promise<void>).then(
          () => { onResolve?.(); },
          () => { onFail?.(); },
        );
        return true;
      }
      return false;
    } catch {
      onFail?.();
      return false;
    }
  };
  const toggleFullscreenMode = (stageOnly: boolean): void => {
    if (fullscreenBusy) return;
    const doc = document as FullscreenDocument;
    const el = root as FullscreenElement;
    const active = isFullscreenActive();
    if (active && stageOnly !== stageOnlyFullscreen) {
      // Switch between full-player and stage fullscreen in place without tearing down
      // and re-entering fullscreen (which corrupts WebKit's fullscreen controller).
      stageOnlyFullscreen = stageOnly;
      if (stageOnly) closeMenus();
      syncFullscreenButtons();
      if (pseudoFullscreen) showMobileSwipeHintIfNeeded();
      return;
    }
    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }
    const exitFn = doc.exitFullscreen
      ? () => doc.exitFullscreen()
      : doc.webkitExitFullscreen
        ? () => doc.webkitExitFullscreen!()
        : doc.webkitCancelFullScreen
          ? () => doc.webkitCancelFullScreen!()
          : undefined;
    const enterFn = el.requestFullscreen
      ? () => el.requestFullscreen()
      : el.webkitRequestFullscreen
        ? () => el.webkitRequestFullscreen!()
        : el.webkitRequestFullScreen
          ? () => el.webkitRequestFullScreen!()
          : undefined;
    const nativeAllowed = canUseNativeFullscreen();
    if (active) {
      fullscreenBusy = true;
      fullscreenBusyTimer = window.setTimeout(clearFullscreenBusy, 600);
      runFullscreenOp(exitFn, syncFullscreenButtons);
      return;
    }
    stageOnlyFullscreen = stageOnly;
    closeMenus();
    if (!nativeAllowed) {
      setPseudoFullscreen(true);
      return;
    }
    fullscreenBusy = true;
    fullscreenBusyTimer = window.setTimeout(clearFullscreenBusy, 1500);
    const enterSeq = ++fullscreenEnterSeq;
    pendingFullscreenEnter = true;
    const fallbackIfPending = (): void => {
      if (pendingFullscreenEnter && enterSeq === fullscreenEnterSeq && !getFullscreenElement()) {
        setPseudoFullscreen(true);
      }
    };
    const returnedPromise = runFullscreenOp(
      enterFn,
      () => {
        if (pendingFullscreenEnter && enterSeq === fullscreenEnterSeq) {
          setPseudoFullscreen(true);
        }
      },
      () => {
        if (pendingFullscreenEnter && enterSeq === fullscreenEnterSeq && !getFullscreenElement()) {
          pendingFullscreenTimer = window.setTimeout(fallbackIfPending, 1500);
        }
      },
    );
    if (!returnedPromise && pendingFullscreenEnter && enterSeq === fullscreenEnterSeq) {
      pendingFullscreenTimer = window.setTimeout(fallbackIfPending, 1500);
    }
  };
  fsBtn.addEventListener('click', () => toggleFullscreenMode(false));
  fsStageBtn.addEventListener('click', () => toggleFullscreenMode(true));
  // Touch devices have no Escape key: give the viewport-filling fallback a visible top-right exit.
  fsExitBtn.addEventListener('click', e => {
    e.stopPropagation();
    setPseudoFullscreen(false);
  });
  document.addEventListener('fullscreenchange', syncFullscreenButtons, { signal: listenerSignal });
  document.addEventListener('webkitfullscreenchange', syncFullscreenButtons, { signal: listenerSignal });
  document.addEventListener('fullscreenerror', onFullscreenError, { signal: listenerSignal });
  document.addEventListener('webkitfullscreenerror', onFullscreenError, { signal: listenerSignal });

  function isChapterInCut(chapterId: string, cut: WebVideoCut | undefined): boolean {
    if (!cut) return true;
    if (cut === activeCut) return cutChapters.has(chapterId);
    const ch = preparedTimeline.chaptersById.get(chapterId)?.chapter;
    if (!ch) return false;
    return firstIncludedTimeForChapter(resolveCutIntervals(manifest.chapters, cut), ch) !== undefined;
  }

  function formatShareSeconds(ms: number): string {
    const sec = Math.floor(Math.max(0, ms) + 1e-6) / 1000;
    return Number(sec.toFixed(3)).toString();
  }

  function populateShareChapters(cut: WebVideoCut | undefined): void {
    let allowed = navigableChapters;
    if (cut !== activeCut) {
      const allChapters = manifest.chapters ?? [];
      const cutIntervals = resolveCutIntervals(allChapters, cut);
      allowed = cut
        ? allChapters.filter(ch => firstIncludedTimeForChapter(cutIntervals, ch) !== undefined)
        : allChapters;
    }
    const prev = shareChapterSelect.value;
    shareChapterSelect.hidden = allowed.length === 0;
    shareChapterSelect.innerHTML = '';
    if (allowed.length === 0) return;
    const startOpt = document.createElement('option');
    startOpt.value = '';
    startOpt.textContent = 'Beginning';
    shareChapterSelect.appendChild(startOpt);
    for (const ch of allowed) {
      const allIdx = preparedTimeline.chaptersById.get(ch.id)?.index ?? 0;
      const opt = document.createElement('option');
      opt.value = ch.id;
      opt.textContent = `${getChapterIndex(ch, allIdx)}. ${ch.title}`;
      shareChapterSelect.appendChild(opt);
    }
    shareChapterSelect.value = allowed.some(ch => ch.id === prev) ? prev : '';
  }

  function isTimeInCut(timeMs: number, cut: WebVideoCut | undefined): boolean {
    if (!cut) return true;
    return isTimeInCutIntervals(resolveCutIntervals(manifest.chapters, cut), timeMs);
  }

  let lastShareQrUrl = '';

  function updateShareUrl(): void {
    const shareMs = Math.floor(Math.max(0, elapsedMs) + 1e-6);
    const shareSecStr = formatShareSeconds(shareMs);
    shareTimeLabel.textContent = `Start at ${formatTimeMs(elapsedMs)}`;

    const chosenCutId = shareCutSelect.hidden ? '' : shareCutSelect.value;
    const chosenCut = chosenCutId ? (manifest.cuts ?? []).find(c => c.id === chosenCutId) : undefined;
    const chosenChapterId = shareChapterSelect.hidden ? '' : shareChapterSelect.value;
    const chapterInCut = !chosenCut || (chosenChapterId ? isChapterInCut(chosenChapterId, chosenCut) : true);
    const timeInCut = isTimeInCut(shareMs, chosenCut);

    const activeReveal = sharePanelCheck.checked ? companion.getActiveReveal?.() : undefined;
    const activeTab = companion.getTab();
    const u = buildShareUrl(location.href, {
      chapter: chosenChapterId && chapterInCut ? chosenChapterId : undefined,
      startSec: shareTimeCheck.checked && shareMs > 0 && timeInCut ? shareSecStr : undefined,
      panel: sharePanelCheck.checked,
      tab: sharePanelCheck.checked ? activeTab : undefined,
      note: activeReveal?.kind === 'note' && activeTab === 'notes' ? activeReveal.id : undefined,
      link: activeReveal?.kind === 'link' && activeTab === 'links' ? activeReveal.id : undefined,
      captions: !shareCaptionsRow.hidden && shareCaptionsCheck.checked,
      cut: chosenCut?.id,
      lang: manifest.lang,
    });
    shareUrlInput.value = u.href;
    shareQrHint.hidden = !isLoopbackUrl(u);
    if (u.href !== lastShareQrUrl) {
      try {
        const { size, path } = renderQrSvg(u.href);
        shareQrSvg.setAttribute('viewBox', `0 0 ${size} ${size}`);
        shareQrBg.setAttribute('width', String(size));
        shareQrBg.setAttribute('height', String(size));
        shareQrPath.setAttribute('d', path);
        shareQrBlock.hidden = false;
        lastShareQrUrl = u.href;
      } catch {
        shareQrBlock.hidden = true;
        lastShareQrUrl = '';
      }
    }
  }

  shareBtn.addEventListener('click', e => {
    e.stopPropagation();
    const nextHidden = !shareMenu.hidden;
    closeMenus();
    shareMenu.hidden = nextHidden;
    shareBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
    if (!shareMenu.hidden) {
      shareCutSelect.value = activeCut?.id ?? '';
      populateShareChapters(activeCut);
      shareChapterSelect.value = lastChapterId && isChapterInCut(lastChapterId, activeCut) ? lastChapterId : '';
      shareTimeCheck.checked = elapsedMs > 0 && isTimeInCut(elapsedMs, activeCut);
      sharePanelCheck.checked = workspace.classList.contains('panel-open');
      shareCaptionsCheck.checked = captionsEnabled;
      updateShareUrl();
    }
  });
  shareChapterSelect.addEventListener('change', () => {
    if (shareChapterSelect.value !== (lastChapterId ?? '')) {
      shareTimeCheck.checked = false;
    }
    updateShareUrl();
  });
  shareTimeCheck.addEventListener('change', updateShareUrl);
  sharePanelCheck.addEventListener('change', updateShareUrl);
  shareCaptionsCheck.addEventListener('change', updateShareUrl);
  shareCutSelect.addEventListener('change', () => {
    const chosenCut = shareCutSelect.value ? (manifest.cuts ?? []).find(c => c.id === shareCutSelect.value) : undefined;
    populateShareChapters(chosenCut);
    if (!isTimeInCut(elapsedMs, chosenCut) || shareCutSelect.value !== (activeCut?.id ?? '')) {
      shareTimeCheck.checked = false;
    }
    updateShareUrl();
  });
  shareUrlInput.addEventListener('click', () => shareUrlInput.select());
  shareCopyBtn.addEventListener('click', () => {
    void copyText(shareUrlInput.value).then(ok => {
      shareCopyBtn.textContent = ok ? 'Copied' : 'Copy link';
      setTimeout(() => { shareCopyBtn.textContent = 'Copy link'; }, 1400);
    });
  });

  function formatByteSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) {
      const kb = bytes / 1024;
      return `${kb < 10 ? kb.toFixed(1).replace(/\.0$/, '') : Math.round(kb)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  }

  const failedInfoPosterUrls = new Set<string>();

  function resolveInfoPosterUrl(): string | undefined {
    const accept = (u: string | undefined): string | undefined => (u && !failedInfoPosterUrls.has(u) ? u : undefined);
    if (manifest.poster) {
      const u = accept(assetUrl(manifest.poster));
      if (u) return u;
    }
    const firstChapter = manifest.chapters?.[0];
    if (firstChapter) {
      const thumb = accept(resolveChapterThumbnail(firstChapter));
      if (thumb) return thumb;
    }
    for (const v of manifest.visuals) {
      if (v.kind === 'svg') {
        const u = accept(assetUrl(v.src));
        if (u) return u;
      } else if (v.kind === 'image') {
        const src = v.src ?? v.frames?.[0]?.src;
        if (src) {
          const u = accept(assetUrl(src));
          if (u) return u;
        }
      }
    }
    return undefined;
  }

  infoPosterImg.addEventListener('error', () => {
    const failedSrc = infoPosterImg.getAttribute('src') || infoPosterImg.currentSrc;
    if (failedSrc) failedInfoPosterUrls.add(failedSrc);
    infoMedia.hidden = true;
    if (!infoMenu.hidden) updateInfoMenu();
  });

  function updateInfoMenu(): void {
    const posterUrl = resolveInfoPosterUrl();
    const cutDurationMs = activeCutIntervals.length > 0 ? getCutTotalDuration(activeCutIntervals) : undefined;
    const durationText = cutDurationMs !== undefined
      ? `${formatTimeMs(cutDurationMs)} / ${formatTimeMs(manifest.duration_ms)}`
      : formatTimeMs(manifest.duration_ms);
    if (posterUrl) {
      infoMedia.style.aspectRatio = `${manifest.viewport.width} / ${manifest.viewport.height}`;
      if (infoPosterImg.getAttribute('src') !== posterUrl) {
        infoPosterImg.src = posterUrl;
      }
      infoDurationBadge.textContent = durationText;
      infoMedia.hidden = false;
    } else {
      infoMedia.hidden = true;
    }

    const fallbackDocTitle = typeof document !== 'undefined' ? document.title.trim() : '';
    infoTitleEl.textContent = manifest.title?.trim() || fallbackDocTitle || 'WebVideo';
    const desc = manifest.description?.trim() ?? '';
    infoDescEl.textContent = desc;
    infoDescEl.hidden = desc.length === 0;

    const counts = { html: 0, svg: 0, image: 0, video: 0, webvideo: 0 };
    for (const v of manifest.visuals) {
      counts[v.kind] = (counts[v.kind] ?? 0) + 1;
    }
    const hasDomOrVector = counts.html > 0 || counts.svg > 0 || counts.webvideo > 0;
    const formatValue = counts.video > 0 && hasDomOrVector
      ? 'WebVideo 1.0 · Video & DOM'
      : hasDomOrVector
        ? 'WebVideo 1.0 · Vector & DOM'
        : 'WebVideo 1.0';

    let totalBytes = 0;
    let sizedFiles = 0;
    for (const f of manifest.files ?? []) {
      if (typeof f.bytes === 'number' && Number.isFinite(f.bytes) && f.bytes > 0) {
        totalBytes += f.bytes;
        sizedFiles++;
      }
    }

    const rows: Array<[string, string]> = [];
    if (!posterUrl) {
      rows.push(['Duration', activeCut ? `${formatTimeMs(cutDurationMs ?? manifest.duration_ms)} (${activeCut.label})` : durationText]);
    } else if (activeCut) {
      rows.push(['Cut', activeCut.label]);
    }
    rows.push(['Format', formatValue]);
    const dims = `${manifest.viewport.width}×${manifest.viewport.height}`;
    if (sizedFiles > 0) {
      rows.push(['Bundle', `${formatByteSize(totalBytes)} · ${dims}`]);
    } else {
      rows.push(['Canvas', `${manifest.viewport.width} × ${manifest.viewport.height}`]);
    }

    const layerParts: string[] = [];
    if (counts.html > 0) layerParts.push(`${counts.html} HTML`);
    if (counts.svg > 0) layerParts.push(`${counts.svg} SVG`);
    if (counts.image > 0) layerParts.push(`${counts.image} ${counts.image === 1 ? 'image' : 'images'}`);
    if (counts.video > 0) layerParts.push(`${counts.video} ${counts.video === 1 ? 'video' : 'videos'}`);
    if (counts.webvideo > 0) layerParts.push(`${counts.webvideo} nested`);
    if (layerParts.length > 0) rows.push(['Layers', layerParts.join(' · ')]);

    const audio = manifest.audio ?? [];
    const audioParts: string[] = [];
    if (audio.some(a => a.kind === 'speech')) audioParts.push('Speech');
    if (audio.some(a => a.kind === 'music' && Boolean(a.ducking))) audioParts.push('Ducked music');
    else if (audio.some(a => a.kind === 'music') || (rootStage?.hasAudibleMusic() ?? false)) audioParts.push('Music');
    if (audio.some(a => a.kind === 'sfx')) audioParts.push('SFX');
    if ((manifest.captions?.length ?? 0) > 0) audioParts.push('CC');
    if (knownLocales.size > 1) audioParts.push(`${knownLocales.size} languages`);
    if (audioParts.length > 0) rows.push(['Audio', audioParts.join(' · ')]);

    const chapters = preparedTimeline.chapters;
    const featureParts: string[] = [];
    if (chapters.length > 0) featureParts.push(`${chapters.length} ${chapters.length === 1 ? 'chapter' : 'chapters'}`);
    const interactiveCount = (manifest.interactions?.length ?? 0)
      + manifest.visuals.filter(v => v.kind === 'html' && Boolean(v.interactive_on_pause)).length;
    if (interactiveCount > 0) featureParts.push(`${interactiveCount} ${interactiveCount === 1 ? 'interaction' : 'interactions'}`);
    const noteCount = chapters.reduce((sum, ch) => sum + (ch.notes?.length ?? 0), 0);
    if (noteCount > 0) featureParts.push(`${noteCount} ${noteCount === 1 ? 'note' : 'notes'}`);
    const motionCount = (manifest.effects?.length ?? 0) + (manifest.camera?.length ?? 0);
    if (featureParts.length < 3 && motionCount > 0) {
      featureParts.push(`${motionCount} ${motionCount === 1 ? 'effect' : 'effects'}`);
    }
    if (featureParts.length > 0) rows.push(['Interactive', featureParts.slice(0, 3).join(' · ')]);

    if (manifest.generated_at) {
      const ts = Date.parse(manifest.generated_at);
      if (Number.isFinite(ts)) {
        rows.push(['Updated', new Date(ts).toISOString().slice(0, 10)]);
      }
    }

    infoSpecsEl.replaceChildren();
    for (const [label, val] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = val;
      infoSpecsEl.append(dt, dd);
    }
  }

  infoBtn.addEventListener('click', e => {
    e.stopPropagation();
    const nextHidden = !infoMenu.hidden;
    closeMenus();
    infoMenu.hidden = nextHidden;
    infoBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
    if (!infoMenu.hidden) updateInfoMenu();
  });

  settingsBtn.addEventListener('click', e => {
    e.stopPropagation();
    const nextHidden = !settingsMenu.hidden;
    closeMenus();
    settingsMenu.hidden = nextHidden;
    settingsBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
  });
  function restart(): void {
    seek(activeCutIntervals[0]?.startMs ?? 0);
    play();
  }

  function getShareUrl(options?: {
    baseHref?: string;
    includeTime?: boolean;
    includePanel?: boolean;
    includeCaptions?: boolean;
  }): string {
    const shareMs = Math.floor(Math.max(0, elapsedMs) + 1e-6);
    const includeTime = options?.includeTime ?? (shareMs > 0 && isTimeInCut(shareMs, activeCut));
    const includePanel = hasCompanion && (options?.includePanel ?? workspace.classList.contains('panel-open'));
    const includeCaptions = options?.includeCaptions ?? ((manifest.captions ?? []).length > 0 && captionsEnabled);
    const activeReveal = includePanel ? companion.getActiveReveal?.() : undefined;
    const activeTab = companion.getTab();
    const resolvedChapter = activeReveal?.kind === 'chapter' && activeTab === 'chapters'
      ? activeReveal.id
      : (lastChapterId && isChapterInCut(lastChapterId, activeCut) ? lastChapterId : undefined);
    const baseHref = options?.baseHref ?? (typeof location !== 'undefined' ? location.href : manifestUrl.href);
    return buildShareUrl(baseHref, {
      chapter: resolvedChapter,
      startSec: includeTime && shareMs > 0 && isTimeInCut(shareMs, activeCut) ? formatShareSeconds(shareMs) : undefined,
      panel: includePanel,
      tab: includePanel ? activeTab : undefined,
      note: activeReveal?.kind === 'note' && activeTab === 'notes' ? activeReveal.id : undefined,
      link: activeReveal?.kind === 'link' && activeTab === 'links' ? activeReveal.id : undefined,
      captions: includeCaptions,
      cut: activeCut?.id,
      lang: manifest.lang,
    }).href;
  }

  restartBtn.addEventListener('click', () => {
    closeMenus();
    restart();
  });
  cinemaCheck.addEventListener('change', () => setCinemaMode(cinemaCheck.checked));
  autoOpenCompanionCheck.addEventListener('change', () => {
    setAutoOpenCompanion(autoOpenCompanionCheck.checked);
  });
  perfCheck.addEventListener('change', () => {
    perfHud.setEnabled(perfCheck.checked, getPerfContext());
  });
  themeSelect.addEventListener('change', () => {
    const val = themeSelect.value === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = val;
    syncThemeMeta();
    savePrefs({ theme: val });
    rootStage?.syncHtmlContext();
  });
  accentInput.addEventListener('input', () => {
    customAccent = normalizeHexColor(accentInput.value);
    if (customAccent) {
      applyAccent();
      savePrefs({ accent: customAccent });
      rootStage?.syncHtmlContext();
    }
  });
  guideBtn.addEventListener('click', () => {
    closeMenus();
    if (!guideDialog.open) guideDialog.showModal();
  });
  for (const link of [infoCtaLink, menuBrandLink]) {
    link.addEventListener('click', () => {
      if (playing || pauseReason === 'interaction') pause('user');
    });
  }
  guideCloseBtn.addEventListener('click', () => guideDialog.close());
  guideDialog.addEventListener('click', e => {
    if (e.target === guideDialog) guideDialog.close();
  });

  document.addEventListener('click', e => {
    const target = e.target as Node | null;
    if (!target) return;
    if (!shareMenu.hidden && !shareMenu.contains(target) && !shareBtn.contains(target)) {
      shareMenu.hidden = true;
      shareBtn.setAttribute('aria-expanded', 'false');
    }
    if (!infoMenu.hidden && !infoMenu.contains(target) && !infoBtn.contains(target)) {
      infoMenu.hidden = true;
      infoBtn.setAttribute('aria-expanded', 'false');
    }
    if (!settingsMenu.hidden && !settingsMenu.contains(target) && !settingsBtn.contains(target)) {
      settingsMenu.hidden = true;
      settingsBtn.setAttribute('aria-expanded', 'false');
    }
    if (!musicMenu.hidden && !musicMenu.contains(target) && !musicBtn.contains(target)) {
      musicMenu.hidden = true;
      musicBtn.setAttribute('aria-expanded', 'false');
    }
  }, { signal: listenerSignal });

  function handleShortcutKey(key: string): void {
    switch (key) {
      case ' ':
        if (playing) pause(); else play();
        break;
      case 'ArrowLeft':
      case 'ArrowRight': {
        const delta = key === 'ArrowRight' ? 5000 : -5000;
        if (activeCutIntervals.length > 0) {
          const cutTotal = getCutTotalDuration(activeCutIntervals);
          const nextCutMs = clamp(sourceToCutTime(activeCutIntervals, elapsedMs) + delta, 0, cutTotal);
          seek(cutToSourceTime(activeCutIntervals, nextCutMs));
        } else {
          seek(elapsedMs + delta);
        }
        resetIdleTimer();
        break;
      }
      case '[':
        stepChapter(-1);
        resetIdleTimer();
        break;
      case ']':
        stepChapter(1);
        resetIdleTimer();
        break;
      case 'm': case 'M':
        setMuted(!muted);
        resetIdleTimer();
        break;
      case 'c': case 'C':
        if ((manifest.captions?.length ?? 0) > 0) {
          ccBtn.click();
          resetIdleTimer();
        }
        break;
      case 't': case 'T': {
        if (!hasCompanion) break;
        const nextOpen = !workspace.classList.contains('panel-open');
        recordViewerPanelToggle();
        setPanelOpen(nextOpen);
        break;
      }
      case '/':
        if (!hasCompanion) break;
        recordViewerPanelToggle();
        setPanelOpen(true);
        companion.focusSearch();
        break;
      case 'f': case 'F':
        fsBtn.click();
        break;
      case 's': case 'S':
        fsStageBtn.click();
        break;
      case '?':
        closeMenus();
        if (guideDialog.open) guideDialog.close();
        else guideDialog.showModal();
        break;
      case 'Escape':
        closeMenus();
        if (guideDialog.open) guideDialog.close();
        else if (pseudoFullscreen) setPseudoFullscreen(false);
        break;
    }
  }

  function isEditableOrModalTarget(e: Event, el: HTMLElement | null, forSpace = false): boolean {
    if (el && guideDialog.open && guideDialog.contains(el)) return true;
    return isEditableOrModalEvent(e, { forSpace });
  }

  function isOutsidePlayerRoot(el: HTMLElement | null): boolean {
    return Boolean(el && el !== document.body && el !== document.documentElement && !root.contains(el));
  }

  // Capture phase handles only plain Space so focused controls (scrubber, divider, etc.)
  // retain precedence for their own non-Space keyboard bindings in the bubbling phase.
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== ' ' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.isComposing || e.keyCode === 229) return;
    const el = asDomElement(e.target);
    if (isOutsidePlayerRoot(el)) return;
    if (isEditableOrModalTarget(e, el, true)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) handleShortcutKey(' ');
  }, { capture: true, signal: listenerSignal });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.key === ' ') return;
    const el = asDomElement(e.target);
    if (isOutsidePlayerRoot(el)) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && pseudoFullscreen && !guideDialog.open && !e.metaKey && !e.ctrlKey && !e.altKey) {
      closeMenus();
      setPseudoFullscreen(false);
      return;
    }
    if (e.key === 'Escape' && guideDialog.open && !e.metaKey && !e.ctrlKey && !e.altKey) {
      closeMenus();
      guideDialog.close();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (isEditableOrModalTarget(e, el)) return;
    if (e.repeat && !['ArrowLeft', 'ArrowRight', '[', ']'].includes(e.key)) return;
    if (['ArrowLeft', 'ArrowRight', '[', ']', '?'].includes(e.key) || (e.key === '/' && hasCompanion)) e.preventDefault();
    handleShortcutKey(e.key);
  }, { signal: listenerSignal });

  window.addEventListener('keyup', (e: KeyboardEvent) => {
    if (e.key !== ' ' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const el = asDomElement(e.target);
    if (isOutsidePlayerRoot(el)) return;
    if (isEditableOrModalTarget(e, el, true)) return;
    e.preventDefault();
    e.stopPropagation();
  }, { capture: true, signal: listenerSignal });

  // Initialize layers, apply initial deep link (?chapter= / ?t=), and render
  buildLayers(query.cut);
  resizeStage();

  let startMs = query.chapter ? (chapterTargetMs(query.chapter) ?? 0) : 0;
  if (query.startSec !== undefined) {
    const tMs = Number((query.startSec * 1000).toFixed(6));
    // If ?t= falls in the same whole second as the selected chapter start, don't start before chapter start
    if (query.chapter && Math.floor(tMs / 1000) === Math.floor(startMs / 1000)) {
      startMs = Math.max(startMs, tMs);
    } else {
      startMs = tMs;
    }
  }
  let initialMs = clamp(startMs, 0, manifest.duration_ms);
  if (activeCutIntervals.length > 0) {
    initialMs = snapSourceTimeToCut(activeCutIntervals, initialMs).timeMs;
  }
  elapsedMs = initialMs;
  if (hasCompanion) {
    if (query.note) {
      markTriggeredCompanionCuesBefore(elapsedMs);
      suppressedBoundaryTargetAtMs = elapsedMs;
      companion.reveal({ note: query.note, focus: false });
    } else if (query.link) {
      markTriggeredCompanionCuesBefore(elapsedMs);
      suppressedBoundaryTargetAtMs = elapsedMs;
      companion.reveal({ link: query.link, focus: false });
    } else if (query.tab) {
      markTriggeredCompanionCuesBefore(elapsedMs);
      suppressedBoundaryTargetAtMs = elapsedMs;
      if (query.tab === 'chapters' && query.chapter && preparedTimeline.chaptersById.has(query.chapter)) {
        companion.reveal({ chapter: query.chapter, focus: false });
      } else {
        companion.setTab(query.tab as CompanionTab);
      }
    } else {
      syncDeterministicCompanionTarget(elapsedMs);
    }
  }
  initialCompanionInitialized = true;
  if (pendingInitialDeepLinkPause) {
    const initialPauseMarker = activePauseMarkers.find(m => Math.abs(m.sourceMs - elapsedMs) < 1);
    if (initialPauseMarker) {
      heroBtn.hidden = true;
      rootStage?.restoreTriggeredPauses(initialPauseMarker.triggered);
      pauseReason = 'interaction';
      updateInteractionPauseUi();
      hideChromeImmediatelyIfEligible();
    }
  }
  if (!query.autoplay) {
    void rootStage?.preloadAudio(false, elapsedMs);
  }
  renderFrame(elapsedMs, true);

  readyEmitted = true;
  emitParent('webvideo:ready', { ...getStateSnapshot('ready') });
  const initialChapter = companion.getActiveChapter();
  if (initialChapter) {
    const initChIdx = preparedTimeline.chaptersById.get(initialChapter.id)?.index ?? 0;
    emitParent('webvideo:chapter', {
      chapterId: initialChapter.id,
      index: getChapterIndex(initialChapter, initChIdx),
      title: initialChapter.title,
      startMs: initialChapter.start_ms,
    });
  }

  if (query.autoplay) {
    play();
  }

  function destroy(): void {
    fullscreenEnterSeq++;
    clearPendingFullscreenEnter();
    clearFullscreenBusy();
    hideMobileSwipeHint(true);
    if (pseudoFullscreen) {
      pseudoFullscreen = false;
      emitParent('webvideo:fullscreen', { active: false });
    }
    fullscreenActive = false;
    activeStageFullscreen = false;
    root.classList.remove('wv-pseudo-fullscreen', 'wv-fullscreen', 'wv-stage-fullscreen', 'wv-idle');
    document.documentElement.classList.remove('wv-pseudo-fs', 'wv-mobile-browser');
    destroyed = true;
    playSessionId++;
    reloadSeq++;
    revisionId++;
    lifecycleAbort.abort();
    playing = false;
    waitingForAudio = false;
    waitingForVideo = false;
    scrubDragging = false;
    stopPlaybackLoop();
    updateBufferingUi();
    updateInteractionPauseUi();
    clearMediaErrors();
    if (resizeRafId !== undefined) {
      cancelAnimationFrame(resizeRafId);
      resizeRafId = undefined;
    }
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    ro.disconnect();
    perfHud.destroy();
    rootStage?.destroy();
    rootStage = undefined;
    loadedVttCues.clear();
    pendingVttLoads.clear();
  }

  async function loadCaptionTracks(): Promise<Array<{ lang: string; label?: string; default?: boolean; cues: WebVideoCaptionCue[] }>> {
    const tracks = manifest.captions ?? [];
    const results: Array<{ lang: string; label?: string; default?: boolean; cues: WebVideoCaptionCue[] }> = [];
    for (const track of tracks) {
      if (track.cues && track.cues.length > 0) {
        results.push({ lang: track.lang, label: track.label, default: track.default, cues: track.cues });
        continue;
      }
      if (!track.src) continue;
      const vttUrl = assetUrl(track.src);
      if (!vttUrl) continue;
      if (loadedVttCues.has(vttUrl)) {
        const cached = loadedVttCues.get(vttUrl);
        if (cached && cached.length > 0) {
          results.push({ lang: track.lang, label: track.label, default: track.default, cues: cached });
        }
        continue;
      }
      try {
        const res = await fetch(vttUrl);
        if (!res.ok) continue;
        const parsed = parseWebVtt(await res.text());
        loadedVttCues.set(vttUrl, parsed);
        if (parsed.length > 0) {
          results.push({ lang: track.lang, label: track.label, default: track.default, cues: parsed });
        }
      } catch {
        // Skip unreadable VTT tracks
      }
    }
    return results;
  }

  async function settleFrame(ms: number, timeoutMs = 4000): Promise<void> {
    if (destroyed || !rootStage) return;
    posterImg.hidden = true;
    heroBtn.hidden = true;
    clearBufferingPillTimer();
    bufferingEl.hidden = true;
    interactionsHost.hidden = true;
    if (workspace.classList.contains('panel-open')) setPanelOpen(false);
    if (captionsEnabled && (manifest.captions?.length ?? 0) > 0) {
      await loadCaptionTracks();
    }
    elapsedMs = clamp(ms, 0, manifest.duration_ms);
    renderCaptions(elapsedMs);
    await rootStage.settleFrame(elapsedMs, timeoutMs);
  }

  async function renderOfflineAudio(
    intervals: readonly CutInterval[],
    options?: { sampleRate?: number },
  ): Promise<Uint8Array | null> {
    if (destroyed || !rootStage) return null;
    const rootNode = await rootStage.getBounceStageNode();
    return renderOfflineAudioMix(rootNode, intervals, options);
  }

  return {
    replaceManifest,
    reload,
    getRevisionId: () => revisionId,
    getElapsedMs: () => elapsedMs,
    isPlaying: () => playing,
    getPauseReason: () => (!playing ? pauseReason : undefined),
    getState: () => getStateSnapshot(),
    getShareUrl,
    getManifest: () => manifest,
    settleFrame,
    renderOfflineAudio,
    loadCaptionTracks,
    seek,
    play,
    pause: () => pause('user'),
    restart,
    setRate,
    setMuted,
    setVolume,
    setChapter: jumpToChapter,
    setCut,
    setLang: switchLocale,
    setPanel: open => {
      if (hasCompanion) {
        recordViewerPanelToggle();
        setPanelOpen(open);
      }
    },
    setAutoOpenCompanion,
    reveal: (target, options) => revealCompanionTarget(target, options),
    destroy,
  };
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('webvideo-root');
  if (root && !root.dataset.manualMount) {
    const readyPromise = mountWebVideoPlayer(root);
    (window as unknown as { __webvideoReady?: Promise<WebVideoPlayerController | undefined> }).__webvideoReady = readyPromise;
  }
}
