/**
 * Modify Commit… (REQ-RWR-005; DESIGN.md §11.8): the words, and the one change made to git's
 * own rebase plan. The flow is the adapter's (`RewriteOperations.modifyCommit`, `amendModify`).
 */

import { message, type Message } from '../l10n/message';
import type { TodoRow } from './todo';

/** In prose (the progress, the done notification, a refusal), without the menu's ellipsis, as Undo and Edit Message. */
export const MODIFY_TITLE = 'Modify Commit';

/**
 * git's plan for `rebase -i <commit>^` with its first row, the commit itself, turned to `edit`; null if it is not
 * first, or if any later row is not a plain `pick` (`rebase.autoSquash` would fold a later `fixup!`
 * into the amended commit on Continue; `modifyRebaseArgs` already turns it off, this is the second line).
 */
export function editFirst(rows: readonly TodoRow[], commit: string): TodoRow[] | null {
  const first = rows[0];
  if (!first || first.action !== 'pick' || first.hash === null || !commit.startsWith(first.hash)) return null;
  if (rows.slice(1).some((row) => row.action !== 'pick')) return null;
  return [{ ...first, action: 'edit' }, ...rows.slice(1)];
}

/**
 * The Modify's rebase, for the plan capture and the run alike: `--no-autosquash` (`rebase.autoSquash`
 * reorders and folds `fixup!` rows), `--no-autostash` (git's autostash puts the staging back unstaged; a dirty
 * tree is the guard's, which offers Stash and Continue), `--no-update-refs` where git has it (2.38:
 * `rebase.updateRefs` moves other branches).
 */
export function modifyRebaseArgs(parent: string, updateRefsKnown: boolean): string[] {
  return ['rebase', '-i', '--no-autosquash', '--no-autostash', ...(updateRefsKnown ? ['--no-update-refs'] : []), '--end-of-options', parent];
}

/**
 * Amend's commit, the author and date of the modified commit kept. `date` is git's raw `<seconds> <zone>`; without
 * `@` git reads a number below 100000000 (1973) as something else and gives "now", and refuses one past 2100.
 */
export function amendCommitArgs(name: string, email: string, date: string, signOff: boolean): string[] {
  return ['commit', '--quiet', '--cleanup=whitespace', '-F', '-', `--author=${name} <${email}>`, `--date=@${date}`, ...(signOff ? ['--signoff'] : [])];
}

/** `git ls-files --stage -z -- <paths>`: the paths that are submodules (mode 160000), which a stash cannot set aside. */
export function submodulePaths(stage: string): string[] {
  return stage.split('\0').filter((entry) => entry.startsWith('160000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1));
}

/**
 * Of `unstagedPaths(status)`, a submodule (`gitlinks`, from `submodulePaths`) whose
 * own content or unstaged pointer moved (` M`) stays where it is: git commits the amend and replays over it, leaving
 * it as it was (measured, 2.25-2.56); so does one whose directory was removed (` D`: commit and
 * replay end with the same ` D`, 2.25-2.56). Any other unstaged change of a
 * submodule (a file put in its place, a typechange) is `submodules`, which Amend refuses. An untracked repository
 * (`?? sub/`: with `--untracked-files=all` only a directory git does not go into ends in `/`, as a submodule's that
 * the parent does not have yet, when the modified commit is older than its addition) is neither: a stash leaves it
 * where it is and made an empty entry for it, after asking. The rest is `loose`.
 */
export function amendLeftovers(status: string, gitlinks: readonly string[]): { loose: string[]; submodules: string[] } {
  const loose: string[] = [];
  const submodules: string[] = [];
  const fields = status.split('\0');
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index] as string;
    if (field.length < 4) continue;
    const [x, y] = [field[0], field[1]];
    if (x === 'R' || x === 'C') index++;
    if (y === ' ' && x !== '?') continue;
    const path = field.slice(3);
    if (x === '?' && path.endsWith('/')) continue;
    if (!gitlinks.includes(path)) loose.push(path);
    else if (y !== 'M' && y !== 'D') submodules.push(path);
  }
  return { loose, submodules };
}

export const submoduleLeftover = (paths: readonly string[]): Message =>
  message('Amend was not run: {1} {0,choice,1#is a submodule|2#are submodules} with changes, which cannot be set aside while the later commits are replayed. Commit or discard them inside the submodule first.', paths.length, paths.join(', '));

/** A commit command other than Amend while a Modify waits. */
export const modifyWaits = (commit: string): Message =>
  message('A Modify of {0} waits for Amend: Amend in the commit message view runs it, and Abort in Changes undoes it.', commit);

export const modifyRoot = (): Message =>
  message('Modify Commit cannot change the first commit in the repository, which has no parent to go back to.');

/** Amend while HEAD is no longer the commit's parent: a commit was made, or HEAD moved, since Modify began. */
export const headMoved = (commit: string, parent: string): Message =>
  message('Amend was not run: HEAD is no longer {1}, the parent of {0}, so a commit was made or HEAD moved since Modify began. Abort the Modify from the header in Changes, or put HEAD back on {1}.', commit, parent);

export const nothingStaged = (commit: string): Message => message('Nothing is staged. Drop {0} instead?', commit);

/** The modal's text and detail. */
export function unstagedPrompt(files: readonly string[], later: number): { text: Message; detail: Message } {
  const named = files.length > 3 ? message('{0} and {1} more', files.slice(0, 3).join(', '), files.length - 3)
    : files.length === 1 ? message('{0}', files[0] as string)
      : message('{0} and {1}', files.slice(0, -1).join(', '), files[files.length - 1] as string);
  return {
    text: message('{0} {0,choice,1#file has|2#files have} changes that are not staged: {1}.', files.length, named),
    detail: later === 0
      ? message('They are not part of the amended commit. GongJuBao sets them aside while the commit is amended, then puts them back as uncommitted changes.')
      : message('They are not part of the amended commit. GongJuBao sets them aside while the {0} later {0,choice,1#commit is|2#commits are} replayed, then puts them back as uncommitted changes.', later),
  };
}

export const emptyMessage = (): Message => message('Amend was not run: the commit message is empty.');

/** The done notification. */
export function modifyDone(commit: string, later: number, dropped: boolean): Message {
  if (dropped) {
    return later === 0 ? message('Dropped {0}.', commit)
      : message('Dropped {0} and replayed {1} later {1,choice,1#commit|2#commits}.', commit, later);
  }
  return later === 0 ? message('Modified {0}.', commit)
    : message('Modified {0} and replayed {1} later {1,choice,1#commit|2#commits}.', commit, later);
}

/**
 * `git status --porcelain -z --untracked-files=all`: the paths a commit leaves behind, changed in the working tree
 * but not staged, or untracked. A rename's second, old path is skipped.
 */
export function unstagedPaths(status: string): string[] {
  const fields = status.split('\0');
  const paths: string[] = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index] as string;
    if (field.length < 4) continue;
    const [x, y] = [field[0], field[1]];
    if (x === 'R' || x === 'C') index++;
    if (y !== ' ' || x === '?') paths.push(field.slice(3));
  }
  return paths;
}
