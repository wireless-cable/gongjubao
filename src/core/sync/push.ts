/**
 * Push, and everything that has to be true before one (REQ-SYN-030…036).
 *
 * Pure. Most of this package is refusals — a force push to a protected branch, a plain
 * `--force` where `--force-with-lease` would do, an automatic force after a rejection —
 * and a refusal is exactly the kind of logic that must be decidable without a network.
 */

import { isProtected } from '../commit/amend';
import { valueRows } from '../git/delimited';
import { message, type Message } from '../l10n/message';
import { atLeast, type GitVersion } from '../git/pathspec';
import { isRefName } from '../log/commit-menu';

/** REQ-SYN-031, with the specification's verified labels. `off` is the default. */
export const PUSH_TAG_MODES = ['off', 'currentBranch', 'all'] as const;
export type PushTagMode = (typeof PUSH_TAG_MODES)[number];

export const PUSH_TAG_MODE_LABELS: Record<PushTagMode, string> = {
  off: 'Do not push tags',
  currentBranch: 'Current Branch — tags reachable from the commits being pushed',
  all: 'All — every tag this repository has',
};

export function tagPushArgs(mode: PushTagMode): string[] {
  switch (mode) {
    case 'all':
      return ['--tags'];
    case 'currentBranch':
      return ['--follow-tags'];
    case 'off':
      return [];
  }
}

export interface PushRequest {
  remote: string;
  /** The local ref to push. */
  branch: string;
  /** The ref at the remote, when it differs from the local name (REQ-SYN-030). */
  target?: string;
  setUpstream?: boolean;
  tagMode?: PushTagMode;
  force?: boolean;
  /** REQ-SYN-034: only when the user has turned the safe default off. */
  safeForce?: boolean;
  /** The commit that the remote's branch must still be at, for a force push without `safeForce`. */
  expected?: string;
  /** REQ-SYN-038: `branch` is a commit (Push All up to here), sent as it is. */
  commit?: boolean;
}

/** Older git: `--force-if-includes` arrived in git 2.30. */
export const FORCE_IF_INCLUDES_SINCE = { major: 2, minor: 30 } as const;

/**
 * Why a safe force push cannot run on this git, or `null` when it can (as for
 * `--update-refs`). On an older git the push failed on an unknown option after the confirmation.
 * An unknown version is not a reason: git says so itself.
 */
export function forceIfIncludesUnavailable(version: GitVersion | null): Message | null {
  if (version === null || atLeast(version, FORCE_IF_INCLUDES_SINCE)) return null;
  return message('Force push uses --force-if-includes, which needs git {0}.{1} or later; this is git {2}.{3}.{4}. Turn off gongjubao.useSafeForcePush to force push with --force-with-lease alone.',
    FORCE_IF_INCLUDES_SINCE.major, FORCE_IF_INCLUDES_SINCE.minor, version.major, version.minor, version.patch);
}

/**
 * `git push` for one request.
 *
 * REQ-SYN-034: force means `--force-with-lease --force-if-includes`. The lease alone checks
 * only that the remote is where `refs/remotes/…` says, and the auto-fetch moves that ref: after
 * one fetch another person's commit is overwritten. The
 * includes check also needs that commit to be in what is pushed. With the setting off it is the
 * lease alone, with the commit that the confirmation listed when one is known (`expected`), which a fetch does not move. Not
 * with the safe default: git makes `--force-if-includes` a no-op when the lease names a commit. Plain `--force` is never sent
 * (ARCHITECTURE.md §6 rule 5).
 */
export function pushArgs(request: PushRequest): string[] {
  const args = ['push', '--progress', ...tagPushArgs(request.tagMode ?? 'off')];
  if (request.setUpstream) args.push('--set-upstream');
  if (request.force) {
    if (request.safeForce ?? true) args.push('--force-with-lease', '--force-if-includes');
    else args.push(request.expected ? `--force-with-lease=refs/heads/${request.target ?? request.branch}:${request.expected}` : '--force-with-lease');
  }

  // A branch name is a repository-supplied string; `git branch` refuses to create one
  // beginning with `-` and the plumbing does not.
  args.push('--end-of-options', request.remote);
  // Both sides fully qualified, always under `refs/heads/`: unqualified, a typed target `v1.0`
  // names the remote's tag `v1.0`, and a force push overwrites it; a branch named `refs/tags/v9`
  // kept as it is pushed the tag. A commit (Push All up to here, `commit`) is sent as itself.
  const source = request.commit ? request.branch : `refs/heads/${request.branch}`;
  args.push(`${source}:refs/heads/${request.target ?? request.branch}`);
  return args;
}

/**
 * The local branch a menu row names (`refs/heads/<name>`), or null for any other ref or row. A Push
 * opened on a branch pushes that branch; null leaves the push to the checked-out one.
 */
export function pushedBranch(ref: { ref?: unknown } | undefined): string | null {
  const full = ref?.ref;
  if (typeof full !== 'string' || !full.startsWith('refs/heads/')) return null;
  const name = full.slice('refs/heads/'.length);
  // A row's ref is the page's word for it: `refs/heads/*` as a refspec source pushed every branch.
  return isRefName(name) ? name : null;
}

/**
 * `for-each-ref` for one branch's upstream, in `UPSTREAM_FORMAT`; null for a branch named `HEAD`,
 * for which git reports the checked-out branch's upstream (measured on git 2.56: `refs/heads/HEAD`
 * printed `refs/remotes/origin/main`), so such a branch is taken to have none.
 */
export function upstreamArgs(branch: string): string[] | null {
  return branch === 'HEAD' ? null : ['for-each-ref', `--format=${UPSTREAM_FORMAT}`, '--end-of-options', `refs/heads/${branch}`];
}

/** Whether `upstreamArgs`' output names an upstream. */
export function hasUpstream(line: string): boolean {
  return (line.trim().split('\t')[2] ?? '') !== '';
}

/** What `for-each-ref` is asked for: where git itself would push the branch (`%(push)`). */
export const PUSH_TARGET_FORMAT = '%(push:remotename)%09%(push)';

/**
 * Commit and Push without the review: the one branch,
 * named in full, to the branch git itself would push it to, and nothing else. A bare `push`
 * follows `push.default` and the remote's config: with `matching` it published another branch too,
 * with `remote.<name>.mirror` it deleted a remote branch.
 *
 * `target` is `%(push:remotename)<TAB>%(push)` (`PUSH_TARGET_FORMAT`). `%(push)` is git's own answer
 * with `remote.pushDefault`, `branch.<name>.pushRemote` and `push.default` applied, as the remote's
 * tracking ref: `refs/remotes/fork/main` means `fork`'s `refs/heads/main`. Following it keeps a
 * triangular workflow's push on the fork (a push by the configured remote alone went to the upstream's
 * remote instead). `%(push:remoteref)` was measured empty on git 2.56 in every configuration, so it
 * is not read. Null, and the caller opens the review, when git has no push target: `push.default=nothing`,
 * a push remote with no fetch refspec, a local `.` remote, or a tracking ref outside `refs/remotes/<remote>/`. With
 * `push.default=simple` and a push remote that is not the upstream's, git has a push target from 2.98 on (the branch of the
 * same name, where its own `git push` goes); before, it has none.
 */
export function upstreamPushArgs(branch: string, target: string): string[] | null {
  const [remote = '', push = ''] = target.trim().split('\t');
  const prefix = `refs/remotes/${remote}/`;
  if (remote === '' || remote === '.' || !push.startsWith(prefix) || push === prefix) return null;
  return ['push', '--progress', '--end-of-options', remote, `refs/heads/${branch}:refs/heads/${push.slice(prefix.length)}`];
}

/**
 * The user's ssh `command` so that it fails where it would ask. `variant` is git's `ssh.variant`; without one, or with
 * `auto`, the program's name decides, as git does it. A `simple` program takes no options, so it is not started at all.
 */
export function batchSsh(command: string, variant: string): string {
  const word = /^\s*(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(command);
  const program = (word?.[1] ?? word?.[2] ?? word?.[3] ?? '').split(/[\\/]/).pop() ?? '';
  const named = variant === '' || variant === 'auto' ? program.toLowerCase().replace(/\.exe$/, '') : variant;
  if (named === 'simple') return 'false';
  return `${command} ${['plink', 'putty', 'tortoiseplink'].includes(named) ? '-batch' : '-o BatchMode=yes'}`;
}

// --- Protected branches (REQ-SYN-033) --------------------------------------------------

interface PatternProblem {
  pattern: string;
  reason: string;
}

/**
 * Split a configured pattern list into the usable and the broken.
 *
 * REQ-SYN-033 is explicit that an invalid pattern is reported **individually** and
 * skipped, "never silently dropping the whole list" — one typo in a settings file must not
 * quietly unprotect `main`.
 */
export function parseProtectedPatterns(patterns: readonly string[]): {
  valid: string[];
  invalid: PatternProblem[];
} {
  const valid: string[] = [];
  const invalid: PatternProblem[] = [];

  for (const pattern of patterns) {
    const trimmed = typeof pattern === 'string' ? pattern.trim() : '';
    if (trimmed === '') {
      invalid.push({ pattern: String(pattern), reason: 'it is empty' });
      continue;
    }
    if (trimmed.includes('**')) {
      invalid.push({
        pattern: trimmed,
        reason: '`**` is not supported; `*` already matches within one path segment',
      });
      continue;
    }
    try {
      isProtected('probe', [trimmed]);
      valid.push(trimmed);
    } catch (error) {
      invalid.push({
        pattern: trimmed,
        reason: error instanceof Error ? error.message : 'it is not a valid pattern',
      });
    }
  }
  return { valid, invalid };
}

/** REQ-SYN-033's verified wording for a pattern that was skipped. */
export function skippedPatternMessage(problem: PatternProblem): Message {
  // The reason is the regular-expression engine's own diagnostic, carried as a value: it is
  // evidence, and translating evidence is how a report stops matching what can be searched.
  return message("Skipped invalid protected branch pattern '{0}': {1}",
    problem.pattern, problem.reason);
}

/** Whether force push may be offered at all — unavailable, not merely warned about. */
export function forcePushAllowed(branch: string | null, patterns: readonly string[]): boolean {
  return !isProtected(branch, parseProtectedPatterns(patterns).valid);
}

// --- Confirmations and rejections ------------------------------------------------------

/** REQ-SYN-035: the specification's verified body, with the target named as the requirement asks. `known`: the lease names a commit (`expected`). */
export function forcePushConfirmation(remote: string, branch: string, safe: boolean, known = false): Message {
  // The clause explaining *which* force this is nests as a message, so both halves reach the
  // reader in their own language. git's flags stay git's flags (REQ-A11Y-022).
  const how = safe
    ? message('This uses --force-with-lease --force-if-includes, which refuses if the remote has'
      + ' commits this branch does not include.')
    : known
      ? message('This uses --force-with-lease with the last commit of the remote branch that is known here,'
        + ' and refuses if the remote branch is at another commit.')
      : message('This uses --force-with-lease without --force-if-includes, which refuses only if the'
      + ' remote has moved since you last fetched; a fetch, automatic or not, lets it overwrite.');
  return message("You're going to force push {0} to {1}. It may overwrite commits at the"
    + ' remote. {2} Are you sure you want to proceed?', branch, remote, how);
}

export const REJECTION_ACTIONS = {
  update: 'Update and Retry',
  force: 'Force push anyway',
} as const;

/**
 * What to offer after a non-fast-forward rejection (REQ-SYN-036).
 *
 * Never a force by itself: the requirement forbids auto-forcing "under any setting", and no
 * setting updates without asking either. Force is absent entirely on
 * a protected branch, because REQ-SYN-033 makes it unavailable rather than warned about.
 */
/**
 * Whether a non-fast-forward rejection is this branch's own rewrite, not new commits at the remote:
 * the remote-tracking ref is a position the branch held (its reflog, `git reflog show --format=%H refs/heads/<b>`),
 * and no longer an ancestor of it. Then Update and Retry would bring the rewritten commits back (measured on git 2.56
 * after a Drop of a pushed commit: a merge pull merges them back in, a rebase pull leaves the remote's history as it
 * was), so it is not offered. A remote that moved on as well is caught by the force push's lease.
 */
export function rewrittenSincePush(reflog: string, tracking: string | null, trackingInBranch: boolean): boolean {
  if (tracking === null || trackingInBranch) return false;
  return reflog.split('\n').some((line) => line.trim() === tracking);
}

/** What a rejection says when the branch is not checked out, so Update is not offered (`rejectionChoices`). */
export const notCheckedOutRejection = (remote: string, branch: string, forceOffered: boolean): Message => forceOffered
  ? message('{0} has commits {1} does not. Check out {1} and update it, then push again, or force push it.', remote, branch)
  : message('{0} has commits {1} does not. Check out {1} and update it, then push again.', remote, branch);

/** What the rejection of a rewritten branch says. */
export const rewrittenRejection = (branch: string, remote: string, target: string): Message =>
  message('{0} was rewritten here after it was pushed, so {1}/{2} still has the old commits. Updating would bring them back; publish the rewrite with a force push, or leave it as it is.', branch, remote, target);

/**
 * `checkedOut`: whether the pushed branch is the one checked out. Update and Retry pulls into the
 * checked-out branch, so it is no answer for another branch's rejection and is not offered then.
 */
export function rejectionChoices(branch: string | null, patterns: readonly string[], checkedOut = true): string[] {
  const choices: string[] = checkedOut ? [REJECTION_ACTIONS.update] : [];
  if (forcePushAllowed(branch, patterns)) choices.push(REJECTION_ACTIONS.force);
  return choices;
}

/**
 * Why git refused a force push, from its own `[rejected]` line (measured on git 2.56):
 * `(stale info)` when the remote moved since it was fetched (`--force-with-lease`), `(remote ref
 * updated since checkout)` when it holds commits fetched but never integrated (`--force-if-includes`).
 * Null for anything else. They were taken for a non-fast-forward and answered "origin has commits
 * main does not", offering Force Push again, which git refused again.
 */
export function forceRefusal(stderr: string): 'lease' | 'includes' | null {
  if (/\[rejected\][^\n]*\(stale info\)/.test(stderr)) return 'lease';
  if (/\[rejected\][^\n]*\(remote ref updated since checkout\)/.test(stderr)) return 'includes';
  return null;
}

/** What a refused force push says, by reason. */
export function forceRefusalMessage(reason: 'lease' | 'includes', remote: string, target: string): Message {
  return reason === 'lease'
    ? message('Could not force push: {0}/{1} differs from what was last fetched, or was never fetched (--force-with-lease), so the push could drop commits not seen here. Fetch and look at them first; force push again only if you still mean to drop them.', remote, target)
    : message('Could not force push: {0}/{1} has commits that were fetched but are not in what you push (--force-if-includes). Look at them, and integrate them or force push again only if you mean to drop them.', remote, target);
}

/**
 * Git's own reason for a refused push, the text of its `[rejected]` or
 * `[remote rejected]` line after the arrow (`main -> main (non-fast-forward)`), or null.
 */
export function rejectionReason(stderr: string): string | null {
  const match = /^[ \t]*!\s*\[(?:remote )?rejected\]\s+(.+)$/m.exec(stderr);
  return match?.[1]?.trim() ?? null;
}

/**
 * What the remote said on its `remote:` lines, which is
 * where a refusing hook explains itself (`remote: POLICY: no rewrites on main`), with git's
 * padding and any control characters removed, at most 10 lines and 500 characters. Empty when it
 * said nothing.
 */
export function remoteLines(stderr: string): string[] {
  const lines: string[] = [];
  let size = 0;
  for (const line of stderr.split(/\r?\n|\r/)) {
    const match = /^remote: ?(.*)$/.exec(line);
    const text = match?.[1]?.replace(/\u001b\[[0-9;]*[A-Za-z]|[\u0000-\u001f\u007f]/g, '').trim();
    if (!text) continue;
    if (lines.length === 10 || size + text.length > 500) break;
    lines.push(text);
    size += text.length;
  }
  return lines;
}

/** The format for `trackingRefFor`: the branch's upstream, as git maps it. */
export const UPSTREAM_FORMAT = '%(upstream:remotename)%09%(upstream:remoteref)%09%(upstream)';

/**
 * The remote-tracking ref holding `remote`'s `refs/heads/<target>`, by git's own mapping:
 * the branch's upstream when that is exactly it (`for-each-ref` with `UPSTREAM_FORMAT`), else where
 * `remote.<remote>.fetch` (`fetch`, one refspec per line) puts it. The ref can be not there yet: a fetch makes it.
 * Null when no refspec has the branch, or a negative one leaves it out.
 */
export function trackingRefFor(upstream: string, remote: string, target: string, fetch: string): string | null {
  const [name = '', remoteRef = '', tracking = ''] = upstream.trim().split('\t');
  const wanted = `refs/heads/${target}`;
  if (name === remote && remoteRef === wanted && tracking.startsWith('refs/')) return tracking;
  /** What `*` stands for when `pattern` has the branch ('' without a `*`), else null. */
  const part = (pattern: string) => {
    const [start = '', end] = pattern.split('*');
    if (end === undefined) return pattern === wanted ? '' : null;
    return wanted.length >= start.length + end.length && wanted.startsWith(start) && wanted.endsWith(end) ? wanted.slice(start.length, wanted.length - end.length) : null;
  };
  const specs = fetch.split('\n').map((line) => line.trim().replace(/^\+/, ''));
  if (specs.some((spec) => spec.startsWith('^') && part(spec.slice(1)) !== null)) return null;
  for (const spec of specs) {
    const [from = '', to = ''] = spec.split(':');
    const star = part(from);
    if (star !== null && to.startsWith('refs/')) return to.replace('*', () => star);
  }
  return null;
}

/** Whether git's refusal was a non-fast-forward, as opposed to anything else. */
export function isNonFastForward(stderr: string): boolean {
  return /\[rejected\]|non-fast-forward|fetch first|Updates were rejected/i.test(stderr);
}

// --- The review surface (REQ-SYN-030) --------------------------------------------------

interface PushCommit {
  hash: string;
  subject: string;
}

export function outgoingArgs(range: string, notOn?: string): string[] {
  // `notOn` (no tracking ref): what any of that remote's refs here already has is left out;
  // `--remotes=<name>` is refs/remotes/<name>/*.
  const known = notOn === undefined ? [] : ['--not', `--remotes=${notOn}`, '--not'];
  return ['log', '--format=%h%x00%s', '-z', ...known, '--end-of-options', range, '--'];
}

/** The commits of `%h%x00%s -z` (or `%H`), from that output split at NUL. */
export function parseOutgoing(values: readonly string[]): PushCommit[] {
  return valueRows(values, 2, ([hash = '']) => /^[0-9a-f]{4,64}$/.test(hash))
    .map(([hash = '', subject = '']) => ({ hash, subject: subject.trim() }));
}

/** The same output as one line for each commit, for a confirmation's list. */
export function commitLines(output: string): string[] {
  return parseOutgoing(output.split('\0')).map(({ hash, subject }) => `${hash} ${subject}`);
}

/** REQ-SYN-030: what the review surface says before anything is sent. */
export function describePush(request: PushRequest, commits: readonly PushCommit[]): string {
  const ref = request.target && request.target !== request.branch ? request.target : request.branch;
  const target = `${request.remote}/${ref}`;
  if (commits.length === 0) return `Nothing to push to ${target}.`;
  return `${commits.length} ${commits.length === 1 ? 'commit' : 'commits'} to ${target}`;
}

// --- Commit-and-Push (REQ-SYN-037) -----------------------------------------------------

/** `gongjubao.commitAndPush.pushDialog` (one choice in place of two booleans). */
export type PushDialog = 'always' | 'protectedOnly' | 'never';

/**
 * Whether Commit-and-Push stops to show the review (REQ-SYN-037). A branch with no push target gets the dialog
 * whatever this says; the caller decides that (`upstreamPushArgs`).
 */
export function shouldReviewPush(choice: PushDialog, branchProtected: boolean): boolean {
  return choice === 'always' || (choice === 'protectedOnly' && branchProtected);
}
