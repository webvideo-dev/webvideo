import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

export interface BrowserDiscoveryOptions {
  explicitPath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

const LINUX_BROWSERS = [
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/microsoft-edge',
  '/usr/bin/microsoft-edge-stable',
  '/snap/bin/chromium',
];

const MACOS_BROWSERS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

const WINDOWS_BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

const PATH_BINARIES = [
  'chromium',
  'chromium-browser',
  'google-chrome',
  'google-chrome-stable',
  'microsoft-edge',
  'msedge',
  'chrome',
];

function whichBinary(name: string, platform: NodeJS.Platform): string | undefined {
  try {
    const cmd = platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first && existsSync(first) ? first : undefined;
  } catch {
    return undefined;
  }
}

export function findBrowserBinary(options: BrowserDiscoveryOptions = {}): string | undefined {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  if (options.explicitPath) {
    if (!existsSync(options.explicitPath)) {
      throw new Error(`Browser binary not found at "${options.explicitPath}"`);
    }
    return options.explicitPath;
  }

  for (const key of ['WEBVIDEO_BROWSER', 'CHROME_PATH', 'CHROMIUM_PATH']) {
    const val = env[key]?.trim();
    if (val && existsSync(val)) return val;
  }

  const osCandidates = platform === 'darwin'
    ? MACOS_BROWSERS
    : platform === 'win32'
      ? WINDOWS_BROWSERS
      : LINUX_BROWSERS;

  for (const candidate of osCandidates) {
    if (existsSync(candidate)) return candidate;
  }

  for (const bin of PATH_BINARIES) {
    const found = whichBinary(bin, platform);
    if (found) return found;
  }

  return undefined;
}

export interface CdpClient {
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs?: number,
  ): Promise<T>;
  openPage(
    url: string,
    viewport?: { width: number; height: number; deviceScaleFactor?: number },
  ): Promise<{ sessionId: string; targetId: string; errors: string[] }>;
  evaluate<T = unknown>(sessionId: string, expression: string, timeoutMs?: number): Promise<T>;
  capturePng(sessionId: string, timeoutMs?: number): Promise<Buffer>;
  setViewport(
    sessionId: string,
    width: number,
    height: number,
    deviceScaleFactor?: number,
  ): Promise<void>;
  close(): Promise<void>;
}

interface PendingRequest {
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export function detectHardwareGpu(platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'darwin' || platform === 'win32') return true;
  try {
    const entries = readdirSync('/dev/dri');
    return entries.some(name => name.startsWith('renderD') || name.startsWith('card'));
  } catch {
    return false;
  }
}

export function shouldUseSwiftShader(options: {
  softwareGpu?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  hasHardwareGpu?: boolean;
} = {}): boolean {
  if (options.softwareGpu) return true;
  const envVal = (options.env ?? process.env).WEBVIDEO_SOFTWARE_GPU?.trim().toLowerCase();
  if (envVal === '1' || envVal === 'true') return true;
  const hasGpu = options.hasHardwareGpu ?? detectHardwareGpu(options.platform);
  return !hasGpu;
}

export function buildBrowserLaunchArgs(options: {
  userDataDir: string;
  usePipe: boolean;
  softwareGpu?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  hasHardwareGpu?: boolean;
}): string[] {
  const platform = options.platform ?? process.platform;
  const useSwiftShader = shouldUseSwiftShader({
    softwareGpu: options.softwareGpu,
    env: options.env,
    platform,
    hasHardwareGpu: options.hasHardwareGpu,
  });
  // On Linux, Chromium's --headless=new defaults to --use-gl=disabled unless ANGLE is
  // requested explicitly, which disables WebGL and forces CPU compositing even when a
  // hardware GPU is present in /dev/dri.
  const gpuArgs = useSwiftShader
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : platform === 'linux'
      ? ['--use-gl=angle', '--use-angle=default', '--ignore-gpu-blocklist']
      : [];

  return [
    '--headless=new',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--disable-dev-shm-usage',
    ...gpuArgs,
    '--force-color-profile=srgb',
    '--font-render-hinting=none',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--hide-scrollbars',
    options.usePipe ? '--remote-debugging-pipe' : '--remote-debugging-port=0',
    `--user-data-dir=${options.userDataDir}`,
    'about:blank',
  ];
}

export async function launchCdpBrowser(
  browserPath: string,
  options: { softwareGpu?: boolean } = {},
): Promise<CdpClient> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'webvideo-export-chrome-'));
  const env = { ...process.env };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  const usePipe = process.platform !== 'win32';
  const args = buildBrowserLaunchArgs({
    userDataDir,
    usePipe,
    softwareGpu: options.softwareGpu,
  });

  const proc: ChildProcess = spawn(browserPath, args, {
    stdio: usePipe
      ? ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']
      : ['ignore', 'ignore', 'pipe'],
    env,
    detached: process.platform !== 'win32',
  });

  const pending = new Map<number, PendingRequest>();
  const pageErrors = new Map<string, string[]>();
  let nextId = 1;
  let closed = false;
  let stderrTail = '';

  proc.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  });

  function rejectAllPending(reason: Error): void {
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer);
      reject(reason);
    }
    pending.clear();
  }

  function killBrowserGroup(signal: NodeJS.Signals): void {
    if (process.platform !== 'win32' && proc.pid) {
      try { process.kill(-proc.pid, signal); return; } catch { /* ignore */ }
    }
    try { proc.kill(signal); } catch { /* ignore */ }
  }

  let writeMessage!: (json: string) => void;
  let closeTransport: () => void = () => {};

  function handleIncomingMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const sid = typeof msg.sessionId === 'string' ? msg.sessionId : undefined;
    const errors = sid ? pageErrors.get(sid) : undefined;

    if (errors && msg.method === 'Runtime.exceptionThrown') {
      const params = msg.params as { exceptionDetails?: { exception?: { description?: string }; text?: string } } | undefined;
      const details = params?.exceptionDetails;
      errors.push(details?.exception?.description ?? details?.text ?? 'Uncaught exception');
    } else if (errors && msg.method === 'Network.responseReceived') {
      const params = msg.params as { response?: { status?: number; url?: string } } | undefined;
      const status = params?.response?.status ?? 0;
      const url = params?.response?.url ?? '';
      if (status >= 400 && !url.endsWith('/favicon.ico')) {
        errors.push(`HTTP ${status} ${url}`);
      }
    } else if (sid && msg.method === 'Page.javascriptDialogOpening') {
      void send('Page.handleJavaScriptDialog', { accept: false }, sid).catch(() => {});
    }

    const id = typeof msg.id === 'number' ? msg.id : undefined;
    if (id !== undefined && pending.has(id)) {
      const entry = pending.get(id)!;
      clearTimeout(entry.timer);
      pending.delete(id);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { code?: number; message?: string };
        entry.reject(new Error(`CDP ${errObj.code ?? 'error'}: ${errObj.message ?? 'unknown error'}`));
      } else {
        entry.resolve(msg.result ?? {});
      }
    }
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    rejectAllPending(new Error('CDP session closed'));
    try { closeTransport(); } catch { /* ignore */ }
    if (proc.exitCode === null && proc.signalCode === null) {
      killBrowserGroup('SIGTERM');
      await new Promise<void>(resolveExit => {
        const timer = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) {
            killBrowserGroup('SIGKILL');
          }
          resolveExit();
        }, 2000);
        timer.unref();
        proc.once('exit', () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
    killBrowserGroup('SIGKILL');
    proc.stderr?.destroy();
    proc.unref();
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore transient cleanup race
    }
  }

  proc.once('exit', code => {
    if (!closed) {
      rejectAllPending(new Error(`Browser exited unexpectedly (code ${code ?? 'null'}): ${stderrTail.trim()}`));
    }
  });

  try {
    if (usePipe) {
      const pipeIn = proc.stdio[3] as Writable | null;
      const pipeOut = proc.stdio[4] as Readable | null;
      if (!pipeIn || !pipeOut) {
        throw new Error('Failed to open Chromium --remote-debugging-pipe stdio pipes');
      }
      let chunks: Buffer[] = [];
      pipeOut.on('data', (chunk: Buffer) => {
        let start = 0;
        for (let i = 0; i < chunk.length; i++) {
          if (chunk[i] === 0) {
            chunks.push(chunk.subarray(start, i));
            const full = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
            chunks = [];
            if (full.length > 0) handleIncomingMessage(full.toString('utf8'));
            start = i + 1;
          }
        }
        if (start < chunk.length) {
          chunks.push(chunk.subarray(start));
        }
      });
      pipeOut.on('error', () => {
        if (!closed) rejectAllPending(new Error('CDP pipe read error'));
      });
      pipeIn.on('error', () => {
        if (!closed) rejectAllPending(new Error('CDP pipe write error'));
      });
      writeMessage = (json: string) => {
        pipeIn.write(json + '\0');
      };
      closeTransport = () => {
        pipeIn.destroy();
        pipeOut.destroy();
      };
    } else {
      const wsUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
        let buf = '';
        const timer = setTimeout(() => rejectUrl(new Error(`Timed out waiting for browser CDP: ${buf}`)), 30000);
        timer.unref();
        proc.stderr?.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
          if (m) {
            clearTimeout(timer);
            resolveUrl(m[1]);
          }
        });
        proc.once('error', err => { clearTimeout(timer); rejectUrl(err); });
        proc.once('exit', code => { clearTimeout(timer); rejectUrl(new Error(`Browser exited early (${code}): ${buf}`)); });
      });
      const ws = new WebSocket(wsUrl);
      await new Promise<void>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timed out opening browser CDP WebSocket')), 10000);
        timer.unref();
        ws.addEventListener('open', () => { clearTimeout(timer); res(); }, { once: true });
        ws.addEventListener('error', () => { clearTimeout(timer); rej(new Error('Browser CDP WebSocket error')); }, { once: true });
      });
      ws.addEventListener('message', ev => handleIncomingMessage(String(ev.data)));
      ws.addEventListener('close', () => { if (!closed) rejectAllPending(new Error('CDP WebSocket closed')); });
      writeMessage = (json: string) => ws.send(json);
      closeTransport = () => ws.close();
    }

    await send('Target.setDiscoverTargets', { discover: true });
  } catch (err) {
    await close();
    throw err;
  }

  function send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 30000,
  ): Promise<T> {
    if (closed) return Promise.reject(new Error(`CDP session closed before ${method}`));
    const id = nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();
      pending.set(id, { timer, resolve: resolve as (v: unknown) => void, reject });
      writeMessage(JSON.stringify(payload));
    });
  }

  async function openPage(
    url: string,
    viewport?: { width: number; height: number; deviceScaleFactor?: number },
  ): Promise<{ sessionId: string; targetId: string; errors: string[] }> {
    const { browserContextId } = await send<{ browserContextId: string }>('Target.createBrowserContext');
    const { targetId } = await send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const { sessionId } = await send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const errors: string[] = [];
    pageErrors.set(sessionId, errors);
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Network.enable', {}, sessionId);
    if (viewport) {
      await send('Emulation.setDeviceMetricsOverride', {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: viewport.deviceScaleFactor ?? 1,
        mobile: false,
      }, sessionId);
    }
    // Preserve WebGL drawing buffers across compositor swaps and expose a synchronous
    // 1x1 readPixels GPU command-buffer fence so headless screenshot readbacks never
    // capture an in-flight or cleared backbuffer on 3D/shader HTML views.
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        if (typeof HTMLCanvasElement !== 'undefined') {
          const contexts = new Set();
          const pixel = new Uint8Array(4);
          const orig = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function(type, attrs) {
            const isGl = type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl';
            if (isGl) {
              attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
            }
            const ctx = orig.call(this, type, attrs);
            if (isGl && ctx) contexts.add(ctx);
            return ctx;
          };
          window.__webvideoFlushWebGL = () => {
            for (const gl of contexts) {
              try {
                if (!gl.isContextLost()) {
                  gl.flush();
                  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
                }
              } catch {}
            }
          };
        }
      })();`,
    }, sessionId);
    const nav = await send<{ errorText?: string }>('Page.navigate', { url }, sessionId);
    if (nav.errorText) {
      throw new Error(`Navigation failed: ${nav.errorText}`);
    }
    return { sessionId, targetId, errors };
  }

  async function evaluate<T = unknown>(sessionId: string, expression: string, timeoutMs = 30000): Promise<T> {
    const res = await send<{
      result?: { value?: T };
      exceptionDetails?: { exception?: { description?: string }; text?: string };
    }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId, timeoutMs);
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Evaluation failed');
    }
    return res.result?.value as T;
  }

  async function setViewport(
    sessionId: string,
    width: number,
    height: number,
    deviceScaleFactor = 1,
  ): Promise<void> {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile: false,
    }, sessionId);
  }

  async function capturePng(sessionId: string, timeoutMs = 30000): Promise<Buffer> {
    const { data } = await send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      optimizeForSpeed: true,
    }, sessionId, timeoutMs);
    return Buffer.from(data, 'base64');
  }

  return {
    send,
    openPage,
    evaluate,
    capturePng,
    setViewport,
    close,
  };
}
