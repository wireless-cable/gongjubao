/**
 * Editing a commit message (REQ-RWR-020…023), and the plan shape squash reuses.
 *
 * REQ-RWR-020 splits on where the commit is: `--amend` for HEAD, "a non-interactive rebase"
 * for anything older. The non-interactive rebase is three commands, measured on git 2.55:
 *
 * ```
 * git checkout --detach <commit>
 * git commit --amend --file=- --cleanup=verbatim
 * git rebase --onto HEAD <commit> <branch>
 * ```
 *
 * The third replays every descendant onto the amended commit and **reattaches HEAD to the
 * branch on its own** — no checkout afterwards. Verified against REQ-RWR-020's acceptance
 * directly: rewording the third-from-HEAD commit left every other commit's tree hash
 * byte-identical and only the one subject changed.
 */

import { message, type Message } from '../l10n/message';
import { notOptions } from '../git/invocation';
import type { Restore } from './pivot';

/** One command, and anything it wants on stdin. */
export interface Step {
  readonly args: string[];
  /** Written to the child's stdin — for `--file=-`, which avoids putting a message in argv. */
  readonly stdin?: string;
  /** The behaviour-changing environment (the interactive rebase's sequence and message editors). */
  readonly env?: Readonly<Record<string, string>>;
  /** A stop on conflicts is said by the Changes header and its Conflicts section, not by git's line in a toast. */
  readonly quietOnConflict?: boolean;
}

export interface RewritePlan {
  readonly steps: readonly Step[];
  /**
   * What to run if a step fails part-way.
   *
   * The detached plan leaves HEAD off its branch between steps two and three, so a failure
   * there strands the user somewhere they did not ask to be. These commands are expected to
   * fail harmlessly when there is nothing to undo, and the caller ignores their exit codes
   * for that reason.
   */
  readonly recovery: readonly string[][];
  /**
   * The branch to be on again after a failure, checked out **without** `--force` and only
   * if HEAD is detached then. `checkout --force <branch>` in `recovery` would wipe
   * the user's uncommitted work (and a restored autostash) whenever a step failed.
   */
  readonly returnTo?: string;
  /**
   * Run after `recovery` only while HEAD is still off the branch (detached, or on
   * `restore.orphan`) and no rebase is in progress, before the way back to `returnTo`. A partial plan that failed
   * between its pivot and its replay (a `clean` that could not remove a file) left the index and the working tree half
   * rewritten, and the checkout of the branch refused over them ("Aborting"), stranding HEAD at the commit's parent.
   * It puts back the commit the plan started from, writing only the plan's own paths, and only once `execute` has
   * found nothing else changed (`pivotRestore`).
   */
  readonly restore?: Restore;
}

export interface RewordContext {
  readonly hash: string;
  readonly abbreviated: string;
  readonly head: string;
  /** `null` when HEAD is detached, which leaves no branch to replay onto. */
  readonly branch: string | null;
  readonly protectedPatterns: readonly string[];
  readonly parents: number;
}

/**
 * REQ-RWR-021's verified phrasing.
 *
 * The specification's own: *"Cannot edit selected commit(s): commit {1} was pushed to protected
 * branch '{2}'"*. Quoted rather than paraphrased, because a user who has met this message in
 * the reference implementation should recognise it here.
 */
export const protectedRewordRefusal = (abbreviated: string, branch: string): Message =>
  // "commit(s)" is the specification's own, quoted verbatim under REQ-RWR-021 — and it is the shape
  // REQ-A11Y-021 forbids. The quotation wins: the sentence names one specific commit, so
  // the parenthetical is the specification's phrasing rather than a count this code knows, and
  // "correcting" it to a choice form would invent a string neither tool has verified.
  message("Cannot edit selected commit(s): commit {0} was pushed to protected branch '{1}'",
    abbreviated, branch);

/** REQ-RWR-023's verified dialog. */
export const INITIAL_COMMIT_TITLE = 'Editing Initial Commit';
export const INITIAL_COMMIT_PROMPT = 'Are you sure you want to edit the initial commit?';

/** There is no branch to replay descendants onto when HEAD is not on one. */
export const DETACHED_REFUSAL: Message = message('Editing an earlier commit replays the'
  + ' commits after it onto a branch, and HEAD is detached. Check out a branch first.');

/**
 * REQ-RWR-022: the reword is undoable, and the notification says so.
 *
 * The prior SHA is what makes Undo possible; `Edit again` reopens the same commit, which is
 * the one that has just moved, so the caller passes the *new* hash for that action.
 */
export const REWORD_UNDO = 'Undo';
export const REWORD_EDIT_AGAIN = 'Edit again';

export function rewordNotification(abbreviated: string): Message {
  return message('Edited the message of {0}.', abbreviated);
}

/** Why the reword cannot run, or `null`. */
export function rewordRefusal(context: RewordContext, isProtectedBranch: boolean): Message | null {
  if (isProtectedBranch && context.branch !== null) {
    return protectedRewordRefusal(context.abbreviated, context.branch);
  }
  if (context.hash !== context.head && context.branch === null) return DETACHED_REFUSAL;
  return null;
}

/**
 * The commands that reword a commit.
 *
 * `--file=-` rather than `-m`: a commit message is arbitrary user text, and putting it in
 * argv means every character of it is subject to whatever the platform does to argv.
 * `--cleanup=verbatim` because the user has just finished editing this message — measured,
 * it preserves `#` lines and trailing whitespace, and the default `whitespace` mode does
 * not strip `#` lines either, so verbatim is the honest description of what happens.
 */
/**
 * The replay every pivoting rewrite ends with: the commits after `after` onto HEAD, and `branch` moved there.
 *
 * `--no-update-refs` when git knows it (2.38): with `rebase.updateRefs` the replay also moved another branch pointing
 * into the replayed commits (folding B and C of `A-B-C-D-E` moved a branch at D),
 * which a rewrite of this branch must not do. Drop and Modify build their own rebase with the same flag.
 *
 * `--no-autostash`, as Drop's and Modify's: with `rebase.autoStash` a tree left dirty before
 * the replay (a pre-commit hook that rewrites a file) was stashed by git, and its apply could end the replay
 * "finished" with `UU` and a stray `autostash` entry. Without it git refuses the dirty tree before replaying anything,
 * whatever the user's config says, and the plan's recovery puts the branch back.
 */
export function replayArgs(after: string, branch: string, updateRefsKnown = false): string[] {
  return ['rebase', '--no-autostash', ...(updateRefsKnown ? ['--no-update-refs'] : []), '--onto', 'HEAD', '--end-of-options', after, branch];
}

export function rewordPlan(context: RewordContext, message: string, updateRefsKnown = false): RewritePlan {
  if (context.hash === context.head) {
    return {
      // `--only`: the message alone; changes already staged stay staged and out of the commit.
      steps: [{ args: ['commit', '--amend', '--only', '--file=-', '--cleanup=verbatim'], stdin: message }],
      recovery: [],
    };
  }

  const branch = context.branch as string;
  return {
    steps: [
      { args: ['checkout', '--no-overwrite-ignore', '--detach', ...notOptions(context.hash), '--'] },
      { args: ['commit', '--amend', '--only', '--file=-', '--cleanup=verbatim'], stdin: message },
      { args: replayArgs(context.hash, branch, updateRefsKnown) },
    ],
    recovery: [['rebase', '--abort']],
    returnTo: branch,
  };
}


/** The message as it stands, so Undo has something to restore and the editor something to open. */
export function messageArgs(hash: string): string[] {
  return ['log', '-1', '--format=%B', '--end-of-options', hash];
}
