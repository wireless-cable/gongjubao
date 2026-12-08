/**
 * Checking out, and what stands in the way (REQ-BRN-020…024).
 *
 * Pure. The three-way question a dirty tree provokes is *not* here: WP-2.1 built it in
 * `core/sync/pull.ts` for the same situation, and REQ-BRN-021 is where it came from. This
 * module is its second caller, not a second copy.
 */

import { message, type Message } from '../l10n/message';
import { notOptions } from '../git/invocation';

interface CheckoutRequest {
  /** A branch, tag or hash. */
  ref: string;
  /** `ref` is a local branch: it is switched to with `git switch`. */
  branch?: boolean;
  /** REQ-BRN-020: create a local branch tracking a remote one. */
  createTracking?: { local: string; remote: string };
  /** Discard local changes rather than stash them (REQ-BRN-021's Force Checkout). */
  force?: boolean;
}

/**
 * The command for one request: `git switch` for a branch, `git checkout` for a tag or a hash.
 *
 * A branch is changed with `switch`, which cannot be read as
 * "restore these files" the way `checkout` can; `checkout` stays for revisions, which `switch`
 * refuses without `--detach`. git has had `switch` since 2.23, below the 2.25 floor.
 *
 * REQ-BRN-020: checking out `origin/foo` with no local `foo` creates the tracking branch,
 * because the alternative — a detached HEAD at the remote-tracking ref — is a state almost
 * nobody wants and few recognise.
 */
export function checkoutArgs(request: CheckoutRequest): string[] {
  const switching = request.branch === true || request.createTracking !== undefined;
  // Git overwrites an ignored file the target tracks without a word (git 2.56: exit 0,
  // no message). `--no-overwrite-ignore` makes that a refusal that names the file, which the modal and
  // the page then set aside (`ignoredStashArgs`) instead of losing it.
  const args = [switching ? 'switch' : 'checkout', '--no-overwrite-ignore'];
  if (request.force) args.push('--force');

  if (request.createTracking) {
    args.push('-c', request.createTracking.local, '--track', '--end-of-options', request.createTracking.remote);
    return args;
  }
  // `switch` takes the terminator on every supported git; `checkout` reads it as a path on 2.25 to 2.29
  // ("pathspec '--end-of-options' did not match", measured), so its ref goes through `notOptions`.
  // The trailing `--`: without it a name that is only a path is `checkout <path>`, which
  // overwrote that file's local changes with exit 0 on 2.25, 2.29, 2.44.4 and 2.56 (the terminator did too on
  // 2.44+); with it git says "invalid reference". `--no-guess`: `<name> --` would otherwise create a branch
  // from `origin/<name>`. Both exist on 2.25 (measured).
  args.push(...(switching ? ['--end-of-options', request.ref] : ['--no-guess', ...notOptions(request.ref), '--']));
  return args;
}

/** The local name a remote-tracking ref would check out as: `origin/foo` becomes `foo`. */
export function localNameFor(remoteRef: string, remotes: readonly string[]): string | null {
  for (const remote of remotes) {
    if (remoteRef.startsWith(`${remote}/`)) return remoteRef.slice(remote.length + 1);
  }
  return null;
}

/**
 * REQ-BRN-020: a local branch of that name already exists and is not the same commit.
 *
 * Asking rather than resetting: the local branch may hold work that exists nowhere else,
 * and "checkout" is not a word anyone reads as "discard my branch".
 */
export function divergedLocalMessage(local: string, remote: string): Message {
  return message('{0} already exists and is not at the same commit as {1}.'
    + ' Check out the existing {0}, or reset it to {1} and lose anything only it has?',
  local, remote);
}

export const DIVERGED_CHOICES = {
  checkoutExisting: 'Check Out Existing',
  reset: 'Reset to Remote',
} as const;

/** REQ-BRN-023: checking out a tag or a hash leaves HEAD detached, and says so first. */
export function detachedWarning(ref: string): Message {
  return message('{0} is not a branch, so checking it out leaves you on a detached HEAD:'
    + ' commits you make will belong to no branch and are easy to lose.'
    + ' Create a branch here instead?', ref);
}

export const DETACHED_CHOICES = {
  createBranch: 'Create a Branch Here',
  detach: 'Check Out Detached',
} as const;

/** REQ-BRN-024's verified wording for a branch checked out somewhere else. */
export function worktreeConflictMessage(branch: string, worktree: string): Message {
  return message("Branch '{0}' is already checked out in a worktree at: {1}", branch, worktree);
}

export const WORKTREE_CHOICES = {
  open: 'Open That Worktree',
  anyway: 'Checkout Anyway',
} as const;

/**
 * Which worktree holds a branch, from `git worktree list --porcelain`.
 *
 * Records are blank-line separated; `worktree <path>` and `branch refs/heads/<name>` are
 * the two lines that matter, and a detached worktree simply has no `branch` line.
 */
export function worktreeHolding(porcelain: string, branch: string): string | null {
  let path: string | null = null;
  for (const line of porcelain.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('worktree ')) path = trimmed.slice('worktree '.length);
    // Git's own porcelain, matched literally: this is the line `git worktree list
    // --porcelain` prints, not a sentence anybody reads (REQ-A11Y-022).
    else if (trimmed === `branch refs/heads/${branch}`) return path;
    else if (trimmed === '') path = null;
  }
  return null;
}
