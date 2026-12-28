/**
 * Which files inside the git directory invalidate repository state (REQ-GIT-011).
 *
 * The list is the specification's, verbatim. Watching the whole of `.git` instead would
 * fire on every object write, which is thousands of events for one fetch.
 */

import { withSlashes } from '../workspace/paths';

/** Exact files. */
export const WATCHED_FILES: readonly string[] = [
  'HEAD',
  'packed-refs',
  'index',
  'MERGE_HEAD',
  'REBASE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
  'logs/HEAD',
  // Remotes live here; adding or removing one changes what Open on Remote can do.
  'config',
];

/**
 * Directories watched recursively.
 *
 * `worktrees` was added for REQ-TW-014, and it had to be: `git worktree add` writes only
 * under `.git/worktrees/<name>` and touches neither HEAD nor the index, so nothing here saw
 * it. The Worktrees view refreshed anyway, because REQ-GIT-037's defect meant *everything*
 * fired constantly — remove that and a worktree added in a terminal would never appear.
 */
// REQ-GIT-050: a reftable repository keeps every ref and reflog under `reftable/` (`tables.list`
// and the tables it names) and leaves `HEAD` a stub, so `refs` alone never sees a ref move there.
export const WATCHED_TREES: readonly string[] = ['refs', 'reftable', 'rebase-merge', 'rebase-apply', 'worktrees'];

/**
 * Whether a change at `path` (inside the git directory) moved a ref: loose refs, `packed-refs`, or
 * (REQ-GIT-050) a reftable repository's `reftable/` tables.
 */
export function movesRefs(path: string, windows?: boolean): boolean {
  return /\/(refs\/|reftable\/|packed-refs$)/.test(withSlashes(path, windows));
}

/** Glob patterns, relative to the git directory, for a filesystem watcher. */
export function watchPatterns(): string[] {
  return [...WATCHED_FILES, ...WATCHED_TREES.map((tree) => `${tree}/**`)];
}

/**
 * Whether a change in the *working tree* should invalidate status (REQ-GIT-014).
 *
 * The git directory is excluded, and so is any nested repository's: a refresh runs
 * `git status`, git writes the index while doing it, and a watcher that saw that would
 * schedule the next refresh from the last one, for ever.
 *
 * Nothing else is excluded here. `files.watcherExclude` is the platform's to apply — a
 * second exclude list maintained beside the user's would be one more thing to disagree
 * with it.
 */
export function invalidatesWorkingTree(path: string, windows?: boolean): boolean {
  return !withSlashes(path, windows).split('/').includes('.git');
}

/**
 * The remote names in a git `config` file: each `[remote "name"]` section.
 *
 * Read from the file rather than with `git remote`, because this runs on every refresh and
 * REQ-PERF-013 holds a refresh to one git process.
 */
export function remotesInConfig(config: string | null): string[] {
  if (!config) return [];
  // Not `\s*` in front: it also reads line breaks, so in a run of empty lines each one would read all the others.
  return [...config.matchAll(/^[\ufeff \t]*\[remote\s+"((?:[^"\\]|\\.)*)"\s*\]/gm)].map((match) => match[1] as string);
}
