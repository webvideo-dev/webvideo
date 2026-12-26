import { createHash } from 'node:crypto';
import { constants, copyFile, link, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';
import { validateWebVideoManifest, type WebVideoFileEntry, type WebVideoManifest } from './contracts.js';
import { isWebVideoManifestFilename } from './urls.js';

export interface BundleIssue {
  code:
    | 'invalid-manifest'
    | 'unsafe-path'
    | 'duplicate-file'
    | 'missing-file'
    | 'missing-dependency'
    | 'missing-integrity'
    | 'bytes-mismatch'
    | 'sha256-mismatch'
    | 'stale-inventory'
    | 'undeclared-external'
    | 'asymmetric-locales';
  severity: 'error' | 'warning';
  message: string;
  path?: string;
  source?: string;
}

export interface BundleInventoryOptions {
  /** Extra relative file paths (or directory prefixes ending in '/') to include explicitly. */
  include?: readonly string[];
  /** Extra relative paths (or directory prefixes ending in '/') to exclude. */
  exclude?: readonly string[];
  /** Allow external http(s) playback dependencies (defaults to manifest.meta?.offline === false). */
  allowExternal?: boolean;
  /** Walk the publishable directory tree in addition to static dependency scanning (default: true). */
  scanDirectory?: boolean;
}

export interface BundleInventoryResult {
  manifestPath: string;
  bundleDir: string;
  files: WebVideoFileEntry[];
  discoveredRefs: string[];
  localeManifests: string[];
  externalRefs: Array<{ source: string; ref: string }>;
  outsideRefs: Array<{ source: string; ref: string }>;
}

export interface BundleVerifyResult {
  ok: boolean;
  manifestPath: string;
  bundleDir: string;
  issues: BundleIssue[];
  expectedFiles: WebVideoFileEntry[];
  externalRefs: Array<{ source: string; ref: string }>;
}

const ROOT_SHELL_FILES = new Set([
  'index.html',
  'embed.html',
  'player.js',
  'embed.js',
  'readme.md',
  'license',
  'license.txt',
  'license.md',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'thumbs.db',
]);

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  'tmp',
  'temp',
  'runs',
  'private',
]);

const EXCLUDED_EXTENSIONS = new Set([
  '.tmp',
  '.bak',
  '.swp',
  '.swo',
  '.log',
  '.map',
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.ts',
  '.tsx',
]);

const SCANNABLE_EXTENSIONS = new Set(['.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.svg', '.json']);

/**
 * Normalizes a relative path within a bundle to POSIX forward slashes.
 * Returns null if the path is absolute, escapes the bundle root, or contains unsafe characters.
 */
export function normalizeBundleRelPath(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.includes('\0') || raw.includes('?') || raw.includes('#')) return null;
  const trimmed = raw.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) return null;
  const normalized = posix.normalize(trimmed).replace(/^\.\//, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return null;
  }
  return normalized;
}

function stripQueryAndHash(ref: string): string {
  return ref.split(/[?#]/, 1)[0] ?? '';
}

function isIgnorableUrl(ref: string): boolean {
  const s = ref.trim();
  if (!s || s.startsWith('#') || s.startsWith('?')) return true;
  return /^(?:data|blob|mailto|tel|javascript|about):/i.test(s);
}

function isExternalHttpUrl(ref: string): boolean {
  return /^https?:\/\//i.test(ref.trim()) || ref.trim().startsWith('//');
}

function resolveRefFromFile(ref: string, fromFileRel: string): { kind: 'local'; path: string } | { kind: 'external'; ref: string } | { kind: 'outside'; ref: string } | null {
  const trimmed = ref.trim();
  if (isIgnorableUrl(trimmed)) return null;
  if (isExternalHttpUrl(trimmed)) return { kind: 'external', ref: trimmed };
  const clean = stripQueryAndHash(trimmed);
  if (!clean) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    return { kind: 'outside', ref: trimmed };
  }
  if (decoded.startsWith('/')) return { kind: 'outside', ref: trimmed };
  const baseDir = fromFileRel ? posix.dirname(fromFileRel) : '.';
  const joined = baseDir === '.' ? decoded : posix.join(baseDir, decoded);
  const normalized = posix.normalize(joined);
  if (normalized === '..' || normalized.startsWith('../')) {
    return { kind: 'outside', ref: trimmed };
  }
  const safe = normalizeBundleRelPath(normalized);
  return safe ? { kind: 'local', path: safe } : { kind: 'outside', ref: trimmed };
}

export function isExcludedPublishPath(
  relPath: string,
  manifestFilename: string,
  extraExcludes: readonly string[] = [],
): boolean {
  const normalized = normalizeBundleRelPath(relPath);
  if (!normalized) return true;
  const segments = normalized.split('/');
  const baseLower = segments[segments.length - 1].toLowerCase();

  if (segments.length === 1) {
    if (baseLower === manifestFilename.toLowerCase()) return true;
    if (isWebVideoManifestFilename(segments[0])) return true;
    if (ROOT_SHELL_FILES.has(baseLower)) return true;
  }

  for (const seg of segments) {
    const low = seg.toLowerCase();
    if (low.startsWith('.')) return true;
    if (EXCLUDED_DIRS.has(low)) return true;
  }

  if (baseLower.endsWith('~') || baseLower.startsWith('id_rsa') || baseLower === 'credentials.json' || baseLower.startsWith('secrets.')) {
    return true;
  }
  const ext = extname(baseLower);
  if (EXCLUDED_EXTENSIONS.has(ext)) return true;

  for (const ex of extraExcludes) {
    const exNorm = ex.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!exNorm) continue;
    if (exNorm.endsWith('/')) {
      if (normalized.startsWith(exNorm)) return true;
    } else if (normalized === exNorm) {
      return true;
    }
  }
  return false;
}

export function collectManifestLocalRefs(manifest: WebVideoManifest): {
  localRefs: string[];
  externalRefs: Array<{ source: string; ref: string }>;
  outsideRefs: Array<{ source: string; ref: string }>;
  siblingBundles: string[];
  localeManifests: string[];
} {
  const localRefs = new Set<string>();
  const externalRefs: Array<{ source: string; ref: string }> = [];
  const outsideRefs: Array<{ source: string; ref: string }> = [];
  const siblingBundles: string[] = [];
  const localeManifests: string[] = [];

  const record = (source: string, ref: string | undefined, opts?: { isLocale?: boolean; isNested?: boolean }): void => {
    if (!ref || typeof ref !== 'string') return;
    const resolved = resolveRefFromFile(ref, '');
    if (!resolved) return;
    if (resolved.kind === 'external') {
      externalRefs.push({ source, ref: resolved.ref });
      return;
    }
    if (resolved.kind === 'outside') {
      if (opts?.isNested) siblingBundles.push(resolved.ref);
      else outsideRefs.push({ source, ref: resolved.ref });
      return;
    }
    if (opts?.isLocale) {
      localeManifests.push(resolved.path);
      return;
    }
    if (opts?.isNested && isWebVideoManifestFilename(posix.basename(resolved.path))) {
      siblingBundles.push(resolved.path);
      return;
    }
    localRefs.add(resolved.path);
  };

  record('poster', manifest.poster);
  for (const loc of manifest.locales ?? []) {
    record(`locales[${loc.lang}].src`, loc.src, { isLocale: true });
  }
  for (const v of manifest.visuals) {
    if ('src' in v && typeof v.src === 'string') {
      record(`visuals[${v.id}].src`, v.src, { isNested: v.kind === 'webvideo' });
    }
    if ('frames' in v && Array.isArray(v.frames)) {
      for (let i = 0; i < v.frames.length; i++) {
        record(`visuals[${v.id}].frames[${i}].src`, v.frames[i]?.src);
      }
    }
    if (v.mask?.kind === 'svg') {
      record(`visuals[${v.id}].mask.src`, v.mask.src);
    }
  }
  for (const a of manifest.audio ?? []) {
    record(`audio[${a.id}].src`, a.src);
  }
  for (const c of manifest.captions ?? []) {
    record(`captions[${c.lang}].src`, c.src);
  }
  for (const ch of manifest.chapters ?? []) {
    record(`chapters[${ch.id}].thumbnail`, ch.thumbnail);
  }

  return {
    localRefs: [...localRefs].sort(),
    externalRefs,
    outsideRefs,
    siblingBundles,
    localeManifests,
  };
}

function scanCssUrls(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/gi)) {
    const ref = m[1] ?? m[2] ?? m[3];
    if (ref) out.push(ref);
  }
  for (const m of css.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')/gi)) {
    const ref = m[1] ?? m[2];
    if (ref) out.push(ref);
  }
  return out;
}

function scanJsDeps(code: string): { moduleRefs: string[]; documentRefs: string[] } {
  const moduleRefs: string[] = [];
  const documentRefs: string[] = [];

  // Static ES imports/exports: import ... from 'x', export ... from 'x', import 'x' (resolve against script)
  for (const m of code.matchAll(/(?:^|[;\n\r{}()\]])\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"\n\r]+)['"]/g)) {
    const spec = m[1];
    if (spec && (spec.startsWith('./') || spec.startsWith('../') || /^https?:\/\//i.test(spec))) {
      moduleRefs.push(spec);
    }
  }
  // Dynamic import('...') (resolves against script)
  for (const m of code.matchAll(/\bimport\s*\(\s*['"]([^'"\n\r]+)['"]\s*\)/g)) {
    if (m[1]) moduleRefs.push(m[1]);
  }
  // new URL('...', import.meta.url) (resolves against script)
  for (const m of code.matchAll(/\bnew\s+URL\s*\(\s*['"]([^'"\n\r]+)['"]\s*,\s*import\.meta\.url\s*\)/g)) {
    if (m[1]) moduleRefs.push(m[1]);
  }
  // fetch('...'), new Worker('...'), new SharedWorker('...'), serviceWorker.register('...'), audioWorklet.addModule('...') (resolve against document)
  for (const m of code.matchAll(/\b(?:fetch|new\s+Worker|new\s+SharedWorker|serviceWorker\.register|audioWorklet\.addModule)\s*\(\s*['"]([^'"\n\r]+)['"]/g)) {
    if (m[1]) documentRefs.push(m[1]);
  }
  // Explicit .wasm string literals (resolve against document)
  for (const m of code.matchAll(/['"]([^'"\s]+\.wasm(?:\?[^'"]*)?)['"]/gi)) {
    if (m[1]) documentRefs.push(m[1]);
  }

  return { moduleRefs, documentRefs };
}

export function scanTextDependencies(
  content: string,
  fileRelPath: string,
  docBaseRelPath?: string,
): {
  localRefs: string[];
  externalRefs: string[];
  outsideRefs: string[];
} {
  const ext = extname(fileRelPath).toLowerCase();
  const rawRefs: Array<{ ref: string; base: string }> = [];
  const push = (refs: readonly string[], base: string): void => {
    for (const ref of refs) rawRefs.push({ ref, base });
  };

  if (ext === '.html' || ext === '.htm') {
    // Attributes on media, scripts, links, iframes, SVG images
    for (const m of content.matchAll(/<(script|link|img|source|video|audio|iframe|embed|object|image)\b([^>]*)>/gi)) {
      const tag = m[1].toLowerCase();
      const attrs = m[2] ?? '';
      const attrNames = tag === 'link' ? ['href']
        : tag === 'object' ? ['data']
        : tag === 'video' ? ['src', 'poster']
        : tag === 'image' ? ['href', 'xlink:href']
        : ['src'];
      for (const name of attrNames) {
        const am = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`, 'i'));
        const val = am?.[1] ?? am?.[2];
        if (val) {
          // Skip rel="canonical" / preconnect / dns-prefetch links
          if (tag === 'link' && /\brel\s*=\s*["'](?:canonical|preconnect|dns-prefetch|alternate|author|license)["']/i.test(attrs)) {
            continue;
          }
          rawRefs.push({ ref: val, base: fileRelPath });
        }
      }
      const srcsetMatch = attrs.match(/\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
      const srcset = srcsetMatch?.[1] ?? srcsetMatch?.[2];
      if (srcset) {
        for (const entry of srcset.split(',')) {
          const urlPart = entry.trim().split(/\s+/)[0];
          if (urlPart) rawRefs.push({ ref: urlPart, base: fileRelPath });
        }
      }
    }
    // Import maps
    for (const m of content.matchAll(/<script\b[^>]*type\s*=\s*["']importmap["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const parsed = JSON.parse(m[1] ?? '{}') as { imports?: Record<string, string>; scopes?: Record<string, Record<string, string>> };
        for (const val of Object.values(parsed.imports ?? {})) {
          if (typeof val === 'string') rawRefs.push({ ref: val, base: fileRelPath });
        }
        for (const scope of Object.values(parsed.scopes ?? {})) {
          for (const val of Object.values(scope ?? {})) {
            if (typeof val === 'string') rawRefs.push({ ref: val, base: fileRelPath });
          }
        }
      } catch {
        // Ignore malformed importmap
      }
    }
    // Inline <style>
    for (const m of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      push(scanCssUrls(m[1] ?? ''), fileRelPath);
    }
    // Inline <script> (non-importmap, non-json)
    for (const m of content.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = m[1] ?? '';
      if (/\bsrc\s*=/i.test(attrs)) continue;
      if (/\btype\s*=\s*["'](?:importmap|application\/json|application\/ld\+json)["']/i.test(attrs)) continue;
      const js = scanJsDeps(m[2] ?? '');
      push(js.moduleRefs, fileRelPath);
      push(js.documentRefs, fileRelPath);
    }
  } else if (ext === '.css') {
    push(scanCssUrls(content), fileRelPath);
  } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    const js = scanJsDeps(content);
    push(js.moduleRefs, fileRelPath);
    push(js.documentRefs, docBaseRelPath ?? fileRelPath);
  } else if (ext === '.svg') {
    for (const m of content.matchAll(/<(?:image|script|feImage)\b[^>]*\b(?:href|xlink:href)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
      const val = m[1] ?? m[2];
      if (val) rawRefs.push({ ref: val, base: fileRelPath });
    }
    for (const m of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      push(scanCssUrls(m[1] ?? ''), fileRelPath);
    }
  } else if (ext === '.json') {
    // Font manifests or JSON files referencing local font/asset files via src/url/woff2
    try {
      const parsed = JSON.parse(content) as unknown;
      const walkJson = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const item of node) walkJson(item);
          return;
        }
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if ((k === 'src' || k === 'url' || k === 'file') && typeof v === 'string') {
            rawRefs.push({ ref: v, base: fileRelPath });
          } else if (typeof v === 'object') {
            walkJson(v);
          }
        }
      };
      walkJson(parsed);
    } catch {
      // Ignore non-JSON
    }
  }

  const localRefs = new Set<string>();
  const externalRefs = new Set<string>();
  const outsideRefs = new Set<string>();
  for (const { ref, base } of rawRefs) {
    const resolved = resolveRefFromFile(ref, base);
    if (!resolved) continue;
    if (resolved.kind === 'local') localRefs.add(resolved.path);
    else if (resolved.kind === 'external') externalRefs.add(resolved.ref);
    else if (resolved.kind === 'outside') outsideRefs.add(resolved.ref);
  }
  return {
    localRefs: [...localRefs].sort(),
    externalRefs: [...externalRefs].sort(),
    outsideRefs: [...outsideRefs].sort(),
  };
}

function shouldDescendExcludedDir(relDir: string, includes: readonly string[]): boolean {
  for (const inc of includes) {
    const norm = inc.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm) continue;
    if (norm === relDir || norm.startsWith(`${relDir}/`) || (norm.endsWith('/') && `${relDir}/`.startsWith(norm))) {
      return true;
    }
  }
  return false;
}

async function walkBundleFiles(bundleDir: string, includes: readonly string[] = []): Promise<string[]> {
  const out: string[] = [];
  const visit = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const excluded = entry.name.startsWith('.') || EXCLUDED_DIRS.has(entry.name.toLowerCase());
        if (excluded && !shouldDescendExcludedDir(rel, includes)) continue;
        await visit(join(dir, entry.name), rel);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  await visit(bundleDir, '');
  return out.sort();
}

async function hashFile(absPath: string): Promise<{ bytes: number; sha256: string }> {
  const buf = await readFile(absPath);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return { bytes: buf.length, sha256 };
}

async function collectSiblingLocaleExclusiveFiles(
  bundleDir: string,
  currentManifestName: string,
  manifest: WebVideoManifest,
): Promise<Set<string>> {
  const otherLocaleRefs = new Set<string>();
  for (const loc of manifest.locales ?? []) {
    const norm = normalizeBundleRelPath(loc.src);
    if (!norm || norm.toLowerCase() === currentManifestName.toLowerCase()) continue;
    try {
      const raw = await readFile(join(bundleDir, norm), 'utf8');
      const other = JSON.parse(raw) as WebVideoManifest;
      const refs = collectManifestLocalRefs(other);
      const siblingDirRel = posix.dirname(norm);
      const siblingDir = siblingDirRel === '.' ? bundleDir : join(bundleDir, siblingDirRel);
      const scanned = await scanTransitiveDependencies(siblingDir, refs.localRefs);
      for (const dep of scanned.discovered) {
        const mapped = siblingDirRel === '.'
          ? dep
          : normalizeBundleRelPath(posix.join(siblingDirRel, dep));
        if (mapped) otherLocaleRefs.add(mapped);
      }
    } catch {
      // Missing or unreadable sibling locale manifest is caught when that manifest is verified
    }
  }
  return otherLocaleRefs;
}

function buildEffectiveLocaleMap(
  manifest: WebVideoManifest,
  fileName: string,
): Map<string, string> {
  const map = new Map<string, string>();
  const declared = Array.isArray(manifest.locales) ? manifest.locales : [];
  for (const loc of declared) {
    if (!loc || typeof loc.lang !== 'string' || typeof loc.src !== 'string') continue;
    const key = loc.lang.trim().toLowerCase();
    if (!key) continue;
    const norm = normalizeBundleRelPath(loc.src);
    map.set(key, norm ?? loc.src.trim());
  }
  if (declared.length > 0 && typeof manifest.lang === 'string' && manifest.lang.trim()) {
    const selfKey = manifest.lang.trim().toLowerCase();
    if (!map.has(selfKey)) {
      map.set(selfKey, fileName);
    }
  }
  return map;
}

async function checkSiblingLocaleSymmetry(
  bundleDir: string,
  manifestName: string,
  manifest: WebVideoManifest,
  issues: BundleIssue[],
): Promise<void> {
  const currentMap = buildEffectiveLocaleMap(manifest, manifestName);
  const siblingNames = new Set<string>();

  for (const loc of manifest.locales ?? []) {
    if (!loc || typeof loc.src !== 'string') continue;
    const norm = normalizeBundleRelPath(loc.src);
    if (!norm || norm.includes('/') || norm.toLowerCase() === manifestName.toLowerCase()) continue;
    siblingNames.add(norm);
  }

  let dirManifests: string[] = [];
  try {
    dirManifests = await findManifestFiles(bundleDir);
  } catch {
    dirManifests = [];
  }
  const siblingManifestCache = new Map<string, WebVideoManifest>();
  for (const absPath of dirManifests) {
    const sibName = posix.basename(absPath.replace(/\\/g, '/'));
    if (sibName.toLowerCase() === manifestName.toLowerCase()) continue;
    try {
      const parsed = JSON.parse(await readFile(absPath, 'utf8')) as WebVideoManifest;
      siblingManifestCache.set(sibName, parsed);
      const linksCurrent = (parsed.locales ?? []).some(loc => {
        if (!loc || typeof loc.src !== 'string') return false;
        const norm = normalizeBundleRelPath(loc.src);
        return Boolean(norm && !norm.includes('/') && norm.toLowerCase() === manifestName.toLowerCase());
      });
      if (linksCurrent) siblingNames.add(sibName);
    } catch {
      // Malformed sibling manifest is caught when that manifest is verified
    }
  }

  for (const sibName of [...siblingNames].sort()) {
    let sibling = siblingManifestCache.get(sibName);
    if (!sibling) {
      try {
        sibling = JSON.parse(await readFile(join(bundleDir, sibName), 'utf8')) as WebVideoManifest;
      } catch {
        continue;
      }
    }
    const sibMap = buildEffectiveLocaleMap(sibling, sibName);
    const diffs: string[] = [];
    const allLangs = [...new Set([...currentMap.keys(), ...sibMap.keys()])].sort();
    for (const lang of allLangs) {
      const curSrc = currentMap.get(lang);
      const sibSrc = sibMap.get(lang);
      if (curSrc !== undefined && sibSrc === undefined) {
        diffs.push(`"${sibName}" is missing locale "${lang}" (${curSrc})`);
      } else if (curSrc === undefined && sibSrc !== undefined) {
        diffs.push(`"${manifestName}" is missing locale "${lang}" (${sibSrc})`);
      } else if (curSrc !== sibSrc) {
        diffs.push(`locale "${lang}" points to "${curSrc}" in "${manifestName}" vs "${sibSrc}" in "${sibName}"`);
      }
    }
    if (diffs.length > 0) {
      issues.push({
        code: 'asymmetric-locales',
        severity: 'error',
        message: `Asymmetric locales[] table between "${manifestName}" and sibling "${sibName}": ${diffs.join('; ')}`,
        path: sibName,
        source: manifestName,
      });
    }
  }
}

async function scanTransitiveDependencies(
  bundleDir: string,
  primarySeeds: Iterable<string>,
  extraSeeds: Iterable<string> = [],
): Promise<{
  discovered: Set<string>;
  externalRefs: Array<{ source: string; ref: string }>;
  outsideRefs: Array<{ source: string; ref: string }>;
}> {
  const discovered = new Set<string>();
  const visitedFiles = new Set<string>();
  const scannedKeys = new Set<string>();
  const externalRefs: Array<{ source: string; ref: string }> = [];
  const outsideRefs: Array<{ source: string; ref: string }> = [];
  const externalSeen = new Set<string>();
  const outsideSeen = new Set<string>();
  const queue: Array<{ rel: string; docBase?: string }> = [];

  const enqueue = (rel: string, docBase?: string, markDiscovered = true): void => {
    if (markDiscovered) discovered.add(rel);
    visitedFiles.add(rel);
    const key = `${rel}\0${docBase ?? ''}`;
    if (!scannedKeys.has(key)) {
      scannedKeys.add(key);
      queue.push({ rel, docBase });
    }
  };

  const drain = async (): Promise<void> => {
    while (queue.length > 0) {
      const { rel, docBase } = queue.shift()!;
      const ext = extname(rel).toLowerCase();
      if (!SCANNABLE_EXTENSIONS.has(ext)) continue;
      let text: string;
      try {
        text = await readFile(join(bundleDir, rel), 'utf8');
      } catch {
        continue;
      }
      const scanned = scanTextDependencies(text, rel, docBase);
      const childDocBase = ext === '.html' || ext === '.htm' ? rel : docBase;
      for (const ref of scanned.externalRefs) {
        const k = `${rel}\0${ref}`;
        if (!externalSeen.has(k)) {
          externalSeen.add(k);
          externalRefs.push({ source: rel, ref });
        }
      }
      for (const ref of scanned.outsideRefs) {
        const k = `${rel}\0${ref}`;
        if (!outsideSeen.has(k)) {
          outsideSeen.add(k);
          outsideRefs.push({ source: rel, ref });
        }
      }
      for (const dep of scanned.localRefs) {
        enqueue(dep, childDocBase, true);
      }
    }
  };

  for (const p of primarySeeds) enqueue(p, undefined, true);
  await drain();

  // Scan any directory-discovered or explicitly included files not already reached from primary seeds
  for (const p of extraSeeds) {
    if (!visitedFiles.has(p)) enqueue(p, undefined, false);
  }
  await drain();

  return { discovered, externalRefs, outsideRefs };
}

function matchesExplicitInclude(relPath: string, includes: readonly string[]): boolean {
  for (const inc of includes) {
    const norm = inc.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm) continue;
    if (norm.endsWith('/')) {
      if (relPath.startsWith(norm)) return true;
    } else if (relPath === norm) {
      return true;
    }
  }
  return false;
}

/**
 * Generates a deterministic, complete `files[]` inventory for a WebVideo manifest
 * from the final publishable files on disk plus static transitive dependency discovery.
 */
export async function generateBundleInventory(
  manifestPathInput: string,
  options: BundleInventoryOptions = {},
): Promise<BundleInventoryResult> {
  const manifestPath = resolve(manifestPathInput);
  const bundleDir = dirname(manifestPath);
  const manifestName = posix.basename(manifestPath.replace(/\\/g, '/'));
  const raw = await readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(raw) as WebVideoManifest;

  const manifestRefs = collectManifestLocalRefs(manifest);
  const initialScan = await scanTransitiveDependencies(bundleDir, manifestRefs.localRefs);
  const includes = options.include ?? [];
  const excludes = options.exclude ?? [];
  const siblingLocaleRefs = await collectSiblingLocaleExclusiveFiles(bundleDir, manifestName, manifest);

  const candidatePaths = new Set<string>(initialScan.discovered);

  // Preserve valid explicit declarations already listed in manifest.files[] (excluding self/manifests/sibling-locale-only files)
  for (const entry of Array.isArray(manifest.files) ? manifest.files : []) {
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') continue;
    const norm = normalizeBundleRelPath(entry.path);
    if (!norm) continue;
    if (norm.toLowerCase() === manifestName.toLowerCase() || isWebVideoManifestFilename(norm)) continue;
    if (siblingLocaleRefs.has(norm) && !initialScan.discovered.has(norm) && !matchesExplicitInclude(norm, includes)) {
      continue;
    }
    try {
      const st = await stat(join(bundleDir, norm));
      if (st.isFile()) candidatePaths.add(norm);
    } catch {
      // Missing files are not invented into generated output
    }
  }

  // Add explicit --include entries (both individual files and directory prefixes)
  for (const inc of includes) {
    const cleanInc = inc.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanInc) continue;
    if (cleanInc.endsWith('/')) {
      const normDir = normalizeBundleRelPath(cleanInc.slice(0, -1));
      if (normDir) {
        try {
          const st = await stat(join(bundleDir, normDir));
          if (st.isDirectory()) {
            const subFiles = await walkBundleFiles(join(bundleDir, normDir), includes);
            for (const sf of subFiles) candidatePaths.add(`${normDir}/${sf}`);
          }
        } catch {
          // Ignore missing explicit include directory
        }
      }
      continue;
    }
    const norm = normalizeBundleRelPath(cleanInc);
    if (norm) candidatePaths.add(norm);
  }

  // Prefer inventorying the complete publishable directory tree (excluding dev/shell/sibling-locale-only files)
  if (options.scanDirectory !== false) {
    const diskFiles = await walkBundleFiles(bundleDir, includes);
    for (const rel of diskFiles) {
      if (isExcludedPublishPath(rel, manifestName, excludes)) {
        if (matchesExplicitInclude(rel, includes)) candidatePaths.add(rel);
        continue;
      }
      if (siblingLocaleRefs.has(rel) && !initialScan.discovered.has(rel) && !matchesExplicitInclude(rel, includes)) {
        continue;
      }
      candidatePaths.add(rel);
    }
  }

  // Run transitive dependency scanning over primary manifest refs first (preserving HTML document base),
  // then scan any remaining directory-discovered & explicitly included files.
  const scanned = await scanTransitiveDependencies(bundleDir, manifestRefs.localRefs, candidatePaths);
  for (const dep of scanned.discovered) candidatePaths.add(dep);
  const externalRefs = [...manifestRefs.externalRefs, ...scanned.externalRefs];
  const outsideRefs = [...manifestRefs.outsideRefs, ...scanned.outsideRefs];

  const sortedPaths = [...candidatePaths].sort();
  const files: WebVideoFileEntry[] = [];
  for (const rel of sortedPaths) {
    const abs = join(bundleDir, rel);
    try {
      const st = await stat(abs);
      if (!st.isFile()) continue;
      const { bytes, sha256 } = await hashFile(abs);
      files.push({ path: rel, bytes, sha256 });
    } catch {
      // Skip missing targets during generation; verifyBundle reports missing discovered deps as errors
    }
  }

  return {
    manifestPath,
    bundleDir,
    files,
    discoveredRefs: [...scanned.discovered].sort(),
    localeManifests: manifestRefs.localeManifests,
    externalRefs,
    outsideRefs,
  };
}

/**
 * Updates `files[]` in a WebVideo manifest file in place (when `write !== false`),
 * preserving WebVideo 1.0 compatibility and deterministic formatting.
 */
export async function syncBundleManifest(
  manifestPathInput: string,
  options: BundleInventoryOptions & { write?: boolean } = {},
): Promise<BundleInventoryResult & { changed: boolean }> {
  const result = await generateBundleInventory(manifestPathInput, options);
  const raw = await readFile(result.manifestPath, 'utf8');
  const manifest = JSON.parse(raw) as WebVideoManifest;
  const prevJson = JSON.stringify(manifest.files ?? []);
  const nextJson = JSON.stringify(result.files);
  const changed = prevJson !== nextJson;
  if (changed && options.write !== false) {
    manifest.files = result.files;
    await writeFile(result.manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }
  return { ...result, changed };
}

/**
 * Strictly verifies a WebVideo bundle's offline completeness and integrity:
 * - Runtime manifest validity
 * - Normalized, safe, non-duplicate paths in `files[]`
 * - Exact final byte counts and SHA-256 hashes for every declared file
 * - Every statically discovered local dependency is declared
 * - No undeclared publishable files on disk are omitted (stale inventory)
 * - No undeclared external HTTP(S) dependencies on offline-capable titles
 */
export async function verifyBundle(
  manifestPathInput: string,
  options: BundleInventoryOptions = {},
): Promise<BundleVerifyResult> {
  const manifestPath = resolve(manifestPathInput);
  const bundleDir = dirname(manifestPath);
  const manifestName = posix.basename(manifestPath.replace(/\\/g, '/'));
  const issues: BundleIssue[] = [];

  let manifest: WebVideoManifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as WebVideoManifest;
  } catch (err) {
    return {
      ok: false,
      manifestPath,
      bundleDir,
      issues: [{
        code: 'invalid-manifest',
        severity: 'error',
        message: `Failed to parse manifest: ${err instanceof Error ? err.message : String(err)}`,
        path: manifestName,
      }],
      expectedFiles: [],
      externalRefs: [],
    };
  }

  const runtimeErr = validateWebVideoManifest(manifest);
  if (runtimeErr) {
    issues.push({
      code: 'invalid-manifest',
      severity: 'error',
      message: runtimeErr,
      path: manifestName,
    });
    return {
      ok: false,
      manifestPath,
      bundleDir,
      issues,
      expectedFiles: [],
      externalRefs: [],
    };
  }

  if (manifest.files !== undefined && !Array.isArray(manifest.files)) {
    issues.push({
      code: 'invalid-manifest',
      severity: 'error',
      message: 'Manifest field "files" must be an array',
      path: manifestName,
    });
    return {
      ok: false,
      manifestPath,
      bundleDir,
      issues,
      expectedFiles: [],
      externalRefs: [],
    };
  }

  const allowExternal = options.allowExternal ?? (manifest.meta?.offline === false);
  const declared = manifest.files ?? [];
  const declaredMap = new Map<string, WebVideoFileEntry>();

  for (const entry of declared) {
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string') {
      issues.push({
        code: 'invalid-manifest',
        severity: 'error',
        message: 'Every entry in files[] must be an object with a string "path"',
        path: manifestName,
      });
      continue;
    }
    const norm = normalizeBundleRelPath(entry.path);
    if (!norm || norm !== entry.path) {
      issues.push({
        code: 'unsafe-path',
        severity: 'error',
        message: `Invalid or non-normalized path in files[]: "${entry.path}"`,
        path: entry.path,
      });
      continue;
    }
    if (norm.toLowerCase() === manifestName.toLowerCase() || isWebVideoManifestFilename(norm)) {
      issues.push({
        code: 'unsafe-path',
        severity: 'error',
        message: `Manifest file "${norm}" must not be listed inside its own files[] inventory`,
        path: norm,
      });
      continue;
    }
    if (declaredMap.has(norm)) {
      issues.push({
        code: 'duplicate-file',
        severity: 'error',
        message: `Duplicate path in files[]: "${norm}"`,
        path: norm,
      });
      continue;
    }
    declaredMap.set(norm, entry);

    const abs = join(bundleDir, norm);
    let actual: { bytes: number; sha256: string };
    try {
      const st = await stat(abs);
      if (!st.isFile()) throw new Error('not a file');
      actual = await hashFile(abs);
    } catch {
      issues.push({
        code: 'missing-file',
        severity: 'error',
        message: `Declared file does not exist: "${norm}"`,
        path: norm,
      });
      continue;
    }

    if (entry.bytes === undefined) {
      issues.push({
        code: 'missing-integrity',
        severity: 'error',
        message: `Declared file is missing byte count: "${norm}"`,
        path: norm,
      });
    } else if (entry.bytes !== actual.bytes) {
      issues.push({
        code: 'bytes-mismatch',
        severity: 'error',
        message: `Byte count mismatch for "${norm}": declared ${entry.bytes}, actual ${actual.bytes}`,
        path: norm,
      });
    }

    if (entry.sha256 === undefined) {
      issues.push({
        code: 'missing-integrity',
        severity: 'error',
        message: `Declared file is missing sha256 digest: "${norm}"`,
        path: norm,
      });
    } else if (entry.sha256 !== actual.sha256) {
      issues.push({
        code: 'sha256-mismatch',
        severity: 'error',
        message: `SHA-256 mismatch for "${norm}": declared ${entry.sha256}, actual ${actual.sha256}`,
        path: norm,
      });
    }
  }

  const generated = await generateBundleInventory(manifestPath, options);

  // Check every statically discovered dependency exists on disk and is in files[]
  for (const dep of generated.discoveredRefs) {
    if (!declaredMap.has(dep)) {
      issues.push({
        code: 'missing-dependency',
        severity: 'error',
        message: `Required dependency is missing from files[]: "${dep}"`,
        path: dep,
      });
    } else {
      try {
        await stat(join(bundleDir, dep));
      } catch {
        issues.push({
          code: 'missing-file',
          severity: 'error',
          message: `Referenced dependency does not exist on disk: "${dep}"`,
          path: dep,
        });
      }
    }
  }

  // Check complete publishable directory inventory for stale/omitted files
  for (const expected of generated.files) {
    if (!declaredMap.has(expected.path) && !generated.discoveredRefs.includes(expected.path)) {
      issues.push({
        code: 'stale-inventory',
        severity: 'error',
        message: `Publishable bundle file is omitted from files[]: "${expected.path}"`,
        path: expected.path,
      });
    }
  }

  // Check declared localized manifests exist on disk
  for (const locPath of generated.localeManifests) {
    try {
      const st = await stat(join(bundleDir, locPath));
      if (!st.isFile()) throw new Error('not a file');
    } catch {
      issues.push({
        code: 'missing-file',
        severity: 'error',
        message: `Declared localized manifest does not exist on disk: "${locPath}"`,
        path: locPath,
      });
    }
  }

  // Check symmetric locales[] tables across sibling localized manifests in the same bundle directory
  await checkSiblingLocaleSymmetry(bundleDir, manifestName, manifest, issues);

  // Check for dependencies that escape the bundle directory
  for (const outRef of generated.outsideRefs) {
    issues.push({
      code: 'unsafe-path',
      severity: 'error',
      message: `Dependency "${outRef.ref}" referenced from ${outRef.source} escapes the bundle directory`,
      path: outRef.ref,
      source: outRef.source,
    });
  }

  // Check for undeclared external resources on offline-capable titles
  if (!allowExternal) {
    for (const extRef of generated.externalRefs) {
      issues.push({
        code: 'undeclared-external',
        severity: 'error',
        message: `Offline-capable title references external resource "${extRef.ref}" from ${extRef.source}`,
        path: extRef.ref,
        source: extRef.source,
      });
    }
  }

  const ok = issues.every(i => i.severity !== 'error');
  return {
    ok,
    manifestPath,
    bundleDir,
    issues,
    expectedFiles: generated.files,
    externalRefs: generated.externalRefs,
  };
}

/**
 * Builds a clean offline bundle directory containing ONLY the manifest(s)
 * and the exact files declared in `files[]`, verifying byte counts and SHA-256
 * digests during copy.
 */
export async function buildCleanOfflineBundle(
  manifestPathInput: string,
  destDirInput: string,
  options: { includeLocales?: boolean; verifyIntegrity?: boolean; hardlink?: boolean } = {},
): Promise<{ copiedFiles: string[]; manifests: string[] }> {
  const manifestPath = resolve(manifestPathInput);
  const srcDir = dirname(manifestPath);
  const destDir = resolve(destDirInput);
  const verifyIntegrity = options.verifyIntegrity !== false;
  const includeLocales = options.includeLocales !== false;

  await mkdir(destDir, { recursive: true });

  const manifestsToProcess: string[] = [posix.basename(manifestPath.replace(/\\/g, '/'))];
  const seenManifests = new Set<string>();
  const copiedFiles = new Set<string>();

  while (manifestsToProcess.length > 0) {
    const manifestRel = manifestsToProcess.shift()!;
    if (seenManifests.has(manifestRel)) continue;
    seenManifests.add(manifestRel);

    const srcManifest = join(srcDir, manifestRel);
    const destManifest = join(destDir, manifestRel);
    const raw = await readFile(srcManifest, 'utf8');
    const manifest = JSON.parse(raw) as WebVideoManifest;
    await mkdir(dirname(destManifest), { recursive: true });
    await writeFile(destManifest, raw, 'utf8');

    const manifestDirRel = posix.dirname(manifestRel);

    if (includeLocales) {
      for (const loc of manifest.locales ?? []) {
        const rawLoc = manifestDirRel === '.' ? loc.src : posix.join(manifestDirRel, loc.src);
        const norm = normalizeBundleRelPath(rawLoc);
        if (norm && !seenManifests.has(norm)) manifestsToProcess.push(norm);
      }
    }

    for (const entry of manifest.files ?? []) {
      const entryNorm = normalizeBundleRelPath(entry.path);
      if (!entryNorm) throw new Error(`Unsafe path in ${manifestRel} files[]: "${entry.path}"`);
      const bundleRel = manifestDirRel === '.'
        ? entryNorm
        : normalizeBundleRelPath(posix.join(manifestDirRel, entryNorm));
      if (!bundleRel) throw new Error(`Path escapes bundle root in ${manifestRel} files[]: "${entry.path}"`);
      if (copiedFiles.has(bundleRel)) continue;

      const srcFile = join(srcDir, bundleRel);
      const destFile = join(destDir, bundleRel);
      if (verifyIntegrity) {
        const actual = await hashFile(srcFile);
        if (entry.bytes !== undefined && actual.bytes !== entry.bytes) {
          throw new Error(`Integrity check failed for ${bundleRel}: bytes ${actual.bytes} !== ${entry.bytes}`);
        }
        if (entry.sha256 !== undefined && actual.sha256 !== entry.sha256) {
          throw new Error(`Integrity check failed for ${bundleRel}: sha256 mismatch`);
        }
      }
      await mkdir(dirname(destFile), { recursive: true });
      if (options.hardlink) {
        try {
          await link(srcFile, destFile);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
            await copyFile(srcFile, destFile, constants.COPYFILE_FICLONE);
          } else {
            throw err;
          }
        }
      } else {
        await copyFile(srcFile, destFile);
      }
      copiedFiles.add(bundleRel);
    }
  }

  return {
    copiedFiles: [...copiedFiles].sort(),
    manifests: [...seenManifests].sort(),
  };
}

/**
 * Helper to find all `webvideo*.json` manifest files under a directory.
 */
export async function findManifestFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter(e => e.isFile() && isWebVideoManifestFilename(e.name))
    .map(e => join(dir, e.name))
    .sort((a, b) => relative(dir, a).localeCompare(relative(dir, b)));
}
