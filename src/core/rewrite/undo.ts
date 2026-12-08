/**
 * Undo Commit (REQ-RWR-002, REQ-RWR-003).
 *
 * The specification's `Git.Uncommit`: the commit disappears and its changes come back to the working
 * tree. REQ-RWR-002 is specific about where they land — *unstaged*, "so the user decides
 * what to re-include" — which is `--mixed` and not `--soft`. Measured on git 2.55: after
 * `git reset --mixed HEAD^` a modified file reports ` M` with its contents intact, while
 * `--soft` reports `A `/`M ` and hands back a staged change nobody asked to stage.
 *
 * **It applies to the most recent commit only, and that is a measured limit rather than a
 * shortcut.** Returning an *older* commit's changes to the working tree means removing it
 * from history, and replaying its descendants over the gap conflicts whenever they touched
 * the same lines — measured: undoing the middle of three commits to one file left conflict
 * markers on disk. REQ-RWR-002 says the changes MUST NOT be discarded, and an operation that
 * stops half-way through a rebase cannot promise that. Drop Commits and Revert Commit are
 * the operations for an older commit, and `undoRefusal` names them.
 */

import { isProtected } from '../commit/amend';
import { message, type Message } from '../l10n/message';
import { keptRef } from '../repository/kept-refs';
import { notOptions } from '../git/invocation';

interface UndoContext {
  /** The commit the user picked. */
  readonly hash: string;
  readonly abbreviated: string;
  /** HEAD's own hash, so "is this the tip" is answered from data, not from an index. */
  readonly head: string;
  readonly branch: string | null;
  readonly protectedPatterns: readonly string[];
  /** The commit is already on the upstream. */
  readonly pushed: boolean;
  /** How many parents it has. Zero means it is the repository's first commit. */
  readonly parents: number;
}

/**
 * Why Undo Commit is unavailable, or `null` when it is available.
 *
 * REQ-RWR-003 requires more than a refusal: *"the extension MUST say why and MUST suggest
 * Revert Commit instead."* Every branch here therefore names the obstacle and the operation
 * that does work — a disabled control with no route forward is the thing this replaces.
 */
export function undoRefusal(context: UndoContext): Message | null {
  if (context.hash !== context.head) {
    return message('Undo Commit applies to the most recent commit. To remove {0} use Drop'
      + ' Commits, or Revert Commit to undo it with a new commit.', context.abbreviated);
  }
  if (isProtected(context.branch, context.protectedPatterns)) {
    return message('Cannot undo {0}: it is on the protected branch {1}. Use Revert Commit'
      + ' instead, which undoes it with a new commit and rewrites nothing.',
      context.abbreviated, context.branch ?? '');
  }
  if (context.pushed) {
    return message('Cannot undo {0}: it is already on the upstream, and removing it would'
      + ' force everyone who has it to recover. Use Revert Commit instead.',
      context.abbreviated);
  }
  return null;
}

/**
 * REQ-RWR-002: `--mixed` puts the changes back unstaged.
 *
 * The target is `<hash>^` rather than `HEAD~1` so the argument says which commit is being
 * undone rather than counting from wherever HEAD happens to be — the caller has already
 * established that they are the same commit, and a literal target survives a HEAD that moved
 * between the check and the run.
 *
 * A **root commit** has no `^`, and asking for one is fatal: measured,
 * `fatal: ambiguous argument '<sha>^': unknown revision`. There the branch is deleted
 * instead, and it takes two commands — `update-ref -d HEAD` alone leaves every file *staged*
 * (`A  f.txt`, measured), and REQ-RWR-002 requires them unstaged, so a bare `git reset`
 * follows. Returned as a list because that case genuinely is two commands and a caller that
 * ran only the first would leave the repository half-undone.
 */
export function undoArgs(context: Pick<UndoContext, 'hash' | 'parents'>, now = Date.now()): string[][] {
  // Deleting the branch deletes its reflog too, so the
  // commit would be reachable from nothing. A backup ref goes first, and Restore recreates the branch.
  if (context.parents === 0) {
    return [['update-ref', '--end-of-options', undoBackupRef(context.hash, now), context.hash], ['update-ref', '-d', 'HEAD'], ['reset']];
  }
  return [['reset', '--mixed', ...notOptions(`${context.hash}^`), '--']];
}

/** Where an undone root commit is kept, dated so the kept-ref sweep lets it go after 30 days. */
export function undoBackupRef(hash: string, now: number): string {
  return keptRef('undo', now, hash);
}

export function undoNotification(abbreviated: string): Message {
  return message('Undid {0}. Its changes are in the working tree, unstaged.', abbreviated);
}
