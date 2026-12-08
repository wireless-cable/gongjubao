/**
 * Cherry-pick and revert (REQ-APL-020…024, REQ-APL-030…033).
 *
 * Pure. Both apply somebody else's commit to where you are, and both have a case the raw
 * git error handles badly: a cherry-pick that turns out to be empty, and a revert of a
 * merge, which git refuses without `-m` and a number the user has no way to guess.
 */

import { determinateTitle } from '../notify/progress';
import { message, type Message } from '../l10n/message';
import { atLeast, type GitVersion } from '../git/pathspec';

// --- Ordering (REQ-APL-020) ------------------------------------------------------------

/**
 * Sort a selection of commits oldest-first.
 *
 * `--no-walk=sorted` is git's own answer for a set it must not traverse, and `--reverse`
 * turns newest-first into oldest-first. Measured on git 2.55: given three commits handed
 * over as (third, first, second), it returns first, second, third.
 *
 * One honest caveat, and it is sharper than "commit date". `--no-walk` sorts by the
 * **committer** date specifically — not the author date, and not topology, because without
 * traversal there is no graph to sort by. For a selection out of one history the three
 * agree, which is the case REQ-APL-020's acceptance describes; for commits rewritten,
 * imported, or cherry-picked from elsewhere, the author date can run backwards while the
 * committer date does not, and git offers nothing better short of walking the whole graph.
 *
 * Both attempts to verify this were misled by the same thing from opposite sides. The
 * first probe made three commits in the same second and saw them sort arbitrarily, which
 * looked like the flag not working. The integration test then set `--date=`, which is the
 * *author* date, and saw the same arbitrary order — the fixture was ambiguous, not the
 * code. Distinct `GIT_COMMITTER_DATE` values show it working exactly as documented.
 */
export function orderCommitsArgs(commits: readonly string[]): string[] {
  return ['rev-list', '--no-walk=sorted', '--reverse', '--end-of-options', ...commits];
}

/**
 * Oldest first by ancestry, for full hashes `orderCommitsArgs` resolved (REQ-APL-020).
 *
 * `--no-walk=sorted` orders by commit date, and commits made in the same second — which a
 * rebase produces — tie and come back in the reverse of the order they were given (measured,
 * git 2.55), so a pick of three applied the newest first. This walks topologically from the
 * selection down to its common ancestor, `base`; the caller keeps only the selected hashes.
 */
export function ancestryOrderArgs(hashes: readonly string[], base: string): string[] {
  return ['rev-list', '--topo-order', '--reverse', ...hashes, '--not', `${base}^@`];
}

// --- Cherry-pick (REQ-APL-020…024) -----------------------------------------------------

interface CherryPickRequest {
  commits: readonly string[];
  /** REQ-APL-021: `-x`, appending `(cherry picked from commit …)`. */
  reference?: boolean;
  /** The repository's git: `--empty=drop` only from 2.45 (below, a usage error). */
  version: GitVersion | null;
}

export function cherryPickArgs(request: CherryPickRequest): string[] {
  const args = ['cherry-pick'];
  if (request.reference) args.push('-x');
  // REQ-APL-022: a pick whose changes the branch already has is left out.
  // Below git 2.45 `--empty` is a usage error (exit 129, nothing applied; measured on 2.25, 2.26, 2.29, 2.44): git then
  // stops on such a pick, and the in-progress indicator offers Skip Commit. An unknown version gets the safe argv.
  if (atLeast(request.version, { major: 2, minor: 45 })) args.push('--empty=drop');
  args.push('--end-of-options', ...request.commits);
  return args;
}

/**
 * REQ-APL-020's verified progress wording — which is REQ-NTF-011's, with the operation
 * filled in. WP-0.6 established the shape; this was a second copy of it.
 */
export function cherryPickProgress(subject: string, index: number, total: number): Message {
  return determinateTitle(message('Cherry-Picking'), subject, index, total);
}

/**
 * Whether the reference trailer is on by default for this commit (REQ-APL-021).
 *
 * The specification's setting is conditional in the same way: on for commits that came from a
 * protected branch, where the original will still be there and the duplicate needs to say
 * where it came from.
 */
export function referenceByDefault(fromProtectedBranch: boolean, setting: unknown): boolean {
  // `true` and `false` are the setting's values before it gained the conditional one.
  if (setting === 'always' || setting === true) return true;
  if (setting === 'never' || setting === false) return false;
  return fromProtectedBranch;
}

/** The remote branches holding any of these commits: `--contains` given twice is either. */
export function remoteBranchesContainingArgs(commits: readonly string[]): string[] {
  return ['for-each-ref', '--format=%(refname:short)', ...commits.flatMap((commit) => ['--contains', commit]), 'refs/remotes'];
}

/**
 * Whether any of those is a protected branch: the reference implementation's "commits pushed to protected
 * branches". It is the branch being picked *onto*.
 */
export function pushedToProtected(remoteBranches: readonly string[], isProtectedBranch: (branch: string) => boolean): boolean {
  return remoteBranches
    .filter((ref) => ref.includes('/') && !ref.endsWith('/HEAD'))
    .some((ref) => isProtectedBranch(ref.slice(ref.indexOf('/') + 1)));
}

// REQ-APL-023's continue and abort are **not** here, and neither is REQ-APL-032's.
// `core/repository/operation.ts` carries both, with the verified labels
// and the argv, and the in-progress indicator — which is where the requirements say they
// must appear — already consumes them.

// --- Revert (REQ-APL-030…033) ----------------------------------------------------------

interface RevertRequest {
  commits: readonly string[];
  /** REQ-APL-031: which parent is the mainline, for a merge commit. */
  mainline?: number;
  noCommit?: boolean;
}

/**
 * `git revert` (REQ-APL-030).
 *
 * Revert creates an inverse commit and leaves the original in history, so unlike a rebase
 * it is safe on a pushed commit and on a protected branch — REQ-APL-030 says so
 * explicitly, and nothing here consults `protectedBranches`.
 */
export function revertArgs(request: RevertRequest): string[] {
  const args = ['revert'];
  if (request.mainline !== undefined) args.push('-m', String(request.mainline));
  if (request.noCommit) args.push('--no-commit');
  args.push('--end-of-options', ...request.commits);
  return args;
}

/** `git log -1 --format=%P` — the parents of a commit, in order. */
export function parentsArgs(commit: string): string[] {
  return ['log', '-1', '--format=%P', '--end-of-options', commit];
}

export function parseParents(output: string): string[] {
  return output.trim().split(/\s+/).filter(Boolean);
}

export function isMergeCommit(parents: readonly string[]): boolean {
  return parents.length > 1;
}

/**
 * REQ-APL-031: which side of a merge to keep.
 *
 * Git refuses to revert a merge without `-m <n>`, and `<n>` is a 1-based index into the
 * parents that a user has no way to guess from the error. Both parents are named, with the
 * mainline described as what it is: the branch you were on when the merge was made.
 */
interface MainlineChoice {
  mainline: number;
  label: string;
  description: string;
}

export function mainlineChoices(parents: readonly string[], subjects: readonly string[]): MainlineChoice[] {
  return parents.map((parent, index) => ({
    mainline: index + 1,
    label: `${parent.slice(0, 7)}  ${subjects[index] ?? ''}`.trim(),
    description: index === 0
      ? 'the branch the merge was made on — keep this side'
      : 'the branch that was merged in — keep this side',
  }));
}

