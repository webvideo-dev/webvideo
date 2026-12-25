import { createRequire } from 'node:module'
import { access, copyFile, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const output = join(import.meta.dirname, 'public')
const json = async file => JSON.parse(await readFile(file, 'utf8'))
const Ajv = createRequire(join(root, 'package.json'))('ajv')

const SITE_URL = 'https://webvideo.dev'
const DEFAULT_DESCRIPTION = 'Interactive browser-native video rendered live with WebVideo 1.0.'
const DEFAULT_UPLOAD_DATE = '2026-12-15T00:00:00Z'

function escapeAttr(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function formatIsoDuration(durationMs) {
  const totalSeconds = Math.max(1, Math.round(Number(durationMs || 0) / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${seconds || (!hours && !minutes) ? `${seconds}S` : ''}`
}

function safeJsonLd(data) {
  return JSON.stringify(data).replaceAll('<', '\\u003c')
}

async function readImageMeta(filePath) {
  const buf = await readFile(filePath)
  // PNG
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), type: 'image/png' }
  }
  // JPEG
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 3 < buf.length) {
      if (buf[i] !== 0xff) break
      while (i < buf.length && buf[i] === 0xff) i++
      if (i >= buf.length) break
      const marker = buf[i++]
      if (marker === 0xd9 || marker === 0xda) break
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (i + 1 >= buf.length) break
      const len = buf.readUInt16BE(i)
      if (len < 2 || i + len > buf.length) break
      const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
      if (isSof && len >= 7) {
        return { height: buf.readUInt16BE(i + 3), width: buf.readUInt16BE(i + 5), type: 'image/jpeg' }
      }
      i += len
    }
    return { type: 'image/jpeg' }
  }
  // WebP
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      return { width, height, type: 'image/webp' }
    }
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, type: 'image/webp' }
    }
    if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, type: 'image/webp' }
    }
    return { type: 'image/webp' }
  }
  return {}
}

const PLAYER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

async function playerPage(folder, title, script, manifest, viewport = { width: 1280, height: 720 }, noindex = false, meta = {}) {
  await mkdir(folder, { recursive: true })
  const aspect = `${viewport.width} / ${viewport.height}`
  const safeTitle = escapeAttr(title)
  const desc = escapeAttr(meta.description || DEFAULT_DESCRIPTION)
  const ogImage = escapeAttr(meta.posterUrl || `${SITE_URL}/og-preview.jpg`)
  const ogImageWidth = meta.posterWidth || viewport.width
  const ogImageHeight = meta.posterHeight || viewport.height
  const ogImageType = meta.posterType ? `\n<meta property="og:image:type" content="${escapeAttr(meta.posterType)}">` : ''
  const canonical = meta.canonicalUrl ? escapeAttr(meta.canonicalUrl) : ''
  const videoJsonLd = !noindex && meta.canonicalUrl ? `\n<script type="application/ld+json">${safeJsonLd({
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: title,
    description: meta.description || DEFAULT_DESCRIPTION,
    thumbnailUrl: [meta.posterUrl || `${SITE_URL}/og-preview.jpg`],
    uploadDate: meta.uploadDate || DEFAULT_UPLOAD_DATE,
    ...(meta.durationMs ? { duration: formatIsoDuration(meta.durationMs) } : {}),
    embedUrl: meta.canonicalUrl,
  })}</script>` : ''
  const socialTags = noindex ? '\n<meta name="robots" content="noindex">' : `
<meta name="description" content="${desc}">${canonical ? `\n<link rel="canonical" href="${canonical}">` : ''}
<meta property="og:site_name" content="WebVideo">
<meta property="og:type" content="website">
<meta property="og:title" content="${safeTitle}">
<meta property="og:description" content="${desc}">${canonical ? `\n<meta property="og:url" content="${canonical}">` : ''}
<meta property="og:image" content="${ogImage}">${ogImageType}
<meta property="og:image:width" content="${ogImageWidth}">
<meta property="og:image:height" content="${ogImageHeight}">
<meta property="og:image:alt" content="${safeTitle}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${safeTitle}">
<meta name="twitter:description" content="${desc}">
<meta name="twitter:image" content="${ogImage}">
<meta name="twitter:image:alt" content="${safeTitle}">${videoJsonLd}`
  await writeFile(join(folder, 'index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0f19">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta http-equiv="Content-Security-Policy" content="${escapeAttr(PLAYER_CSP)}">${socialTags}
<title>${safeTitle}</title><link rel="icon" type="image/svg+xml" href="/logo-dark.svg">
<script>const p=new URLSearchParams(location.search);if(p.get('theme')==='light'){document.documentElement.dataset.theme='light';const m=document.querySelector('meta[name="theme-color"]');if(m)m.content='#e6ecf2';}if(p.get('background')==='transparent')document.documentElement.classList.add('wv-transparent');${meta.socialStartSec !== undefined ? `if(p.has('s')&&!p.has('t')&&!p.has('chapter')){p.set('t','${meta.socialStartSec}');history.replaceState(null,'','?'+p+location.hash);}` : ''}</script>
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b0f19;color:#f8fafc;color-scheme:dark}html[data-theme=light],html[data-theme=light] body{background:#e6ecf2;color:#152234;color-scheme:light}html.wv-transparent,.wv-transparent body{background:transparent;color-scheme:normal}#webvideo-root{width:100%;height:100%;display:grid;grid-template-rows:minmax(0,1fr)}</style>
</head>
<body><div id="webvideo-root" data-aspect="${aspect}" data-same-origin="true"${manifest ? ` data-bundle="${manifest}" data-lock-bundle="true"` : ''}></div>
<script type="module" src="${script}"></script></body></html>\n`)
}

async function validateManifestAndAssets(folder, manifest, validate, label) {
  if (!validate(manifest)) {
    throw new Error(`Schema validation failed for ${label}: ${JSON.stringify(validate.errors, null, 2)}`)
  }
  const refs = new Set()
  for (const v of manifest.visuals) {
    if (v.src) refs.add(v.src)
    if (v.frames) for (const f of v.frames) refs.add(f.src)
    if (v.mask?.kind === 'svg' && v.mask.src) refs.add(v.mask.src)
  }
  for (const a of manifest.audio ?? []) refs.add(a.src)
  for (const c of manifest.captions ?? []) if (c.vtt) refs.add(c.vtt)
  for (const ch of manifest.chapters ?? []) if (ch.thumbnail) refs.add(ch.thumbnail)
  for (const loc of manifest.locales ?? []) refs.add(loc.src)
  if (manifest.poster) refs.add(manifest.poster)
  if (manifest.fonts) refs.add(manifest.fonts)
  for (const f of manifest.files ?? []) refs.add(f.path)
  for (const ref of refs) {
    if (/^https?:\/\//i.test(ref)) continue
    await access(join(folder, ref))
  }
}

await rm(output, { recursive: true, force: true })
const runtime = join(output, 'player/v1')
await mkdir(runtime, { recursive: true })
for (const name of ['player.js', 'embed.js']) {
  await copyFile(join(root, 'packages/player', name), join(runtime, name))
}
await cp(join(root, 'schemas'), join(output, 'schemas'), { recursive: true })
const spec = await readFile(join(root, 'SPEC.md'), 'utf8')
const specFrontmatter = `---\ntitle: Format Specification\ndescription: Complete WebVideo 1.0 JSON manifest specification covering visuals, Web Audio, captions, camera moves, vector effects, chapters, cuts, and the HTML bridge protocol.\n---\n\n`
await writeFile(join(import.meta.dirname, 'spec.md'), specFrontmatter + spec
  .replaceAll('](schemas/', '](/schemas/')
  .replaceAll('](examples/', '](/examples/'))
const changelog = (await readFile(join(root, 'CHANGELOG.md'), 'utf8'))
  .replace(/^## Unreleased\r?\n+(?=^## )/m, '')
const changelogFrontmatter = `---\ntitle: Changelog\ndescription: Release history and notable changes for the WebVideo 1.0 format, @webvideo/player, and @webvideo/play.\n---\n\n`
await writeFile(join(import.meta.dirname, 'changelog.md'), changelogFrontmatter + changelog)
const logo = await readFile(join(root, 'assets/logo.svg'), 'utf8')
await writeFile(join(output, 'logo-light.svg'), logo)
await writeFile(join(output, 'logo-dark.svg'), logo.replace('#2563EB', '#60a5fa'))
await copyFile(join(root, 'assets/preview.jpg'), join(output, 'og-preview.jpg'))
await writeFile(join(output, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /play/\n\nSitemap: https://webvideo.dev/sitemap.xml\n`)

const launcher = join(output, 'play')
await playerPage(launcher, 'Open a WebVideo', '/play/launch.js', undefined, undefined, true)
for (const name of ['launch.js', 'shell.css']) {
  await copyFile(join(import.meta.dirname, name), join(launcher, name))
}

const schema = await json(join(output, 'schemas/webvideo.v1.json'))
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema)

const examplesRoot = join(root, 'examples')
const entries = (await readdir(examplesRoot, { withFileTypes: true }))
  .filter(entry => entry.isDirectory())
  .sort((a, b) => a.name.localeCompare(b.name))

for (const entry of entries) {
  const slug = entry.name
  await cp(join(examplesRoot, slug), join(output, 'examples', slug), { recursive: true })
}

for (const entry of entries) {
  const slug = entry.name
  const dstDir = join(output, 'examples', slug)

  const manifestFiles = (await readdir(dstDir))
    .filter(name => /^webvideo(?:\.[a-z0-9-]+)?\.json$/i.test(name))
    .sort()
  if (manifestFiles.length === 0) {
    throw new Error(`No webvideo.json found in examples/${slug}`)
  }

  const primary = await json(join(dstDir, 'webvideo.json'))
  const exampleBaseUrl = `${SITE_URL}/examples/${slug}/`
  const hasLocalPoster = Boolean(primary.poster && !/^https?:\/\//i.test(primary.poster))
  const posterUrl = primary.poster
    ? new URL(primary.poster, exampleBaseUrl).href
    : `${SITE_URL}/og-preview.jpg`
  const posterFile = hasLocalPoster
    ? join(dstDir, primary.poster)
    : (!primary.poster ? join(output, 'og-preview.jpg') : null)
  const posterMeta = posterFile ? await readImageMeta(posterFile) : {}
  await playerPage(
    dstDir,
    primary.title || slug,
    '/player/v1/player.js',
    `/examples/${slug}/webvideo.json`,
    primary.viewport,
    false,
    {
      description: primary.description,
      posterUrl,
      posterWidth: posterMeta.width,
      posterHeight: posterMeta.height,
      posterType: posterMeta.type,
      canonicalUrl: exampleBaseUrl,
      uploadDate: primary.generated_at,
      durationMs: primary.duration_ms,
      socialStartSec: slug === 'mechazilla-catch' ? 11 : undefined,
    },
  )

  for (const mf of manifestFiles) {
    const data = mf === 'webvideo.json' ? primary : await json(join(dstDir, mf))
    await validateManifestAndAssets(dstDir, data, validate, `examples/${slug}/${mf}`)
  }

  let bytes = 0
  for (const rel of await readdir(dstDir, { recursive: true })) {
    const file = await stat(join(dstDir, rel))
    if (file.isFile()) bytes += file.size
  }
  console.log(`Validated examples/${slug} (${manifestFiles.length} manifest${manifestFiles.length > 1 ? 's' : ''}, ${bytes} bytes)`)
}
