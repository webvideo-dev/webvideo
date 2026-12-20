import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ].filter(Boolean);
  return candidates.find(p => existsSync(p));
}

export async function launchCdp(browserPath, options = {}) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'wv-test-'));
  const env = { ...process.env };
  delete env.DBUS_SESSION_BUS_ADDRESS;
  const gpuFlags = options.webgl
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--disable-gpu'];
  const proc = spawn(browserPath, [
    '--headless=new',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    ...gpuFlags,
    '--disable-dev-shm-usage',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'], env, detached: true });

  function killBrowserGroup(signal) {
    if (proc.pid) {
      try { process.kill(-proc.pid, signal); return; } catch {}
    }
    try { proc.kill(signal); } catch {}
  }

  let ws;
  const pending = new Map();
  function rejectAllPending(reason) {
    for (const { timer, reject: rej } of pending.values()) {
      clearTimeout(timer);
      rej(reason);
    }
    pending.clear();
  }

  async function cleanup() {
    rejectAllPending(new Error('CDP session closed'));
    try { ws?.close(); } catch {}
    if (proc.exitCode === null && proc.signalCode === null) {
      killBrowserGroup('SIGTERM');
      await new Promise(resolveExit => {
        const killTimer = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) {
            killBrowserGroup('SIGKILL');
          }
          resolveExit();
        }, 2000);
        killTimer.unref();
        proc.once('exit', () => {
          clearTimeout(killTimer);
          resolveExit();
        });
      });
    }
    killBrowserGroup('SIGKILL');
    proc.stdout?.destroy();
    proc.stderr?.destroy();
    proc.unref();
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore transient ENOTEMPTY/EBUSY from exiting browser helper processes
    }
  }

  try {
    const wsUrl = await new Promise((resolveUrl, rejectUrl) => {
      let stderr = '';
      const timer = setTimeout(() => rejectUrl(new Error(`Timed out waiting for Chromium CDP: ${stderr}`)), 30000);
      timer.unref();
      proc.stderr.on('data', chunk => {
        stderr += chunk.toString('utf8');
        const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timer);
          resolveUrl(match[1]);
        }
      });
      proc.once('error', err => {
        clearTimeout(timer);
        rejectUrl(err);
      });
      proc.once('exit', code => {
        clearTimeout(timer);
        rejectUrl(new Error(`Chromium exited early (${code}): ${stderr}`));
      });
    });

    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('Timed out opening Chromium CDP WebSocket')), 10000);
      timer.unref();
      ws.addEventListener('open', () => { clearTimeout(timer); res(); }, { once: true });
      ws.addEventListener('error', err => { clearTimeout(timer); rej(err); }, { once: true });
    });
  } catch (err) {
    await cleanup();
    throw err;
  }

  const pageErrors = new Map();
  const blockedSessions = new Set();
  let nextId = 1;
  ws.addEventListener('close', () => rejectAllPending(new Error('Chromium CDP WebSocket closed')));
  ws.addEventListener('error', () => rejectAllPending(new Error('Chromium CDP WebSocket error')));
  proc.once('exit', code => rejectAllPending(new Error(`Chromium exited (${code})`)));
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(String(ev.data));
    const errors = pageErrors.get(msg.sessionId);
    if (blockedSessions.has(msg.sessionId) && msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params;
      let allow = false;
      try {
        const u = new URL(request.url);
        allow = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
      } catch {
        allow = false;
      }
      if (allow) {
        void send('Fetch.continueRequest', { requestId }, msg.sessionId).catch(() => {});
      } else {
        if (errors) errors.push('BLOCKED_EXTERNAL ' + request.url);
        void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, msg.sessionId).catch(() => {});
      }
      return;
    }
    if (errors && msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params.exceptionDetails;
      errors.push(details.exception?.description ?? details.text);
    }
    if (errors && msg.method === 'Network.responseReceived') {
      const { status, url } = msg.params.response;
      if (status >= 400 && !url.endsWith('/favicon.ico')) errors.push(status + ' ' + url);
    }
    if (msg.id && pending.has(msg.id)) {
      const { timer, resolve: res, reject: rej } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      else res(msg.result);
    }
  });

  function send(method, params = {}, sessionId, timeoutMs = 10000) {
    if (ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket not open for ${method}`));
    }
    const id = nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();
      pending.set(id, { timer, resolve: res, reject: rej });
      ws.send(JSON.stringify(payload));
    });
  }

  await send('Target.setDiscoverTargets', { discover: true });

  async function openTab(url, errors, options = {}) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    if (errors) {
      pageErrors.set(sessionId, errors);
      await send('Network.enable', {}, sessionId);
    }
    if (options.blockExternal) {
      blockedSessions.add(sessionId);
      await send('Fetch.enable', { patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }] }, sessionId);
    }
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    const navigation = await send('Page.navigate', { url }, sessionId);
    if (navigation.errorText) throw new Error(navigation.errorText);
    return { browserContextId, sessionId };
  }

  async function evaluate(sessionId, expression, userGesture = false) {
    const res = await send('Runtime.evaluate', {
      expression,
      userGesture,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId);
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    }
    return res.result.value;
  }

  async function attachFrame(urlPrefix) {
    const target = await waitFor(async () => {
      const { targetInfos } = await send('Target.getTargets');
      return targetInfos.find(t => t.url.startsWith(urlPrefix));
    });
    const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);
    return sessionId;
  }

  return { send, openTab, evaluate, attachFrame, close: cleanup };
}

export async function waitFor(fn, timeoutMs = 8000, intervalMs = 80) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw lastErr ?? new Error(`Timed out after ${timeoutMs}ms`);
}
