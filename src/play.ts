import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Viewport } from './contracts.js';
import {
  openBrowserUrl,
  resolveBrowserOpenUrl,
  shouldAutoOpen,
  type BrowserOpenResult,
} from './opener.js';
import {
  localWebVideo,
  normalizeRemoteWebVideoUrl,
  serveWebVideo,
  type ServeWebVideoOptions,
  type WebVideoServeSource,
} from './server.js';

export const PLAY_CLI_USAGE = [
  'Usage: webvideo-play [directory | webvideo.json | https://host/video/webvideo.json] [options]',
  '',
  'Options:',
  '  --host <address>   Bind address (default: 127.0.0.1; use 0.0.0.0 for LAN)',
  '  --port <number>    Port to listen on (0 for an available port, default: 0)',
  '  --watch            Watch local files and hot-reload at the current playback position',
  '  --open             Open the preview in the default browser',
  '  --no-open          Print the preview URL without opening a browser',
  '  -h, --help         Show this help message',
].join('\n');

export interface PlayCliDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  stdoutIsTTY?: boolean;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  openBrowser?: (url: string) => Promise<BrowserOpenResult>;
  serve?: (
    source: WebVideoServeSource,
    port: number,
    bindHost: string,
    ready: (url: string) => void,
    scripts: (viewport: Viewport) => { player: string; embed: string },
    options?: ServeWebVideoOptions,
  ) => Promise<void>;
  loadScripts?: () => { player: string; embed: string };
  watchDebounceMs?: number;
  signal?: AbortSignal;
}

export async function runPlayCli(argv: string[], deps: PlayCliDeps = {}): Promise<void> {
  const log = deps.log ?? (line => console.log(line));
  const warn = deps.warn ?? (line => console.error(line));
  const serve = deps.serve ?? serveWebVideo;
  const openBrowser = deps.openBrowser ?? (url => openBrowserUrl(url, deps.platform ?? process.platform));
  const loadScripts = deps.loadScripts ?? (() => ({
    player: readFileSync(new URL('./player.js', import.meta.url), 'utf8'),
    embed: readFileSync(new URL('./embed.js', import.meta.url), 'utf8'),
  }));

  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '0' },
      watch: { type: 'boolean', default: false },
      open: { type: 'boolean', default: false },
      'no-open': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    log(PLAY_CLI_USAGE);
    return;
  }
  if (positionals.length > 1) throw new Error(PLAY_CLI_USAGE);

  const willOpen = shouldAutoOpen({
    open: values.open,
    noOpen: values['no-open'],
    env: deps.env,
    stdoutIsTTY: deps.stdoutIsTTY,
    platform: deps.platform,
  });

  const host = values.host.trim();
  if (!host) throw new Error('--host requires an address');
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port > 65535) throw new Error('--port must be between 0 and 65535');

  const [target = '.'] = positionals;
  const remote = /^https?:\/\//i.test(target);
  if (values.watch && remote) {
    throw new Error('--watch only supports local WebVideo directories and manifests; remote HTTP(S) URLs cannot be watched for file changes');
  }

  const source = remote ? normalizeRemoteWebVideoUrl(target) : localWebVideo(target);
  if (!source) throw new Error(`No webvideo.json found at ${target}`);
  const query = remote ? new URL(target).search : '';

  await serve(
    remote
      ? { kind: 'remote', ...(source as { baseUrl: string; bundleUrl: string }) }
      : { kind: 'local', ...(source as { rootDir: string; bundlePath: string }) },
    port,
    host,
    boundUrl => {
      const fullBoundUrl = `${boundUrl}${query}`;
      const { openUrl, isWildcard } = resolveBrowserOpenUrl(fullBoundUrl);
      const watchNote = values.watch ? ' Watching local files for changes.' : '';
      if (isWildcard) {
        log(`Open ${openUrl} (bound to ${fullBoundUrl} for LAN access) to play.${watchNote} Press Ctrl+C to stop.`);
      } else {
        log(`Open ${fullBoundUrl} to play.${watchNote} Press Ctrl+C to stop.`);
      }
      if (willOpen) {
        void openBrowser(openUrl).then(res => {
          if (!res.opened) {
            const detail = res.reason ? ` (${res.reason})` : '';
            warn(`Could not open browser automatically${detail}. Open ${openUrl} manually.`);
          }
        });
      }
    },
    () => loadScripts(),
    {
      watch: values.watch,
      watchDebounceMs: deps.watchDebounceMs,
      signal: deps.signal,
      onWatchError: message => warn(`Watch reload error: ${message}`),
    },
  );
}
