import type { WebVideoChapter, WebVideoCut, WebVideoNote, WebVideoLink } from './contracts.js';
import {
  cutToSourceTime,
  findLastAtOrBefore,
  firstIncludedTimeForChapter,
  getChapterIndex,
  getCutTotalDuration,
  projectChapterSlicesForCut,
  resolveCutIntervals,
  sourceToCutTime,
  type CutInterval,
  type ProjectedCutChapterSlice,
} from './motion.js';
import { findContainingChapterAt, type PreparedRevealReference } from './timeline.js';
import { safeHref } from './urls.js';

export { safeHref };

export type CompanionTab = 'transcript' | 'chapters' | 'notes' | 'links';

export interface CompanionInteractionPoint {
  readonly id: string;
  readonly interactionIds?: readonly string[];
  readonly sourceMs: number;
  readonly label: string;
  readonly kind: 'pause' | 'hotspot' | 'choice';
  readonly pauseMarker?: ScrubberPauseMarker;
}

export interface CompanionRevealOptions {
  chapter?: string;
  note?: string;
  link?: string;
  tab?: CompanionTab;
  returnMs?: number;
  focus?: boolean;
  preserveSearch?: boolean;
}

export interface CompanionCallbacks {
  onSeek(ms: number): void;
  onInteractionSeek?(ms: number): void;
  onReturn?(ms: number): void;
  onPauseMarkerSelect?(marker: ScrubberPauseMarker): void;
  onChapterSelect(chapter: WebVideoChapter): void;
  onCutSelect?(cutId: string): void;
  onManualTabSelect?(tab: CompanionTab): void;
  onCopy(note: WebVideoNote, chapterId: string): void;
  onLink(link: WebVideoLink, chapterId: string): boolean | void;
  onClose(): void;
  resolveThumbnail?(chapter: WebVideoChapter): string | undefined;
}

export interface CompanionController {
  setChapters(chapters: WebVideoChapter[], durationMs: number): void;
  setCuts(cuts: WebVideoCut[], activeCutId?: string): void;
  setInteractions?(
    points: readonly CompanionInteractionPoint[],
    interactiveChapterIds?: ReadonlySet<string>,
  ): void;
  setRevealRefs(
    refsByNote: ReadonlyMap<string, readonly PreparedRevealReference[]>,
    refsByLink: ReadonlyMap<string, readonly PreparedRevealReference[]>,
    refsByChapter?: ReadonlyMap<string, readonly PreparedRevealReference[]>,
  ): void;
  reveal(options: CompanionRevealOptions): void;
  setActiveTime(elapsedMs: number, playing?: boolean, holdEndMs?: number): void;
  setVisible?(visible: boolean): void;
  setTab(tab: CompanionTab): void;
  getTab(): CompanionTab;
  getActiveReveal?(): { kind: 'chapter' | 'note' | 'link'; id: string } | undefined;
  hasActiveSearch?(): boolean;
  focusSearch(): void;
  getActiveChapter(): WebVideoChapter | undefined;
}

export interface ScrubberPauseMarker {
  readonly displayMs: number;
  readonly sourceMs: number;
  readonly label?: string;
}

export interface ScrubberController {
  update(
    elapsedMs: number,
    durationMs: number,
    chapters?: WebVideoChapter[],
    cutIntervals?: readonly CutInterval[],
    pauseMarkers?: readonly ScrubberPauseMarker[],
  ): void;
  isDragging(): boolean;
}

export function formatTimeMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true, () => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function findSearchMatchRanges(text: string, query: string): Array<[number, number]> {
  if (!query || !text) return [];
  const lowerText = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  if (lowerText.length === text.length) {
    let from = 0;
    while (from < lowerText.length) {
      const idx = lowerText.indexOf(query, from);
      if (idx < 0) break;
      ranges.push([idx, idx + query.length]);
      from = idx + query.length;
    }
    return ranges;
  }
  const charMap: number[] = [];
  let norm = '';
  for (let i = 0; i < text.length; i++) {
    const lc = text[i].toLowerCase();
    for (let k = 0; k < lc.length; k++) charMap.push(i);
    norm += lc;
  }
  let from = 0;
  while (from < norm.length) {
    const idx = norm.indexOf(query, from);
    if (idx < 0) break;
    const start = charMap[idx];
    const end = charMap[idx + query.length - 1] + 1;
    if (ranges.length === 0 || start >= ranges[ranges.length - 1][1]) {
      ranges.push([start, end]);
    }
    from = idx + query.length;
  }
  return ranges;
}

function appendHighlightedText(
  container: HTMLElement,
  text: string,
  query: string,
  hitGroups: HTMLElement[][],
): void {
  if (!query) {
    container.appendChild(document.createTextNode(text));
    return;
  }
  const ranges = findSearchMatchRanges(text, query);
  if (ranges.length === 0) {
    container.appendChild(document.createTextNode(text));
    return;
  }
  let pos = 0;
  for (const [start, end] of ranges) {
    if (start > pos) container.appendChild(document.createTextNode(text.slice(pos, start)));
    const mark = document.createElement('mark');
    mark.className = 'wv-search-hit';
    mark.textContent = text.slice(start, end);
    container.appendChild(mark);
    hitGroups.push([mark]);
    pos = end;
  }
  if (pos < text.length) container.appendChild(document.createTextNode(text.slice(pos)));
}

function formatLinkHost(raw: string): string {
  try {
    const u = new URL(raw, location.href);
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    const shortPath = path.length > 28 ? `${path.slice(0, 27)}…` : path;
    return `${u.host}${shortPath}`;
  } catch {
    return raw;
  }
}

export const companionCss = `
.wv-scrub { position:relative; height:26px; display:flex; align-items:center; cursor:pointer; touch-action:none; user-select:none; outline:none }
.wv-scrub:focus-visible .wv-scrub-segs { outline:2px solid var(--wv-accent, #60a5fa); outline-offset:3px; border-radius:999px }
.wv-scrub-segs { position:relative; display:flex; align-items:center; width:100%; height:5px; gap:3px; transition:height .12s }
.wv-scrub:hover .wv-scrub-segs, .wv-scrub.dragging .wv-scrub-segs { height:7px }
.wv-scrub-seg { position:relative; flex:1 0 0; height:100%; border-radius:999px; background:#8596ad40; overflow:hidden; transition:background .12s }
.wv-scrub-seg.active { background:#8596ad66 }
.wv-scrub-fill { position:absolute; inset:0 auto 0 0; width:0%; border-radius:999px; background:var(--wv-accent, #60a5fa) }
.wv-scrub-markers { position:absolute; inset:0; pointer-events:none; z-index:2 }
#wv-scrub-host .wv-scrub-marker, .wv-scrub .wv-scrub-marker { position:absolute; top:50%; width:20px; height:20px; min-height:0; padding:0; border:0; border-radius:50%; background:transparent; display:grid; place-items:center; transform:translate(-50%,-50%); pointer-events:auto; cursor:pointer }
#wv-scrub-host .wv-scrub-marker:hover, .wv-scrub .wv-scrub-marker:hover { background:transparent }
#wv-scrub-host .wv-scrub-marker:focus-visible, .wv-scrub .wv-scrub-marker:focus-visible { outline:2px solid var(--wv-accent, #60a5fa); outline-offset:1px }
#wv-scrub-host { --wv-scrub-halo:#151d28 }
.wv-scrub-marker::before { content:''; width:7px; height:7px; border-radius:50%; background:var(--wv-accent, #60a5fa); box-shadow:0 0 0 1.5px var(--wv-scrub-halo, var(--wv-surface, #151d28)); opacity:.9; transition:transform .12s, opacity .12s, box-shadow .12s }
.wv-scrub:hover .wv-scrub-marker::before, .wv-scrub.dragging .wv-scrub-marker::before { transform:scale(1.15); opacity:1 }
#wv-scrub-host .wv-scrub-marker:hover::before, #wv-scrub-host .wv-scrub-marker:focus-visible::before, .wv-scrub .wv-scrub-marker:hover::before, .wv-scrub .wv-scrub-marker:focus-visible::before { transform:scale(1.45); opacity:1; box-shadow:0 0 0 2px var(--wv-scrub-halo, var(--wv-surface, #151d28)), 0 0 0 4px color-mix(in srgb,var(--wv-accent, #60a5fa) 35%,transparent) }
.wv-scrub-thumb { position:absolute; top:50%; left:0%; width:13px; height:13px; border-radius:50%; background:var(--wv-accent, #60a5fa); transform:translate(-50%,-50%) scale(0.85); transition:transform .12s; box-shadow:0 0 0 2px var(--wv-scrub-halo, var(--wv-surface, #151d28)); pointer-events:none; z-index:3 }
.wv-scrub:hover .wv-scrub-thumb, .wv-scrub.dragging .wv-scrub-thumb { transform:translate(-50%,-50%) scale(1.12) }
.wv-reveal-highlight { outline:2px solid var(--wv-accent, #60a5fa); outline-offset:2px; border-radius:10px; box-shadow:0 0 0 4px color-mix(in srgb, var(--wv-accent, #60a5fa) 22%, transparent) }
.wv-reveal-bar { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding:7px 10px; border-top:1px solid #8596ad24; background:color-mix(in srgb, var(--wv-surface, #151d28) 70%, transparent) }
.wv-reveal-return { appearance:none; display:inline-flex; align-items:center; border:1px solid var(--wv-accent, #60a5fa); background:color-mix(in srgb, var(--wv-accent, #60a5fa) 18%, transparent); color:var(--wv-ink, #f1f5f9); font:600 11px/1.2 system-ui,-apple-system,sans-serif; padding:4px 9px; border-radius:999px; cursor:pointer }
.wv-reveal-return:hover { background:color-mix(in srgb, var(--wv-accent, #60a5fa) 32%, transparent) }
.wv-scene-chip { appearance:none; display:inline-flex; align-items:center; border:1px solid #8596ad3d; background:#8596ad16; color:var(--wv-ink, #f1f5f9); font:500 11px/1.2 system-ui,-apple-system,sans-serif; padding:4px 8px; border-radius:999px; cursor:pointer }
.wv-scene-chip:hover { border-color:var(--wv-accent, #60a5fa); color:var(--wv-accent, #60a5fa) }
.wv-link-item { display:flex; flex-direction:column; gap:5px; border-radius:10px }
.wv-link-item .wv-reveal-bar { border-top:none; padding:2px 4px 4px; background:transparent }
.wv-scrub-tip { position:absolute; bottom:calc(100% + 8px); left:0; transform:translateX(-50%); pointer-events:none; background:var(--wv-surface, #151d28); color:var(--wv-ink, #f1f5f9); border:1px solid var(--wv-line, #8996aa42); border-radius:10px; padding:6px; font:600 12px/1.3 system-ui,-apple-system,sans-serif; white-space:nowrap; box-shadow:0 10px 28px rgba(0,0,0,.45); opacity:0; transition:opacity .12s; z-index:20; display:flex; flex-direction:column; gap:5px }
.wv-scrub-tip.visible { opacity:1 }
.wv-scrub-tip-img { display:block; width:168px; aspect-ratio:16/9; object-fit:cover; border-radius:6px; background:#0b0f19 }
.wv-scrub-tip-img[hidden] { display:none }
.wv-scrub-tip-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:0 3px }
.wv-scrub-tip-time { font:600 11px/1 ui-monospace,monospace; color:var(--wv-accent, #60a5fa) }
.wv-panel { position:relative; display:flex; flex-direction:column; height:100%; min-height:0; background:var(--wv-surface, #151d28); color:var(--wv-ink, #f1f5f9); border-left:1px solid var(--wv-line, #8996aa42); font:14px/1.5 system-ui,-apple-system,sans-serif; container-type:inline-size }
.wv-head { display:flex; align-items:center; gap:6px; padding:10px 12px; border-bottom:1px solid var(--wv-line, #8996aa42) }
.wv-tabs { display:flex; gap:4px; flex:1; overflow-x:auto; scrollbar-width:none }
.wv-tabs::-webkit-scrollbar { display:none }
.wv-tab { border:0; background:transparent; color:inherit; font:600 12px/1 system-ui,sans-serif; padding:7px 9px; border-radius:8px; cursor:pointer; white-space:nowrap; opacity:.82 }
.wv-tab:hover { background:#8596ad2a; opacity:1 }
.wv-tab.active { background:var(--wv-accent, #60a5fa); color:var(--wv-accent-ink, #0b0f19); opacity:1 }
.wv-close { border:0; background:transparent; color:inherit; width:30px; height:30px; border-radius:8px; cursor:pointer; font-size:16px; flex:0 0 auto }
.wv-close:hover { background:#8596ad2a }
.wv-search-wrap { display:flex; align-items:center; gap:6px; padding:8px 12px; border-bottom:1px solid var(--wv-line, #8996aa42) }
.wv-search { flex:1; min-width:0; width:100%; box-sizing:border-box; padding:7px 10px; border-radius:8px; border:1px solid var(--wv-line, #8996aa42); background:var(--wv-canvas, #0b1018); color:inherit; font:13px/1.4 system-ui,sans-serif }
.wv-search-nav { display:flex; align-items:center; gap:3px; flex:0 0 auto }
.wv-search-nav[hidden] { display:none }
.wv-search-count { font:600 11px/1 ui-monospace,monospace; opacity:.78; padding:0 4px; white-space:nowrap }
.wv-search-step { border:1px solid var(--wv-line, #8996aa42); background:#8596ad16; color:inherit; width:24px; height:24px; border-radius:6px; cursor:pointer; font:600 12px/1 system-ui,sans-serif; display:inline-flex; align-items:center; justify-content:center; padding:0 }
.wv-search-step:hover:not(:disabled) { background:#8596ad30; border-color:var(--wv-accent, #60a5fa) }
.wv-search-step:disabled { opacity:.35; cursor:default }
.wv-search-hit { background:rgba(250,204,21,.34); color:inherit; border-radius:3px; padding:0 1px; box-decoration-break:clone; -webkit-box-decoration-break:clone }
.wv-search-hit-current { background:rgba(250,204,21,.86); color:#0b0f19; box-shadow:0 0 0 1.5px rgba(245,158,11,.92) }
.wv-word:has(.wv-search-hit) { opacity:1 }
.wv-word-active .wv-search-hit { background:rgba(250,204,21,.84); color:#0b0f19 }
.wv-body { flex:1; overflow:auto; padding:12px; display:flex; flex-direction:column; gap:10px; scroll-behavior:smooth }
.wv-follow-btn { position:absolute; bottom:14px; left:50%; transform:translateX(-50%); border:0; border-radius:999px; padding:7px 14px; font:600 12px/1.2 system-ui,sans-serif; background:var(--wv-accent, #60a5fa); color:var(--wv-accent-ink, #0b0f19); cursor:pointer; box-shadow:0 8px 20px rgba(0,0,0,.35); z-index:10; transition:opacity .15s, transform .15s }
.wv-follow-btn[hidden] { display:none }
.wv-follow-btn:hover { transform:translateX(-50%) scale(1.03) }
.wv-chapter { border:1px solid var(--wv-line, #8996aa42); border-radius:10px; padding:10px 12px; background:#8596ad0d; transition:opacity .15s }
.wv-chapter.active { border-color:var(--wv-accent, #60a5fa) }
.wv-chapter.wv-chapter-excluded { opacity:.42 }
.wv-cuts-bar { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding-bottom:4px }
.wv-cut-pill { border:1px solid var(--wv-line, #8996aa42); background:#8596ad16; color:inherit; border-radius:999px; padding:5px 10px; font:600 11px/1.2 system-ui,sans-serif; cursor:pointer; transition:background .12s, border-color .12s }
.wv-cut-pill:hover { background:#8596ad2c }
.wv-cut-pill.active { background:var(--wv-accent, #60a5fa); color:var(--wv-accent-ink, #0b0f19); border-color:var(--wv-accent, #60a5fa) }
.wv-chapter-head { display:flex; align-items:center; gap:8px; cursor:pointer; border:0; background:transparent; color:inherit; width:100%; text-align:left; padding:0; font:600 13px/1.35 system-ui,sans-serif }
.wv-chapter-thumb { width:68px; aspect-ratio:16/9; object-fit:cover; border-radius:6px; background:#0b0f19; border:1px solid var(--wv-line, #8996aa42); flex:0 0 auto }
.wv-chapter-num { display:inline-flex; align-items:center; justify-content:center; min-width:22px; height:22px; padding:0 6px; border-radius:6px; font:700 11px/1 ui-monospace,monospace; background:var(--wv-accent, #60a5fa); color:var(--wv-accent-ink, #0b0f19) }
.wv-chapter-interactive-badge { margin-left:auto; display:inline-flex; align-items:center; gap:3px; padding:2px 7px; border-radius:999px; font:600 10px/1.2 system-ui,-apple-system,sans-serif; letter-spacing:.02em; color:var(--wv-accent, #60a5fa); background:color-mix(in srgb, var(--wv-accent, #60a5fa) 14%, transparent); border:1px solid color-mix(in srgb, var(--wv-accent, #60a5fa) 36%, transparent); flex:0 0 auto; white-space:nowrap }
.wv-chapter-interactive-badge + .wv-chapter-time { margin-left:0 }
.wv-chapter-time { margin-left:auto; font:12px/1 ui-monospace,monospace; opacity:.7 }
.wv-chapter-prog { height:3px; margin-top:8px; border-radius:999px; background:#8596ad2e; overflow:hidden }
.wv-chapter-prog-fill { height:100%; width:0%; border-radius:999px; background:var(--wv-accent, #60a5fa); transition:width .12s linear }
.wv-chapter-interactions { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:8px }
.wv-interaction-chip { appearance:none; display:inline-flex; align-items:center; gap:5px; max-width:100%; border:1px solid color-mix(in srgb, var(--wv-accent, #60a5fa) 34%, #8596ad3d); background:color-mix(in srgb, var(--wv-accent, #60a5fa) 10%, #8596ad12); color:var(--wv-ink, #f1f5f9); font:500 11px/1.25 system-ui,-apple-system,sans-serif; padding:4px 9px; border-radius:999px; cursor:pointer; text-align:left; transition:background .12s, border-color .12s, color .12s }
.wv-interaction-chip:hover { border-color:var(--wv-accent, #60a5fa); background:color-mix(in srgb, var(--wv-accent, #60a5fa) 20%, transparent); color:var(--wv-accent, #60a5fa) }
.wv-interaction-chip-icon { color:var(--wv-accent, #60a5fa); font-size:10px; line-height:1; flex:0 0 auto }
.wv-interaction-chip-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0 }
.wv-interaction-chip-time { font:600 10.5px/1 ui-monospace,monospace; opacity:.75; flex:0 0 auto }
.wv-para { margin:8px 0 0; font-size:14px; line-height:1.7; border-radius:6px; padding:2px 3px }
.wv-para:focus-visible { outline:2px solid var(--wv-accent, #60a5fa); outline-offset:2px }
.wv-speaker { display:inline-block; font:700 11px/1 system-ui,sans-serif; text-transform:uppercase; letter-spacing:.05em; opacity:.7; margin-right:6px }
.wv-word { cursor:pointer; padding:1px 2px; border-radius:4px; transition:background .1s, opacity .1s }
.wv-word:hover { background:#8596ad30 }
.wv-word-past { opacity:.92 }
.wv-word-active { background:var(--wv-accent, #60a5fa); color:var(--wv-accent-ink, #0b0f19); opacity:1 }
.wv-word-future { opacity:.62 }
.wv-note { margin-top:8px; border:1px solid var(--wv-line, #8996aa42); border-radius:8px; overflow:hidden; background:var(--wv-canvas, #0b1018) }
.wv-note-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 10px; font:600 11px/1 ui-monospace,monospace; border-bottom:1px solid var(--wv-line, #8996aa42); background:#8596ad16 }
.wv-note-head-prose { font-family:system-ui,-apple-system,sans-serif; font-size:12px }
.wv-note-title { display:inline-flex; align-items:center; gap:6px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.wv-term-badge { display:inline-flex; align-items:center; justify-content:center; padding:2px 5px; border-radius:4px; background:#8596ad30; font:700 10px/1 ui-monospace,monospace }
.wv-copy-btn { border:0; background:var(--wv-accent, #60a5fa); color:var(--wv-accent-ink, #0b0f19); font:600 11px/1 system-ui,sans-serif; padding:4px 8px; border-radius:6px; cursor:pointer; flex:0 0 auto }
.wv-note-code { margin:0; padding:10px; overflow:auto; font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace }
.wv-note-text { margin:0; padding:10px 12px; font:13.5px/1.6 system-ui,-apple-system,sans-serif; white-space:pre-wrap; word-break:break-word }
.wv-links { display:flex; flex-direction:column; gap:6px; margin-top:8px }
.wv-link { display:flex; flex-direction:column; gap:2px; padding:7px 10px; border-radius:8px; text-decoration:none; background:#8596ad1a; color:inherit; border:1px solid transparent; transition:background .12s, border-color .12s }
.wv-link:hover { background:#8596ad30; border-color:var(--wv-line, #8996aa42) }
.wv-link-label { font:600 13px/1.3 system-ui,sans-serif }
.wv-link-host { font:500 11px/1.2 ui-monospace,monospace; opacity:.65; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.wv-empty { opacity:.65; font-size:13px; text-align:center; padding:24px 8px }
@container (max-width: 365px) {
  .wv-head { padding:8px 10px }
  .wv-tab { padding:6px 7px; font-size:11px }
}
@media (pointer: coarse) {
  .wv-tab, .wv-cut-pill, .wv-reveal-return, .wv-scene-chip, .wv-interaction-chip, .wv-copy-btn { min-height:36px; display:inline-flex; align-items:center }
  .wv-reveal-return, .wv-scene-chip, .wv-interaction-chip { padding:6px 12px; font-size:12px }
  .wv-copy-btn { padding:6px 10px; font-size:12px }
  .wv-close { width:38px; height:38px }
  .wv-search-step { width:34px; height:34px }
}
`;

export function mountScrubber(
  host: HTMLElement,
  onSeek: (ms: number) => void,
  resolveThumbnail?: (chapter: WebVideoChapter) => string | undefined,
  onDragChange?: (dragging: boolean) => void,
  onPauseMarkerSelect?: (marker: ScrubberPauseMarker) => void,
): ScrubberController {
  host.innerHTML = `<div class="wv-scrub" role="slider" tabindex="0" aria-label="Seek timeline" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="0:00 of 0:00">
    <div class="wv-scrub-segs"></div>
    <div class="wv-scrub-markers"></div>
    <div class="wv-scrub-thumb"></div>
    <div class="wv-scrub-tip" aria-hidden="true"><img class="wv-scrub-tip-img" alt="" hidden><div class="wv-scrub-tip-row"><span class="wv-scrub-tip-title"></span><span class="wv-scrub-tip-time"></span></div></div>
  </div>`;
  const scrub = host.querySelector('.wv-scrub') as HTMLElement;
  const segsHost = host.querySelector('.wv-scrub-segs') as HTMLElement;
  const markersHost = host.querySelector('.wv-scrub-markers') as HTMLElement;
  const thumb = host.querySelector('.wv-scrub-thumb') as HTMLElement;
  const tip = host.querySelector('.wv-scrub-tip') as HTMLElement;
  const tipImg = host.querySelector('.wv-scrub-tip-img') as HTMLImageElement;
  const tipTitle = host.querySelector('.wv-scrub-tip-title') as HTMLElement;
  const tipTime = host.querySelector('.wv-scrub-tip-time') as HTMLElement;

  let currentDuration = 1;
  let currentElapsed = 0;
  let currentChapters: WebVideoChapter[] = [];
  let currentCutIntervals: readonly CutInterval[] = [];
  let currentProjectedSlices: ProjectedCutChapterSlice[] = [];
  let segNodes: Array<{ el: HTMLElement; fill: HTMLElement; startMs: number; endMs: number; lastPct: number; lastActive: boolean }> = [];
  let dragging = false;
  let lastChaptersRef: WebVideoChapter[] | undefined;
  let lastCutIntervalsRef: readonly CutInterval[] | undefined;
  let lastDurationForSegs = -1;
  let lastMarkersRef: readonly ScrubberPauseMarker[] | undefined;
  let lastDurationForMarkers = -1;
  let lastSegSig = '';
  let lastThumbLeft = '';
  let lastAriaNow = '';
  let lastAriaText = '';
  let lastActiveSegIdx = -1;
  let segsSortedNonOverlapping = true;
  let lastSeekAt = 0;
  let lastSeekMs: number | undefined;
  let pendingSeekTimer: number | undefined;
  let pendingSeekMs: number | undefined;

  const clientXToDisplayMs = (clientX: number): { displayMs: number; sourceMs: number; pct: number } => {
    const rect = scrub.getBoundingClientRect();
    if (rect.width <= 0) return { displayMs: 0, sourceMs: cutToSourceTime(currentCutIntervals, 0), pct: 0 };
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const displayMs = pct * currentDuration;
    const sourceMs = currentCutIntervals.length > 0
      ? cutToSourceTime(currentCutIntervals, displayMs)
      : displayMs;
    return { displayMs, sourceMs, pct };
  };

  const chapterInfoAtDisplayMs = (displayMs: number): { chapter: WebVideoChapter; displayIndex: number } | undefined => {
    const probeMs = currentDuration > 0 && displayMs >= currentDuration
      ? Math.max(0, currentDuration - 1)
      : displayMs;
    if (currentCutIntervals.length > 0) {
      if (currentProjectedSlices.length === 0) return undefined;
      for (const slice of currentProjectedSlices) {
        if (probeMs >= slice.startMs && probeMs < slice.endMs) {
          const arrIdx = currentChapters.indexOf(slice.chapter);
          return { chapter: slice.chapter, displayIndex: getChapterIndex(slice.chapter, Math.max(0, arrIdx)) };
        }
      }
      return undefined;
    }
    const ch = findContainingChapterAt(currentChapters, probeMs);
    if (!ch) return undefined;
    const idx = currentChapters.indexOf(ch);
    return { chapter: ch, displayIndex: getChapterIndex(ch, Math.max(0, idx)) };
  };

  const showTip = (clientX: number) => {
    const rect = scrub.getBoundingClientRect();
    if (rect.width <= 0) return;
    const { displayMs, pct } = clientXToDisplayMs(clientX);
    const info = chapterInfoAtDisplayMs(displayMs);
    const thumbUrl = info ? resolveThumbnail?.(info.chapter) : undefined;
    if (thumbUrl) {
      if (tipImg.getAttribute('src') !== thumbUrl) tipImg.src = thumbUrl;
      tipImg.hidden = false;
    } else {
      tipImg.hidden = true;
    }
    tipTitle.textContent = info ? `${String(info.displayIndex).padStart(2, '0')} · ${info.chapter.title}` : '';
    tipTime.textContent = formatTimeMs(displayMs);
    tip.classList.add('visible');
    const tipW = tip.offsetWidth || 180;
    const rawLeft = pct * rect.width;
    const clamped = Math.max(tipW / 2 + 4, Math.min(rect.width - tipW / 2 - 4, rawLeft));
    tip.style.left = `${clamped}px`;
  };

  const hideTip = () => {
    tip.classList.remove('visible');
  };

  const commitSeek = (ms: number) => {
    lastSeekAt = performance.now();
    lastSeekMs = ms;
    onSeek(ms);
  };

  const throttledSeek = (ms: number, immediate = false) => {
    if (immediate) {
      if (pendingSeekTimer !== undefined) {
        clearTimeout(pendingSeekTimer);
        pendingSeekTimer = undefined;
      }
      pendingSeekMs = undefined;
      commitSeek(ms);
      return;
    }
    const now = performance.now();
    if (now - lastSeekAt >= 60) {
      commitSeek(ms);
    } else {
      pendingSeekMs = ms;
      if (pendingSeekTimer === undefined) {
        pendingSeekTimer = window.setTimeout(() => {
          pendingSeekTimer = undefined;
          if (pendingSeekMs !== undefined) {
            const target = pendingSeekMs;
            pendingSeekMs = undefined;
            commitSeek(target);
          }
        }, 60 - (now - lastSeekAt));
      }
    }
  };

  scrub.addEventListener('pointerdown', (e: PointerEvent) => {
    dragging = true;
    scrub.classList.add('dragging');
    try { scrub.setPointerCapture(e.pointerId); } catch { /* synthetic pointer events */ }
    onDragChange?.(true);
    const { sourceMs } = clientXToDisplayMs(e.clientX);
    showTip(e.clientX);
    throttledSeek(sourceMs, true);
  });
  scrub.addEventListener('pointermove', (e: PointerEvent) => {
    showTip(e.clientX);
    if (dragging) {
      const { sourceMs } = clientXToDisplayMs(e.clientX);
      throttledSeek(sourceMs, false);
    }
  });
  scrub.addEventListener('pointerup', (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    scrub.classList.remove('dragging');
    const { sourceMs } = clientXToDisplayMs(e.clientX);
    if (pendingSeekMs !== undefined || lastSeekMs !== sourceMs) {
      throttledSeek(sourceMs, true);
    } else if (pendingSeekTimer !== undefined) {
      clearTimeout(pendingSeekTimer);
      pendingSeekTimer = undefined;
    }
    lastSeekMs = undefined;
    onDragChange?.(false);
  });
  scrub.addEventListener('pointercancel', () => {
    if (!dragging) return;
    dragging = false;
    scrub.classList.remove('dragging');
    if (pendingSeekTimer !== undefined) {
      clearTimeout(pendingSeekTimer);
      pendingSeekTimer = undefined;
    }
    if (pendingSeekMs !== undefined) {
      const target = pendingSeekMs;
      pendingSeekMs = undefined;
      commitSeek(target);
    }
    lastSeekMs = undefined;
    hideTip();
    onDragChange?.(false);
  });
  scrub.addEventListener('pointerleave', () => {
    if (!dragging) hideTip();
  });

  scrub.addEventListener('keydown', (e: KeyboardEvent) => {
    const step = e.shiftKey ? 5000 : 1000;
    const toSource = (displayMs: number) => (
      currentCutIntervals.length > 0 ? cutToSourceTime(currentCutIntervals, displayMs) : displayMs
    );
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(toSource(Math.max(0, currentElapsed - step)));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(toSource(Math.min(currentDuration, currentElapsed + step)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(toSource(0));
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      onSeek(toSource(currentDuration));
    } else if (e.key === '[' || e.key === ']') {
      if (currentProjectedSlices.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      let idx = currentProjectedSlices.findIndex(s => currentElapsed >= s.startMs && currentElapsed < s.endMs);
      if (idx < 0) idx = 0;
      const next = Math.max(0, Math.min(currentProjectedSlices.length - 1, idx + (e.key === ']' ? 1 : -1)));
      onSeek(currentProjectedSlices[next].sourceStartMs);
    }
  });

  function rebuildSegments(
    durationMs: number,
    chapters?: WebVideoChapter[],
    cutIntervals?: readonly CutInterval[],
  ): void {
    const normalizedIntervals = cutIntervals ?? [];
    if (chapters === lastChaptersRef && normalizedIntervals === lastCutIntervalsRef && durationMs === lastDurationForSegs) return;
    lastChaptersRef = chapters;
    lastCutIntervalsRef = normalizedIntervals;
    lastDurationForSegs = durationMs;

    currentProjectedSlices = projectChapterSlicesForCut(chapters ?? [], normalizedIntervals);
    const list = currentProjectedSlices.length > 0
      ? currentProjectedSlices.map(s => ({ startMs: s.startMs, endMs: Math.max(s.startMs + 1, s.endMs) }))
      : [{ startMs: 0, endMs: Math.max(1, durationMs) }];

    const sig = `${durationMs}|${list.map(s => `${s.startMs}-${s.endMs}`).join(',')}`;
    if (sig === lastSegSig) return;
    lastSegSig = sig;
    lastActiveSegIdx = -1;

    segsHost.innerHTML = '';
    segsHost.style.gap = list.length > 60 ? '0px' : list.length > 20 ? '1px' : '3px';
    segNodes = [];
    for (const seg of list) {
      const el = document.createElement('div');
      el.className = 'wv-scrub-seg';
      el.style.flexGrow = String(Math.max(1, seg.endMs - seg.startMs));
      const fill = document.createElement('div');
      fill.className = 'wv-scrub-fill';
      el.appendChild(fill);
      segsHost.appendChild(el);
      segNodes.push({ el, fill, startMs: seg.startMs, endMs: seg.endMs, lastPct: -1, lastActive: false });
    }
    segsSortedNonOverlapping = true;
    for (let i = 1; i < segNodes.length; i++) {
      if (segNodes[i].startMs < segNodes[i - 1].endMs || segNodes[i].startMs < segNodes[i - 1].startMs) {
        segsSortedNonOverlapping = false;
        break;
      }
    }
  }

  function syncSegNode(seg: { el: HTMLElement; fill: HTMLElement; startMs: number; endMs: number; lastPct: number; lastActive: boolean }, elapsedMs: number): void {
    const span = Math.max(1, seg.endMs - seg.startMs);
    const segPct = elapsedMs <= seg.startMs ? 0 : elapsedMs >= seg.endMs ? 100 : ((elapsedMs - seg.startMs) / span) * 100;
    const roundedPct = Math.round(segPct * 100) / 100;
    if (seg.lastPct !== roundedPct) {
      seg.lastPct = roundedPct;
      seg.fill.style.width = `${roundedPct}%`;
    }
    const isActive = elapsedMs >= seg.startMs && elapsedMs < seg.endMs;
    if (seg.lastActive !== isActive) {
      seg.lastActive = isActive;
      seg.el.classList.toggle('active', isActive);
    }
  }

  function rebuildMarkers(
    durationMs: number,
    pauseMarkers?: readonly ScrubberPauseMarker[],
  ): void {
    const list = pauseMarkers ?? [];
    if (list === lastMarkersRef && durationMs === lastDurationForMarkers) return;
    lastMarkersRef = list;
    lastDurationForMarkers = durationMs;
    markersHost.innerHTML = '';
    if (list.length === 0 || durationMs <= 0) return;
    const frag = document.createDocumentFragment();
    for (const marker of list) {
      const pct = Math.max(0, Math.min(100, (marker.displayMs / durationMs) * 100));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wv-scrub-marker';
      btn.dataset.ms = String(Math.round(marker.displayMs));
      btn.style.left = `${Math.round(pct * 100) / 100}%`;
      const timeStr = formatTimeMs(marker.displayMs);
      const desc = marker.label
        ? `Jump to interactive scene: ${marker.label} (${timeStr})`
        : `Jump to interactive scene (${timeStr})`;
      btn.title = desc;
      btn.setAttribute('aria-label', desc);
      btn.addEventListener('pointerdown', e => {
        e.stopPropagation();
      });
      btn.addEventListener('click', e => {
        e.stopPropagation();
        if (onPauseMarkerSelect) onPauseMarkerSelect(marker);
        else onSeek(marker.sourceMs);
      });
      frag.appendChild(btn);
    }
    markersHost.appendChild(frag);
  }

  return {
    update(
      elapsedMs: number,
      durationMs: number,
      chapters?: WebVideoChapter[],
      cutIntervals?: readonly CutInterval[],
      pauseMarkers?: readonly ScrubberPauseMarker[],
    ) {
      currentCutIntervals = cutIntervals ?? [];
      const hasCut = currentCutIntervals.length > 0;
      const displayDuration = Math.max(1, hasCut ? getCutTotalDuration(currentCutIntervals) : durationMs);
      const displayElapsed = hasCut ? sourceToCutTime(currentCutIntervals, elapsedMs) : elapsedMs;

      currentDuration = displayDuration;
      currentElapsed = displayElapsed;
      currentChapters = chapters ?? [];
      rebuildSegments(displayDuration, chapters, currentCutIntervals);
      rebuildMarkers(displayDuration, pauseMarkers);

      const pct = Math.max(0, Math.min(100, (displayElapsed / displayDuration) * 100));
      const thumbLeft = `${pct}%`;
      if (lastThumbLeft !== thumbLeft) {
        lastThumbLeft = thumbLeft;
        thumb.style.left = thumbLeft;
      }
      const ariaNow = String(Math.round(pct));
      if (lastAriaNow !== ariaNow) {
        lastAriaNow = ariaNow;
        scrub.setAttribute('aria-valuenow', ariaNow);
      }
      const ariaText = `${formatTimeMs(displayElapsed)} of ${formatTimeMs(displayDuration)}`;
      if (lastAriaText !== ariaText) {
        lastAriaText = ariaText;
        scrub.setAttribute('aria-valuetext', ariaText);
      }

      if (segNodes.length === 0) return;
      if (!segsSortedNonOverlapping) {
        for (let i = 0; i < segNodes.length; i++) syncSegNode(segNodes[i], displayElapsed);
        lastActiveSegIdx = -1;
        return;
      }
      const nextActiveIdx = Math.max(0, findLastAtOrBefore(segNodes, displayElapsed, s => s.startMs));
      if (lastActiveSegIdx === nextActiveIdx && segNodes[nextActiveIdx].lastPct >= 0) {
        // Sequential playback within the same segment: update only this segment
        syncSegNode(segNodes[nextActiveIdx], displayElapsed);
      } else if (lastActiveSegIdx >= 0 && Math.abs(nextActiveIdx - lastActiveSegIdx) <= 2) {
        // Adjacent segment transition: update only affected range
        const lo = Math.max(0, Math.min(lastActiveSegIdx, nextActiveIdx));
        const hi = Math.min(segNodes.length - 1, Math.max(lastActiveSegIdx, nextActiveIdx));
        for (let i = lo; i <= hi; i++) syncSegNode(segNodes[i], displayElapsed);
        lastActiveSegIdx = nextActiveIdx;
      } else {
        // Initial render or long seek: update only segments whose fill/active state actually differs
        for (let i = 0; i < segNodes.length; i++) syncSegNode(segNodes[i], displayElapsed);
        lastActiveSegIdx = nextActiveIdx;
      }
    },
    isDragging() {
      return dragging;
    },
  };
}

export function mountCompanionPanel(
  host: HTMLElement,
  callbacks: CompanionCallbacks,
): CompanionController {
  let chapters: WebVideoChapter[] = [];
  let cuts: WebVideoCut[] = [];
  let activeCutId: string | undefined;
  let interactionPoints: readonly CompanionInteractionPoint[] = [];
  let interactiveChapterIds: ReadonlySet<string> = new Set();
  let revealRefsByChapter: ReadonlyMap<string, readonly PreparedRevealReference[]> = new Map();
  let revealRefsByNote: ReadonlyMap<string, readonly PreparedRevealReference[]> = new Map();
  let revealRefsByLink: ReadonlyMap<string, readonly PreparedRevealReference[]> = new Map();
  let activeReveal: { kind: 'chapter' | 'note' | 'link'; id: string; returnMs?: number } | undefined;
  let activeTab: CompanionTab = 'transcript';
  let query = '';
  let currentMs = 0;
  let currentHoldEndMs: number | undefined;
  let panelVisible = false;
  let pendingHighlight = false;
  let autoFollow = true;
  let programmaticScrollUntil = 0;
  let lastScrolledWord: HTMLElement | undefined;

  interface IndexedChapterNode {
    el: HTMLElement;
    id: string;
    startMs: number;
    endMs: number;
    fill: HTMLElement | null;
    lastActive: boolean;
    lastPct: number;
  }
  interface IndexedWordNode {
    el: HTMLElement;
    startMs: number;
    endMs: number;
    state: -1 | 0 | 1 | 2; // -1=uninit, 0=future, 1=active, 2=past
  }
  let chapterNodes: IndexedChapterNode[] = [];
  let chapterNodeById = new Map<string, IndexedChapterNode>();
  let wordNodes: IndexedWordNode[] = [];
  let wordPrefixMaxEndMs: number[] = [];
  let lastActiveChapterNode: IndexedChapterNode | undefined;
  let lastActiveChapterId: string | undefined;
  let chapterProgressDirty = true;
  let chaptersNonOverlapping = true;
  let lastActiveWordEl: HTMLElement | undefined;
  let wordBoundaryIdx = -1; // highest index <= currentMs (or -1 if uninitialized)
  let activeWordIndices: number[] = [];
  let searchHitGroups: HTMLElement[][] = [];
  let activeHitIndex = -1;

  host.innerHTML = `<aside class="wv-panel" aria-label="Companion panel">
    <div class="wv-head">
      <div class="wv-tabs" role="tablist">
        <button class="wv-tab active" data-tab="transcript" role="tab" aria-selected="true">Transcript</button>
        <button class="wv-tab" data-tab="chapters" role="tab" aria-selected="false">Chapters</button>
        <button class="wv-tab" data-tab="notes" role="tab" aria-selected="false">Notes</button>
        <button class="wv-tab" data-tab="links" role="tab" aria-selected="false">Links</button>
      </div>
      <button class="wv-close" aria-label="Close companion" title="Close (T)">×</button>
    </div>
    <div class="wv-search-wrap">
      <input class="wv-search" type="search" placeholder="Search transcript & notes (/)" aria-label="Search companion">
      <div class="wv-search-nav" hidden>
        <span class="wv-search-count" aria-live="polite"></span>
        <button class="wv-search-step" type="button" data-dir="-1" aria-label="Previous match" title="Previous match (Shift+Enter)">↑</button>
        <button class="wv-search-step" type="button" data-dir="1" aria-label="Next match" title="Next match (Enter)">↓</button>
      </div>
    </div>
    <div class="wv-body"></div>
    <button class="wv-follow-btn" type="button" hidden>↓ Follow narrator</button>
  </aside>`;

  const tabBtns = Array.from(host.querySelectorAll('.wv-tab')) as HTMLButtonElement[];
  const closeBtn = host.querySelector('.wv-close') as HTMLButtonElement;
  const searchInput = host.querySelector('.wv-search') as HTMLInputElement;
  const searchNav = host.querySelector('.wv-search-nav') as HTMLElement;
  const searchCount = host.querySelector('.wv-search-count') as HTMLElement;
  const searchStepBtns = Array.from(host.querySelectorAll('.wv-search-step')) as HTMLButtonElement[];
  const body = host.querySelector('.wv-body') as HTMLElement;
  const followBtn = host.querySelector('.wv-follow-btn') as HTMLButtonElement;

  const pauseAutoFollow = () => {
    if (performance.now() < programmaticScrollUntil) return;
    if (autoFollow && activeTab === 'transcript') {
      autoFollow = false;
      followBtn.hidden = false;
    }
  };
  body.addEventListener('wheel', pauseAutoFollow, { passive: true });
  body.addEventListener('touchmove', pauseAutoFollow, { passive: true });
  body.addEventListener('scroll', () => {
    if (performance.now() < programmaticScrollUntil) return;
    if (autoFollow && activeTab === 'transcript') {
      autoFollow = false;
      followBtn.hidden = false;
    }
  }, { passive: true });

  followBtn.addEventListener('click', () => {
    autoFollow = true;
    followBtn.hidden = true;
    lastScrolledWord = undefined;
    scrollActiveWordIntoView(true);
  });

  closeBtn.addEventListener('click', () => callbacks.onClose());
  for (const btn of tabBtns) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab as CompanionTab;
      setTab(tab);
      callbacks.onManualTabSelect?.(tab);
    });
  }
  function setActiveSearchHit(index: number, scroll: boolean, smooth = true): void {
    if (activeHitIndex >= 0 && activeHitIndex < searchHitGroups.length) {
      for (const el of searchHitGroups[activeHitIndex]) el.classList.remove('wv-search-hit-current');
    }
    if (!query) {
      activeHitIndex = -1;
      searchNav.hidden = true;
      searchCount.textContent = '';
      return;
    }
    searchNav.hidden = false;
    const total = searchHitGroups.length;
    if (total === 0) {
      activeHitIndex = -1;
      searchCount.textContent = '0';
      for (const btn of searchStepBtns) btn.disabled = true;
      return;
    }
    const nextIdx = ((index % total) + total) % total;
    activeHitIndex = nextIdx;
    const group = searchHitGroups[nextIdx];
    for (const el of group) el.classList.add('wv-search-hit-current');
    searchCount.textContent = `${nextIdx + 1}/${total}`;
    for (const btn of searchStepBtns) btn.disabled = total <= 1;
    if (scroll && panelVisible && group[0]) {
      const bodyRect = body.getBoundingClientRect();
      if (bodyRect.height > 0) {
        const hitRect = group[0].getBoundingClientRect();
        const targetTop = body.scrollTop + (hitRect.top - bodyRect.top) - bodyRect.height * 0.35;
        programmaticScrollUntil = performance.now() + 700;
        body.scrollTo({ top: Math.max(0, targetTop), behavior: smooth ? 'smooth' : 'instant' });
      }
    }
  }

  for (const btn of searchStepBtns) {
    btn.addEventListener('click', () => {
      if (searchHitGroups.length === 0) return;
      const dir = Number(btn.dataset.dir) < 0 ? -1 : 1;
      setActiveSearchHit((activeHitIndex < 0 ? 0 : activeHitIndex) + dir, true, true);
    });
  }

  searchInput.addEventListener('input', () => {
    query = searchInput.value.trim().toLowerCase();
    render();
    if (query && searchHitGroups.length > 0) {
      setActiveSearchHit(0, true, false);
    }
  });
  searchInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' && query && searchHitGroups.length > 0) {
      e.preventDefault();
      const dir = e.shiftKey ? -1 : 1;
      setActiveSearchHit((activeHitIndex < 0 ? 0 : activeHitIndex) + dir, true, true);
    } else if (e.key === 'Escape' && searchInput.value) {
      e.preventDefault();
      searchInput.value = '';
      query = '';
      render();
    }
  });

  function updateTabCounts(): void {
    const chCount = chapters.length;
    const noteCount = chapters.reduce((sum, c) => sum + (c.notes?.length ?? 0), 0);
    const linkCount = chapters.reduce((sum, c) => sum + (c.links?.length ?? 0), 0);
    for (const btn of tabBtns) {
      const tab = btn.dataset.tab as CompanionTab;
      if (tab === 'chapters') btn.textContent = chCount > 0 ? `Chapters (${chCount})` : 'Chapters';
      else if (tab === 'notes') btn.textContent = noteCount > 0 ? `Notes (${noteCount})` : 'Notes';
      else if (tab === 'links') btn.textContent = linkCount > 0 ? `Links (${linkCount})` : 'Links';
    }
  }

  function setTab(tab: CompanionTab): void {
    activeTab = tab;
    activeReveal = undefined;
    for (const btn of tabBtns) {
      const match = btn.dataset.tab === tab;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-selected', match ? 'true' : 'false');
    }
    if (tab !== 'transcript') followBtn.hidden = true;
    else followBtn.hidden = autoFollow;
    render();
  }

  function getActiveChapter(): WebVideoChapter | undefined {
    return findContainingChapterAt(chapters, currentMs, currentHoldEndMs);
  }

  function scrollActiveWordIntoView(force = false): void {
    if (activeTab !== 'transcript' || (!autoFollow && !force)) return;
    if (query && !force) return;
    const activeWord = lastActiveWordEl;
    if (!activeWord || (!force && activeWord === lastScrolledWord)) return;
    const bodyRect = body.getBoundingClientRect();
    if (bodyRect.height <= 0) return;
    const wordRect = activeWord.getBoundingClientRect();
    const relTop = (wordRect.top - bodyRect.top) / bodyRect.height;
    if (force || relTop < 0.18 || relTop > 0.68) {
      lastScrolledWord = activeWord;
      programmaticScrollUntil = performance.now() + 700;
      const targetTop = body.scrollTop + (wordRect.top - bodyRect.top) - bodyRect.height * 0.32;
      body.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    }
  }

  function render(): void {
    body.innerHTML = '';
    chapterNodes = [];
    chapterNodeById = new Map();
    wordNodes = [];
    wordPrefixMaxEndMs = [];
    lastActiveChapterNode = undefined;
    lastActiveChapterId = undefined;
    chapterProgressDirty = true;
    chaptersNonOverlapping = true;
    lastActiveWordEl = undefined;
    wordBoundaryIdx = -1;
    activeWordIndices = [];
    searchHitGroups = [];
    activeHitIndex = -1;
    const q = query;
    let renderedCount = 0;

    const activeCut = activeCutId ? cuts.find(c => c.id === activeCutId) : undefined;
    const activeCutIntervals = activeCut ? resolveCutIntervals(chapters, activeCut) : [];

    if (activeTab === 'chapters' && cuts.length > 0) {
      const bar = document.createElement('div');
      bar.className = 'wv-cuts-bar';
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Cuts');

      const makePill = (id: string, label: string, isActive: boolean) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = isActive ? 'wv-cut-pill active' : 'wv-cut-pill';
        btn.dataset.cutId = id;
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        btn.textContent = label;
        btn.addEventListener('click', () => callbacks.onCutSelect?.(id));
        return btn;
      };
      bar.appendChild(makePill('', 'Full', !activeCut));
      for (const c of cuts) {
        bar.appendChild(makePill(c.id, c.label, activeCut?.id === c.id));
      }
      body.appendChild(bar);
    }

    const interactionsByChapter = new Map<string, CompanionInteractionPoint[]>();
    if (chapters.length > 0 && interactionPoints.length > 0) {
      for (const pt of interactionPoints) {
        const owner = findContainingChapterAt(chapters, pt.sourceMs);
        if (!owner) continue;
        let list = interactionsByChapter.get(owner.id);
        if (!list) {
          list = [];
          interactionsByChapter.set(owner.id, list);
        }
        list.push(pt);
      }
    }

    for (let ci = 0; ci < chapters.length; ci++) {
      const ch = chapters[ci];
      const chTranscript = ch.transcript ?? [];
      const chNotes = ch.notes ?? [];
      const chLinks = ch.links ?? [];
      const matchesTitle = !q || ch.title.toLowerCase().includes(q);
      const matchingTranscript = chTranscript.filter(b => !q || b.text.toLowerCase().includes(q));
      const matchingNotes = chNotes.filter(n => !q || n.text.toLowerCase().includes(q) || (n.label ?? '').toLowerCase().includes(q));
      const matchingLinks = chLinks.filter(l => !q || l.label.toLowerCase().includes(q) || l.url.toLowerCase().includes(q));
      const chapterInteractions = interactionsByChapter.get(ch.id) ?? [];
      const matchingInteractions = !q ? chapterInteractions : chapterInteractions.filter(pt => pt.label.toLowerCase().includes(q));

      if (activeTab === 'notes' && matchingNotes.length === 0) continue;
      if (activeTab === 'links' && matchingLinks.length === 0) continue;
      if (activeTab === 'transcript') {
        if (q) {
          if (!matchesTitle && matchingTranscript.length === 0 && matchingNotes.length === 0 && matchingLinks.length === 0) continue;
        } else if (chTranscript.length === 0) {
          continue;
        }
      }
      if (activeTab === 'chapters' && q && !matchesTitle && matchingInteractions.length === 0) continue;

      const firstIncludedMs = activeCut ? firstIncludedTimeForChapter(activeCutIntervals, ch) : ch.start_ms;
      const excludedByCut = Boolean(activeCut && firstIncludedMs === undefined);
      const isInteractiveChapter = !excludedByCut && (interactiveChapterIds.has(ch.id) || chapterInteractions.length > 0);

      renderedCount++;
      const card = document.createElement('section');
      const isChapterRevealed = activeTab === 'chapters' && activeReveal?.kind === 'chapter' && activeReveal.id === ch.id;
      card.className = [
        'wv-chapter',
        excludedByCut && activeTab === 'chapters' ? 'wv-chapter-excluded' : '',
        isChapterRevealed ? 'wv-reveal-highlight' : '',
      ].filter(Boolean).join(' ');
      card.dataset.chapterId = ch.id;
      card.dataset.startMs = String(ch.start_ms);
      card.dataset.endMs = String(ch.end_ms);

      const head = document.createElement('button');
      head.className = 'wv-chapter-head';
      head.type = 'button';
      if (activeTab === 'chapters') {
        const thumbUrl = callbacks.resolveThumbnail?.(ch);
        if (thumbUrl) {
          const img = document.createElement('img');
          img.className = 'wv-chapter-thumb';
          img.src = thumbUrl;
          img.alt = '';
          img.loading = 'lazy';
          img.decoding = 'async';
          head.appendChild(img);
        }
      }
      const numEl = document.createElement('span');
      numEl.className = 'wv-chapter-num';
      numEl.textContent = String(getChapterIndex(ch, ci));
      const titleEl = document.createElement('span');
      appendHighlightedText(titleEl, ch.title, q, searchHitGroups);
      const timeEl = document.createElement('span');
      timeEl.className = 'wv-chapter-time';
      timeEl.textContent = formatTimeMs(firstIncludedMs ?? ch.start_ms);
      if (activeTab === 'chapters' && isInteractiveChapter) {
        const badgeEl = document.createElement('span');
        badgeEl.className = 'wv-chapter-interactive-badge';
        badgeEl.title = 'Interactive scene in this chapter';
        badgeEl.textContent = '✦ Interactive';
        head.append(numEl, titleEl, badgeEl, timeEl);
      } else {
        head.append(numEl, titleEl, timeEl);
      }
      if (excludedByCut) {
        head.disabled = true;
        head.setAttribute('aria-disabled', 'true');
      } else {
        head.addEventListener('click', () => {
          callbacks.onChapterSelect(ch);
          callbacks.onSeek(firstIncludedMs ?? ch.start_ms);
        });
      }
      card.appendChild(head);

      let progFill: HTMLElement | null = null;
      if (activeTab === 'chapters') {
        const prog = document.createElement('div');
        prog.className = 'wv-chapter-prog';
        progFill = document.createElement('div');
        progFill.className = 'wv-chapter-prog-fill';
        prog.appendChild(progFill);
        card.appendChild(prog);
      }

      const chNode: IndexedChapterNode = {
        el: card,
        id: ch.id,
        startMs: ch.start_ms,
        endMs: ch.end_ms,
        fill: progFill,
        lastActive: false,
        lastPct: -1,
      };
      chapterNodes.push(chNode);
      chapterNodeById.set(ch.id, chNode);

      if (activeTab === 'transcript') {
        for (const block of matchingTranscript) {
          const p = document.createElement('p');
          p.className = 'wv-para';
          p.tabIndex = 0;
          p.setAttribute('role', 'button');
          p.setAttribute('aria-label', `Jump to ${formatTimeMs(block.start_ms)}`);
          p.addEventListener('keydown', (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              callbacks.onSeek(block.start_ms);
            }
          });
          if (block.speaker) {
            const sp = document.createElement('span');
            sp.className = 'wv-speaker';
            sp.textContent = block.speaker;
            p.appendChild(sp);
          }
          if (block.words.length > 0) {
            const joined = q ? block.words.map(w => w.text).join(' ') : '';
            const joinedRanges = q ? findSearchMatchRanges(joined, q) : [];
            const groupMarks: HTMLElement[][] = joinedRanges.map(() => []);
            let offset = 0;
            for (const w of block.words) {
              const span = document.createElement('span');
              span.className = 'wv-word wv-word-future';
              span.dataset.startMs = String(w.start_ms);
              span.dataset.endMs = String(w.end_ms);
              const wLen = w.text.length;
              const wEnd = offset + wLen;
              if (joinedRanges.length === 0) {
                span.textContent = w.text;
              } else {
                let pos = 0;
                for (let ri = 0; ri < joinedRanges.length; ri++) {
                  const [mStart, mEnd] = joinedRanges[ri];
                  if (mEnd <= offset) continue;
                  if (mStart >= wEnd) break;
                  const localStart = Math.max(0, mStart - offset);
                  const localEnd = Math.min(wLen, mEnd - offset);
                  if (localEnd <= localStart) continue;
                  if (localStart > pos) span.appendChild(document.createTextNode(w.text.slice(pos, localStart)));
                  const mark = document.createElement('mark');
                  mark.className = 'wv-search-hit';
                  mark.textContent = w.text.slice(localStart, localEnd);
                  span.appendChild(mark);
                  groupMarks[ri].push(mark);
                  pos = localEnd;
                }
                if (pos < wLen) span.appendChild(document.createTextNode(w.text.slice(pos)));
              }
              span.addEventListener('click', () => callbacks.onSeek(w.start_ms));
              p.appendChild(span);
              p.appendChild(document.createTextNode(' '));
              wordNodes.push({ el: span, startMs: w.start_ms, endMs: w.end_ms, state: 0 });
              offset = wEnd + 1;
            }
            for (const marks of groupMarks) {
              if (marks.length > 0) searchHitGroups.push(marks);
            }
          } else {
            const span = document.createElement('span');
            span.className = 'wv-word wv-word-future';
            span.dataset.startMs = String(block.start_ms);
            span.dataset.endMs = String(block.end_ms);
            appendHighlightedText(span, block.text, q, searchHitGroups);
            span.addEventListener('click', () => callbacks.onSeek(block.start_ms));
            p.appendChild(span);
            wordNodes.push({ el: span, startMs: block.start_ms, endMs: block.end_ms, state: 0 });
          }
          card.appendChild(p);
        }
      }

      const appendRevealBar = (
        container: HTMLElement,
        targetKind: 'chapter' | 'note' | 'link',
        itemId: string | undefined,
        refs: readonly PreparedRevealReference[] | undefined,
      ): void => {
        const isRevealed = Boolean(itemId && activeReveal?.kind === targetKind && activeReveal.id === itemId);
        const returnMs = isRevealed ? activeReveal?.returnMs : undefined;
        const hasRefs = Boolean(refs && refs.length > 0);
        if (returnMs === undefined && !hasRefs) return;
        const bar = document.createElement('div');
        bar.className = 'wv-reveal-bar';
        if (returnMs !== undefined) {
          const retBtn = document.createElement('button');
          retBtn.type = 'button';
          retBtn.className = 'wv-reveal-return';
          retBtn.dataset.returnMs = String(returnMs);
          retBtn.textContent = `↩ Return (${formatTimeMs(returnMs)})`;
          retBtn.addEventListener('click', () => {
            activeReveal = undefined;
            if (callbacks.onReturn) callbacks.onReturn(returnMs);
            else callbacks.onSeek(returnMs);
            render();
          });
          bar.appendChild(retBtn);
        }
        if (refs) {
          for (const ref of refs) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'wv-scene-chip';
            chip.dataset.startMs = String(ref.startMs);
            chip.dataset.interactionId = ref.interactionId;
            chip.textContent = `${ref.label} · ${formatTimeMs(ref.startMs)}`;
            chip.addEventListener('click', () => {
              callbacks.onSeek(ref.startMs);
            });
            bar.appendChild(chip);
          }
        }
        container.appendChild(bar);
      };

      if (activeTab === 'chapters') {
        const chipsToShow = !excludedByCut
          ? (q && !matchesTitle ? matchingInteractions : chapterInteractions)
          : [];
        if (chipsToShow.length > 0) {
          const interBar = document.createElement('div');
          interBar.className = 'wv-chapter-interactions';
          for (const pt of chipsToShow) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'wv-interaction-chip';
            chip.dataset.startMs = String(pt.sourceMs);
            chip.dataset.interactionKind = pt.kind;
            if (pt.id) chip.dataset.interactionId = pt.id;
            const timeStr = formatTimeMs(pt.sourceMs);
            chip.title = `Jump to interactive moment: ${pt.label} (${timeStr})`;
            const iconEl = document.createElement('span');
            iconEl.className = 'wv-interaction-chip-icon';
            iconEl.setAttribute('aria-hidden', 'true');
            iconEl.textContent = '✦';
            const lblEl = document.createElement('span');
            lblEl.className = 'wv-interaction-chip-label';
            appendHighlightedText(lblEl, pt.label, q, searchHitGroups);
            const tEl = document.createElement('span');
            tEl.className = 'wv-interaction-chip-time';
            tEl.textContent = timeStr;
            chip.append(iconEl, lblEl, tEl);
            chip.addEventListener('click', () => {
              if (pt.pauseMarker && callbacks.onPauseMarkerSelect) {
                callbacks.onPauseMarkerSelect(pt.pauseMarker);
              } else if (callbacks.onInteractionSeek) {
                callbacks.onInteractionSeek(pt.sourceMs);
              } else {
                callbacks.onSeek(pt.sourceMs);
              }
            });
            interBar.appendChild(chip);
          }
          card.appendChild(interBar);
        }
        const chapterRefs = revealRefsByChapter.get(ch.id)?.filter(
          ref => !chipsToShow.some(pt =>
            pt.id === ref.interactionId
            || pt.interactionIds?.includes(ref.interactionId)
            || (pt.sourceMs === ref.startMs && pt.label === ref.label),
          ),
        );
        appendRevealBar(card, 'chapter', ch.id, chapterRefs);
      }

      if (activeTab === 'notes' || (activeTab === 'transcript' && Boolean(q))) {
        for (const note of matchingNotes) {
          const box = document.createElement('div');
          const isRevealed = Boolean(note.id && activeReveal?.kind === 'note' && activeReveal.id === note.id);
          box.className = isRevealed ? 'wv-note wv-reveal-highlight' : 'wv-note';
          box.dataset.noteKind = note.kind;
          if (note.id) box.dataset.noteId = note.id;
          const sh = document.createElement('div');
          sh.className = note.kind === 'note' ? 'wv-note-head wv-note-head-prose' : 'wv-note-head';
          const title = document.createElement('span');
          title.className = 'wv-note-title';
          if (note.kind === 'terminal') {
            const badge = document.createElement('span');
            badge.className = 'wv-term-badge';
            badge.textContent = '>_';
            title.appendChild(badge);
          }
          const label = document.createElement('span');
          const fallbackLabel = note.kind === 'note' ? 'Note' : (note.language ?? note.kind);
          appendHighlightedText(label, note.label ?? fallbackLabel, q, searchHitGroups);
          title.appendChild(label);
          const bodyText = note.text;
          const copyBtn = document.createElement('button');
          copyBtn.className = 'wv-copy-btn';
          copyBtn.type = 'button';
          copyBtn.textContent = 'Copy';
          copyBtn.addEventListener('click', () => {
            void copyText(note.copy_text ?? bodyText).then(ok => {
              copyBtn.textContent = ok ? 'Copied' : 'Copy';
              setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
            });
            callbacks.onCopy(note, ch.id);
          });
          sh.append(title, copyBtn);
          if (note.kind === 'note') {
            const noteEl = document.createElement('div');
            noteEl.className = 'wv-note-text';
            appendHighlightedText(noteEl, bodyText, q, searchHitGroups);
            box.append(sh, noteEl);
          } else {
            const pre = document.createElement('pre');
            pre.className = 'wv-note-code';
            const code = document.createElement('code');
            appendHighlightedText(code, bodyText, q, searchHitGroups);
            pre.appendChild(code);
            box.append(sh, pre);
          }
          appendRevealBar(box, 'note', note.id, note.id ? revealRefsByNote.get(note.id) : undefined);
          card.appendChild(box);
        }
      }

      if (activeTab === 'links' || (activeTab === 'transcript' && Boolean(q))) {
        const validLinks = matchingLinks.filter(ln => safeHref(ln.url));
        if (validLinks.length > 0) {
          const wrap = document.createElement('div');
          wrap.className = 'wv-links';
          for (const ln of validLinks) {
            const href = safeHref(ln.url)!;
            const item = document.createElement('div');
            const isRevealed = Boolean(ln.id && activeReveal?.kind === 'link' && activeReveal.id === ln.id);
            item.className = isRevealed ? 'wv-link-item wv-reveal-highlight' : 'wv-link-item';
            if (ln.id) item.dataset.linkId = ln.id;
            const a = document.createElement('a');
            a.className = 'wv-link';
            a.href = href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            const lbl = document.createElement('span');
            lbl.className = 'wv-link-label';
            appendHighlightedText(lbl, ln.label, q, searchHitGroups);
            lbl.appendChild(document.createTextNode(' ↗'));
            const hostEl = document.createElement('span');
            hostEl.className = 'wv-link-host';
            appendHighlightedText(hostEl, formatLinkHost(href), q, searchHitGroups);
            a.append(lbl, hostEl);
            a.addEventListener('click', e => {
              if (callbacks.onLink(ln, ch.id) === false) {
                e.preventDefault();
              }
            });
            item.appendChild(a);
            appendRevealBar(item, 'link', ln.id, ln.id ? revealRefsByLink.get(ln.id) : undefined);
            wrap.appendChild(item);
          }
          card.appendChild(wrap);
        }
      }

      body.appendChild(card);
    }

    if (renderedCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'wv-empty';
      empty.textContent = q ? 'No matching entries.' : 'No companion items in this tab.';
      body.appendChild(empty);
    }

    chaptersNonOverlapping = true;
    for (let i = 1; i < chapterNodes.length; i++) {
      if (chapterNodes[i].startMs < chapterNodes[i - 1].endMs || chapterNodes[i].startMs < chapterNodes[i - 1].startMs) {
        chaptersNonOverlapping = false;
        break;
      }
    }
    // Sort auxiliary word index by startMs (without altering authored DOM order) so binary search is exact even for out-of-order transcripts
    if (wordNodes.length > 1) {
      let sorted = true;
      for (let i = 1; i < wordNodes.length; i++) {
        if (wordNodes[i].startMs < wordNodes[i - 1].startMs) {
          sorted = false;
          break;
        }
      }
      if (!sorted) {
        wordNodes.sort((a, b) => a.startMs - b.startMs);
      }
    }
    let maxEnd = 0;
    for (let i = 0; i < wordNodes.length; i++) {
      if (wordNodes[i].endMs > maxEnd) maxEnd = wordNodes[i].endMs;
      wordPrefixMaxEndMs.push(maxEnd);
    }

    if (panelVisible) {
      highlightActive(false);
    } else {
      pendingHighlight = true;
    }
    setActiveSearchHit(0, false, false);
  }

  function applyWordState(node: IndexedWordNode, nextState: 0 | 1 | 2): void {
    if (node.state === nextState) return;
    node.state = nextState;
    node.el.className = nextState === 1
      ? 'wv-word wv-word-active'
      : nextState === 2
        ? 'wv-word wv-word-past'
        : 'wv-word wv-word-future';
  }

  function syncChapterProgress(node: IndexedChapterNode): void {
    if (!node.fill) return;
    const pct = currentMs <= node.startMs ? 0 : currentMs >= node.endMs ? 100 : ((currentMs - node.startMs) / Math.max(1, node.endMs - node.startMs)) * 100;
    const rounded = Math.round(pct * 10) / 10;
    if (node.lastPct !== rounded) {
      node.lastPct = rounded;
      node.fill.style.width = `${rounded}%`;
    }
  }

  function highlightActive(playing: boolean): void {
    pendingHighlight = false;
    const activeCh = getActiveChapter();
    const activeChId = activeCh?.id;
    const nextChNode = activeChId ? chapterNodeById.get(activeChId) : undefined;
    const chapterChanged = lastActiveChapterNode !== nextChNode || lastActiveChapterId !== activeChId;

    if (chapterChanged || (chapterProgressDirty && activeTab === 'chapters')) {
      if (lastActiveChapterNode && lastActiveChapterNode !== nextChNode) {
        lastActiveChapterNode.lastActive = false;
        lastActiveChapterNode.el.classList.remove('active');
      }
      if (nextChNode && lastActiveChapterNode !== nextChNode) {
        nextChNode.lastActive = true;
        nextChNode.el.classList.add('active');
      }
      // On render or chapter change (including across filtered-out chapters), sync all visible chapter progress bars
      if (activeTab === 'chapters') {
        for (let i = 0; i < chapterNodes.length; i++) syncChapterProgress(chapterNodes[i]);
        chapterProgressDirty = false;
      }
      lastActiveChapterNode = nextChNode;
      lastActiveChapterId = activeChId;
    } else if (activeTab === 'chapters') {
      if (!chaptersNonOverlapping) {
        for (let i = 0; i < chapterNodes.length; i++) syncChapterProgress(chapterNodes[i]);
      } else if (nextChNode) {
        syncChapterProgress(nextChNode);
      }
    }

    const totalWords = wordNodes.length;
    if (totalWords > 0) {
      const nextBoundary = findLastAtOrBefore(wordNodes, currentMs, w => w.startMs);
      const prevBoundary = wordBoundaryIdx;

      if (prevBoundary < 0) {
        // First sync after render: set past/active/future once
        for (let i = 0; i <= nextBoundary; i++) {
          const w = wordNodes[i];
          const st: 0 | 1 | 2 = currentMs >= w.endMs ? 2 : 1;
          applyWordState(w, st);
        }
      } else if (nextBoundary >= prevBoundary) {
        // Forward advance: update previously active words + newly reached [prevBoundary+1 .. nextBoundary]
        for (let k = 0; k < activeWordIndices.length; k++) {
          const idx = activeWordIndices[k];
          const w = wordNodes[idx];
          const st: 0 | 1 | 2 = currentMs >= w.endMs ? 2 : currentMs >= w.startMs ? 1 : 0;
          applyWordState(w, st);
        }
        const start = Math.max(0, prevBoundary);
        for (let i = start; i <= nextBoundary; i++) {
          const w = wordNodes[i];
          const st: 0 | 1 | 2 = currentMs >= w.endMs ? 2 : currentMs >= w.startMs ? 1 : 0;
          applyWordState(w, st);
        }
      } else {
        // Backward seek: reset (nextBoundary .. prevBoundary] to future and update around nextBoundary
        const hi = Math.min(totalWords - 1, prevBoundary);
        for (let i = Math.max(0, nextBoundary + 1); i <= hi; i++) {
          applyWordState(wordNodes[i], 0);
        }
        for (let k = 0; k < activeWordIndices.length; k++) {
          const idx = activeWordIndices[k];
          if (idx <= nextBoundary) {
            const w = wordNodes[idx];
            const st: 0 | 1 | 2 = currentMs >= w.endMs ? 2 : currentMs >= w.startMs ? 1 : 0;
            applyWordState(w, st);
          }
        }
      }

      // Track currently active words around nextBoundary using prefixMaxEndMs so arbitrarily long overlapping words are never dropped
      activeWordIndices = [];
      lastActiveWordEl = undefined;
      for (let i = nextBoundary; i >= 0; i--) {
        if (wordPrefixMaxEndMs[i] <= currentMs) break;
        const w = wordNodes[i];
        if (currentMs >= w.startMs && currentMs < w.endMs) {
          applyWordState(w, 1);
          activeWordIndices.push(i);
          if (!lastActiveWordEl) lastActiveWordEl = w.el;
        } else if (currentMs >= w.endMs) {
          if (w.state !== 2) applyWordState(w, 2);
        }
      }
      wordBoundaryIdx = nextBoundary;
    }

    if (playing) scrollActiveWordIntoView(false);
  }

  function scrollBodyToElement(el: HTMLElement, behavior: ScrollBehavior): void {
    const bodyRect = body.getBoundingClientRect();
    if (bodyRect.height <= 0) return;
    const elRect = el.getBoundingClientRect();
    const targetTop = body.scrollTop + (elRect.top - bodyRect.top) - Math.max(0, (bodyRect.height - elRect.height) * 0.35);
    const effectiveBehavior: ScrollBehavior = behavior === 'smooth'
      && typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 'instant'
      : behavior;
    programmaticScrollUntil = performance.now() + 700;
    body.scrollTo({ top: Math.max(0, targetTop), behavior: effectiveBehavior });
  }

  return {
    setChapters(nextChapters: WebVideoChapter[]) {
      chapters = nextChapters;
      activeReveal = undefined;
      updateTabCounts();
      render();
    },
    setCuts(nextCuts: WebVideoCut[], nextActiveCutId?: string) {
      cuts = nextCuts;
      activeCutId = nextActiveCutId;
      render();
    },
    setInteractions(
      nextPoints: readonly CompanionInteractionPoint[],
      nextInteractiveChapterIds?: ReadonlySet<string>,
    ) {
      interactionPoints = nextPoints;
      interactiveChapterIds = nextInteractiveChapterIds ?? new Set();
      render();
    },
    setRevealRefs(
      refsByNote: ReadonlyMap<string, readonly PreparedRevealReference[]>,
      refsByLink: ReadonlyMap<string, readonly PreparedRevealReference[]>,
      refsByChapter?: ReadonlyMap<string, readonly PreparedRevealReference[]>,
    ) {
      revealRefsByNote = refsByNote;
      revealRefsByLink = refsByLink;
      revealRefsByChapter = refsByChapter ?? new Map();
      render();
    },
    reveal(options: CompanionRevealOptions) {
      if (!options.preserveSearch && (query || searchInput.value)) {
        query = '';
        searchInput.value = '';
      }
      const nextTab: CompanionTab = options.note
        ? 'notes'
        : options.link
          ? 'links'
          : options.chapter
            ? 'chapters'
            : (options.tab ?? activeTab);
      activeReveal = options.note
        ? { kind: 'note', id: options.note, returnMs: options.returnMs }
        : options.link
          ? { kind: 'link', id: options.link, returnMs: options.returnMs }
          : options.chapter
            ? { kind: 'chapter', id: options.chapter, returnMs: options.returnMs }
            : undefined;
      activeTab = nextTab;
      for (const b of tabBtns) {
        const isCurrent = b.dataset.tab === nextTab;
        b.classList.toggle('active', isCurrent);
        b.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
      }
      followBtn.hidden = nextTab !== 'transcript' ? true : autoFollow;
      render();
      const escapeAttr = (id: string) => (
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id.replaceAll('"', '\\"')
      );
      const targetAttr = options.note
        ? `[data-note-id="${escapeAttr(options.note)}"]`
        : options.link
          ? `[data-link-id="${escapeAttr(options.link)}"]`
          : options.chapter
            ? `[data-chapter-id="${escapeAttr(options.chapter)}"]`
            : undefined;
      if (targetAttr && panelVisible) {
        const el = body.querySelector<HTMLElement>(targetAttr);
        if (el) {
          scrollBodyToElement(el, 'smooth');
          if (options.focus !== false) {
            el.tabIndex = -1;
            el.focus?.({ preventScroll: true });
          }
        }
      }
    },
    setActiveTime(elapsedMs: number, playing = false, holdEndMs?: number) {
      currentMs = elapsedMs;
      currentHoldEndMs = holdEndMs;
      if (!panelVisible) {
        pendingHighlight = true;
        return;
      }
      highlightActive(playing);
    },
    setVisible(visible: boolean) {
      panelVisible = visible;
      if (visible) {
        if (pendingHighlight) {
          highlightActive(false);
        }
        if (activeReveal) {
          const escapeAttr = (id: string) => (
            typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id.replaceAll('"', '\\"')
          );
          const targetAttr = activeReveal.kind === 'note' && activeTab === 'notes'
            ? `[data-note-id="${escapeAttr(activeReveal.id)}"]`
            : activeReveal.kind === 'link' && activeTab === 'links'
              ? `[data-link-id="${escapeAttr(activeReveal.id)}"]`
              : activeReveal.kind === 'chapter' && activeTab === 'chapters'
                ? `[data-chapter-id="${escapeAttr(activeReveal.id)}"]`
                : undefined;
          if (targetAttr) {
            const el = body.querySelector<HTMLElement>(targetAttr);
            if (el) {
              scrollBodyToElement(el, 'instant');
            }
          }
        }
      }
    },
    setTab,
    getTab() {
      return activeTab;
    },
    getActiveReveal() {
      return activeReveal ? { kind: activeReveal.kind, id: activeReveal.id } : undefined;
    },
    hasActiveSearch() {
      return Boolean(query || searchInput.value.trim());
    },
    focusSearch() {
      searchInput.focus();
      searchInput.select();
    },
    getActiveChapter,
  };
}
