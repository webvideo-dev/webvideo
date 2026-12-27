import type { WebVideoPlayerState } from './contracts.js';
import { webVideoUrls } from './urls.js';
import { isAllowedMessageOrigin, parseExpectedOrigin, sanitizePlayerStatePatch } from './bridge.js';

export type { WebVideoPlayerState };

const OBSERVED_ATTRIBUTES = [
  'src', 'player-src', 'title', 'aspect-ratio',
  'chapter', 'start', 'start-ms', 'lang', 'cut',
  'autoplay', 'muted', 'loop', 'rate', 'volume',
  'captions', 'panel', 'tab', 'note', 'link', 'transcript',
  'theme', 'accent', 'background', 'controls', 'branding',
] as const;

const FORWARDED_EVENTS = new Set([
  'webvideo:ready',
  'webvideo:state',
  'webvideo:ended',
  'webvideo:error',
  'webvideo:chapter',
  'webvideo:copy',
  'webvideo:link',
  'webvideo:interaction',
  'webvideo:fullscreen',
]);

const activeFullscreenHosts = new Set<HTMLElement>();
let savedDocOverflow: string | undefined;

function isCoarseTouchViewport(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches;
}

function setHostFullscreenLock(host: HTMLElement, active: boolean): void {
  host.toggleAttribute('data-wv-fullscreen', active);
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (active) {
    // On iOS Safari, mutating documentElement.style.overflow to 'hidden' makes the page
    // non-scrollable and pops a collapsed Safari address bar back open. Keep overflow lock
    // to desktop/fine-pointer viewports where classic scrollbars are visible.
    const lockDocOverflow = !isCoarseTouchViewport();
    if (activeFullscreenHosts.size === 0 && lockDocOverflow) {
      savedDocOverflow = root.style.overflow;
      root.style.overflow = 'hidden';
    } else if ( !lockDocOverflow && typeof window !== 'undefined' && window.scrollY < 1) {
      try { window.scrollTo(0, 1); } catch { /* ignore */ }
    }
    activeFullscreenHosts.add(host);
  } else if (activeFullscreenHosts.delete(host) && activeFullscreenHosts.size === 0 && savedDocOverflow !== undefined) {
    root.style.overflow = savedDocOverflow;
    savedDocOverflow = undefined;
  }
}

class WebVideoPlayerElement extends HTMLElement {
  static observedAttributes = [...OBSERVED_ATTRIBUTES];

  #frame?: HTMLIFrameElement;
  #ready = false;
  #revealTimer?: number;
  #requestedUrl = '';
  #targetOrigin = '*';
  #pendingCommands: Array<{ command: string; payload?: Record<string, unknown> }> = [];
  #state: WebVideoPlayerState = {
    status: 'loading',
    elapsedMs: 0,
    durationMs: 0,
    rate: 1,
    muted: false,
  };
  #onMessage: (event: MessageEvent) => void;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.#onMessage = (event: MessageEvent) => {
      if (!this.#frame || event.source !== this.#frame.contentWindow) return;
      const expectedOrigin = this.#targetOrigin === '*' ? undefined : this.#targetOrigin;
      if (!isAllowedMessageOrigin(event.origin, expectedOrigin, { allowOpaque: true })) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
      if (!FORWARDED_EVENTS.has(msg.type)) return;
      if (!this.#ready && msg.type !== 'webvideo:ready' && msg.type !== 'webvideo:error') return;
      const rawDetail = msg.detail && typeof msg.detail === 'object' && !Array.isArray(msg.detail)
        ? (msg.detail as Record<string, unknown>)
        : {};
      if (msg.type === 'webvideo:ready' || msg.type === 'webvideo:error') {
        this.#reveal();
      }
      if (msg.type === 'webvideo:ready') {
        this.#ready = true;
        if (this.#pendingCommands.length > 0) {
          const queued = this.#pendingCommands.splice(0);
          for (const item of queued) {
            this.#frame?.contentWindow?.postMessage({ type: 'webvideo:cmd', command: item.command, ...item.payload }, this.#targetOrigin);
          }
        }
      }
      if (msg.type === 'webvideo:fullscreen') {
        // Fallback fullscreen inside the iframe: grow the host element to fill the viewport.
        setHostFullscreenLock(this, rawDetail.active === true);
      }
      if (msg.type === 'webvideo:state' || msg.type === 'webvideo:ready') {
        this.#state = { ...this.#state, ...sanitizePlayerStatePatch(rawDetail) };
      }
      this.dispatchEvent(new CustomEvent(msg.type, {
        detail: rawDetail,
        bubbles: true,
        composed: true,
      }));
    };
  }

  get state(): WebVideoPlayerState {
    return { ...this.#state };
  }

  connectedCallback(): void {
    window.addEventListener('message', this.#onMessage);
    this.#render();
  }

  disconnectedCallback(): void {
    window.removeEventListener('message', this.#onMessage);
    setHostFullscreenLock(this, false);
    this.#clearRevealTimer();
  }

  #clearRevealTimer(): void {
    if (this.#revealTimer !== undefined) {
      window.clearTimeout(this.#revealTimer);
      this.#revealTimer = undefined;
    }
  }

  #reveal(): void {
    this.#clearRevealTimer();
    this.#frame?.classList.add('ready');
  }

  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void {
    if (oldVal === newVal || !this.isConnected) return;
    this.#render(name);
  }

  #send(command: string, payload?: Record<string, unknown>): void {
    if (!this.#ready) {
      this.#pendingCommands.push({ command, payload });
      return;
    }
    this.#frame?.contentWindow?.postMessage({ type: `webvideo:cmd`, command, ...payload }, this.#targetOrigin);
  }

  play(): void { this.#send('play'); }
  pause(): void { this.#send('pause'); }
  restart(): void { this.#send('restart'); }
  seek(ms: number): void { if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) this.#send('seek', { ms }); }
  setRate(rate: number): void { if (typeof rate === 'number' && Number.isFinite(rate) && rate >= 0.25 && rate <= 4) this.#send('setRate', { rate }); }
  setMuted(muted: boolean): void { if (typeof muted === 'boolean') this.#send('setMuted', { muted }); }
  setVolume(volume: number): void { if (typeof volume === 'number' && Number.isFinite(volume) && volume >= 0 && volume <= 1) this.#send('setVolume', { volume }); }
  setChapter(chapterId: string): void { if (typeof chapterId === 'string') this.#send('setChapter', { chapterId }); }
  setCut(cutId: string): void { if (typeof cutId === 'string') this.#send('setCut', { cutId }); }
  setLang(lang: string): void { if (typeof lang === 'string') this.#send('setLang', { lang }); }
  setPanel(open: boolean): void { if (typeof open === 'boolean') this.#send('setPanel', { open }); }
  reveal(target: { tab?: 'transcript' | 'chapters' | 'notes' | 'links'; chapter?: string; note?: string; link?: string }): void {
    if (!target || typeof target !== 'object' || Array.isArray(target)) return;
    const payload: Record<string, string> = {};
    if (typeof target.tab === 'string' && target.tab) payload.tab = target.tab;
    if (typeof target.chapter === 'string' && target.chapter) payload.chapter = target.chapter;
    if (typeof target.note === 'string' && target.note) payload.note = target.note;
    if (typeof target.link === 'string' && target.link) payload.link = target.link;
    if (Object.keys(payload).length !== 1) return;
    this.#send('reveal', payload);
  }

  #buildFrameUrl(): string {
    const rawSrc = this.getAttribute('src')?.trim() || './webvideo.json';
    const resolvedSrc = new URL(rawSrc, document.baseURI);
    const { page, manifest } = webVideoUrls(resolvedSrc);
    const playerSrcAttr = this.getAttribute('player-src')?.trim();

    let target: URL;
    if (playerSrcAttr) {
      target = new URL(playerSrcAttr, document.baseURI);
      target.searchParams.set('url', manifest.href);
    } else {
      target = new URL(page.href);
      // Preserve localized manifest filename (e.g. webvideo.de.json) when passed directly
      if (!manifest.pathname.endsWith('/webvideo.json')) {
        target.searchParams.set('url', manifest.href);
      }
    }

    target.searchParams.set('embed', '1');

    const chapter = this.getAttribute('chapter')?.trim();
    if (chapter) target.searchParams.set('chapter', chapter);

    const startMsRaw = this.getAttribute('start-ms')?.trim();
    const startMsNum = startMsRaw ? Number(startMsRaw) : Number.NaN;
    if (startMsRaw && Number.isFinite(startMsNum) && startMsNum >= 0) {
      target.searchParams.set('t', `${startMsNum}ms`);
    } else {
      const start = this.getAttribute('start')?.trim();
      if (start) target.searchParams.set('t', start);
    }

    const lang = this.getAttribute('lang')?.trim();
    if (lang) target.searchParams.set('lang', lang);

    const cut = this.getAttribute('cut')?.trim();
    if (cut) target.searchParams.set('cut', cut);

    if (this.hasAttribute('autoplay') && this.getAttribute('autoplay') !== 'false' && this.getAttribute('autoplay') !== '0') {
      target.searchParams.set('autoplay', '1');
    }
    if (this.hasAttribute('muted') && this.getAttribute('muted') !== 'false' && this.getAttribute('muted') !== '0') {
      target.searchParams.set('muted', '1');
    }
    if (this.hasAttribute('loop') && this.getAttribute('loop') !== 'false' && this.getAttribute('loop') !== '0') {
      target.searchParams.set('loop', '1');
    }

    const rate = this.getAttribute('rate')?.trim();
    if (rate) target.searchParams.set('rate', rate);

    const volume = this.getAttribute('volume')?.trim();
    if (volume) target.searchParams.set('volume', volume);

    const captions = this.getAttribute('captions')?.trim().toLowerCase();
    if (captions === 'on' || captions === '1' || captions === 'true') target.searchParams.set('captions', '1');
    else if (captions === 'off' || captions === '0' || captions === 'false') target.searchParams.set('captions', '0');

    const panel = this.getAttribute('panel')?.trim().toLowerCase();
    const transcript = this.getAttribute('transcript')?.trim().toLowerCase();
    if (panel === 'none' || panel === 'hidden' || panel === 'off') {
      target.searchParams.set('panel', 'none');
    } else if (panel === 'open' || panel === '1' || transcript === 'open') {
      target.searchParams.set('panel', '1');
    } else if (panel === 'closed' || panel === '0') {
      target.searchParams.set('panel', '0');
    }

    const tab = this.getAttribute('tab')?.trim().toLowerCase();
    if (tab) target.searchParams.set('tab', tab);

    const note = this.getAttribute('note')?.trim();
    if (note) target.searchParams.set('note', note);

    const link = this.getAttribute('link')?.trim();
    if (link) target.searchParams.set('link', link);

    const theme = this.getAttribute('theme')?.trim().toLowerCase();
    if (theme) target.searchParams.set('theme', theme);

    const accent = this.getAttribute('accent')?.trim();
    if (accent) target.searchParams.set('accent', accent);

    const background = this.getAttribute('background')?.trim();
    if (background) target.searchParams.set('background', background);

    const controls = this.getAttribute('controls')?.trim().toLowerCase();
    if (controls === 'hidden' || controls === '0') target.searchParams.set('controls', 'hidden');

    const branding = this.getAttribute('branding')?.trim().toLowerCase();
    if (branding === '0' || branding === 'off' || branding === 'false' || branding === 'none' || branding === 'hidden') {
      target.searchParams.set('branding', '0');
    }

    return target.href;
  }

  #render(changed?: string): void {
    const shadow = this.shadowRoot;
    if (!shadow) return;
    const aspect = this.getAttribute('aspect-ratio')?.trim() || '16 / 9';
    const title = this.getAttribute('title')?.trim() || 'WebVideo';
    let srcUrl: string;
    try {
      srcUrl = this.#buildFrameUrl();
    } catch (err) {
      shadow.innerHTML = `<div style="padding:16px;font:14px system-ui,sans-serif;color:#fca5a5;background:#151d28;border-radius:12px">Invalid WebVideo URL: ${err instanceof Error ? err.message : String(err)}</div>`;
      return;
    }

    const theme = this.getAttribute('theme')?.trim().toLowerCase();
    const bgAttr = this.getAttribute('background')?.trim().toLowerCase();
    const hostBg = bgAttr === 'transparent' ? 'transparent' : '#0b0f19';
    const scheme = bgAttr === 'transparent' ? 'normal' : theme === 'light' ? 'light' : 'dark';
    const css = `:host{display:block;width:100%;aspect-ratio:${aspect};border-radius:var(--wv-radius,var(--sv-radius,12px));overflow:hidden;background:${hostBg};color-scheme:${scheme}}\niframe{display:block;width:100%;height:100%;border:0;background:${hostBg};color-scheme:${scheme};opacity:0;transition:opacity .16s ease}\niframe.ready{opacity:1}\n:host([data-wv-fullscreen]){position:fixed;inset:0;width:100%;height:100%;height:100dvh;max-width:none;aspect-ratio:auto;border-radius:0;overscroll-behavior:none;z-index:2147483647}`;

    if (!this.#frame) {
      shadow.innerHTML = `<style>${css}</style>`;
      const iframe = document.createElement('iframe');
      iframe.allow = 'autoplay; fullscreen; clipboard-write';
      iframe.allowFullscreen = true;
      iframe.setAttribute('webkitallowfullscreen', '');
      iframe.loading = 'lazy';
      iframe.sandbox.add('allow-scripts', 'allow-same-origin', 'allow-forms', 'allow-popups', 'allow-popups-to-escape-sandbox');
      iframe.addEventListener('load', () => {
        this.#clearRevealTimer();
        this.#revealTimer = window.setTimeout(() => this.#reveal(), 350);
      });
      this.#frame = iframe;
      shadow.appendChild(iframe);
    } else {
      const style = shadow.querySelector('style');
      if (style) style.textContent = css;
    }

    this.#frame.title = title;
    if (this.#requestedUrl === srcUrl) return;
    this.#requestedUrl = srcUrl;
    this.#targetOrigin = parseExpectedOrigin(srcUrl) ?? '*';
    if (this.#ready && (changed === 'theme' || changed === 'accent')) {
      const value = new URL(srcUrl).searchParams.get(changed);
      this.#send('setAppearance', { [changed]: changed === 'theme' ? (value === 'light' ? 'light' : 'dark') : value });
    } else {
      setHostFullscreenLock(this, false);
      this.#ready = false;
      this.#pendingCommands.length = 0;
      this.#clearRevealTimer();
      this.#frame.classList.remove('ready');
      this.#frame.src = srcUrl;
    }
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('webvideo-player')) {
  customElements.define('webvideo-player', WebVideoPlayerElement);
}

export { WebVideoPlayerElement };
