import type { WebVideoManifest } from './contracts.js';

const MANIFEST_FILENAME_RE = /^webvideo(?:\.[A-Za-z0-9-]+)?\.json$/i;

export function isWebVideoManifestFilename(name: string): boolean {
  return MANIFEST_FILENAME_RE.test(name);
}

/**
 * Normalizes any WebVideo target URL (directory, index.html, webvideo.json,
 * or localized webvideo.<lang>.json) into its canonical sibling page URL and
 * manifest URL.
 */
export function webVideoUrls(target: URL): { page: URL; manifest: URL } {
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('WebVideo URL must use http:// or https://');
  }
  const clean = new URL(target.href);
  clean.search = '';
  clean.hash = '';
  const segments = clean.pathname.split('/');
  const last = segments[segments.length - 1] ?? '';

  if (isWebVideoManifestFilename(last)) {
    const manifest = new URL(clean.href);
    const page = new URL('./index.html', manifest);
    return { page, manifest };
  }

  if (last.toLowerCase() === 'index.html') {
    const page = new URL(clean.href);
    const manifest = new URL('./webvideo.json', page);
    return { page, manifest };
  }

  if (last.includes('.')) {
    throw new Error(`Unsupported WebVideo URL target: ${last}`);
  }

  const dirHref = clean.pathname.endsWith('/') ? clean.href : `${clean.href}/`;
  const base = new URL(dirHref);
  return {
    page: new URL('index.html', base),
    manifest: new URL('webvideo.json', base),
  };
}

export interface PlaybackQueryOptions {
  chapter?: string;
  startSec?: number;
  lang?: string;
  cut?: string;
  panel?: 'open' | 'closed' | 'none';
  tab?: 'transcript' | 'chapters' | 'notes' | 'links';
  note?: string;
  link?: string;
  captions?: boolean;
  autoplay?: boolean;
  muted?: boolean;
  loop?: boolean;
  rate?: number;
  volume?: number;
  theme?: 'dark' | 'light';
  accent?: string;
  background?: string;
  controls?: 'visible' | 'hidden';
  branding?: boolean;
  embed?: boolean;
  url?: string;
}

const TIME_PARAM_RE = /^(\d+(?:\.\d+)?|\.\d+)(ms|s)?$/i;

/**
 * Parses a playback start-time string supporting unitless seconds (`"7"`, `"4.5"`),
 * explicit seconds (`"7s"`, `"4.5s"`), or explicit milliseconds (`"7000ms"`),
 * returning seconds (`>= 0`) or `undefined` if invalid.
 */
export function parsePlaybackTimeSec(raw: string): number | undefined {
  const match = TIME_PARAM_RE.exec(raw.trim());
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return undefined;
  const unit = match[2]?.toLowerCase();
  return unit === 'ms' ? value / 1000 : value;
}

export function parsePlaybackQuery(search: string): PlaybackQueryOptions {
  const params = new URLSearchParams(search);
  const out: PlaybackQueryOptions = {};

  const chapter = params.get('chapter')?.trim();
  if (chapter) out.chapter = chapter;

  const tRaw = params.get('t')?.trim();
  if (tRaw !== null && tRaw !== undefined && tRaw !== '') {
    const startSec = parsePlaybackTimeSec(tRaw);
    if (startSec !== undefined) out.startSec = startSec;
  }

  const lang = params.get('lang')?.trim();
  if (lang) out.lang = lang;

  const cut = params.get('cut')?.trim();
  if (cut) out.cut = cut;

  const panel = params.get('panel')?.trim().toLowerCase();
  if (panel === '1' || panel === 'open' || panel === 'true') out.panel = 'open';
  else if (panel === '0' || panel === 'closed' || panel === 'false') out.panel = 'closed';
  else if (panel === 'none' || panel === 'hidden' || panel === 'off') out.panel = 'none';

  const tab = params.get('tab')?.trim().toLowerCase();
  if (tab === 'transcript' || tab === 'chapters' || tab === 'notes' || tab === 'links') out.tab = tab;

  const note = params.get('note')?.trim();
  if (note) out.note = note;

  const link = params.get('link')?.trim();
  if (link) out.link = link;

  const captions = params.get('captions')?.trim().toLowerCase();
  if (captions === '1' || captions === 'on' || captions === 'true') out.captions = true;
  else if (captions === '0' || captions === 'off' || captions === 'false') out.captions = false;

  if (params.get('autoplay') === '1' || params.get('autoplay') === 'true') out.autoplay = true;
  if (params.get('muted') === '1' || params.get('muted') === 'true') out.muted = true;
  if (params.get('loop') === '1' || params.get('loop') === 'true') out.loop = true;

  const rateRaw = params.get('rate');
  if (rateRaw) {
    const r = Number(rateRaw);
    if (Number.isFinite(r) && r >= 0.25 && r <= 4) out.rate = r;
  }

  const volRaw = params.get('volume');
  if (volRaw) {
    const v = Number(volRaw);
    if (Number.isFinite(v) && v >= 0 && v <= 1) out.volume = v;
  }

  const theme = params.get('theme')?.trim().toLowerCase();
  if (theme === 'dark' || theme === 'light') out.theme = theme;

  const accent = params.get('accent')?.trim();
  if (accent && /^#?[0-9a-fA-F]{6}$/.test(accent)) {
    out.accent = accent.startsWith('#') ? accent : `#${accent}`;
  }

  const bg = params.get('background')?.trim();
  if (bg) out.background = bg;

  const controls = params.get('controls')?.trim().toLowerCase();
  if (controls === 'hidden' || controls === '0') out.controls = 'hidden';

  const branding = params.get('branding')?.trim().toLowerCase();
  if (branding === '0' || branding === 'off' || branding === 'false' || branding === 'none' || branding === 'hidden') {
    out.branding = false;
  } else if (branding === '1' || branding === 'on' || branding === 'true') {
    out.branding = true;
  }

  if (params.get('embed') === '1' || params.get('embed') === 'true') out.embed = true;

  const url = params.get('url')?.trim();
  if (url) out.url = url;

  return out;
}

export function normalizeHexColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed}`;
  return undefined;
}

/**
 * Resolves a manifest, locale, nested WebVideo, or media reference against `base`
 * and allows only `http:` and `https:` URLs. When `allowedOrigin` is provided,
 * requires the resolved URL to match that exact origin.
 */
export function resolveHttpUrl(raw: string, base: URL, allowedOrigin?: string): URL | undefined {
  try {
    const resolved = new URL(raw, base);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return undefined;
    if (allowedOrigin && resolved.origin !== allowedOrigin) return undefined;
    return resolved;
  } catch {
    return undefined;
  }
}

/**
 * Resolves a `kind: "html"` view URL against the declaring manifest URL and
 * requires it to stay on that manifest's own HTTP(S) origin (or an optional
 * proxy-declared upstream origin when previewing a remote bundle through a
 * local CLI proxy).
 */
export function resolveSameOriginHtmlUrl(
  raw: string,
  manifestUrl: URL,
  extraAllowedOrigin?: string,
): URL | undefined {
  if ((manifestUrl.protocol !== 'http:' && manifestUrl.protocol !== 'https:') || manifestUrl.origin === 'null') {
    return undefined;
  }
  const resolved = resolveHttpUrl(raw, manifestUrl);
  if (!resolved) return undefined;
  if (resolved.origin === manifestUrl.origin) return resolved;
  if (extraAllowedOrigin && resolved.origin === extraAllowedOrigin) return resolved;
  return undefined;
}

/**
 * Checks every playback resource reference in a manifest (visuals, frames, SVG
 * masks, audio, VTT captions, posters, thumbnails, and locales) against
 * `allowedOrigin`. Ordinary user-activated outbound links (`chapters[].links[]`
 * and `action.url`) are intentionally excluded.
 * Returns the first disallowed reference and its field label, or `undefined`.
 */
export function findDisallowedManifestResource(
  manifest: WebVideoManifest,
  manifestUrl: URL,
  allowedOrigin: string,
): { field: string; ref: string } | undefined {
  const check = (field: string, ref: string | undefined): { field: string; ref: string } | undefined => {
    if (!ref) return undefined;
    if (!resolveHttpUrl(ref, manifestUrl, allowedOrigin)) {
      return { field, ref };
    }
    return undefined;
  };

  let bad = check('poster', manifest.poster);
  if (bad) return bad;

  for (const loc of manifest.locales ?? []) {
    bad = check(`locales[${loc.lang}].src`, loc.src);
    if (bad) return bad;
  }
  for (const v of manifest.visuals) {
    if ('src' in v && typeof v.src === 'string') {
      bad = check(`visuals[${v.id}].src`, v.src);
      if (bad) return bad;
    }
    if ('frames' in v && Array.isArray(v.frames)) {
      for (let i = 0; i < v.frames.length; i++) {
        bad = check(`visuals[${v.id}].frames[${i}].src`, v.frames[i]?.src);
        if (bad) return bad;
      }
    }
    if (v.mask?.kind === 'svg') {
      bad = check(`visuals[${v.id}].mask.src`, v.mask.src);
      if (bad) return bad;
    }
  }
  for (const a of manifest.audio ?? []) {
    bad = check(`audio[${a.id}].src`, a.src);
    if (bad) return bad;
  }
  for (const c of manifest.captions ?? []) {
    bad = check(`captions[${c.lang}].src`, c.src);
    if (bad) return bad;
  }
  for (const ch of manifest.chapters ?? []) {
    bad = check(`chapters[${ch.id}].thumbnail`, ch.thumbnail);
    if (bad) return bad;
  }
  return undefined;
}

/**
 * Validates a user-facing outbound hyperlink (`chapters[].links[]` or
 * `action.url`), permitting relative paths and `http:`, `https:`,
 * or `mailto:` URLs while rejecting `javascript:`, `data:`, protocol-relative
 * `//`, and malformed schemes.
 */
export function safeHref(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return undefined;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') return u.href;
    } catch {
      return undefined;
    }
    return undefined;
  }
  return trimmed;
}
