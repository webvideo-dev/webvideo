import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runPlayCli } from '../../dist/play.js';

export function listen(server) {
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveListen(server.address().port));
  });
}

let cachedScripts;
function loadPackagedScripts() {
  if (!cachedScripts) {
    cachedScripts = {
      player: readFileSync(resolve('packages/player/player.js'), 'utf8'),
      embed: readFileSync(resolve('packages/player/embed.js'), 'utf8'),
    };
  }
  return cachedScripts;
}

export async function startPlayCli(target) {
  const ac = new AbortController();
  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });

  const serverPromise = runPlayCli([target, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    loadScripts: loadPackagedScripts,
    log: line => {
      const m = line.match(/Open (http:\/\/[^\s]+) to play/);
      if (m) resolveReady(m[1]);
    },
    warn: () => {},
    signal: ac.signal,
  }).catch(err => {
    rejectReady(err);
  });

  const url = await readyPromise;
  return {
    url,
    stop: async () => {
      ac.abort();
      await serverPromise;
    },
  };
}
