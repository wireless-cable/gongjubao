/**
 * Pull with rebase over several repositories as one run (REQ-SYN-014), the pure half.
 *
 * Before a repository starts, the run records where it is: its branch, its commit, its upstream, a snapshot of its
 * uncommitted work (`git stash create`: index and working tree, no ref, no stash entry) and its stash list. Cancel
 * then puts each repository back from what was recorded, and leaves alone, with the reason, one that is not as the
 * run left it. Nothing is dropped on the way: the new tip and the work found at the Cancel are held by kept refs
 * (`refs/gongjubao/backup/…`) before the branch or the files move.
 */

import { valueRows } from '../git/delimited';
import { isFullOid } from '../git/object-id';
import { message, type Message } from '../l10n/message';

/** A pull that rebases: only that runs as one run; a merge pull never stops in a rebase. */
export function isRebaseRun(args: readonly string[]): boolean {
  return args.includes('--rebase');
}

/** What is read before a repository starts. `stash create` writes the snapshot's objects and no ref. */
export const RECORD_ARGS = {
  ref: ['symbolic-ref', '-q', 'HEAD'],
  head: ['rev-parse', '--verify', '--quiet', 'HEAD'],
  upstream: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
  snapshot: ['stash', 'create'],
  stashes: ['stash', 'list', '-z', '--format=%H%x00%gs'],
} as const;

/** Every untracked path, ignored ones too, a directory git does not track as `dir/` (what `reset --hard` may overwrite). */
export const UNTRACKED_ARGS = ['ls-files', '-o', '--directory', '-z'] as const;

/** Every path `commit` tracks. */
export function trackedArgs(commit: string): string[] {
  return ['ls-tree', '-r', '-z', '--name-only', commit];
}

/** Whether the start snapshot is still in the object store (`gc --prune=now` can take an object no ref holds). */
export function presentArgs(object: string): string[] {
  return ['cat-file', '-e', `${object}^{commit}`];
}

/** Staged text against HEAD, checked for what git calls leftover conflict markers (and whitespace, which is ignored). */
export const MARKER_ARGS = ['diff', '--cached', '--check'] as const;

/** The files `diff --check` names for leftover conflict markers, once each. */
export function markerFiles(checked: string): string[] {
  const files = checked.split('\n').map((line) => /^(.*):\d+: leftover conflict marker$/.exec(line)?.[1]).filter((file): file is string => file !== undefined);
  return [...new Set(files)];
}

/**
 * The untracked paths (`UNTRACKED_ARGS`, NUL-separated) that a reset to a commit tracking `tracked` (`trackedArgs`)
 * would overwrite or delete: the path itself tracked, a directory of it tracked as a file, or files tracked under an
 * untracked directory, a file or link where it tracks a directory. (`read-tree -n -u -m HEAD <old>` also refuses every tracked file with uncommitted changes, which
 * is the work Cancel restores, so it cannot be the check: measured on git 2.56.)
 */
export function overwrittenUntracked(untracked: string, tracked: string, ignoreCase = false): string[] {
  // `core.ignorecase=true` (Windows, macOS): `CASE` and a tracked `Case` are one file to git and to the disk.
  const fold = (path: string): string => (ignoreCase ? path.toLowerCase() : path);
  const paths = new Set(tracked.split('\0').filter((path) => path !== '').map(fold));
  const under = (dir: string): boolean => [...paths].some((path) => path.startsWith(dir));
  const hit = (found: string): boolean => {
    const entry = fold(found);
    if (entry.endsWith('/')) return paths.has(entry.slice(0, -1)) || under(entry);
    // A file or a symbolic link where the old commit has a directory.
    if (paths.has(entry) || under(`${entry}/`)) return true;
    const parts = entry.split('/');
    return parts.slice(1).some((_, index) => paths.has(parts.slice(0, index + 1).join('/')));
  };
  return untracked.split('\0').filter((entry) => entry !== '' && hit(entry));
}

/** Whether names compare without case in this repository. */
export const IGNORECASE_ARGS = ['config', '--type=bool', '--get', 'core.ignorecase'] as const;

/** The entries of `after` that `before` does not have (`RECORD_ARGS.stashes`): the commit and the message of each. */
function addedStashes(before: string, after: string): string[][] {
  const entries = (list: string) => valueRows(list.split('\0'), 2, ([hash = '']) => isFullOid(hash));
  const had = new Set(entries(before).map((entry) => entry.join('\0')));
  return entries(after).filter((entry) => !had.has(entry.join('\0')));
}

/** git's own message of an autostash, whole: a user's stash can end with the same word. */
const AUTOSTASH = 'autostash';

/**
 * Why a stash list (`RECORD_ARGS.stashes`) is not as it was, or null when it is: git's autostash that it could not
 * apply (subject `autostash`), named so it can be applied; otherwise an entry somebody added while the run was open.
 */
export function stashChange(before: string, after: string): Message | null {
  if (before === after) return null;
  const added = addedStashes(before, after);
  const [hash = '', text] = added[0] ?? [];
  if (added.length === 1 && text === AUTOSTASH) {
    return message('git kept its autostash {0}, which it could not apply, in the stash list (git stash apply {0})', hash.slice(0, 12));
  }
  return message(added.length > 0 ? 'a stash entry was added during the pull' : 'a stash entry was removed during the pull');
}

/** git's autostash that one pull left in the stash list (`RECORD_ARGS.stashes` before and after), or null. */
export function strandedAutostash(before: string, after: string): string | null {
  const added = addedStashes(before, after);
  return added.length === 1 && added[0]![1] === AUTOSTASH ? added[0]![0]! : null;
}

/** The working tree's and the index's trees of a snapshot, compared instead of the snapshot (its commit has a time). */
export function treesArgs(snapshot: string): string[] {
  return ['rev-parse', `${snapshot}^{tree}`, `${snapshot}^2^{tree}`];
}

/** A repository's state as the run compares it: `snapshot` '' and `trees` '' when nothing is uncommitted. */
export interface RepositoryMark {
  readonly ref: string | null;
  readonly head: string;
  readonly snapshot: string;
  readonly trees: string;
}

/** Continue is offered only when this is empty: one line per repository that still holds a conflict. */
export function unresolvedRows(rows: readonly { label: string; conflicted: readonly string[] }[]): string[] {
  return rows.filter((row) => row.conflicted.length > 0).map((row) => `${row.label}: ${row.conflicted.join(', ')}`);
}

/**
 * The git steps that put one repository back to `start`, or why it is left alone.
 *
 * `finished`: the head and trees the run saw when the repository's pull ended; `null` after `rebase --abort`, which
 * must have left the branch at `start.head`. `now`: as it is read at the Cancel. `keep`: the objects to hold by kept
 * refs before any step runs (the tip being left, the work found now), so nothing becomes unreachable. The branch moves
 * with a compare-and-swap (`update-ref <ref> <new> <old>`): a move by anything else between the read and the step fails
 * the step instead of being undone.
 */
export function restoreSteps(
  start: RepositoryMark,
  finished: { head: string; trees: string } | null,
  now: RepositoryMark,
): { keep: string[]; steps: string[][] } | { refused: Message } {
  const same = now.head === start.head && now.trees === start.trees;
  if (start.ref === null) return same ? { keep: [], steps: [] } : { refused: message('it was on no branch') };
  if (now.ref !== start.ref) return { refused: message('another branch is checked out ({0})', now.ref ?? 'HEAD') };
  if (finished) {
    if (now.head !== finished.head) return { refused: message('its branch moved after the pull, to {0}', now.head.slice(0, 12)) };
    if (now.trees !== finished.trees) return { refused: message('its files changed after the pull') };
  } else if (now.head !== start.head) {
    return { refused: message('the abort left it at {0}, not where it was', now.head.slice(0, 12)) };
  }
  if (same) return { keep: [], steps: [] };
  const keep: string[] = [];
  const steps: string[][] = [];
  if (now.head !== start.head) {
    keep.push(now.head);
    steps.push(['update-ref', '-m', 'gongjubao: cancel pull', start.ref, start.head, now.head]);
  }
  if (now.snapshot !== '') keep.push(now.snapshot);
  // `--no-recurse-submodules`: with `submodule.recurse=true` a reset also resets every submodule's work.
  steps.push(['reset', '--hard', '-q', '--no-recurse-submodules', start.head]);
  if (start.snapshot !== '') steps.push(['stash', 'apply', '--index', '-q', start.snapshot]);
  return { keep, steps };
}
