#!/usr/bin/env node
/**
 * The previous release's `.vsix`, for the release run's update case (E2E-TW-031).
 *
 *   node tools/previous-release.mjs     prints its path; downloads it first when it is not cached; exit 1 otherwise
 *
 * The previous release is the newest `v<x.y.z>` tag below package.json's version, so a run at a version already
 * released updates from the one before it. Its `.vsix` is the GitHub release's own asset (`gh release download`):
 * the bytes users update from, where a local build of the old tag would need `npm ci` (the network again) and give
 * other bytes. It is kept in `<test cache>/releases/` (tools/test-cache.mjs), so once fetched the case runs offline,
 * in every checkout. No tag, or no download, fails with what is missing named: the case is never skipped quietly.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheRoot } from './test-cache.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const parts = (version) => version.split('.').map(Number);
const below = (a, b) => { for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

/** The newest `v<x.y.z>` of `tags` below `version`, or null. */
export function previousTag(tags, version) {
  const current = parts(version);
  return tags.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag)).map((tag) => ({ tag, version: parts(tag.slice(1)) }))
    .filter((each) => below(each.version, current))
    .sort((a, b) => (below(a.version, b.version) ? 1 : -1))[0]?.tag ?? null;
}

/** `{ tag, file }` of the previous release, `tag` null when there is none; `file` is where its `.vsix` is kept. */
export function previousRelease(root = ROOT, env = process.env) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const tag = previousTag(tags, version);
  const dir = join(cacheRoot(env) ?? join(root, '.vscode-test'), 'releases');
  return { tag, version, file: tag ? join(dir, `gongjubao-${tag.slice(1)}.vsix`) : null };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { tag, version, file } = previousRelease();
  if (!tag) {
    console.error(`✗ no release tag below ${version}: the update case (E2E-TW-031) has no previous release to update from.`);
    process.exit(1);
  }
  if (!existsSync(file)) {
    // Into a folder of its own first, so an interrupted download is never taken for the release.
    mkdirSync(dirname(file), { recursive: true });
    const scratch = mkdtempSync(`${file}.part-`);
    let failed = null;
    try {
      execFileSync('gh', ['release', 'download', tag, '--pattern', `gongjubao-${tag.slice(1)}.vsix`, '--dir', scratch], { stdio: ['ignore', 'inherit', 'inherit'] });
      renameSync(join(scratch, `gongjubao-${tag.slice(1)}.vsix`), file);
    } catch (error) {
      failed = error.status ?? error.code;
    }
    rmSync(scratch, { recursive: true, force: true });
    if (failed !== null) {
      console.error(`✗ \`gh release download ${tag}\` failed (${failed}): no .vsix to update from, so the update case (E2E-TW-031) cannot run. Put ${tag}'s at ${file} to run it offline.`);
      process.exit(1);
    }
  }
  console.log(file);
}
