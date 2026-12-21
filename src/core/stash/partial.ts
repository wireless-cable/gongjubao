/**
 * Apply Selected Files (REQ-SHV-011): some files of a stash, merged into the working tree by git itself. Pure.
 *
 * git has no partial `stash apply`. So git is given a smaller stash: a commit of the stash's base with the selected paths
 * alone, and on it the stash with the selected paths alone. `git stash apply` merges that, in an index of its own that
 * holds the selected paths as they are on disk. What that index does not name, git does not know, so every other file
 * stays as it is, staged or not. One exception: git can overwrite an ignored file named `<file>~Stashed changes`, the
 * name it gives the stashed version where a file cannot hold both. Local changes in the selected files are the merge's
 * *ours*, so they are merged, not refused.
 */

import type { StashFile } from './files';

/** Every path a selection takes: a renamed file is its old path too. */
export function pathsOf(files: readonly StashFile[]): string[] {
  return [...new Set(files.flatMap((file) => [file.path, ...(file.status === 'renamed' && file.originalPath !== undefined ? [file.originalPath] : [])]))].sort();
}

export const partialTreeArgs = (tree: string): string[] => ['ls-tree', '-r', '-z', '--full-tree', '--end-of-options', tree, '--'];

/**
 * The entries of `ls-tree -z`, which `update-index --index-info` takes as they are, for exactly these paths: a path that
 * is a folder in this tree lists the folder's files too.
 */
export function entriesAt(listed: string, paths: ReadonlySet<string>): string[] {
  return listed.split('\0').filter((entry) => paths.has(entry.slice(entry.indexOf('\t') + 1)));
}

export const isSubmodule = (entry: string): boolean => entry.startsWith('160000 ');
export const pathOf = (entry: string): string => entry.slice(entry.indexOf('\t') + 1);
/** NUL-terminated lines, for `-z --index-info` and `-z --stdin`. */
export const lines = (entries: readonly string[]): string => entries.map((entry) => `${entry}\0`).join('');

/** Before each command on an index of its own: a split index would leave its shared half in the repository. */
export const OWN_INDEX: readonly string[] = ['-c', 'core.splitIndex=false'];
export const INDEX_INFO: readonly string[] = ['update-index', '-z', '--index-info'];
/** The files as they are on disk, a missing one taken out. */
export const FROM_DISK: readonly string[] = ['update-index', '-z', '--add', '--remove', '--stdin'];
export const indexedArgs: readonly string[] = ['ls-files', '-s', '-v', '-z', '--'];
export const IN_INDEX: readonly string[] = ['ls-files', '-s', '-z'];

/** `skipped`: not checked out (`skip-worktree`). `hidden`: that, or `assume-unchanged`: git does not look at the file. */
export interface Indexed { path: string; stage: string; entry: string; skipped: boolean; hidden: boolean }

/** `ls-files -s -v -z`: each entry without its tag, and what the tag says. */
export function parseIndexed(listed: string): Indexed[] {
  return listed.split('\0').filter(Boolean).map((line) => {
    const entry = line.slice(2);
    return { path: pathOf(entry), stage: entry.slice(0, entry.indexOf('\t')).split(' ')[2] ?? '0', entry, skipped: /^[Ss]/.test(line), hidden: /^[Sa-z]/.test(line) };
  });
}

/** A commit of `tree`, on `parents`. Nobody's name is in it: no ref holds it, and no list shows it. */
export const commitTreeArgs = (tree: string, parents: readonly string[], what: string): string[] =>
  ['commit-tree', ...parents.flatMap((parent) => ['-p', parent]), '-m', what, tree];
export const COMMIT_IDENTITY: Readonly<Record<string, string>> = {
  GIT_AUTHOR_NAME: 'gongjubao', GIT_AUTHOR_EMAIL: 'noreply@localhost', GIT_COMMITTER_NAME: 'gongjubao', GIT_COMMITTER_EMAIL: 'noreply@localhost',
};

/**
 * The smaller stash, applied. Off: the sparse rules, which would leave a selected file unwritten; renames of whole
 * folders, which could move a file that was not asked about; the file system monitor, which knows the real index only;
 * recorded resolutions, with which git resolves a conflict in the file and still exits as if it had failed.
 */
export const partialApplyArgs = (commit: string): string[] => [
  ...OWN_INDEX, '-c', 'core.sparseCheckout=false', '-c', 'merge.directoryRenames=false', '-c', 'core.fsmonitor=false', '-c', 'rerere.enabled=false',
  'stash', 'apply', '--quiet', '--end-of-options', commit,
];

const entriesOf = (listed: string): string[] => listed.split('\0').filter(Boolean);
const isConflict = (entry: string): boolean => !/^\d+ [0-9a-f]+ 0\t/.test(entry);

/** The paths that two lists of `ls-files -s -z` do not have the same. */
export function changedPaths(before: string, after: string): string[] {
  const [old, now] = [new Set(entriesOf(before)), new Set(entriesOf(after))];
  return [...new Set([...[...old].filter((entry) => !now.has(entry)), ...[...now].filter((entry) => !old.has(entry))].map(pathOf))].sort();
}

export const conflictsIn = (listed: string): string[] => [...new Set(entriesOf(listed).filter(isConflict).map(pathOf))];

/**
 * What the real index takes after the merge. A conflicted path takes the merge's stages, so it shows as every conflict
 * does. A file that the stash adds and that was not on disk is added, as `git stash apply` adds it. `shown`, the index's own
 * entries of changed files that git was told not to look at, go in as they are: that takes the mark off, so the change
 * shows. Nothing else: a merged change stays unstaged.
 */
export function indexUpdate(input: { merged: string; objectId: number; added: ReadonlySet<string>; shown: readonly string[] }): { conflicts: string[]; stdin: string } {
  const entries = entriesOf(input.merged);
  const conflicts = conflictsIn(input.merged);
  const added = entries.filter((entry) => !isConflict(entry) && input.added.has(pathOf(entry)));
  const shown = input.shown.filter((entry) => !conflicts.includes(pathOf(entry)));
  // Mode 0 takes the path out first: the entry at stage 0 and the stages cannot stand side by side.
  return { conflicts, stdin: lines([...conflicts.map((path) => `0 ${'0'.repeat(input.objectId)}\t${path}`), ...entries.filter(isConflict), ...added, ...shown]) };
}
