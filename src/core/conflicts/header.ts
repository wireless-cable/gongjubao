/**
 * The operation header at the top of Changes (REQ-CNF-035; DESIGN.md §11.8).
 *
 * One line while a merge, rebase, cherry-pick or revert is in progress: what it is in REQ-CNF-030's words, its commit
 * and subject, git's progress for a rebase, and Abort. A rebase this extension started for Modify Commit or Drop
 * Commits says so (REQ-RWR-005), so the user does not take it for a rebase of their own.
 */

import { message, type Message } from '../l10n/message';
import type { OperationKind } from '../repository/operation';

/** What the header is drawn from, read from the git directory by the adapter. */
export interface HeaderInfo {
  readonly operation: Exclude<OperationKind, 'none' | 'bisect'>;
  /** The checked-out branch, or the branch being rebased; null when detached. */
  readonly branch: string | null;
  /** A merge's other side, a rebase's onto, named (a branch, else an abbreviated hash). */
  readonly other: string | null;
  /** The commit being applied (cherry-pick, revert) or where a rebase stopped, abbreviated. */
  readonly commit: string | null;
  readonly subject: string | null;
  /** HEAD, abbreviated: git's *ours*. */
  readonly head: string | null;
  /** A rebase's step and its count (`rebase-merge/msgnum` and `end`). */
  readonly progress: { readonly done: number; readonly total: number } | null;
  /** The rewrite this rebase is, when this extension started it (REQ-RWR-005, REQ-RWR-004). */
  readonly rewrite: {
    readonly kind: 'modify' | 'drop';
    readonly commit: string;
    readonly subject: string;
    /** The commits after the rewritten one that are replayed. */
    readonly later: number;
  } | null;
}

/** The header's two lines: what is in progress, and how far (null when there is nothing to add). */
export function operationHeader(info: HeaderInfo): { label: Message; description: Message | null } {
  const { rewrite } = info;
  if (rewrite) {
    const label = rewrite.kind === 'modify'
      ? message('Modifying {0} · {1}', rewrite.commit, rewrite.subject)
      : message('Dropping {0} · {1}', rewrite.commit, rewrite.subject);
    // Modify's first step is its own `edit`, so a replay's count leaves it out; a drop replays from its first step.
    const offset = rewrite.kind === 'modify' ? 1 : 0;
    const { progress, commit } = info;
    if (progress !== null && commit !== null && progress.done - offset >= 1) {
      return { label, description: message('Replay stopped at {0} ({1} of {2}): {3}', commit,
        progress.done - offset, Math.max(rewrite.later, progress.total - offset), info.subject ?? '') };
    }
    return {
      label,
      description: rewrite.later === 0 ? message('No later commits to replay.')
        : message('{0} later {0,choice,1#commit|2#commits} will be replayed onto it', rewrite.later),
    };
  }
  const progress = info.progress === null ? null : message('{0} of {1}', info.progress.done, info.progress.total);
  switch (info.operation) {
    case 'merge':
      return {
        label: info.other !== null && info.branch !== null ? message('Merging {0} into {1}', info.other, info.branch)
          : info.other !== null ? message('Merging {0}', info.other) : message('Merging'),
        description: null,
      };
    case 'rebase':
      return {
        label: info.branch !== null && info.other !== null ? message('Rebasing {0} onto {1}', info.branch, info.other)
          : info.other !== null ? message('Rebasing onto {0}', info.other) : message('Rebasing'),
        description: progress,
      };
    case 'cherry-pick':
      return {
        label: info.commit !== null ? message('Cherry-picking {0} · {1}', info.commit, info.subject ?? '') : message('Cherry-picking'),
        description: null,
      };
    case 'revert':
      return {
        label: info.commit !== null ? message('Reverting {0} · {1}', info.commit, info.subject ?? '') : message('Reverting'),
        description: null,
      };
  }
}

/**
 * REQ-CNF-004: what Accept Yours and Accept Theirs take, named by ref and commit for their tooltips. During a rebase
 * git's ours is the rewritten history on the onto side and theirs the commit being replayed from the branch.
 */
export function sideNames(info: HeaderInfo): { yours: string; theirs: string } {
  const join = (...parts: (string | null)[]) => parts.filter((part): part is string => part !== null && part !== '').join(' · ');
  // A rewrite's replay puts the rewritten branch on git's ours side, so it is named, not its bare onto hash.
  if (info.operation === 'rebase' && info.rewrite && info.branch !== null) return { yours: join(`${info.branch} (rewritten)`, info.head), theirs: join(info.branch, info.commit) };
  if (info.operation === 'rebase') return { yours: join(info.other ?? 'HEAD', info.head), theirs: join(info.branch, info.commit) };
  if (info.operation === 'merge') return { yours: join(info.branch ?? 'HEAD', info.head), theirs: join(info.other, info.commit) };
  return { yours: join(info.branch ?? 'HEAD', info.head), theirs: join(info.commit, info.subject) };
}

/** A step counter git wrote (`msgnum`, `end`), or null for anything but a positive whole number. */
export function counter(text: string | null): number | null {
  if (text === null || !/^\d+$/.test(text.trim())) return null;
  const value = Number(text.trim());
  return value > 0 ? value : null;
}
