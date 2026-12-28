/**
 * Resolving what a `.git` entry actually is (REQ-GIT-003, REQ-GIT-004, REQ-GIT-005).
 *
 * `.git` is a directory in an ordinary clone, but a *file* containing `gitdir: …` in a
 * linked worktree and in a submodule. Both are first-class repositories here, so both
 * have to resolve to a real git directory.
 */

import { rootWithSlashes, withoutEndSlashes } from '../workspace/paths';

export type RepositoryKind = 'ordinary' | 'worktree' | 'submodule' | 'bare';

const POSIX = (path: string) => withoutEndSlashes(rootWithSlashes(path));

/** Join without pulling in `node:path`, so this stays free of platform assumptions. */
export function joinPath(base: string, ...parts: string[]): string {
  let out = POSIX(base);
  for (const part of parts) {
    const clean = POSIX(part);
    if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) out = clean;
    else out = out === '' ? clean : `${out}/${clean}`;
  }
  return out;
}

/** Resolve a relative `gitdir:` target against the directory holding the `.git` file. */
export function resolveGitdirPointer(workingTree: string, pointer: string): string | null {
  // The spaces are cut afterwards: a pattern that also reads them starts again at each character of a long run.
  const written = /^[ \t]*gitdir:(.*)$/m.exec(pointer)?.[1]?.trim();
  if (!written) return null;
  const target = POSIX(written);
  if (target.startsWith('/') || /^[A-Za-z]:/.test(target)) return target;
  return normalise(joinPath(workingTree, target));
}

/** Collapse `.` and `..` segments; the pointer in a worktree is usually relative. */
export function normalise(path: string): string {
  const absolute = path.startsWith('/');
  const drive = /^([A-Za-z]:)/.exec(path)?.[1] ?? '';
  const body = drive ? path.slice(drive.length) : path;
  const out: string[] = [];
  for (const segment of body.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length > 0 && out.at(-1) !== '..') out.pop();
      else if (!absolute && !drive) out.push('..');
      continue;
    }
    out.push(segment);
  }
  const joined = out.join('/');
  if (drive) return `${drive}/${joined}`;
  return absolute ? `/${joined}` : joined;
}

/**
 * A linked worktree's git dir sits under the main repository's `worktrees/` directory;
 * a submodule's sits under `modules/`. That is the only reliable way to tell them apart
 * without reading the parent's configuration.
 */
export function classifyGitDir(gitDir: string): RepositoryKind {
  const path = POSIX(gitDir);
  if (/\/worktrees\/[^/]+$/.test(path)) return 'worktree';
  if (/\/modules\/.+$/.test(path)) return 'submodule';
  return 'ordinary';
}

/** `commondir` points at the shared object database for a linked worktree. */
export function resolveCommonDir(gitDir: string, commonDirFile: string | null): string {
  if (!commonDirFile) return gitDir;
  const target = POSIX(commonDirFile.trim());
  if (target === '') return gitDir;
  if (target.startsWith('/') || /^[A-Za-z]:/.test(target)) return target;
  return normalise(joinPath(gitDir, target));
}

/**
 * The git directory whose refs a fetch or pull in this repository can write, from its `commonDir` with
 * symbolic links resolved (the caller's job: a folder opened through a link has `<link>/.git`, while git writes the real
 * path into a worktree's pointer). Linked worktrees share it with their main checkout; a submodule's
 * (`<store>/modules/…`, nested ones included, also under a superproject worktree's `<store>/worktrees/<name>/modules/…`)
 * is its superproject's, whose on-demand submodule fetch writes the submodule's `refs/remotes/*`. Two fetches with the
 * same key at once fail with `cannot lock ref` (measured, git 2.56), so they run in turn. The drive letter is upper
 * case: VS Code's fsPath lowers it, git writes `C:/`.
 *
 * ponytail: by the path's shape, not by asking git. A store that ends in `/.git` is taken as is; any other with a
 * `/modules/` in it is cut there, so a bare or `--separate-git-dir` repository kept under a folder called `modules`
 * shares a key with its neighbours: a false merge, which only costs parallelism. A non-absorbed submodule (its own
 * `.git` directory) keys as its own store and still races its superproject's on-demand fetch.
 */
export function sharedStore(realCommonDir: string): string {
  const path = POSIX(realCommonDir).replace(/^([a-z]):/, (_, drive: string) => `${drive.toUpperCase()}:`);
  if (path.endsWith('/.git')) return path;
  const at = path.indexOf('/modules/');
  return at < 0 ? path : path.slice(0, at).replace(/\/worktrees\/[^/]+$/, '');
}
