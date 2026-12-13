/**
 * A repository's root row in the Changes view (REQ-CMT-102, REQ-CMT-104, REQ-CMT-105): its branch in words, its
 * *↓ ↑* counts, what a screen reader hears, and which rows its colour bar and its pinned copy cover. Pure.
 */

import { message, type Message } from '../l10n/message';
import type { OperationKind } from '../repository/operation';
import { operationHeader, type HeaderInfo } from '../conflicts/header';
import type { RootedRow } from '../tree-page';
import type { SectionId } from './tree';

/** What a root (and a Repositories view row) reads of a repository's state. */
export interface RootState {
  branch: string | null;
  unbornBranch: string | null;
  detached: boolean;
  hasCommits: boolean;
  /** HEAD's commit, for a detached HEAD. */
  oid: string | null;
  operation: OperationKind;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** The operation header's facts (REQ-CNF-035): a rebase's branch, which HEAD is not while it runs. */
  header?: HeaderInfo | null;
  /** A status that did not answer. */
  stalled?: boolean;
}

/** A repository's state as a root reads it; `header` and `stalled` as the caller knows them. */
export function rootStateOf(
  state: Omit<RootState, 'oid' | 'header' | 'stalled'> & { status: { branch: { oid?: string | null } } }, header?: HeaderInfo | null, stalled?: boolean,
): RootState {
  return {
    branch: state.branch, unbornBranch: state.unbornBranch, detached: state.detached, hasCommits: state.hasCommits,
    oid: state.status.branch.oid ?? null, operation: state.operation, upstream: state.upstream, ahead: state.ahead, behind: state.behind,
    header: header ?? null, stalled: stalled === true,
  };
}

/** The branch an operation works on, else HEAD's branch. */
const nameOf = (state: RootState): string | null => state.header?.branch ?? state.branch ?? state.unbornBranch;
const shortOf = (state: RootState): string => state.oid?.slice(0, 7) ?? '?';

/** The branch in words, without parentheses: *main*, *a1b2c3d, detached*, *main, no commits yet*, *rebasing release/2.4*. */
const BRANCH: Partial<Record<OperationKind, string>> = {
  merge: 'merging {0}', rebase: 'rebasing {0}', 'cherry-pick': 'cherry-picking {0}', revert: 'reverting {0}', bisect: 'bisecting {0}',
};

export function branchWords(state: RootState): Message {
  const doing = BRANCH[state.operation];
  if (doing) return message(doing, nameOf(state) ?? shortOf(state));
  if (state.detached) return message('{0}, detached', shortOf(state));
  if (!state.hasCommits) return message('{0}, no commits yet', nameOf(state) ?? '');
  return message('{0}', nameOf(state) ?? '');
}

/** The branch after a root's name, in parentheses: *(main)*. */
export function rootBranch(state: RootState): Message {
  return message('({0})', branchWords(state));
}

/** The Repositories view's icon, which a root has too: an operation or a stalled status, a detached HEAD, a branch. */
export function rootIcon(state: Pick<RootState, 'operation' | 'detached' | 'stalled'>): 'warning' | 'git-commit' | 'git-branch' {
  return state.operation !== 'none' || state.stalled ? 'warning' : state.detached ? 'git-commit' : 'git-branch';
}

/** *↓1 ↑2*: only with an upstream, and only the numbers that are not 0; '' otherwise. Git's arrows, not words. */
export function rootTracking(state: Pick<RootState, 'upstream' | 'ahead' | 'behind'>): string {
  if (!state.upstream) return '';
  return [state.behind > 0 ? `↓${state.behind}` : '', state.ahead > 0 ? `↑${state.ahead}` : ''].filter(Boolean).join(' ');
}

const SECTION_WORDS: Record<SectionId, string> = {
  conflicts: '{0} {0,choice,1#conflicted file|2#conflicted files}',
  staged: '{0} {0,choice,1#staged change|2#staged changes}',
  unstaged: '{0} {0,choice,1#unstaged change|2#unstaged changes}',
  unversioned: '{0} {0,choice,1#unversioned file|2#unversioned files}',
  ignored: '{0} {0,choice,1#ignored file|2#ignored files}',
  compared: '{0} {0,choice,1#file|2#files}',
};

/** A root's count: all its changes (A), or that section's (B). */
const counted = (count: number, section?: SectionId): Message => message(section ? SECTION_WORDS[section] : '{0} {0,choice,1#change|2#changes}', count);

/** What a screen reader hears of the branch. */
const SPOKEN: Partial<Record<OperationKind, string>> = {
  merge: 'merging {0}', rebase: 'rebasing {0}', 'cherry-pick': 'cherry-picking {0}', revert: 'reverting {0}', bisect: 'bisecting {0}',
};

/**
 * The root as a screen reader hears it: *gongjubao, branch main, 1 behind, 2 ahead, 5 changes*; under a section (B)
 * the count is that section's (*3 unstaged changes*).
 */
export function rootSpoken(label: string, state: RootState, count: number, section?: SectionId): Message[] {
  const doing = SPOKEN[state.operation];
  const where = doing ? message(doing, nameOf(state) ?? shortOf(state))
    : state.detached ? message('detached at {0}', shortOf(state))
      : !state.hasCommits ? message('branch {0}, no commits yet', nameOf(state) ?? '') : message('branch {0}', nameOf(state) ?? '');
  return [
    message('{0}', label),
    where,
    ...(state.upstream && state.behind > 0 ? [message('{0} behind', state.behind)] : []),
    ...(state.upstream && state.ahead > 0 ? [message('{0} ahead', state.ahead)] : []),
    counted(count, section),
  ];
}

/**
 * A root's tooltip after its name and path: *On main, tracking origin/main* (or *No upstream branch*, *Detached at
 * a1b2c3d*, *No commits yet*, an operation's header with its progress), then *1 behind, 2 ahead · 5 changes*.
 */
export function rootTooltip(state: RootState, count: number, section?: SectionId): Message[] {
  const header = state.header && state.operation !== 'none' ? operationHeader(state.header) : null;
  const where = header ? (header.description ? message('{0}, {1}', header.label, header.description) : header.label)
    : state.detached ? message('Detached at {0}', shortOf(state))
      : !state.hasCommits ? message('No commits yet')
        : state.upstream ? message('On {0}, tracking {1}', nameOf(state) ?? '', state.upstream) : message('No upstream branch');
  const behind = state.upstream ? state.behind : 0;
  const ahead = state.upstream ? state.ahead : 0;
  const tracking = behind > 0 && ahead > 0 ? message('{0} behind, {1} ahead', behind, ahead)
    : behind > 0 ? message('{0} behind', behind) : ahead > 0 ? message('{0} ahead', ahead) : null;
  return [where, tracking ? message('{0} · {1}', tracking, counted(count, section)) : counted(count, section)];
}

/**
 * REQ-CMT-104: for each row, the index of the root row it is in (the root itself included), or -1 for a row in no
 * root (a section in B, an operation header). Rows next to each other with one root have one unbroken bar.
 */
export function rootIndexes(rows: readonly RootedRow[]): number[] {
  let root = -1;
  return rows.map((row, index) => {
    if (row.kind === 'repository') root = index;
    else if (root >= 0 && row.level <= rows[root]!.level) root = -1;
    return root;
  });
}
