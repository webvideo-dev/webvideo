import { defineConfig } from 'vitepress'

const group = (text: string, pages: Record<string, string>) => ({
  text,
  items: Object.entries(pages).map(([link, label]) => ({
    text: label,
    link: link.startsWith('/') ? link : '/' + link,
  })),
})
const SITE_URL = 'https://webvideo.dev'
const DEFAULT_DESCRIPTION = 'An open, browser-native JSON format and player for timed, interactive video with live HTML, SVG, media, Web Audio, captions, and chapters.'

export default defineConfig({
  lang: 'en',
  title: 'WebVideo',
  srcExclude: ['**/README.md', 'public/**'],
  description: DEFAULT_DESCRIPTION,
  markdown: {
    config(md) {
      // Example bundles and the web launcher are static pages generated outside VitePress.
      // Mark their links target="_self" so the SPA router does a full navigation instead of rendering its 404.
      const render = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
      md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
        const href = tokens[idx].attrGet('href') ?? ''
        if (/^\/(?:examples|play)\//.test(href) && !tokens[idx].attrGet('target')) tokens[idx].attrSet('target', '_self')
        return render(tokens, idx, options, env, self)
      }
    },
  },
  head: [
    ['meta', { name: 'theme-color', content: '#0b0f19', media: '(prefers-color-scheme: dark)' }],
    ['meta', { name: 'theme-color', content: '#ffffff', media: '(prefers-color-scheme: light)' }],
    ['meta', { name: 'mobile-web-app-capable', content: 'yes' }],
    ['meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }],
    ['meta', { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' }],
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo-light.svg', media: '(prefers-color-scheme: light)' }],
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/logo-dark.svg', media: '(prefers-color-scheme: dark)' }],
    ['script', { type: 'module', src: '/player/v1/embed.js' }],
    ['script', { async: '', src: 'https://stats.voo.sh/js/pa-WPaCIyY6VbPCs8d10xRRG.js' }],
    ['script', {}, 'window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()'],
  ],
  transformHead({ pageData }) {
    const slug = pageData.relativePath
      .replace(/(?:^|\/)index\.md$/, '')
      .replace(/\.md$/, '.html')
    const canonical = slug ? `${SITE_URL}/${slug}` : `${SITE_URL}/`
    const isHome = pageData.relativePath === 'index.md'
    const pageTitle = isHome
      ? 'WebVideo — A browser-native format for interactive video'
      : pageData.title
        ? `${pageData.title} | WebVideo`
        : 'WebVideo'
    const description = (pageData.frontmatter?.description as string | undefined) || pageData.description || DEFAULT_DESCRIPTION
    const ogImage = `${SITE_URL}/og-preview.jpg`

    const tags: Array<[string, Record<string, string>, string?]> = [
      ['link', { rel: 'canonical', href: canonical }],
      ['meta', { property: 'og:site_name', content: 'WebVideo' }],
      ['meta', { property: 'og:type', content: 'website' }],
      ['meta', { property: 'og:title', content: pageTitle }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { property: 'og:url', content: canonical }],
      ['meta', { property: 'og:image', content: ogImage }],
      ['meta', { property: 'og:image:alt', content: 'WebVideo browser-native interactive video player' }],
      ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
      ['meta', { name: 'twitter:title', content: pageTitle }],
      ['meta', { name: 'twitter:description', content: description }],
      ['meta', { name: 'twitter:image', content: ogImage }],
    ]

    if (isHome) {
      tags.push([
        'script',
        { type: 'application/ld+json' },
        JSON.stringify({
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'WebSite',
              name: 'WebVideo',
              url: `${SITE_URL}/`,
              description: DEFAULT_DESCRIPTION,
            },
            {
              '@type': 'SoftwareApplication',
              name: '@webvideo/player',
              applicationCategory: 'MultimediaApplication',
              operatingSystem: 'Web',
              url: `${SITE_URL}/`,
              license: 'https://www.apache.org/licenses/LICENSE-2.0',
              codeRepository: 'https://github.com/webvideo-dev/webvideo',
              offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
            },
          ],
        }),
      ])
    }

    return tags
  },
  sitemap: { hostname: SITE_URL },
  appearance: { initialValue: 'dark' },
  vue: { template: { compilerOptions: { isCustomElement: tag => tag === 'webvideo-player' } } },
  themeConfig: {
    logo: { light: '/logo-light.svg', dark: '/logo-dark.svg' },
    search: { provider: 'local' },
    nav: [
      {
        text: 'Guide',
        link: '/start',
        activeMatch: '^/(start|open|format|layers|audio|navigation|effects|html-views|publishing|embed|player|player-api|cli|export)(?:\\.html)?$',
      },
      { text: 'Examples', link: '/examples' },
      { text: 'Reference', link: '/spec' },
      { text: 'Changelog', link: '/changelog' },
      { text: 'Contact', link: '/contact' },
    ],
    sidebar: [
      group('Get started', {
        start: 'Quick start',
        examples: 'Examples',
        open: 'Open a video',
      }),
      group('Author', {
        format: 'Bundle & webvideo.json',
        layers: 'Visual layers & compositing',
        audio: 'Audio, ducking & captions',
        navigation: 'Chapters, cuts & languages',
        effects: 'Camera, effects & interactions',
        'html-views': 'HTML views & bridge',
      }),
      group('Package & publish', {
        publishing: 'Packaging & static hosting',
        embed: 'Embedding & docs frameworks',
        export: 'Exporting to MP4',
      }),
      {
        text: 'Play',
        items: [
          { text: 'Overview & reference player', link: '/player' },
          { text: 'CLI launcher', link: '/cli' },
          { text: 'Player API', link: '/player-api' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'WebVideo 1.0 specification', link: '/spec' },
          { text: 'JSON Schema (v1)', link: 'https://webvideo.dev/schemas/webvideo.v1.json' },
        ],
      },
    ],
    footer: { message: '<a href="/contact.html">Contact</a> · <a href="/privacy.html">Privacy</a> · <a href="/impressum.html">Imprint</a>' },
    socialLinks: [{ icon: 'github', link: 'https://github.com/webvideo-dev/webvideo' }],
  },
})
