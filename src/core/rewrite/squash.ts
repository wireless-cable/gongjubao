/**
 * Squash, Fixup and Squash Into (REQ-RWR-030, REQ-RWR-031).
 *
 * The three differ only in which messages survive, which is why the message composition is
 * the part with its own unit test in the requirement (`UT-RWR-030`):
 *
 * | operation | resulting message |
 * |---|---|
 * | Squash Commits… | every constituent message, editable before it is used |
 * | Fixup… | the target's message alone; the folded ones are discarded |
 * | Squash Into… | both messages, folded into a chosen earlier commit |
 *
 * The mechanic is `reword`'s: detach, rebuild, replay. `git reset --soft <oldest>^` collapses
 * the run into the index, one commit records it, and `git rebase --onto HEAD <newest>
 * <branch>` replays the rest. Measured on git 2.55, including that HEAD comes back to the
 * branch by itself.
 */

import { notInCurrentBranch, hasParents } from './guard';
import { replayArgs, type RewritePlan } from './reword';
import { pivotCleanup, pivotRecovery, pivotSteps } from './pivot';
import { message, type Message } from '../l10n/message';

/** REQ-RWR-030's verified prompt. */
export const SQUASH_MESSAGE_PROMPT = 'Edit message for squashed commit';

export interface CommitSummary {
  readonly hash: string;
  readonly abbreviated: string;
  readonly message: string;
  readonly parents: number;
  readonly onCurrentBranch: boolean;
}

/**
 * REQ-RWR-030: the combined message is *pre-filled with all the constituent messages*.
 *
 * Oldest first, because that is the order they were written in and the order the resulting
 * commit represents. A blank line between them so the first subject stays a subject — joining
 * them with a single newline would bury every message after the first inside the body of the
 * one before it.
 */
export function combinedMessage(commits: readonly CommitSummary[]): string {
  return commits
    .map((commit) => commit.message.trim())
    .filter((message) => message !== '')
    .join('\n\n');
}

/** REQ-RWR-030: fixup keeps the target's message and discards the rest. */
export function fixupMessage(target: CommitSummary): string {
  return target.message.trim();
}

/** REQ-RWR-030: Squash Into keeps both — the target's first, since it is the older. */
export function squashIntoMessage(target: CommitSummary, folded: readonly CommitSummary[]): string {
  return combinedMessage([target, ...folded]);
}

/**
 * REQ-RWR-031, and its verified strings.
 *
 * *"reporting the specific failing commit"* is the requirement, so this returns the first
 * offending commit's message rather than a count — "3 commits are invalid" tells the user
 * nothing they can act on. The phrasings come from `guard.ts` rather than being written
 * again here, so the menu tooltip and this validation cannot drift apart.
 */
export function validateSelection(
  commits: readonly CommitSummary[],
  branch: string | null,
): Message | null {
  // The specification's wording for the case where there is no branch to work on at all.
  if (branch === null) {
    return message('Could not find HEAD branch in repository which contains selected commit(s)');
  }
  if (commits.length === 0) return message('Select the commits to combine');

  for (const commit of commits) {
    if (!commit.onCurrentBranch) return notInCurrentBranch(commit.abbreviated);
  }
  // Checked in its own pass so that "not on this branch" always wins over "is a merge": a
  // commit on another branch is the more fundamental answer, and reporting the parent count
  // of a commit we are not going to touch sends the user to look at the wrong thing.
  for (const commit of commits) {
    if (commit.parents > 1) return hasParents(commit.abbreviated, commit.parents);
  }
  return null;
}

interface SquashRange {
  /** Oldest commit in the run — the reset target is its parent. */
  readonly oldest: string;
  /** Newest commit in the run — everything after it is replayed. */
  readonly newest: string;
}

/**
 * The commands that fold a run into one commit.
 *
 * `--soft` is the operative flag: it moves the branch pointer and leaves index and working
 * tree exactly as the run left them, so the single commit that follows records the run's
 * combined tree and nothing else.
 */
export function squashPlan(range: SquashRange, branch: string, message: string, orphan?: string, updateRefsKnown = false): RewritePlan {
  // `orphan`: the run starts at a root commit, which has no `^` (rootsweep; the shared pivot, pivot.ts).
  const pivot = { at: range.newest, oldest: range.oldest, orphan };
  return {
    steps: [
      ...pivotSteps(pivot),
      { args: ['commit', '--file=-', '--cleanup=verbatim'], stdin: message },
      { args: replayArgs(range.newest, branch, updateRefsKnown) },
      ...pivotCleanup(pivot),
    ],
    recovery: pivotRecovery(pivot, branch),
    returnTo: branch,
  };
}

/** The three titles, which are also §14.4's verified labels. */
export const FOLD_TITLES = {
  squash: 'Squash Commits',
  fixup: 'Fixup',
  into: 'Squash Into',
} as const;

/**
 * Folding, like dropping, replays a contiguous run.
 *
 * A gap in the selection needs the rebase todo rewritten, which is WP-4.4's machinery.
 * Naming it separately from Drop's message because the operation the user reached for is
 * different, and "use Drop Commits instead" would be wrong advice here.
 */
export const NON_CONTIGUOUS_FOLD =
  'Squash and Fixup combine commits that are next to each other on the branch\'s own line. Select an unbroken run that did not come in through a merge, or use Interactively Rebase from Here… to combine scattered ones.';

