import { encode } from 'uqr';

const EMBED_ONLY_QUERY_PARAMS = ['embed', 'controls', 'background', '_wv_rev'] as const;

export interface ShareUrlOptions {
  chapter?: string;
  startSec?: string;
  panel?: boolean;
  tab?: string;
  captions?: boolean;
  cut?: string;
  lang?: string;
}

export interface QrSvgData {
  size: number;
  path: string;
  svg: string;
}

/**
 * Builds a clean playable page URL for sharing and QR handoff, stripping
 * embed-only parameters so opening the link on another device launches the
 * full interactive player.
 */
export function buildShareUrl(currentHref: string, options: ShareUrlOptions): URL {
  const u = new URL(currentHref);
  for (const key of EMBED_ONLY_QUERY_PARAMS) {
    u.searchParams.delete(key);
  }

  if (options.chapter) u.searchParams.set('chapter', options.chapter);
  else u.searchParams.delete('chapter');

  if (options.startSec) u.searchParams.set('t', options.startSec);
  else u.searchParams.delete('t');

  if (options.panel) {
    u.searchParams.set('panel', '1');
    if (options.tab && options.tab !== 'all') u.searchParams.set('tab', options.tab);
    else u.searchParams.delete('tab');
  } else {
    u.searchParams.delete('panel');
    u.searchParams.delete('tab');
  }

  if (options.captions) u.searchParams.set('captions', '1');
  else u.searchParams.delete('captions');

  if (options.cut) u.searchParams.set('cut', options.cut);
  else u.searchParams.delete('cut');

  if (options.lang) u.searchParams.set('lang', options.lang);

  return u;
}

/**
 * Returns true when the URL resolves to a local loopback or unspecified host
 * that cannot be reached by a phone scanning the QR code.
 */
export function isLoopbackUrl(input: string | URL): boolean {
  try {
    const url = typeof input === 'string' ? new URL(input) : input;
    const host = url.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '::1' ||
      host === '0:0:0:0:0:0:0:1' ||
      host === '0.0.0.0' ||
      /^127(?:\.\d{1,3}){3}$/.test(host)
    );
  } catch {
    return false;
  }
}

/**
 * Encodes text into a crisp vector SVG QR code locally with zero network requests.
 */
export function renderQrSvg(text: string): QrSvgData {
  const { size, data } = encode(text, { ecc: 'M', border: 2 });
  let path = '';
  for (let y = 0; y < size; y++) {
    const row = data[y];
    let x = 0;
    while (x < size) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && row[x]) x++;
      path += `M${start} ${y}h${x - start}v1h${start - x}z`;
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" aria-hidden="true">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
    `<path fill="#000000" d="${path}"/>` +
    `</svg>`;
  return { size, path, svg };
}
