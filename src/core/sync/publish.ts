/**
 * Publishing part of a branch, and publishing onto one nobody checked out
 * (REQ-SYN-038, REQ-SYN-039).
 *
 * Two of REQ-LOG-090's Publish rows, and the only two whose behaviour the specification
 * describes by transcript rather than by prose. Both mechanisms were run against git 2.55
 * before any of this was written; the numbers in the comments are from those runs.
 *
 * Pure: argument vectors, the ordered plan, and the sentences. The worktree's lifetime is
 * the adapter's, and `addCommitsPlan` is what makes it a table rather than a sequence of
 * `await`s with a `finally` somebody has to get right.
 */

import { message, type Message } from '../l10n/message';

// --- Push All up to Here… (REQ-SYN-038) ------------------------------------------------

/**
 * The refspec that sends one commit and its ancestors.
 *
 * Measured: `git push origin 497b7e3:refs/heads/main` prints `c56de77..497b7e3 497b7e3 ->
 * main`, the remote-tracking ref moves without a fetch, and the local branch stays where it
 * is. This is the whole mechanism — `pushArgs` already spells `source:target`, so REQ-SYN-038
 * adds a ref and not a second push path, which is what it asks for by name.
 */
export function pushUpToRequest(remote: string, hash: string, branch: string): {
  remote: string; branch: string; target: string; commit: true;
} {
  return { remote, branch: hash, target: `refs/heads/${branch}`, commit: true };
}

/**
 * The commits such a push would send: what the target lacks, never the whole branch.
 *
 * A range expression rather than an argument vector, because `outgoingArgs` already owns
 * building the `git log` for REQ-SYN-030's review and this must not become a second one. The
 * first version of this returned a full argv, was tested, and was called by nothing — the
 * shape WP-5.3 recorded as "a component that exists, is correct, and is wired to nothing".
 */
export function pushUpToRange(target: string, hash: string): string {
  return `${target}..${hash}`;
}

/**
 * REQ-SYN-038's common failure, named before it happens.
 *
 * Measured: pushing a commit *behind* the target is rejected —
 * *"Updates were rejected because the tip of your current branch is behind its remote
 * counterpart"*. The menu row is disabled for it rather than the user meeting that hint.
 */
export function nothingToPush(abbreviated: string): Message {
  return message('{0} is already on the remote branch, so there is nothing to send.', abbreviated);
}

// --- Add Commits to Remote Branch… (REQ-SYN-039) ---------------------------------------

interface AddCommitsRequest {
  /** Where the temporary worktree goes — under the extension's storage, never beside the repository. */
  worktree: string;
  remote: string;
  /** The remote branch, as `origin/feature`. */
  startPoint: string;
  /** The branch at the remote, without its remote prefix. */
  branch: string;
  /** Oldest first, which is the order `git cherry-pick` applies them in. */
  commits: readonly string[];
}

type PublishStep =
  | 'add-worktree'
  | 'cherry-pick'
  | 'push'
  | 'abort'
  | 'remove-worktree';

interface PlannedStep {
  kind: PublishStep;
  args: readonly string[];
  /** Run in the temporary worktree rather than in the user's repository. */
  inWorktree: boolean;
}

/**
 * Which refs may be offered as a destination (REQ-SYN-039).
 *
 * Remote-tracking branches only, and **not** `origin/HEAD`: it is a symbolic ref pointing at
 * one of the others, so offering it would put the same branch in the list twice under a name
 * that is not a branch. Local branches are excluded because the command's whole point is a
 * branch nobody here has checked out.
 *
 * Here rather than in the adapter so the empty answer is testable: a repository with a remote
 * and no fetched branches is the case the command refuses, and a filter that lived beside the
 * `showQuickPick` could only be checked by opening one.
 */
export function offerableRemoteBranches(
  refs: ReadonlyArray<{ name: string; ref: string }>,
): string[] {
  return refs
    .filter((ref) => ref.ref.startsWith('refs/remotes/') && !ref.name.endsWith('/HEAD'))
    .map((ref) => ref.name);
}

/**
 * The whole operation, in order, and the cleanup that must follow it.
 *
 * **The order of the cleanup is load-bearing, and was found by getting it wrong.** A probe
 * that removed the worktree without aborting first was refused:
 * *"fatal: … contains modified or untracked files, use --force to delete it"*. Abort, then
 * remove, and both exit 0 — which is why REQ-SYN-039 can say "no `--force` needed". A
 * `--force` here would delete a worktree whose state nobody had looked at.
 */
export function addCommitsPlan(request: AddCommitsRequest): PlannedStep[] {
  return [
    {
      kind: 'add-worktree',
      // `--detach`, because checking the remote branch out by name would create a local
      // branch tracking it — REQ-SYN-039 says this must not touch the user's refs.
      args: ['worktree', 'add', '-q', '--detach', '--end-of-options', request.worktree, request.startPoint],
      inWorktree: false,
    },
    {
      kind: 'cherry-pick',
      args: ['cherry-pick', '--end-of-options', ...request.commits],
      inWorktree: true,
    },
    {
      kind: 'push',
      args: ['push', '--progress', '--end-of-options', request.remote, `HEAD:refs/heads/${request.branch}`],
      inWorktree: true,
    },
  ];
}

/**
 * What to run when a step fails, in order.
 *
 * Always both, and always in this order: the abort is a no-op with exit code 128 when no
 * cherry-pick is in progress, and the removal is the step that must happen whatever else
 * did. REQ-SYN-039 calls the temporary worktree "the only structure in this specification
 * that can outlive its command", and REQ-BRN-063's pruning is a repair rather than a licence.
 */
export function cleanupPlan(worktree: string): PlannedStep[] {
  return [
    { kind: 'abort', args: ['cherry-pick', '--abort'], inWorktree: true },
    { kind: 'remove-worktree', args: ['worktree', 'remove', '--end-of-options', worktree], inWorktree: false },
  ];
}

/**
 * Where the temporary worktree goes.
 *
 * Under the extension's own storage (REQ-SYN-039), and named so that one left behind by a
 * crash says what it was: a reader finding it has a chance of knowing it is ours.
 */
export function worktreePath(storage: string, at = new Date()): string {
  return `${storage}/publish-${at.toISOString().replace(/[:.]/g, '-')}`;
}

/**
 * REQ-SYN-039's confirmation, and the sentence it exists for.
 *
 * Measured: `c3` went from `497b7e3` to `dfb28a7` and `c4` from `ee8f6b2` to `5cf5f8b`, and
 * both originals were still on `main` afterwards. A user who reads *"add commits"* as
 * *"move my commits"* will find two of each later and not know which pair matters.
 */
export function copiesWarning(count: number, branch: string): Message {
  return message('Copy {0} {0,choice,1#commit|2#commits} onto {1}?'
    + ' The {0,choice,1#commit|2#commits} that {0,choice,1#arrives|2#arrive} there will be'
    + ' {0,choice,1#a copy|2#copies} with {0,choice,1#a new hash|2#new hashes};'
    + ' the {0,choice,1#original stays|2#originals stay} on your branch.', count, branch);
}

/** REQ-SYN-039: a conflict cancels the operation and says which commit would not apply. */
export function conflictReport(commit: string, branch: string): Message {
  return message('{0} does not apply to {1}, so nothing was added.'
    + ' Resolving it here would be a merge into a branch you have not checked out,'
    + ' so it is left to you to rebase or cherry-pick it yourself.', commit, branch);
}
