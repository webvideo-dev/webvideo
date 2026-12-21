import { createReadStream, existsSync, statSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { defaultViewport, isWebVideoManifest, validateWebVideoManifest, type Viewport, type WebVideoManifest } from './contracts.js';
import { buildWebVideoPlayerHtml } from './html.js';
import { DEFAULT_MAX_NESTING_DEPTH, validateVisualParentGraph } from './motion.js';
import { isWebVideoManifestFilename, webVideoUrls } from './urls.js';

export type WebVideoServeSource =
  | { kind: 'local'; rootDir: string; bundlePath: string }
  | { kind: 'remote'; baseUrl: string; bundleUrl: string };

export interface ServeWebVideoOptions {
  watch?: boolean;
  watchDebounceMs?: number;
  signal?: AbortSignal;
  onWatchError?: (message: string) => void;
}

export function localWebVideo(path: string): { rootDir: string; bundlePath: string } | undefined {
  const resolved = resolve(path);
  const name = basename(resolved);
  const isManifest = isWebVideoManifestFilename(name);
  const rootDir = isManifest ? dirname(resolved) : resolved;
  const bundlePath = isManifest ? resolved : join(rootDir, 'webvideo.json');
  if (existsSync(bundlePath) && statSync(bundlePath).isFile()) {
    return { rootDir, bundlePath };
  }
  return undefined;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const RESERVED_ROOT_ROUTES = new Set(['', 'index.html', '404.html', 'player.js', 'embed.js']);

function isScopedRemoteUrl(url: URL, baseUrl: URL): boolean {
  return (url.protocol === 'http:' || url.protocol === 'https:')
    && url.origin === baseUrl.origin
    && url.pathname.startsWith(baseUrl.pathname);
}

function toLocalProxyPath(url: URL, proxyRootUrl: URL): string | undefined {
  if (!isScopedRemoteUrl(url, proxyRootUrl)) return undefined;
  const relPath = url.pathname.slice(proxyRootUrl.pathname.length);
  if (RESERVED_ROOT_ROUTES.has(relPath)) return url.href;
  return `/${relPath}${url.search}${url.hash}`;
}

export function normalizeRemoteWebVideoUrl(rawUrl: string): { baseUrl: string; bundleUrl: string } {
  const { manifest } = webVideoUrls(new URL(rawUrl.trim()));
  return { baseUrl: new URL('./', manifest).href, bundleUrl: manifest.href };
}

function staticMime(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.html': case '.htm': return 'text/html; charset=utf-8';
    case '.js': case '.mjs': return 'text/javascript; charset=utf-8';
    case '.css': return 'text/css; charset=utf-8';
    case '.json': return 'application/json; charset=utf-8';
    case '.svg': return 'image/svg+xml';
    case '.png': return 'image/png';
    case '.jpg': case '.jpeg': return 'image/jpeg';
    case '.webp': return 'image/webp';
    case '.avif': return 'image/avif';
    case '.gif': return 'image/gif';
    case '.woff2': return 'font/woff2';
    case '.m4a': return 'audio/mp4';
    case '.wav': return 'audio/wav';
    case '.mp3': return 'audio/mpeg';
    case '.ogg': return 'audio/ogg';
    case '.mp4': return 'video/mp4';
    case '.webm': return 'video/webm';
    case '.vtt': return 'text/vtt; charset=utf-8';
    default: return 'application/octet-stream';
  }
}

async function sendLocalFileWithRange(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  cacheControl = 'no-cache',
): Promise<void> {
  const { size } = await stat(filePath);
  const contentType = staticMime(filePath);
  const range = req.headers.range;
  const isHead = req.method === 'HEAD';
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match || (!match[1] && !match[2]) || size === 0) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] ? (match[2] ? Math.min(size - 1, Number(match[2])) : size - 1) : size - 1;
    if (start >= size || start > end || (!match[1] && Number(match[2]) === 0)) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    if (isHead) { res.end(); return; }
    const stream = createReadStream(filePath, { start, end });
    res.once('close', () => stream.destroy());
    try {
      await pipeline(stream, res);
    } catch {
      if (!res.destroyed) res.destroy();
    }
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
  });
  if (isHead || size === 0) { res.end(); return; }
  const stream = createReadStream(filePath);
  res.once('close', () => stream.destroy());
  try {
    await pipeline(stream, res);
  } catch {
    if (!res.destroyed) res.destroy();
  }
}

const WATCH_ENDPOINT = '/__webvideo_watch';
const WATCH_DEBOUNCE_MS = 120;

export async function serveWebVideo(
  source: WebVideoServeSource,
  port: number,
  bindHost: string,
  ready: (url: string) => void,
  scripts: (viewport: Viewport) => { player: string; embed: string },
  options?: ServeWebVideoOptions,
): Promise<void> {
  const watchMode = Boolean(options?.watch);
  if (watchMode && source.kind === 'remote') {
    throw new Error('--watch only supports local WebVideo directories and manifests; remote HTTP(S) URLs cannot be watched for file changes');
  }

  let canonicalRoot: string | undefined;
  let effectiveBaseUrl: URL | undefined;
  let cachedRemoteManifest: string | undefined;
  let manifestName = 'webvideo.json';
  let text: string;

  if (source.kind === 'local') {
    canonicalRoot = await realpath(source.rootDir);
    manifestName = basename(source.bundlePath);
    text = await readFile(source.bundlePath, 'utf8');
  } else {
    const res = await fetch(source.bundleUrl);
    if (!res.ok) throw new Error(`Could not load ${source.bundleUrl} (HTTP ${res.status})`);
    text = await res.text();
    cachedRemoteManifest = text;
    const finalUrl = new URL(res.url || source.bundleUrl);
    manifestName = basename(finalUrl.pathname) || 'webvideo.json';
    effectiveBaseUrl = new URL('./', finalUrl);
  }

  const validateLocalManifestTree = async (
    manifestPath: string,
    logicalRelPath: string,
    parsedManifest: WebVideoManifest,
    rootDir: string,
    depth = 0,
    ancestors = new Set<string>(),
    visitedLocales: Set<string> | null = new Set<string>(),
  ): Promise<void> => {
    const canonicalPath = await realpath(manifestPath);
    const relFromRoot = relative(rootDir, canonicalPath);
    if (relFromRoot.startsWith('..') || isAbsolute(relFromRoot)) {
      throw new Error(`Nested manifest "${manifestPath}" escapes the served directory`);
    }
    if (depth > DEFAULT_MAX_NESTING_DEPTH) {
      throw new Error(`Maximum webvideo nesting depth (${DEFAULT_MAX_NESTING_DEPTH}) exceeded`);
    }
    if (ancestors.has(canonicalPath)) {
      return;
    }
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(canonicalPath);
    const parentUrl = new URL(
      logicalRelPath.split(/[/\\]/).map(seg => encodeURIComponent(seg)).join('/'),
      'http://webvideo.local/',
    );

    const resolveLocalRef = (ref: string, baseUrl: URL): { filePath: string; relPath: string } | undefined => {
      if (/^https?:\/\//i.test(ref)) return undefined;
      let resolvedUrl: URL;
      try {
        resolvedUrl = new URL(ref, baseUrl);
      } catch {
        throw new Error(`Invalid nested manifest URL "${ref}"`);
      }
      if (resolvedUrl.origin !== 'http://webvideo.local') return undefined;
      let decodedRel: string;
      try {
        decodedRel = resolvedUrl.pathname
          .replace(/^\/+/, '')
          .split('/')
          .map(seg => decodeURIComponent(seg))
          .join('/');
      } catch {
        throw new Error(`Invalid percent-encoding in nested manifest URL "${ref}"`);
      }
      const filePath = resolve(rootDir, decodedRel);
      const relPath = relative(rootDir, filePath);
      if (relPath.startsWith('..') || isAbsolute(relPath)) return undefined;
      return { filePath, relPath: decodedRel };
    };

    const readAndValidateChild = async (filePath: string, relPath: string): Promise<WebVideoManifest> => {
      const realTarget = await realpath(filePath);
      const relReal = relative(rootDir, realTarget);
      if (relReal.startsWith('..') || isAbsolute(relReal)) {
        throw new Error(`Nested manifest "${relPath}" escapes the served directory`);
      }
      const childText = await readFile(realTarget, 'utf8');
      let childParsed: unknown;
      try {
        childParsed = JSON.parse(childText);
      } catch {
        throw new Error(`Invalid JSON in nested manifest ${relPath}`);
      }
      const childErr = validateWebVideoManifest(childParsed);
      if (childErr || !isWebVideoManifest(childParsed)) {
        throw new Error(`Invalid nested manifest ${relPath}: ${childErr ?? 'failed validation'}`);
      }
      validateVisualParentGraph(childParsed.visuals);
      return childParsed;
    };

    for (const v of parsedManifest.visuals) {
      if (v.kind !== 'webvideo') continue;
      const childRef = resolveLocalRef(v.src, parentUrl);
      if (!childRef) continue;
      let targetPath = childRef.filePath;
      let targetRel = childRef.relPath;
      let childManifest = await readAndValidateChild(targetPath, targetRel);
      const primaryCanonical = await realpath(targetPath);
      let isLeafCycle = nextAncestors.has(primaryCanonical);
      const childAncestors = new Set(nextAncestors);
      if (v.lang && childManifest.locales && v.lang.toLowerCase() !== (childManifest.lang ?? '').toLowerCase()) {
        const loc = childManifest.locales.find(l => l.lang.toLowerCase() === v.lang!.toLowerCase());
        if (loc) {
          const childBaseUrl = new URL(
            targetRel.split(/[/\\]/).map(seg => encodeURIComponent(seg)).join('/'),
            'http://webvideo.local/',
          );
          const locRef = resolveLocalRef(loc.src, childBaseUrl);
          if (locRef) {
            childAncestors.add(primaryCanonical);
            targetPath = locRef.filePath;
            targetRel = locRef.relPath;
            childManifest = await readAndValidateChild(targetPath, targetRel);
            const locCanonical = await realpath(targetPath);
            isLeafCycle = isLeafCycle || nextAncestors.has(locCanonical);
          }
        }
      }
      if (depth + 1 > DEFAULT_MAX_NESTING_DEPTH) {
        throw new Error(`Maximum webvideo nesting depth (${DEFAULT_MAX_NESTING_DEPTH}) exceeded`);
      }
      if (isLeafCycle) continue;
      await validateLocalManifestTree(targetPath, targetRel, childManifest, rootDir, depth + 1, childAncestors, null);
    }

    if (visitedLocales && parsedManifest.locales) {
      visitedLocales.add(canonicalPath);
      for (const loc of parsedManifest.locales) {
        const locRef = resolveLocalRef(loc.src, parentUrl);
        if (!locRef) continue;
        const locCanonical = await realpath(locRef.filePath);
        if (visitedLocales.has(locCanonical)) continue;
        visitedLocales.add(locCanonical);
        const locManifest = await readAndValidateChild(locRef.filePath, locRef.relPath);
        await validateLocalManifestTree(locRef.filePath, locRef.relPath, locManifest, rootDir, 0, new Set<string>(), visitedLocales);
      }
    }
  };

  let watchRevision = 1;
  let lastWatchError: string | undefined;

  const parseAndBuildHtml = (rawText: string, rev: number): { html: string; viewport: Viewport; manifest: WebVideoManifest } => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error(`Invalid JSON in ${manifestName}`);
    }
    const validationError = validateWebVideoManifest(parsed);
    if (validationError || !isWebVideoManifest(parsed)) {
      throw new Error(`Invalid WebVideo 1.0 manifest: ${validationError ?? 'failed validation'}`);
    }
    validateVisualParentGraph(parsed.visuals);
    const viewport: Viewport = {
      width: Number(parsed.viewport.width) || defaultViewport.width,
      height: Number(parsed.viewport.height) || defaultViewport.height,
    };
    const title = parsed.title?.trim() || 'WebVideo';
    const html = buildWebVideoPlayerHtml(title, viewport, {
      bundleUrl: `./${manifestName}`,
      proxyOrigin: effectiveBaseUrl?.origin,
      watchUrl: watchMode ? WATCH_ENDPOINT : undefined,
      watchRevision: watchMode ? rev : undefined,
      lang: parsed.lang,
      offline: true,
    });
    return { html, viewport, manifest: parsed };
  };

  const initial = parseAndBuildHtml(text, watchRevision);
  let playerHtml = initial.html;
  const { player: playerJs, embed: embedJs } = scripts(initial.viewport);

  const controller = new AbortController();
  const stop = () => controller.abort();
  const sseClients = new Set<ServerResponse>();
  let watcher: FSWatcher | undefined;
  let watchDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  let sseKeepaliveTimer: ReturnType<typeof setInterval> | undefined;

  const broadcastSse = (event: string, payload: Record<string, unknown>): void => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      if (!client.writableEnded && !client.destroyed) {
        try { client.write(frame); } catch { sseClients.delete(client); }
      } else {
        sseClients.delete(client);
      }
    }
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end('Method not allowed');
        return;
      }
      const isHead = req.method === 'HEAD';
      const rawReqUrl = req.url ?? '/';
      const qIdx = rawReqUrl.indexOf('?');
      const hashIdx = rawReqUrl.indexOf('#');
      const wirePathname = rawReqUrl.split(/[?#]/)[0] || '/';
      const wireSearch = qIdx >= 0 && (hashIdx < 0 || qIdx < hashIdx)
        ? rawReqUrl.slice(qIdx, hashIdx >= 0 ? hashIdx : undefined)
        : '';
      const rawRelPath = wirePathname === '/' ? 'index.html' : wirePathname.replace(/^\/+/, '');
      const decodedSegments: string[] = [];
      const encodedSegments: string[] = [];
      for (const seg of rawRelPath.split('/')) {
        if (seg === '') {
          decodedSegments.push('');
          encodedSegments.push('');
          continue;
        }
        let decSeg: string;
        try {
          decSeg = decodeURIComponent(seg);
        } catch {
          res.writeHead(400);
          res.end('Bad request');
          return;
        }
        if (decSeg === '..' || decSeg === '.' || decSeg.includes('/') || decSeg.includes('\\') || decSeg.includes('\0')) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        decodedSegments.push(decSeg);
        encodedSegments.push(encodeURIComponent(decSeg));
      }
      const relPath = decodedSegments.join('/') || 'index.html';

      if (watchMode && wirePathname === WATCH_ENDPOINT) {
        if (isHead) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
        });
        res.write(`event: state\ndata: ${JSON.stringify({ revision: watchRevision, error: lastWatchError ?? null })}\n\n`);
        sseClients.add(res);
        req.once('close', () => sseClients.delete(res));
        return;
      }
      if (relPath === 'index.html' || relPath === '404.html') {
        const buf = Buffer.from(playerHtml, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
        res.end(isHead ? undefined : buf);
        return;
      }
      if (relPath === 'player.js') {
        const buf = Buffer.from(playerJs, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
        res.end(isHead ? undefined : buf);
        return;
      }
      if (relPath === 'embed.js') {
        const buf = Buffer.from(embedJs, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
        res.end(isHead ? undefined : buf);
        return;
      }

      if (source.kind === 'local' && canonicalRoot) {
        const candidate = resolve(canonicalRoot, relPath);
        const rel = relative(canonicalRoot, candidate);
        if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(candidate)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        let target = candidate;
        if (statSync(target).isDirectory()) target = join(target, 'index.html');
        if (!existsSync(target) || !statSync(target).isFile()) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const canonicalTarget = await realpath(target);
        const canonicalRel = relative(canonicalRoot, canonicalTarget);
        if (canonicalRel.startsWith('..') || isAbsolute(canonicalRel)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        await sendLocalFileWithRange(req, res, canonicalTarget, watchMode ? 'no-store' : 'no-cache');
        return;
      }

      if (source.kind === 'remote' && effectiveBaseUrl) {
        if (relPath === manifestName && cachedRemoteManifest !== undefined) {
          const buf = Buffer.from(cachedRemoteManifest, 'utf8');
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
          res.end(isHead ? undefined : buf);
          return;
        }
        let upstreamTarget = encodedSegments.join('/');
        if (upstreamTarget.endsWith('/')) upstreamTarget += 'index.html';
        const upstreamUrl = new URL(upstreamTarget, effectiveBaseUrl);
        if (wireSearch) upstreamUrl.search = wireSearch;
        if (!isScopedRemoteUrl(upstreamUrl, effectiveBaseUrl)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        const headers: Record<string, string> = {};
        if (typeof req.headers.range === 'string') headers.Range = req.headers.range;
        const upRes = await fetch(upstreamUrl, {
          method: isHead ? 'HEAD' : 'GET',
          headers,
          redirect: 'manual',
        });
        if (REDIRECT_STATUSES.has(upRes.status)) {
          const location = upRes.headers.get('location');
          upRes.body?.cancel().catch(() => {});
          if (location) {
            let nextUrl: URL | undefined;
            try {
              nextUrl = new URL(location, upstreamUrl);
            } catch {
              nextUrl = undefined;
            }
            const localLocation = nextUrl ? toLocalProxyPath(nextUrl, effectiveBaseUrl) : undefined;
            if (!localLocation) {
              res.writeHead(403);
              res.end('Forbidden');
              return;
            }
            res.writeHead(upRes.status, { Location: localLocation, 'Cache-Control': 'no-cache' });
            res.end();
            return;
          }
        }
        const upType = upRes.headers.get('content-type');
        const inferredMime = staticMime(decodeURIComponent(upstreamUrl.pathname));
        const contentType = (!upType || upType.startsWith('application/octet-stream')) && inferredMime !== 'application/octet-stream'
          ? inferredMime
          : (upType ?? inferredMime);
        const outHeaders: Record<string, string> = { 'Content-Type': contentType, 'Cache-Control': 'no-cache' };
        for (const h of ['accept-ranges', 'content-range']) {
          const v = upRes.headers.get(h);
          if (v) outHeaders[h] = v;
        }
        if (upRes.status === 206) {
          const len = upRes.headers.get('content-length');
          if (len) outHeaders['content-length'] = len;
        }
        res.writeHead(upRes.status, outHeaders);
        if (isHead || !upRes.body) { res.end(); return; }
        const nodeStream = Readable.fromWeb(upRes.body as unknown as WebReadableStream);
        res.once('close', () => nodeStream.destroy());
        try {
          await pipeline(nodeStream, res);
        } catch {
          if (!res.destroyed) res.destroy();
        }
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end(error instanceof Error ? error.message : String(error));
      } else {
        res.destroy();
      }
    }
  });

  const cleanupWatchResources = () => {
    if (watchDebounceTimer !== undefined) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = undefined;
    }
    if (sseKeepaliveTimer !== undefined) {
      clearInterval(sseKeepaliveTimer);
      sseKeepaliveTimer = undefined;
    }
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = undefined;
    }
    for (const client of sseClients) {
      try { client.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
  };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (options?.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', stop, { once: true });
  }

  try {
    const rawBindHost = bindHost.startsWith('[') && bindHost.endsWith(']') ? bindHost.slice(1, -1) : bindHost;
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(port, rawBindHost, () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });

    // Start local file watcher only after the server successfully binds
    if (watchMode && source.kind === 'local' && canonicalRoot) {
      let watchCheckSeq = 0;

      const triggerReloadCheck = async () => {
        if (controller.signal.aborted) return;
        const mySeq = ++watchCheckSeq;
        const nextRev = watchRevision + 1;
        try {
          const nextText = await readFile(source.bundlePath, 'utf8');
          if (controller.signal.aborted || mySeq !== watchCheckSeq) return;
          const next = parseAndBuildHtml(nextText, nextRev);
          await validateLocalManifestTree(source.bundlePath, manifestName, next.manifest, canonicalRoot!);
          if (controller.signal.aborted || mySeq !== watchCheckSeq) return;
          watchRevision = nextRev;
          lastWatchError = undefined;
          playerHtml = next.html;
          broadcastSse('reload', { revision: watchRevision });
        } catch (err) {
          if (controller.signal.aborted || mySeq !== watchCheckSeq) return;
          const message = err instanceof Error ? err.message : String(err);
          lastWatchError = message;
          options?.onWatchError?.(message);
          broadcastSse('watch-error', { revision: nextRev, message });
        }
      };

      const scheduleReload = (filename: string | Buffer | null) => {
        if (controller.signal.aborted) return;
        if (filename) {
          const relStr = typeof filename === 'string' ? filename : filename.toString('utf8');
          const candidate = resolve(canonicalRoot!, relStr);
          const rel = relative(canonicalRoot!, candidate);
          if (rel.startsWith('..') || isAbsolute(rel)) return;
        }
        watchCheckSeq++;
        if (watchDebounceTimer !== undefined) clearTimeout(watchDebounceTimer);
        watchDebounceTimer = setTimeout(() => {
          watchDebounceTimer = undefined;
          void triggerReloadCheck();
        }, options?.watchDebounceMs ?? WATCH_DEBOUNCE_MS);
        watchDebounceTimer.unref();
      };

      watcher = fsWatch(canonicalRoot, { recursive: true }, (_eventType, filename) => {
        scheduleReload(filename);
      });
      watcher.on('error', err => {
        options?.onWatchError?.(`File watcher error: ${err.message}`);
      });

      sseKeepaliveTimer = setInterval(() => {
        for (const client of sseClients) {
          if (!client.writableEnded && !client.destroyed) {
            try { client.write(': ping\n\n'); } catch { sseClients.delete(client); }
          } else {
            sseClients.delete(client);
          }
        }
      }, 25000);
      sseKeepaliveTimer.unref();
    }

    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    const hostDisplay = rawBindHost.includes(':') ? `[${rawBindHost}]` : rawBindHost;
    ready(`http://${hostDisplay}:${actualPort}/`);

    await new Promise<void>(resolveDone => {
      const shutdown = () => {
        cleanupWatchResources();
        server.closeAllConnections?.();
        server.close(() => resolveDone());
      };
      if (controller.signal.aborted) {
        shutdown();
      } else {
        controller.signal.addEventListener('abort', shutdown, { once: true });
      }
    });
  } finally {
    cleanupWatchResources();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    options?.signal?.removeEventListener('abort', stop);
    if (server.listening) {
      server.closeAllConnections?.();
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    }
  }
}
