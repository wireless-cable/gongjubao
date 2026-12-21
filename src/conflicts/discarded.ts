import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type * as vscode from 'vscode';
import type { GitExecutor } from '../git/executor';
import { nulPaths, printable } from '../core/git/delimited';
import { keepBlobs, keepCopies } from './operations';

/** What an Abort or Skip discards (`discardedBy`). */
export interface Discarded {
  readonly files: readonly string[];
  /** Those of `files` that are regular files on disk: `keepDiscarded` copies them. */
  readonly copied: readonly string[];
  /** Those of `files` with something on disk that cannot be copied: a link, a folder, a name that is not UTF-8. */
  readonly uncopied: readonly string[];
  /** Files with one version staged and another on disk, where git discards both. */
  readonly twice: ReadonlySet<string>;
  /** Those of `files` that git ignores and an abort writes over. */
  readonly ignored: readonly string[];
}

/**
 * What is at `path`: a regular file, nothing, or something that cannot be copied. A file below a
 * symbolic link or inside another repository is not this repository's, whatever the name says. A name
 * git gave that is not UTF-8 was decoded with U+FFFD and finds nothing on disk.
 */
function onDisk(cwd: string, path: string): 'file' | 'gone' | 'other' {
  const parts = path.split('/');
  try {
    for (let depth = 1; depth < parts.length; depth += 1) {
      const parent = join(cwd, ...parts.slice(0, depth));
      if (lstatSync(parent).isSymbolicLink() || existsSync(join(parent, '.git'))) return 'other';
    }
    return lstatSync(join(cwd, path)).isFile() ? 'file' : 'other';
  } catch {
    return path.includes('\ufffd') ? 'other' : 'gone';
  }
}

/** Which of `paths` git ignores; null when git could not say. */
async function ignoredAmong(git: GitExecutor, cwd: string, paths: readonly string[]): Promise<string[] | null> {
  if (paths.length === 0) return [];
  // `check-ignore` refuses the literal-pathspec mode the executor sets; `./` keeps a name that starts with `:` a name.
  const result = await git.records(['check-ignore', '-z', '--stdin'],
    { cwd, stdin: paths.map((path) => `./${path}\0`).join(''), env: { GIT_LITERAL_PATHSPECS: '0' } });
  // Exit 1: none of them.
  return result.exitCode === 0 || result.exitCode === 1 ? result.records.filter(Boolean).map((path) => path.slice(2)) : null;
}

/** The paths `git diff` lists for `args`; null when it fails. `--`: a file can be named like the revision before it. */
async function changed(git: GitExecutor, cwd: string, args: readonly string[]): Promise<string[] | null> {
  const listed = await git.textOrNull(['diff', '--name-only', '--no-renames', '-z', ...args, '--'], { cwd });
  return listed === null ? null : nulPaths(listed);
}

/**
 * The files whose changes an Abort or Skip discards, as measured on git 2.56; null when they cannot be read.
 *
 * - A merge, cherry-pick or revert runs `reset --merge`, which resets the conflicted files and those
 *   staged (the operation stages what it merged cleanly, and a resolution is staged by hand); an
 *   unstaged edit to another file is kept, or makes git refuse, so it is not listed
 *   (`HEAD..MERGE_HEAD` would name files only our side changed).
 * - A rebase (`hard`), with either backend, runs `reset --hard`: each edit to a tracked file goes, and
 *   where a file has one version staged and another on disk, both go. A submodule's own changes stay.
 * - `back`, the commit an abort goes back to: git writes over an ignored file where it has a
 *   tracked one, without a word. An untracked file that is not ignored makes git refuse.
 */
export async function discardedBy(git: GitExecutor, cwd: string, hard: boolean, back?: string): Promise<Discarded | null> {
  const names = (...args: string[]) => changed(git, cwd, args);
  const dirty = await names('HEAD');
  const conflicted = await names('--diff-filter=U');
  const staged = await names('--cached', 'HEAD');
  const unstaged = hard ? await names('--ignore-submodules=all') : [];
  const replaced = back === undefined ? [] : await names('--cached', '--diff-filter=D', back);
  const ignored = replaced === null ? null : await ignoredAmong(git, cwd, replaced.filter((path) => onDisk(cwd, path) === 'file'));
  if (dirty === null || conflicted === null || staged === null || unstaged === null || ignored === null) return null;
  const ours = new Set([...conflicted, ...staged, ...unstaged]);
  const unmerged = new Set(conflicted);
  const inIndex = new Set(staged);
  const twice = new Set(unstaged.filter((path) => inIndex.has(path) && !unmerged.has(path)));
  const files = [...new Set([...dirty.filter((path) => ours.has(path)), ...twice, ...ignored])];
  return sorted(cwd, files, twice, ignored);
}

function sorted(cwd: string, files: readonly string[], twice: ReadonlySet<string>, ignored: readonly string[]): Discarded {
  const at = new Map(files.map((path) => [path, onDisk(cwd, path)]));
  return { files, twice, ignored, copied: files.filter((path) => at.get(path) === 'file'), uncopied: files.filter((path) => at.get(path) === 'other') };
}

/** The tree git wrote last when it merged, conflict markers included (`AUTO_MERGE`, either rebase backend; measured on git 2.56), or null. */
export async function autoMerge(git: GitExecutor, cwd: string): Promise<string | null> {
  return (await git.textOrNull(['rev-parse', '--verify', '-q', '--end-of-options', 'AUTO_MERGE^{tree}'], { cwd }))?.trim() || null;
}

/**
 * `found` without the files that are as git left them at the stop. `atStop` is `autoMerge` read when it
 * stopped. All of `found` when there was none, or when it is another tree now: a `stash pop` or a
 * `cherry-pick -n` writes it again, with the user's staged edits in it.
 */
export async function editedSinceStop(git: GitExecutor, cwd: string, found: Discarded, atStop: string | null): Promise<Discarded> {
  if (atStop === null || (await autoMerge(git, cwd)) !== atStop) return found;
  const edited = await changed(git, cwd, ['--ignore-submodules=all', atStop]);
  if (edited === null) return found;
  const theirs = new Set([...edited, ...found.twice, ...found.ignored]);
  return sorted(cwd, found.files.filter((path) => theirs.has(path)), found.twice, found.ignored);
}

/**
 * Keep what `discardedBy` found, each held by a ref: the files on disk, and the staged version of
 * those in `twice`. Null when all is held, else the name at which it failed; the caller then does nothing.
 */
export async function keepDiscarded(git: GitExecutor, cwd: string, found: Discarded, before: string, output: vscode.LogOutputChannel): Promise<string | null> {
  const failedAt = await keepCopies(git, cwd, found.copied, before, output);
  if (failedAt !== null) return printable(failedAt);
  if (found.twice.size > 0) {
    // `:<modes> <ids> <status>` and the path, each ended by NUL; the second id is the index's.
    const raw = nulPaths(await git.textOrNull(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', 'HEAD', '--'], { cwd }) ?? '');
    const versions = raw.flatMap((path, index) => (index % 2 === 1 && found.twice.has(path)
      ? [{ blob: raw[index - 1]?.split(' ')[3] ?? '', what: `${before}: the staged version of ${path} is blob` }] : []));
    if (versions.length !== found.twice.size || !(await keepBlobs(git, cwd, versions, output))) return [...found.twice].slice(0, 20).map(printable).join(', ');
  }
  for (const path of found.uncopied) output.warn(`${before}: no copy of ${printable(path)} (not a regular file, or its name is not UTF-8).`);
  return null;
}
