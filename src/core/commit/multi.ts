/**
 * Committing across several repositories (REQ-CMT-070…075).
 *
 * Git has no cross-repository transaction, so this is several commits that happen to
 * share a message — and the whole design follows from saying so rather than hiding it.
 */

import { depth } from '../workspace/paths';
import { aggregate, failedRow, type Notification, type RepositoryOutcome } from '../notify/notification';
import { message, type Message } from '../l10n/message';

export interface RepositoryWork {
  /** Workspace-relative repository root. */
  root: string;
  /** The badge label, for anything the user reads. */
  label: string;
  /** Repository-relative paths included from this repository. */
  paths: string[];
}

/**
 * The order repositories are committed in (REQ-CMT-072).
 *
 * Innermost first, then by path. Deterministic order is what makes a partial failure
 * reproducible — and innermost first means a nested repository's commit exists before its
 * host records anything that might reference it.
 */
export function commitOrder(work: readonly RepositoryWork[]): RepositoryWork[] {
  return [...work].sort((a, b) => depth(b.root) - depth(a.root) || a.root.localeCompare(b.root));
}

/** Repositories with nothing included are skipped silently (REQ-CMT-070). */
export function affectedRepositories(work: readonly RepositoryWork[]): RepositoryWork[] {
  return commitOrder(work.filter((entry) => entry.paths.length > 0));
}

/**
 * What the UI must say before the first commit is written (REQ-CMT-071).
 *
 * Naming the repositories and stating that it is not atomic is the requirement; the
 * wording is the `CommitView` mockup's footer, which this reproduces exactly.
 */
export function describeIntent(work: readonly RepositoryWork[]): Message {
  const affected = affectedRepositories(work);
  if (affected.length === 0) return message('Nothing is included, so nothing will be committed.');
  if (affected.length === 1) {
    return message('Commits to 1 repository — {0}.', affected[0]?.label ?? '');
  }
  // The labels go in as a list. "Not atomic" stays in this branch rather than becoming a
  // choice form: it is the sentence that only applies to several, and REQ-CMT-071 is about
  // that sentence being said.
  return message('Commits to {0} repositories — {1}. Not atomic.',
    affected.length, affected.map((entry) => entry.label));
}

/** The commit button's label, which must not imply a single operation (REQ-CMT-071). */
export function commitLabel(work: readonly RepositoryWork[]): Message {
  const affected = affectedRepositories(work);
  return affected.length > 1
    ? message('Commit to {0} Repositories', affected.length)
    : message('Commit');
}

// --- Results (REQ-CMT-073) ------------------------------------------------------------

export interface RepositoryResult {
  label: string;
  root: string;
  fileCount: number;
  /** Short hash of the new commit, when one was made. */
  hash?: string;
  /** Git's own message, when it failed. */
  error?: string;
  /** Reported separately: a commit can succeed while its push fails (REQ-CMT-075). */
  pushError?: string;
  /** The push of Commit and Push reached the remote. */
  pushed?: boolean;
  /** Not pushed, and no failure: why (Cancel came after git made the commit). */
  notPushed?: string;
  /** Declined on the review page, or after one that was: nothing ran in this repository. */
  cancelled?: boolean;
}

/** One row per repository, as the `Notifications` mockup shows. */
export function summariseRow(result: RepositoryResult): RepositoryOutcome {
  if (result.error !== undefined) return failedRow(result.label, result.error);
  if (result.cancelled) return { repository: result.label, ok: true, summary: message('not committed: cancelled') };
  const hash = result.hash ?? '?';
  // Two patterns rather than an appended fragment: a push failure is a different sentence,
  // and the count agrees with itself through the choice form either way.
  const summary = result.pushError !== undefined
    ? message('{0}  {1} {1,choice,0#files|1#file|2#files} — could not push: {2}',
        hash, result.fileCount, result.pushError.split('\n')[0] ?? '')
    : result.notPushed !== undefined
      ? message('{0}  {1} {1,choice,0#files|1#file|2#files} — not pushed: {2}', hash, result.fileCount, result.notPushed)
      : result.pushed
        ? message('{0}  {1} {1,choice,0#files|1#file|2#files} — pushed', hash, result.fileCount)
        : message('{0}  {1} {1,choice,0#files|1#file|2#files}', hash, result.fileCount);
  return { repository: result.label, ok: result.pushError === undefined, summary };
}

/**
 * One notification for the whole action (REQ-CMT-073, REQ-NTF-004).
 *
 * Never one per repository: that is the same information delivered N times, and the user
 * has to dismiss all of them.
 *
 * "Committed" counts only the repositories that have a commit. A push that failed does not change that: the
 * commit was made, and its row says what became of the push.
 */
export function summarise(
  results: readonly RepositoryResult[],
  actions: Notification['actions'] = [],
): Notification {
  const refused = results.filter((result) => result.error !== undefined);
  const made = results.filter((result) => result.error === undefined && !result.cancelled);
  const cancelled = results.filter((result) => result.cancelled);
  // The refused first: the balloon shows the first row only.
  const notification = aggregate({ operation: message('Committed'), outcomes: [...refused, ...made, ...cancelled].map(summariseRow), actions });
  if (made.length === results.length) return notification;
  return {
    ...notification,
    message: made.length > 0 ? message('Committed in {0} of {1} repositories.', made.length, results.length)
      : refused.length === 1 ? message('Could not commit in {0}.', refused[0]?.label ?? '')
        : message('Could not commit in {0} repositories.', refused.length),
  };
}

// --- Amend across repositories (REQ-CMT-074) -------------------------------------------

export interface AmendCheck {
  label: string;
  /** Why amending here would be wrong, or null when it is fine. */
  objection: Message | null;
}

/**
 * Amend applies to the whole action or not at all (REQ-CMT-074).
 *
 * Amending some repositories and plain-committing to others would produce a set of
 * commits that do not correspond to anything the user asked for, and could not be undone
 * as one act. So a single objection refuses the lot, naming which repository raised it.
 */
export function amendRefusal(checks: readonly AmendCheck[]): Message | null {
  const objections = checks.filter((check) => check.objection !== null);
  if (objections.length === 0) return null;

  // Each name is a message of its own, so the objection inside the parentheses is
  // translated too, and the list of them is joined the way the reader's language joins one.
  const named = objections.map((check) =>
    message('{0} ({1})', check.label, check.objection as Message));

  return message(
    'Amend cannot apply to this commit because it spans {0} repositories and'
    + ' {1,choice,1#one of them objects|2#some of them object}: {2}.'
    + ' Amending only some would produce commits that do not correspond to one action.',
    checks.length, objections.length, named);
}

/**
 * Rollback failures in several repositories, one sentence (DESIGN.md), the count
 * through the choice form so it never reaches the reader as `{0,choice,…}`.
 */
export function rollbackFailed(failures: readonly string[]): Message {
  return message('Could not roll back {0} {0,choice,1#repository|2#repositories}: {1}.', failures.length, failures.join('; '));
}
