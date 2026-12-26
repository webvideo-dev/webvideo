import type { NormalizedBox, WebVideoContextMessage, WebVideoMeasuredGeometry } from './contracts.js';

export type HostCommand =
  | { command: 'play' }
  | { command: 'pause' }
  | { command: 'restart' }
  | { command: 'seek'; ms: number }
  | { command: 'setRate'; rate: number }
  | { command: 'setMuted'; muted: boolean }
  | { command: 'setVolume'; volume: number }
  | { command: 'setChapter'; chapterId: string }
  | { command: 'setCut'; cutId: string }
  | { command: 'setLang'; lang: string }
  | { command: 'setPanel'; open: boolean }
  | {
      command: 'reveal';
      tab?: 'transcript' | 'chapters' | 'notes' | 'links';
      chapter?: string;
      note?: string;
      link?: string;
    }
  | { command: 'setAppearance'; theme?: 'dark' | 'light'; accent?: string | null };

const MAX_ID_LENGTH = 256;
const MAX_GEOMETRY_ITEMS = 2048;

const ALLOWED_SHORTCUT_KEYS = new Map<string, string>([
  [' ', ' '],
  ['Space', ' '],
  ['ArrowLeft', 'ArrowLeft'],
  ['ArrowRight', 'ArrowRight'],
  ['[', '['],
  [']', ']'],
  ['m', 'm'],
  ['M', 'M'],
  ['c', 'c'],
  ['C', 'C'],
  ['t', 't'],
  ['T', 'T'],
  ['/', '/'],
  ['f', 'f'],
  ['F', 'F'],
  ['s', 's'],
  ['S', 'S'],
  ['?', '?'],
  ['Escape', 'Escape'],
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isViewOrStep(value: unknown): value is string | number {
  return (typeof value === 'string' && value.length <= MAX_ID_LENGTH)
    || (typeof value === 'number' && Number.isFinite(value));
}

function isNormalizedBox(value: unknown): value is NormalizedBox {
  if (!isPlainObject(value)) return false;
  const { x, y, width, height } = value;
  return typeof x === 'number' && Number.isFinite(x) && x >= -1 && x <= 2
    && typeof y === 'number' && Number.isFinite(y) && y >= -1 && y <= 2
    && typeof width === 'number' && Number.isFinite(width) && width >= 0 && width <= 2
    && typeof height === 'number' && Number.isFinite(height) && height >= 0 && height <= 2;
}

function sanitizeBoxList(value: unknown): NormalizedBox[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_GEOMETRY_ITEMS) return undefined;
  const out: NormalizedBox[] = [];
  for (const item of value) {
    if (!isNormalizedBox(item)) return undefined;
    out.push({ x: item.x, y: item.y, width: item.width, height: item.height });
  }
  return out;
}

export function parseExpectedOrigin(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.origin && parsed.origin !== 'null' ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

export interface HtmlMessageTargetResolution {
  targetOrigin: string;
  isWildcard: boolean;
  isOpaque: boolean;
}

/**
 * Resolves the `postMessage` targetOrigin for an HTML view iframe.
 * Non-opaque HTTP(S) views always receive messages scoped strictly to their
 * `expectedOrigin`; opaque sandboxed views (missing `allow-same-origin`) or
 * views without a concrete HTTP(S) origin must use `'*'`, which triggers
 * redaction-target withholding and URL omission on outbound messages.
 */
export function resolveHtmlPostMessageTarget(options: {
  expectedOrigin?: string;
  opaque?: boolean;
}): HtmlMessageTargetResolution {
  const isOpaque = Boolean(options.opaque);
  if (!isOpaque && options.expectedOrigin) {
    return { targetOrigin: options.expectedOrigin, isWildcard: false, isOpaque: false };
  }
  return { targetOrigin: '*', isWildcard: true, isOpaque };
}

/**
 * Validates `event.origin` against an expected origin while accounting for
 * opaque `'null'` origins produced when iframe sandboxing omits `allow-same-origin`.
 * Callers must always verify `event.source` against the expected window as well.
 */
export function isAllowedMessageOrigin(
  actualOrigin: string,
  expectedOrigin: string | undefined,
  options?: { allowOpaque?: boolean },
): boolean {
  if (!expectedOrigin) return true;
  if (actualOrigin === 'null') return Boolean(options?.allowOpaque);
  return actualOrigin === expectedOrigin;
}

export function parseHostCommand(data: unknown): HostCommand | undefined {
  if (!isPlainObject(data) || data.type !== 'webvideo:cmd' || typeof data.command !== 'string') {
    return undefined;
  }
  switch (data.command) {
    case 'play':
    case 'pause':
    case 'restart':
      return { command: data.command };
    case 'seek':
      return typeof data.ms === 'number' && Number.isFinite(data.ms) && data.ms >= 0
        ? { command: 'seek', ms: data.ms }
        : undefined;
    case 'setRate':
      return typeof data.rate === 'number' && Number.isFinite(data.rate) && data.rate >= 0.25 && data.rate <= 4
        ? { command: 'setRate', rate: data.rate }
        : undefined;
    case 'setMuted':
      return typeof data.muted === 'boolean'
        ? { command: 'setMuted', muted: data.muted }
        : undefined;
    case 'setVolume':
      return typeof data.volume === 'number' && Number.isFinite(data.volume) && data.volume >= 0 && data.volume <= 1
        ? { command: 'setVolume', volume: data.volume }
        : undefined;
    case 'setChapter':
      return typeof data.chapterId === 'string' && data.chapterId.length <= MAX_ID_LENGTH
        ? { command: 'setChapter', chapterId: data.chapterId }
        : undefined;
    case 'setCut':
      return typeof data.cutId === 'string' && data.cutId.length <= MAX_ID_LENGTH
        ? { command: 'setCut', cutId: data.cutId }
        : undefined;
    case 'setLang':
      return typeof data.lang === 'string' && data.lang.length <= MAX_ID_LENGTH
        ? { command: 'setLang', lang: data.lang }
        : undefined;
    case 'setPanel':
      return typeof data.open === 'boolean'
        ? { command: 'setPanel', open: data.open }
        : undefined;
    case 'reveal': {
      const hasTab = data.tab !== undefined;
      const hasChapter = data.chapter !== undefined;
      const hasNote = data.note !== undefined;
      const hasLink = data.link !== undefined;
      if ((hasTab ? 1 : 0) + (hasChapter ? 1 : 0) + (hasNote ? 1 : 0) + (hasLink ? 1 : 0) !== 1) {
        return undefined;
      }
      if (hasTab) {
        return data.tab === 'transcript' || data.tab === 'chapters' || data.tab === 'notes' || data.tab === 'links'
          ? { command: 'reveal', tab: data.tab }
          : undefined;
      }
      if (hasChapter) {
        return typeof data.chapter === 'string' && data.chapter.length > 0 && data.chapter.length <= MAX_ID_LENGTH
          ? { command: 'reveal', chapter: data.chapter }
          : undefined;
      }
      if (hasNote) {
        return typeof data.note === 'string' && data.note.length > 0 && data.note.length <= MAX_ID_LENGTH
          ? { command: 'reveal', note: data.note }
          : undefined;
      }
      return typeof data.link === 'string' && data.link.length > 0 && data.link.length <= MAX_ID_LENGTH
        ? { command: 'reveal', link: data.link }
        : undefined;
    }
    case 'setAppearance': {
      const out: { command: 'setAppearance'; theme?: 'dark' | 'light'; accent?: string | null } = {
        command: 'setAppearance',
      };
      let hasField = false;
      if ('theme' in data) {
        if (data.theme === null || data.theme === undefined) {
          out.theme = 'dark';
        } else if (data.theme === 'dark' || data.theme === 'light') {
          out.theme = data.theme;
        } else {
          return undefined;
        }
        hasField = true;
      }
      if ('accent' in data) {
        if (data.accent !== null && data.accent !== undefined && (typeof data.accent !== 'string' || data.accent.length > 32)) {
          return undefined;
        }
        out.accent = data.accent ?? null;
        hasField = true;
      }
      return hasField ? out : undefined;
    }
    default:
      return undefined;
  }
}

export function sanitizePlayerStatePatch(detail: unknown): Record<string, unknown> {
  if (!isPlainObject(detail)) return {};
  const patch: Record<string, unknown> = {};
  if (typeof detail.status === 'string' && detail.status.length <= 64) patch.status = detail.status;
  if (typeof detail.elapsedMs === 'number' && Number.isFinite(detail.elapsedMs) && detail.elapsedMs >= 0) patch.elapsedMs = detail.elapsedMs;
  if (typeof detail.durationMs === 'number' && Number.isFinite(detail.durationMs) && detail.durationMs >= 0) patch.durationMs = detail.durationMs;
  if (typeof detail.chapterId === 'string' && detail.chapterId.length <= MAX_ID_LENGTH) patch.chapterId = detail.chapterId;
  else if (detail.chapterId === undefined && 'chapterId' in detail) patch.chapterId = undefined;
  if (typeof detail.cutId === 'string' && detail.cutId.length <= MAX_ID_LENGTH) patch.cutId = detail.cutId;
  else if (detail.cutId === undefined && 'cutId' in detail) patch.cutId = undefined;
  if (typeof detail.lang === 'string' && detail.lang.length <= MAX_ID_LENGTH) patch.lang = detail.lang;
  else if (detail.lang === undefined && 'lang' in detail) patch.lang = undefined;
  if (typeof detail.rate === 'number' && Number.isFinite(detail.rate) && detail.rate > 0) patch.rate = detail.rate;
  if (typeof detail.muted === 'boolean') patch.muted = detail.muted;
  if (detail.pauseReason === 'user' || detail.pauseReason === 'interaction' || detail.pauseReason === 'ended') {
    patch.pauseReason = detail.pauseReason;
  } else if (detail.pauseReason === undefined && 'pauseReason' in detail) {
    patch.pauseReason = undefined;
  }
  if (typeof detail.panelOpen === 'boolean') patch.panelOpen = detail.panelOpen;
  if (typeof detail.autoOpenCompanion === 'boolean') patch.autoOpenCompanion = detail.autoOpenCompanion;
  return patch;
}

export function parseViewApplied(data: unknown): { view?: string | number; step?: string | number } | undefined {
  if (!isPlainObject(data) || data.type !== 'webvideo:applied') return undefined;
  if (data.view !== undefined && !isViewOrStep(data.view)) return undefined;
  if (data.step !== undefined && !isViewOrStep(data.step)) return undefined;
  return { view: data.view, step: data.step };
}

export function parseViewNavigate(data: unknown): { view?: string | number; step?: string | number } | undefined {
  if (!isPlainObject(data) || data.type !== 'webvideo:navigate') return undefined;
  if (data.view !== undefined && !isViewOrStep(data.view)) return undefined;
  if (data.step !== undefined && !isViewOrStep(data.step)) return undefined;
  return { view: data.view, step: data.step };
}

const NON_SPACE_EDITABLE_INPUT_TYPES = new Set(['range', 'color']);
const EDITABLE_OR_MODAL_SELECTOR = [
  'dialog[open]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="searchbox"]',
  '.monaco-editor',
  '.cm-editor',
  '.CodeMirror',
].join(', ');

export function normalizeShortcutKey(key: string): string | undefined {
  return ALLOWED_SHORTCUT_KEYS.get(key);
}

export function asDomElement(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== 'object') return null;
  const node = target as { nodeType?: number; parentElement?: HTMLElement | null };
  if (node.nodeType === 1) return target as HTMLElement;
  if (node.nodeType === 3) return node.parentElement ?? null;
  return null;
}

export function eventPathElements(e: Event): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (typeof e.composedPath === 'function') {
    for (const item of e.composedPath()) {
      const el = asDomElement(item);
      if (el && (out.length === 0 || out[out.length - 1] !== el)) out.push(el);
    }
  }
  if (out.length === 0) {
    const fallback = asDomElement(e.target);
    if (fallback) out.push(fallback);
  }
  return out;
}

export function eventPathMatches(e: Event, selector: string): boolean {
  const path = eventPathElements(e);
  for (const el of path) {
    if (typeof el.matches === 'function' && el.matches(selector)) return true;
  }
  const first = path[0];
  return Boolean(first && typeof first.closest === 'function' && first.closest(selector));
}

export function isEditableOrModalElement(
  el: HTMLElement | null,
  options?: { forSpace?: boolean },
): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    if (!options?.forSpace) return true;
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_SPACE_EDITABLE_INPUT_TYPES.has(type);
  }
  if (typeof el.matches === 'function' && el.matches(EDITABLE_OR_MODAL_SELECTOR)) return true;
  return typeof el.closest === 'function' && Boolean(el.closest(EDITABLE_OR_MODAL_SELECTOR));
}

export function isEditableOrModalEvent(
  e: Event,
  options?: { forSpace?: boolean },
): boolean {
  for (const el of eventPathElements(e)) {
    if (isEditableOrModalElement(el, options)) return true;
  }
  return false;
}

export function parseViewKey(data: unknown): { key: string; code?: string } | undefined {
  if (!isPlainObject(data) || data.type !== 'webvideo:key' || typeof data.key !== 'string') return undefined;
  const normalized = normalizeShortcutKey(data.key);
  if (!normalized) return undefined;
  if (data.code !== undefined && (typeof data.code !== 'string' || data.code.length > 64)) return undefined;
  return data.code !== undefined ? { key: normalized, code: data.code } : { key: normalized };
}

export function parseViewGeometry(
  data: unknown,
  allowedTargetIds: ReadonlySet<string>,
): { requestId: string; geometry: Record<string, WebVideoMeasuredGeometry> } | undefined {
  if (!isPlainObject(data) || data.type !== 'webvideo:geometry') return undefined;
  if (typeof data.requestId !== 'string' || data.requestId.length === 0 || data.requestId.length > MAX_ID_LENGTH) {
    return undefined;
  }
  if (!isPlainObject(data.geometry)) return undefined;

  const geometry: Record<string, WebVideoMeasuredGeometry> = Object.create(null);
  for (const key of Object.keys(data.geometry)) {
    if (!allowedTargetIds.has(key)) continue;
    const raw = data.geometry[key];
    if (!isPlainObject(raw)) continue;
    const cleaned: WebVideoMeasuredGeometry = {};
    if (raw.box !== undefined) {
      if (!isNormalizedBox(raw.box)) continue;
      cleaned.box = { x: raw.box.x, y: raw.box.y, width: raw.box.width, height: raw.box.height };
    }
    if (raw.boxes !== undefined) {
      const boxes = sanitizeBoxList(raw.boxes);
      if (!boxes) continue;
      cleaned.boxes = boxes;
    }
    if (raw.words !== undefined) {
      const words = sanitizeBoxList(raw.words);
      if (!words) continue;
      cleaned.words = words;
    }
    if (cleaned.box || cleaned.boxes || cleaned.words) {
      geometry[key] = cleaned;
    }
  }
  return { requestId: data.requestId, geometry };
}

export function sanitizeManifestContextUrl(
  rawManifestUrl: string | undefined,
  expectedViewOrigin: string | undefined,
): string | undefined {
  if (!rawManifestUrl || !expectedViewOrigin) return undefined;
  try {
    const parsed = new URL(rawManifestUrl);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin === 'null') {
      return undefined;
    }
    if (parsed.origin !== expectedViewOrigin) return undefined;
    const clean = new URL(parsed.href);
    clean.username = '';
    clean.password = '';
    clean.search = '';
    clean.hash = '';
    return clean.origin === expectedViewOrigin ? clean.href : undefined;
  } catch {
    return undefined;
  }
}

export function buildSanitizedShareUrl(
  rawPageUrl: string | undefined,
  expectedViewOrigin: string | undefined,
  options?: {
    cutId?: string;
    lang?: string;
    disabled?: boolean;
    runtimeOrigin?: string;
    defaultBundleUrl?: string;
  },
): string | undefined {
  if (options?.disabled || !rawPageUrl || !expectedViewOrigin) return undefined;
  if (options?.runtimeOrigin === 'null') return undefined;
  try {
    const parsed = new URL(rawPageUrl);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin === 'null') {
      return undefined;
    }
    if (parsed.origin !== expectedViewOrigin) return undefined;
    const clean = new URL(parsed.href);
    clean.username = '';
    clean.password = '';
    clean.search = '';
    clean.hash = '';
    if (clean.origin !== expectedViewOrigin) return undefined;

    const rawUrlParam = parsed.searchParams.get('url')?.trim();
    if (rawUrlParam) {
      const selected = new URL(rawUrlParam, clean);
      if ((selected.protocol !== 'http:' && selected.protocol !== 'https:') || selected.origin === 'null') {
        return undefined;
      }
      const defaultBundle = options?.defaultBundleUrl
        ? new URL(options.defaultBundleUrl, clean)
        : new URL('./webvideo.json', clean);
      if (
        selected.origin !== defaultBundle.origin
        || selected.pathname !== defaultBundle.pathname
        || selected.search !== defaultBundle.search
      ) {
        return undefined;
      }
    }

    const cutId = options?.cutId?.trim();
    if (cutId) clean.searchParams.set('cut', cutId);
    const lang = options?.lang?.trim();
    if (lang) clean.searchParams.set('lang', lang);
    return clean.href;
  } catch {
    return undefined;
  }
}

export interface ViewContextInput {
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

export function buildViewContextMessage(input: ViewContextInput): WebVideoContextMessage {
  const lang = input.lang?.trim();
  const chapterId = input.chapterId?.trim();
  const cutId = input.cutId?.trim();
  const accent = input.accent && /^#[0-9a-fA-F]{6}$/.test(input.accent.trim())
    ? input.accent.trim().toLowerCase()
    : undefined;
  const msg: WebVideoContextMessage = {
    type: 'webvideo:context',
    durationMs: Number.isFinite(input.durationMs) && input.durationMs >= 0 ? input.durationMs : 0,
    theme: input.theme === 'light' ? 'light' : 'dark',
    captionsEnabled: Boolean(input.captionsEnabled),
    reducedMotion: Boolean(input.reducedMotion),
    interactive: Boolean(input.interactive),
    nested: Boolean(input.nested),
  };
  if (lang) msg.lang = lang;
  if (chapterId) msg.chapterId = chapterId;
  if (cutId) {
    msg.cutId = cutId;
    if (input.cutDurationMs !== undefined && Number.isFinite(input.cutDurationMs) && input.cutDurationMs >= 0) {
      msg.cutDurationMs = input.cutDurationMs;
    }
  }
  if (accent) msg.accent = accent;
  if (input.manifestUrl) msg.manifestUrl = input.manifestUrl;
  if (input.shareUrl) msg.shareUrl = input.shareUrl;
  return msg;
}

export function areViewContextMessagesEqual(
  a: WebVideoContextMessage | undefined,
  b: WebVideoContextMessage | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.lang === b.lang
    && a.durationMs === b.durationMs
    && a.cutDurationMs === b.cutDurationMs
    && a.chapterId === b.chapterId
    && a.cutId === b.cutId
    && a.theme === b.theme
    && a.accent === b.accent
    && a.captionsEnabled === b.captionsEnabled
    && a.reducedMotion === b.reducedMotion
    && a.interactive === b.interactive
    && a.nested === b.nested
    && a.manifestUrl === b.manifestUrl
    && a.shareUrl === b.shareUrl;
}
