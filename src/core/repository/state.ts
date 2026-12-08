/**
 * Classifying a repository that is not in the ordinary case (REQ-GIT-005).
 *
 * A repository with no commits, a shallow clone, a detached HEAD or a bare directory
 * must degrade rather than throw, so every surface can ask what it is dealing with
 * instead of discovering it through an exception.
 */

import type { WorkingTreeStatus } from './status';
import { EMPTY_STATUS } from './status';
import type { OperationKind } from './operation';
import { isDeepStrictEqual } from 'node:util';
import { message, type Message } from '../l10n/message';

export interface RepositoryState {
  /** `false` for a freshly `git init`-ed repository: HEAD points at an unborn branch. */
  hasCommits: boolean;
  /** A `--depth` clone: history is incomplete, so blame and log are not authoritative. */
  shallow: boolean;
  /** HEAD is a commit rather than a branch. */
  detached: boolean;
  bare: boolean;
  /** The branch name, or `null` when detached or unborn. */
  branch: string | null;
  /** The unborn branch HEAD would create on first commit, e.g. `main`. */
  unbornBranch: string | null;
  /** The working tree, from the single `git status` of this refresh cycle. */
  status: WorkingTreeStatus;
  /** What the repository is part-way through, if anything (REQ-GIT-013). */
  operation: OperationKind;
  /** Upstream tracking, from the same `git status`. */
  ahead: number;
  behind: number;
  upstream: string | null;
  /**
   * A fingerprint of the linked worktrees — one entry per `.git/worktrees/<name>`, carrying
   * the name and that worktree's HEAD (REQ-TW-014).
   *
   * It is here rather than in the Worktrees view because of what REQ-GIT-037 does: once the
   * change event fires only on a real difference, anything no part of the state records
   * becomes invisible. `git worktree add` writes under `.git/worktrees/` and changes neither
   * the branch nor the working tree, so without this the new worktree would never be
   * announced — the view would appear to work only for as long as something *else* kept
   * firing the event, which is the accident this batch is removing.
   *
   * Filesystem reads, not `git worktree list`: a directory listing plus one small file per
   * worktree, against a process per refresh. Answering "has it changed?" must not cost more
   * than the refresh it guards.
   */
  worktrees: readonly string[];
}

export const UNKNOWN_STATE: RepositoryState = {
  hasCommits: false,
  shallow: false,
  detached: false,
  bare: false,
  branch: null,
  unbornBranch: null,
  status: EMPTY_STATUS,
  operation: 'none',
  ahead: 0,
  behind: 0,
  upstream: null,
  worktrees: [],
};

/** Raw output of the probes, so classification stays pure and testable. */
interface StateProbes {
  /** `git symbolic-ref --quiet HEAD`, empty when detached. */
  symbolicRef: string;
  /** `git rev-parse --verify --quiet HEAD`, empty when there are no commits. */
  headCommit: string;
  /** `git rev-parse --is-shallow-repository` — "true" or "false". */
  isShallow: string;
  /** `git rev-parse --is-bare-repository` — "true" or "false". */
  isBare: string;
}

const isTrue = (value: string): boolean => value.trim() === 'true';

export function classifyState(probes: StateProbes): RepositoryState {
  const ref = probes.symbolicRef.trim();
  const head = probes.headCommit.trim();
  const hasCommits = head !== '';
  const onBranch = ref.startsWith('refs/heads/');
  const name = onBranch ? ref.slice('refs/heads/'.length) : null;

  return {
    hasCommits,
    shallow: isTrue(probes.isShallow),
    bare: isTrue(probes.isBare),
    // An unborn branch is a symbolic ref with no commit — not a detached HEAD.
    detached: hasCommits && !onBranch,
    branch: hasCommits && onBranch ? name : null,
    unbornBranch: !hasCommits && onBranch ? name : null,
    status: EMPTY_STATUS,
    operation: 'none',
    ahead: 0,
    behind: 0,
    upstream: null,
    // The probes say nothing about worktrees; `composeState` supplies the real list.
    worktrees: [],
  };
}

/**
 * The one state object every surface reads (REQ-GIT-010).
 *
 * Composed from a single `git status --porcelain=v2 --branch` plus the cheap rev-parse
 * probes; no surface issues its own query.
 */
export function composeState(
  probes: StateProbes,
  status: WorkingTreeStatus,
  operation: OperationKind,
  worktrees: readonly string[] = [],
): RepositoryState {
  const base = classifyState(probes);
  return {
    ...base,
    status,
    operation,
    worktrees,
    ahead: status.branch.ahead,
    behind: status.branch.behind,
    upstream: status.branch.upstream,
    // `git status --branch` is authoritative for HEAD; the probes agree but this is the
    // single call REQ-GIT-010 wants everything to come from.
    detached: status.branch.detached || base.detached,
    branch: status.branch.head ?? base.branch,
  };
}

/**
 * The warning a shallow repository shows on the log and blame surfaces.
 *
 * The specification's verified wording is "Annotations might be inaccurate in the shallow
 * repository"; this generalises it to whichever surface is asking, because the same
 * incompleteness affects the log.
 */
export function shallowWarning(surface: 'blame' | 'log' | 'history'): Message {
  // The subject is a word inside the sentence, so it is a message nested into it: a
  // language that inflects the noun after "might be" cannot do that with a spliced string.
  const subject = surface === 'blame' ? message('Blame') : message('History');
  return message('{0} might be inaccurate in this shallow repository — it was cloned with a'
    + ' limited depth, so earlier commits are absent.', subject);
}

/**
 * The short form, for a view's header where the sentence does not fit (REQ-GIT-005): the
 * Log's description, and the status-bar item blame shows. The full `shallowWarning` is their
 * tooltip where they have one.
 */
export function shallowNotice(): Message {
  return message('Shallow clone: earlier history is absent');
}

/** The empty-state message a repository with no commits shows instead of an error. */
export function emptyRepositoryMessage(state: RepositoryState): Message {
  // The branch name is git data; the fallback is prose, so it is nested rather than being
  // an English literal dropped into a translated sentence.
  const branch = state.unbornBranch ?? message('the current branch');
  return message('No commits yet. The first commit will create {0}.', branch);
}

/**
 * Whether a refresh has produced anything a subscriber could see (REQ-GIT-037).
 *
 * The defect this exists for: `RepositoryManager` ended every refresh cycle with
 * `changed.fire(this.all)` and never compared the result with what it had already
 * published. It watches the whole workspace, so any save scheduled a refresh, the refresh
 * always fired, and four views repainted — the Repositories and Worktrees lists visibly
 * "(re-)loading all the time", the commit view with them, and Worktrees additionally
 * spawning `git worktree list` each round.
 *
 * `isDeepStrictEqual` rather than a hand-written comparison of the fields that matter,
 * deliberately. A hand-written one has to be extended every time the state grows, and the
 * failure mode of forgetting is **silence** — a real change that no view is told about,
 * which is far worse than the repaint this is removing.
 *
 * The first publication always goes out, even when there are no repositories: "nothing
 * found" is a result, and a view waiting for its first event would otherwise wait for ever.
 */
export function shouldPublish(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[],
): boolean {
  return previous === undefined || !isDeepStrictEqual(previous, next);
}

/** The part of a repository's state the worktree list depends on. */
export interface WorktreeSignal {
  readonly root: string;
  readonly branch: string | null;
  readonly detached: boolean;
  readonly worktrees: readonly string[];
}

/**
 * Whether the worktree list could have changed (REQ-TW-014).
 *
 * `git worktree list` reports each worktree's path and the branch checked out in it, so it
 * is invalidated by the repository set changing, by a worktree being added, removed, pruned
 * or locked, and by any HEAD moving — and by nothing else. A file being saved changes
 * `status.entries` and cannot change any of that, which is the case that was costing a git
 * process every time the working tree was touched.
 */
export function worktreesCouldHaveChanged(
  previous: readonly WorktreeSignal[] | undefined,
  next: readonly WorktreeSignal[],
): boolean {
  if (previous === undefined) return true;
  return !isDeepStrictEqual(previous, next);
}

/** Reduce repositories to what `worktreesCouldHaveChanged` compares. */
export function worktreeSignals(
  repositories: readonly { root: string; state: RepositoryState }[],
): WorktreeSignal[] {
  return repositories.map(({ root, state }) => ({
    root,
    branch: state.branch,
    detached: state.detached,
    worktrees: state.worktrees,
  }));
}

/** The part of a repository's state the *history* depends on. */
export interface HistorySignal {
  readonly root: string;
  readonly branch: string | null;
  readonly detached: boolean;
  /** HEAD's commit, which is what a page of `git log` starts from. */
  readonly head: string | null;
  readonly upstream: string | null;
  readonly ahead: number;
  readonly behind: number;
}

/**
 * Whether the log's rows could have changed (REQ-LOG-100, REQ-GIT-011).
 *
 * The log subscribes to `onDidChange` so that a commit made in an external terminal reaches
 * it within REQ-GIT-011's two seconds. That event fires on any difference in the published
 * state — and most of those differences are `status.entries`, the list of dirty files, which
 * every save changes and which cannot move a single row of history.
 *
 * The cost is not a repaint. A reload re-pages from `skip=0`, which on the 250 000-commit
 * reference repository is **1.2–1.4 s of `git log`** and throws away every page the user had
 * scrolled to. Traced with the log open and nothing in the repository changing, the view
 * re-paged **three times in the first ten seconds** — and two of those were this
 * event carrying a working-tree difference.
 *
 * Same shape as `worktreesCouldHaveChanged` above, and for the same reason: the subscriber
 * knows what its own output depends on, and that is the only place the question can be
 * answered honestly. A tag created elsewhere is **not** covered here — no part of the
 * published state records refs, so the event does not fire for one either, and this changes
 * nothing about that.
 */
export function historyCouldHaveChanged(
  previous: readonly HistorySignal[] | undefined,
  next: readonly HistorySignal[],
): boolean {
  if (previous === undefined) return true;
  return !isDeepStrictEqual(previous, next);
}

/** Reduce repositories to what `historyCouldHaveChanged` compares. */
export function historySignals(
  repositories: readonly { root: string; state: RepositoryState }[],
): HistorySignal[] {
  return repositories.map(({ root, state }) => ({
    root,
    branch: state.branch,
    detached: state.detached,
    head: state.status.branch.oid ?? null,
    upstream: state.upstream,
    ahead: state.ahead,
    behind: state.behind,
  }));
}
