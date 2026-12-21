/*!
uqr (MIT License)
Copyright (c) Project Nayuki
Copyright (c) 2023 Anthony Fu <https://github.com/antfu>

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
*/
import { encode } from 'uqr';

const EMBED_ONLY_QUERY_PARAMS = ['embed', 'controls', 'background', '_wv_rev'] as const;

export interface ShareUrlOptions {
  chapter?: string;
  startSec?: string;
  panel?: boolean;
  tab?: string;
  snippet?: string;
  link?: string;
  captions?: boolean;
  cut?: string;
  lang?: string;
}

export interface QrSvgData {
  size: number;
  path: string;
}

export function buildShareUrl(currentHref: string, options: ShareUrlOptions): URL {
  const u = new URL(currentHref);
  for (const key of EMBED_ONLY_QUERY_PARAMS) u.searchParams.delete(key);

  if (options.chapter) u.searchParams.set('chapter', options.chapter);
  else u.searchParams.delete('chapter');

  if (options.startSec) u.searchParams.set('t', options.startSec);
  else u.searchParams.delete('t');

  if (options.panel) {
    u.searchParams.set('panel', '1');
    if (options.snippet) {
      u.searchParams.set('snippet', options.snippet);
      u.searchParams.delete('link');
      u.searchParams.delete('tab');
    } else if (options.link) {
      u.searchParams.set('link', options.link);
      u.searchParams.delete('snippet');
      u.searchParams.delete('tab');
    } else {
      u.searchParams.delete('snippet');
      u.searchParams.delete('link');
      if (options.tab && options.tab !== 'all') u.searchParams.set('tab', options.tab);
      else u.searchParams.delete('tab');
    }
  } else {
    u.searchParams.delete('panel');
    u.searchParams.delete('tab');
    u.searchParams.delete('snippet');
    u.searchParams.delete('link');
  }

  if (options.captions) u.searchParams.set('captions', '1');
  else u.searchParams.delete('captions');

  if (options.cut) u.searchParams.set('cut', options.cut);
  else u.searchParams.delete('cut');

  if (options.lang) u.searchParams.set('lang', options.lang);

  return u;
}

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
  return { size, path };
}
