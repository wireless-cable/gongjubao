#!/usr/bin/env node
/**
 * The previous release's `.vsix`, for the release run's update case (E2E-TW-031).
 *
 *   node tools/previous-release.mjs     prints its path; downloads it first when it is not cached; exit 1 otherwise
 *
 * The previous release is the newest `v<x.y.z>` release below package.json's version in the public repository that
 * package.json's `repository.url` names, so a run at a version already released updates from the one before it. Every
 * `gh` call names that repository (`-R`): from a clone of another repository, a bare `gh` lists that one's releases.
 * Its `.vsix` is the GitHub release's own asset (`gh release download`): the bytes users update from, where a local
 * build of the old tag would need `npm ci` (the network again) and give other bytes. It is kept in
 * `<test cache>/releases/` (tools/test-cache.mjs), so once fetched the case runs offline, in every checkout: when `gh`
 * cannot list the releases, the newest cached `.vsix` below the version is the previous release. No release, or no
 * download, fails with what is missing named: the case is never skipped quietly.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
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

/** `<owner>/<name>` of the GitHub repository `manifest.repository.url` names, or null. */
export function publicRepository(manifest) {
  const url = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
  return /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url ?? '')?.[1] ?? null;
}

const runGh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/**
 * `{ tag, version, repository, file }` of the previous release, `tag` null when there is none; `file` is where its
 * `.vsix` is kept. `gh` runs one gh command and returns its output (a stub in tests).
 */
export function previousRelease(root = ROOT, env = process.env, gh = runGh) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const repository = publicRepository(manifest);
  const dir = join(cacheRoot(env) ?? join(root, '.vscode-test'), 'releases');
  let tags;
  try {
    tags = gh(['release', 'list', '-R', repository, '--exclude-drafts', '--limit', '100', '--json', 'tagName', '--jq', '.[].tagName'])
      .split('\n').filter(Boolean);
  } catch {
    const cached = existsSync(dir) ? readdirSync(dir) : [];
    tags = cached.map((name) => /^gongjubao-(\d+\.\d+\.\d+)\.vsix$/.exec(name)?.[1]).filter(Boolean).map((version) => `v${version}`);
  }
  const tag = previousTag(tags, manifest.version);
  return { tag, version: manifest.version, repository, file: tag ? join(dir, `gongjubao-${tag.slice(1)}.vsix`) : null };
}

/** Downloads the previous release's `.vsix` to `file` unless it is cached; the exit code of `gh` on a failure, else null. */
export function fetchPrevious({ tag, repository, file }, gh = runGh) {
  if (existsSync(file)) return null;
  // Into a folder of its own first, so an interrupted download is never taken for the release.
  mkdirSync(dirname(file), { recursive: true });
  const scratch = mkdtempSync(`${file}.part-`);
  let failed = null;
  try {
    gh(['release', 'download', tag, '-R', repository, '--pattern', `gongjubao-${tag.slice(1)}.vsix`, '--dir', scratch]);
    renameSync(join(scratch, `gongjubao-${tag.slice(1)}.vsix`), file);
  } catch (error) {
    failed = error.status ?? error.code ?? 1;
  }
  rmSync(scratch, { recursive: true, force: true });
  return failed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const previous = previousRelease();
  const { tag, version, repository, file } = previous;
  if (!tag) {
    console.error(`✗ no release of ${repository} below ${version}: the update case (E2E-TW-031) has no previous release to update from.`);
    process.exit(1);
  }
  const failed = fetchPrevious(previous);
  if (failed !== null) {
    console.error(`✗ \`gh release download ${tag} -R ${repository}\` failed (${failed}): no .vsix to update from, so the update case (E2E-TW-031) cannot run. Put ${tag}'s at ${file} to run it offline.`);
    process.exit(1);
  }
  console.log(file);
}
