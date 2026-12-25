import type { Viewport } from './contracts.js';

export interface PlayerHtmlOptions {
  playerScriptUrl?: string;
  bundleUrl?: string;
  proxyOrigin?: string;
  watchUrl?: string;
  watchRevision?: number;
  description?: string;
  canonicalUrl?: string;
  posterUrl?: string;
  lang?: string;
  offline?: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildWebVideoPlayerHtml(
  title: string,
  viewport: Viewport,
  options?: PlayerHtmlOptions,
): string {
  const safeTitle = escapeHtml(title || 'WebVideo');
  const lang = escapeHtml(options?.lang || 'en');
  const ratio = `${viewport.width} / ${viewport.height}`;
  const bundleAttr = options?.bundleUrl?.trim() ? ` data-bundle="${escapeHtml(options.bundleUrl.trim())}"` : '';
  const proxyOriginAttr = options?.proxyOrigin?.trim() ? ` data-proxy-origin="${escapeHtml(options.proxyOrigin.trim())}"` : '';
  const watchUrl = options?.watchUrl?.trim() || undefined;
  const initialWatchRev = typeof options?.watchRevision === 'number' ? options.watchRevision : 1;
  const manualMountAttr = watchUrl ? ' data-manual-mount="true"' : '';
  const scriptSrc = escapeHtml(options?.playerScriptUrl?.trim() || './player.js');
  const scriptTag = watchUrl
    ? `<script type="module">
import { mountWebVideoPlayer } from ${JSON.stringify(options?.playerScriptUrl?.trim() || './player.js')};
const root = document.getElementById('webvideo-root');
let ctrl = root ? await mountWebVideoPlayer(root) : undefined;
let banner;
function showError(msg) {
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'wv-watch-error';
    banner.setAttribute('role', 'alert');
    banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:9999;max-width:min(680px,calc(100vw - 24px));padding:10px 14px;border-radius:10px;background:#450a0a;color:#fecaca;border:1px solid #ef4444;box-shadow:0 12px 32px rgba(0,0,0,0.5);font:500 13px/1.45 system-ui,-apple-system,sans-serif;display:flex;align-items:flex-start;gap:10px';
    const text = document.createElement('span');
    text.className = 'wv-watch-error-text';
    text.style.cssText = 'flex:1;word-break:break-word';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Dismiss reload error');
    close.style.cssText = 'border:0;background:transparent;color:inherit;font-size:18px;line-height:1;cursor:pointer;padding:0 2px';
    close.addEventListener('click', () => { banner.hidden = true; banner.style.display = 'none'; });
    banner.append(text, close);
    document.body.appendChild(banner);
  }
  banner.querySelector('.wv-watch-error-text').textContent = 'Watch reload failed (keeping last working preview): ' + msg;
  banner.hidden = false;
  banner.style.display = 'flex';
}
function clearError() {
  if (banner) {
    banner.hidden = true;
    banner.style.display = 'none';
  }
}
let appliedRev = ${initialWatchRev};
let latestErrorRev = 0;
let reloading = false;
let queuedRev = null;
async function applyReload(rev) {
  if (reloading) { queuedRev = rev; return; }
  reloading = true;
  const revNum = Number(rev) || 0;
  try {
    if (!ctrl && root) {
      ctrl = await mountWebVideoPlayer(root);
    } else if (ctrl) {
      await ctrl.reload({ cacheBust: String(rev), preserveTime: true });
    }
    appliedRev = Math.max(appliedRev, revNum);
    if (revNum >= latestErrorRev) {
      latestErrorRev = 0;
      clearError();
    }
  } catch (err) {
    latestErrorRev = Math.max(latestErrorRev, revNum);
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    reloading = false;
    if (queuedRev !== null) {
      const next = queuedRev;
      queuedRev = null;
      void applyReload(next);
    }
  }
}
let es = null;
function connectWatch() {
  if (es) { try { es.close(); } catch {} }
  es = new EventSource(${JSON.stringify(watchUrl)});
  es.addEventListener('state', ev => {
    try {
      const data = JSON.parse(ev.data);
      const rev = typeof data.revision === 'number' ? data.revision : 0;
      if (data.error) {
        latestErrorRev = Math.max(latestErrorRev, rev + 1);
        showError(data.error);
      } else {
        if (rev >= latestErrorRev) {
          latestErrorRev = 0;
          clearError();
        }
        if (rev > appliedRev) {
          void applyReload(rev);
        }
      }
    } catch { /* ignore */ }
  });
  es.addEventListener('reload', ev => {
    try {
      const data = JSON.parse(ev.data);
      void applyReload(data.revision ?? Date.now());
    } catch {
      void applyReload(Date.now());
    }
  });
  es.addEventListener('watch-error', ev => {
    try {
      const data = JSON.parse(ev.data);
      latestErrorRev = Math.max(latestErrorRev, Number(data.revision) || Date.now());
      showError(data.message || 'Invalid manifest');
    } catch {
      latestErrorRev = Date.now();
      showError('Invalid manifest');
    }
  });
}
connectWatch();
window.addEventListener('pagehide', () => {
  if (es) { es.close(); es = null; }
});
window.addEventListener('pageshow', ev => {
  if (ev.persisted || !es) connectWatch();
});
</script>`
    : `<script type="module" src="${scriptSrc}"></script>`;
  const meta: string[] = [];
  const hasSocial = Boolean(options?.description || options?.canonicalUrl || options?.posterUrl);
  if (options?.description) {
    const desc = escapeHtml(options.description);
    meta.push(`<meta name="description" content="${desc}">`);
  }
  if (options?.canonicalUrl) {
    const canon = escapeHtml(options.canonicalUrl);
    meta.push(`<link rel="canonical" href="${canon}">`);
  }
  if (hasSocial) {
    meta.push('<meta property="og:type" content="website">');
    meta.push(`<meta property="og:title" content="${safeTitle}">`);
    if (options?.description) {
      meta.push(`<meta property="og:description" content="${escapeHtml(options.description)}">`);
    }
    if (options?.canonicalUrl) {
      meta.push(`<meta property="og:url" content="${escapeHtml(options.canonicalUrl)}">`);
    }
    if (options?.posterUrl) {
      meta.push(`<meta property="og:image" content="${escapeHtml(options.posterUrl)}">`);
      meta.push(`<meta property="og:image:alt" content="${safeTitle}">`);
    }
    meta.push(`<meta name="twitter:card" content="${options?.posterUrl ? 'summary_large_image' : 'summary'}">`);
    meta.push(`<meta name="twitter:title" content="${safeTitle}">`);
    if (options?.description) {
      meta.push(`<meta name="twitter:description" content="${escapeHtml(options.description)}">`);
    }
    if (options?.posterUrl) {
      meta.push(`<meta name="twitter:image" content="${escapeHtml(options.posterUrl)}">`);
    }
  }

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0b0f19">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>${safeTitle}</title>
<link rel="icon" href="data:,">
${meta.join('\n')}
<script>const p=new URLSearchParams(location.search);if(p.get('theme')==='light'){document.documentElement.dataset.theme='light';const m=document.querySelector('meta[name="theme-color"]');if(m)m.content='#e6ecf2';}if(p.get('background')==='transparent')document.documentElement.classList.add('wv-transparent');</script>
<style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b0f19;color:#f8fafc;color-scheme:dark}
html[data-theme=light],html[data-theme=light] body{background:#e6ecf2;color:#152234;color-scheme:light}
html.wv-transparent,.wv-transparent body{background:transparent;color-scheme:normal}
#webvideo-root{width:100%;height:100%;display:grid;grid-template-rows:minmax(0,1fr)}
</style>
</head>
<body>
<div id="webvideo-root" data-aspect="${ratio}"${bundleAttr}${proxyOriginAttr}${manualMountAttr}></div>
${scriptTag}
</body>
</html>
`;
}
