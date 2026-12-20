import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const target = process.argv[2];
if (!target) {
  console.error('Usage: node scripts/release.mjs <patch|minor|major|x.y.z>');
  process.exit(1);
}

const pkgPath = join(root, 'package.json');
const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
const [maj, min, pat] = pkg.version.split('.').map(Number);

let nextVersion;
if (target === 'patch') nextVersion = `${maj}.${min}.${pat + 1}`;
else if (target === 'minor') nextVersion = `${maj}.${min + 1}.0`;
else if (target === 'major') nextVersion = `${maj + 1}.0.0`;
else if (/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(target)) nextVersion = target;
else {
  console.error(`Invalid bump/version: ${target}`);
  process.exit(1);
}

for (const rel of ['package.json', 'packages/player/package.json', 'packages/play/package.json', 'packages/export/package.json']) {
  const file = join(root, rel);
  const data = JSON.parse(await readFile(file, 'utf8'));
  data.version = nextVersion;
  await writeFile(file, JSON.stringify(data, null, 2) + '\n');
}

function collectReleaseNotes() {
  let range = 'HEAD';
  try {
    const lastTag = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (lastTag) range = `${lastTag}..HEAD`;
  } catch {
    // No prior v* tag; include all commits on HEAD.
  }
  const raw = execFileSync('git', ['log', range, '--no-merges', '--pretty=format:%s'], {
    cwd: root,
    encoding: 'utf8',
  });
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !/^Release WebVideo v/i.test(line))
    .map(line => `- ${line}`);
}

const changelogPath = join(root, 'CHANGELOG.md');
const changelog = await readFile(changelogPath, 'utf8');
if (!new RegExp(`^## ${nextVersion.replaceAll('.', '\\.')}\\b`, 'm').test(changelog)) {
  const notes = collectReleaseNotes();
  if (notes.length > 0) {
    let stripped = changelog;
    const unreleasedIdx = stripped.search(/^## Unreleased\b/m);
    if (unreleasedIdx !== -1) {
      const afterUnreleased = stripped.slice(unreleasedIdx + '## Unreleased'.length);
      const nextRel = afterUnreleased.search(/\r?\n## /);
      stripped = nextRel === -1
        ? stripped.slice(0, unreleasedIdx)
        : stripped.slice(0, unreleasedIdx) + afterUnreleased.slice(nextRel).replace(/^\r?\n+/, '');
    }
    const firstSectionIdx = stripped.search(/^## /m);
    const header = (firstSectionIdx === -1 ? stripped : stripped.slice(0, firstSectionIdx)).trimEnd();
    const rest = firstSectionIdx === -1 ? '' : stripped.slice(firstSectionIdx).replace(/^\r?\n+/, '');
    const suffix = rest.length > 0 ? `\n\n${rest}` : '\n';
    await writeFile(changelogPath, `${header}\n\n## ${nextVersion}\n\n${notes.join('\n')}${suffix}`);
  }
}

console.log(nextVersion);
