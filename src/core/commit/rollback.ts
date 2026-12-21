/**
 * Discarding local changes (REQ-CMT-060, REQ-CMT-061).
 *
 * The specification's own rationale: this is the most common irreversible data loss in a
 * Git UI. So the confirmation is unconditional, states the count, and — unlike every
 * other warning in this extension — offers no way to stop asking.
 */

import { message, type Message } from '../l10n/message';
import type { ExpectedChange } from '../changes/expected';

import type { ChangeStatus } from '../changes/decoration';

export interface RollbackTarget {
  /** Workspace-relative. */
  path: string;
  status: ChangeStatus;
  /** Repository-relative, as git needs it. */
  repositoryPath: string;
  /**
   * The owning repository's workspace root, when it is not the innermost repository at `path`:
   * a submodule pointer belongs to its host.
   */
  owner?: string;
  /** A submodule pointer: Rollback resets the recorded commit, not the submodule's checkout. */
  pointer?: boolean;
  /**
   * The row's section, when the selection came from one (REQ-CMT-023): an Unstaged row rolls
   * back the working tree to the index and leaves the staged change alone. Absent (an editor's
   * file, no row): both, as before.
   */
  side?: 'staged' | 'unstaged';
  /** A staged rename's old path, repository-relative: rolling the rename back restores it there. */
  originalRepositoryPath?: string;
  /**
   * The Staged row of a file that also has an unstaged change (`MM`): its section is the index,
   * so the index goes back to HEAD and the working tree keeps its change (REQ-CMT-023).
   */
  stagedOnly?: boolean;
  /**
   * The rename's old path is a file on disk again (recreated after `git mv`): rolling the rename
   * back restores it from HEAD over that file, so the confirmation names it.
   */
  originalOnDisk?: boolean;
}

/** What a rollback resets of a tracked file (REQ-CMT-023): the working tree to the index, the index to HEAD, or both. */
const partOf = ({ side, stagedOnly }: RollbackTarget): 'worktree' | 'index' | 'whole' =>
  side === 'unstaged' ? 'worktree' : stagedOnly === true ? 'index' : 'whole';

interface RollbackPlan {
  /** Tracked files whose changes are reverted. */
  revert: RollbackTarget[];
  /** Untracked files, deleted only if the user opts in (REQ-CMT-060). */
  deleteUntracked: RollbackTarget[];
  /** Staged changes that must be unstaged before the working tree can be restored. */
  unstageFirst: RollbackTarget[];
}

/**
 * Split a selection by what rolling it back actually does.
 *
 * An untracked file is not "reverted" — there is nothing to revert to, so the only
 * possible action is deleting it. That is a different and more destructive thing, which
 * is why REQ-CMT-060 makes it a separate opt-in rather than part of the same action.
 */
export function planRollback(targets: readonly RollbackTarget[]): RollbackPlan {
  const revert: RollbackTarget[] = [];
  const deleteUntracked: RollbackTarget[] = [];
  const unstageFirst: RollbackTarget[] = [];

  for (const target of targets) {
    if (target.status === 'unversioned') {
      deleteUntracked.push(target);
      continue;
    }
    if (target.status === 'ignored') continue;

    revert.push(target);
    // An added file has no HEAD version; restoring the working tree needs the index
    // cleared first, or `git restore` has nothing to restore from.
    // A Staged row of an `AM` file is reset by `restore --staged` below, keeping its working tree
    // (`rm --cached` refused it, "staged content different").
    if (target.status === 'added' && target.stagedOnly !== true) unstageFirst.push(target);
  }

  return { revert, deleteUntracked, unstageFirst };
}

/**
 * The confirmation (REQ-CMT-061).
 *
 * States the count, because "discard changes?" without a number is how a user discards
 * forty files believing they discarded one.
 */
export function confirmationMessage(plan: RollbackPlan, deleteUntracked: boolean): Message {
  const parts: Message[] = [];

  // REQ-CMT-023: what is reset, by section, so "cannot be undone" names exactly what goes.
  const worktree = plan.revert.filter((target) => partOf(target) === 'worktree').length;
  const index = plan.revert.filter((target) => partOf(target) === 'index').length;
  const whole = plan.revert.length - worktree - index;
  if (whole > 0) {
    parts.push(message('discard changes to {0} {0,choice,1#file|2#files}', whole));
  }
  if (worktree > 0) {
    parts.push(message('discard the unstaged changes to {0} {0,choice,1#file|2#files}, keeping what is staged', worktree));
  }
  if (index > 0) {
    parts.push(message('reset the staged changes to {0} {0,choice,1#file|2#files} to HEAD, keeping the working tree', index));
  }
  // A rename's old path that is a file on disk again is overwritten by HEAD's.
  const overwritten = plan.revert.filter((target) => target.originalOnDisk === true && partOf(target) === 'whole')
    .map((target) => target.originalRepositoryPath as string);
  if (overwritten.length > 0) {
    parts.push(message('overwrite {0} on disk with the committed version', overwritten));
  }
  if (plan.deleteUntracked.length > 0) {
    parts.push(
      deleteUntracked
        ? message('delete {0} untracked {0,choice,1#file|2#files}', plan.deleteUntracked.length)
        : message('leave {0} untracked {0,choice,1#file|2#files} alone', plan.deleteUntracked.length),
    );
  }

  if (parts.length === 0) return message('Nothing in the selection can be rolled back.');
  // The clauses are a list the adapter joins. Each is a whole phrase a translator can
  // reorder; ", and " is English's way of joining them and not every language's.
  return message('Rollback will {0}. This cannot be undone.', parts);
}

/** The files a confirmation should list, so the user sees what they are losing. */
export function affectedPaths(plan: RollbackPlan, deleteUntracked: boolean): string[] {
  return [
    ...plan.revert.map((target) => target.path),
    // The file the restore would overwrite is listed too.
    ...plan.revert.filter((target) => target.originalOnDisk === true && partOf(target) === 'whole')
      .map((target) => target.originalRepositoryPath as string),
    ...(deleteUntracked ? plan.deleteUntracked.map((target) => target.path) : []),
  ].sort();
}

/** What `rollbackSteps` leaves of the files, for their rows while git works. */
export function rollbackChanges(plan: RollbackPlan, deleteUntracked: boolean): ExpectedChange[] {
  const paths = (kind: ExpectedChange['kind'], targets: readonly RollbackTarget[]): ExpectedChange => ({ kind, paths: targets.map((target) => target.repositoryPath) });
  const added = new Set(plan.unstageFirst);
  const part = (kind: ReturnType<typeof partOf>) => plan.revert.filter((target) => !added.has(target) && partOf(target) === kind);
  return [
    paths('unstage', [...part('index'), ...(deleteUntracked ? [] : plan.unstageFirst)]),
    paths('revert', part('worktree')),
    paths('remove', [...part('whole'), ...(deleteUntracked ? [...plan.unstageFirst, ...plan.deleteUntracked] : [])]),
  ];
}

/**
 * The git invocations, in order.
 *
 * `restore --staged --worktree` puts both sides back to HEAD in one step for a tracked
 * file. An added file is unstaged first, leaving it untracked, and then deleted only if
 * the user asked for that.
 */
export function rollbackSteps(plan: RollbackPlan, deleteUntracked: boolean): string[][] {
  const steps: string[][] = [];

  const tracked = plan.revert.filter((target) => target.status !== 'added' || target.stagedOnly === true);
  // REQ-CMT-023: an Unstaged row's working tree back to the index; the staged change stays.
  const worktreeOnly = tracked.filter((target) => partOf(target) === 'worktree').map((t) => t.repositoryPath);
  if (worktreeOnly.length > 0) steps.push(['restore', '--worktree', '--', ...worktreeOnly]);
  // REQ-CMT-023: the Staged row of an `MM` file, the index back to HEAD and the working tree kept.
  // A rename's old path with it, or `D old` stays staged (`RM`).
  const indexOnly = tracked.filter((target) => partOf(target) === 'index')
    .flatMap((t) => (t.originalRepositoryPath === undefined ? [t.repositoryPath] : [t.repositoryPath, t.originalRepositoryPath]));
  if (indexOnly.length > 0) steps.push(['restore', '--staged', '--', ...indexOnly]);
  // Index and working tree back to HEAD; a rename's old path with it, so `git mv` is undone
  // whole (the new path is not in HEAD and goes, the old one comes back).
  const both = tracked.filter((target) => partOf(target) === 'whole')
    .flatMap((t) => (t.originalRepositoryPath === undefined ? [t.repositoryPath] : [t.repositoryPath, t.originalRepositoryPath]));
  if (both.length > 0) steps.push(['restore', '--staged', '--worktree', '--', ...both]);

  const added = plan.unstageFirst.map((target) => target.repositoryPath);
  if (added.length > 0) steps.push(['rm', '--cached', '-r', '--', ...added]);

  if (deleteUntracked) {
    const untracked = [
      ...plan.deleteUntracked.map((target) => target.repositoryPath),
      ...(added.length > 0 ? added : []),
    ];
    // `clean -f --` with explicit paths, never a bare `clean -fd` over the repository.
    if (untracked.length > 0) steps.push(['clean', '-f', '-q', '--', ...untracked]);
  }

  return steps;
}

