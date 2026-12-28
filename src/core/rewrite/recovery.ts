/**
 * Recovery points (REQ-RWR-063).
 *
 * *"Every rewriting operation MUST record the prior HEAD of every affected ref before
 * starting, and MUST include a 'Restore' action in its completion notification valid for
 * the session."*
 *
 * Two things about git shaped this, both measured on 2.55.
 *
 * **`update-ref` takes an old value, and verifies it.** `git update-ref <ref> <new> <old>`
 * refuses when the ref has moved: `cannot lock ref 'refs/heads/main': is at <actual> but
 * expected <given>`. That is a compare-and-swap, and it is what stops Restore from
 * discarding work done after the recovery point was taken — the failure mode that would
 * make a safety feature the most dangerous button in the extension.
 *
 * **`update-ref` alone leaves the working tree behind.** Restoring the *checked-out* branch
 * with it moved `HEAD` and left the files as they were: `git status` reported the
 * difference as a staged modification. So the current branch is restored with
 * `reset --hard`, and the CAS is run first, on its own, purely to establish that the ref
 * has not moved — `reset --hard` has no old-value argument of its own.
 */

import { message, type Message } from '../l10n/message';

interface RefSnapshot {
  /** Full ref name, e.g. `refs/heads/main`. */
  readonly ref: string;
  /** The SHA the ref held before the operation. */
  readonly sha: string;
  /** True for the ref `HEAD` pointed at, which restores differently. */
  readonly checkedOut: boolean;
}

export interface RecoveryPoint {
  /** The operation's own title, for the notification. */
  readonly action: string;
  readonly takenAt: number;
  readonly refs: readonly RefSnapshot[];
}

/**
 * What to snapshot before starting: every ref the operation could move.
 *
 * A space between the fields and a newline between records — safe rather than lucky, since
 * `git check-ref-format` forbids both a space and a newline in a ref name, so neither can
 * appear inside a field. Measured output is exactly
 * `refs/heads/main <sha>` and one record per line.
 *
 * The first version used `%(refname)%00%(objectname)` and split *records* on the NUL. But
 * the NUL sits **between the two fields**, not between records, so every record after the
 * first arrived as `<sha>` newline `refs/heads/next`. Caught by measuring the bytes rather
 * than trusting the format string.
 */
export function snapshotArgs(): string[] {
  return ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'];
}

export function parseSnapshot(stdout: string, checkedOutRef: string | null): RefSnapshot[] {
  const refs: RefSnapshot[] = [];
  for (const line of stdout.split('\n')) {
    const [ref, sha] = line.trim().split(' ');
    if (!ref || !sha) continue;
    refs.push({ ref, sha, checkedOut: ref === checkedOutRef });
  }
  return refs;
}

/**
 * Which refs actually moved.
 *
 * A recovery point covering forty branches would offer to "restore" thirty-nine that were
 * never touched — and each of those is a chance to undo something the operation did not
 * do. Restore acts only on what changed.
 */
export function movedRefs(
  before: readonly RefSnapshot[],
  after: readonly RefSnapshot[],
): RefSnapshot[] {
  const now = new Map(after.map((entry) => [entry.ref, entry.sha]));
  // A ref that is gone moved too (Undo Commit of a root commit deletes the branch).
  return before.filter((entry) => now.get(entry.ref) !== entry.sha);
}

/**
 * The commands that restore one ref.
 *
 * Two of them for the checked-out branch, and the order matters: the compare-and-swap runs
 * **first**, so a ref that moved since the snapshot stops the whole thing before
 * `reset --hard` has touched anything. Running the reset first and checking afterwards
 * would be checking whether we had already destroyed something.
 */
export function restoreArgsFor(snapshot: RefSnapshot, current: string): string[][] {
  if (!snapshot.checkedOut) return [['update-ref', '--end-of-options', snapshot.ref, snapshot.sha, current]];
  return moveCheckedOut(snapshot.ref, current, snapshot.sha).steps;
}

/**
 * Move the checked-out ref (`refs/heads/<b>`, or `HEAD`
 * when detached) from `from` to `to` and bring the index and working tree along **keeping local
 * changes**, never `reset --hard`. The compare-and-swap moves the ref only if it is still at
 * `from`; `read-tree -m -u <from> <to>` is the two-tree merge `checkout` does, which refuses
 * rather than overwrite a local change. If it refuses, `undo` puts the ref back where it was.
 */
export function moveCheckedOut(ref: string, from: string, to: string, gone?: { emptyTree: string; zero: string }): { steps: string[][]; undo: string[] } {
  const detached = ref === 'HEAD';
  // A ref that no longer exists is created only if it still does not (`zero` as the old value),
  // and the tree it moves from is the empty one.
  const old = gone ? gone.zero : from;
  return {
    steps: [
      ['update-ref', ...(detached ? ['--no-deref'] : []), '--end-of-options', ref, to, old],
      ['read-tree', '-m', '-u', '--end-of-options', gone ? gone.emptyTree : from, to],
    ],
    undo: gone ? ['update-ref', '-d', '--end-of-options', ref, to] : ['update-ref', ...(detached ? ['--no-deref'] : []), '--end-of-options', ref, from, to],
  };
}

/** The commits a restore takes off the branch, for the confirmation: `git log` of this, read by `commitLines`. */
export function droppedByRestoreArgs(from: string, to: string): string[] {
  return ['log', '--format=%h%x00%s', '-z', `--max-count=${RESTORE_LISTED + 1}`, '--end-of-options', `${to}..${from}`, '--'];
}

/** How many dropped commits the confirmation lists; the log reads one more, to know there are more. */
export const RESTORE_LISTED = 10;

/** The confirmation before a Restore moves a branch back. */
export function restoreConfirmation(ref: string, to: string, dropped: readonly string[]): Message {
  // The log stops one past what is listed, so that many lines is "more than", not a count.
  if (dropped.length > RESTORE_LISTED) {
    return message('Restore {0} to {1}? More than {2} commits leave the branch (the first {2} are listed below; the reflog keeps them for a while). Uncommitted changes are kept; if one is in the way, nothing is changed.', short(ref), to.slice(0, 8), RESTORE_LISTED);
  }
  return dropped.length === 0
    ? message('Restore {0} to {1}? Uncommitted changes are kept; if one is in the way, nothing is changed.', short(ref), to.slice(0, 8))
    : message('Restore {0} to {1}? {2,choice,1#1 commit leaves|2#{2} commits leave} the branch (listed below; the reflog keeps {2,choice,1#it|2#them} for a while). Uncommitted changes are kept; if one is in the way, nothing is changed.', short(ref), to.slice(0, 8), dropped.length);
}

/** Refused because HEAD is no longer on the ref the operation recorded. */
export function restoreElsewhere(recorded: string, now: string | null): Message {
  return message('{0} was recorded, but HEAD is now {1}. Restoring would move the wrong branch, so nothing was changed.', short(recorded), now === null ? 'detached' : short(now));
}

/** REQ-RWR-063: the notification's action, and what it says. */
export const RESTORE_ACTION = 'Restore';

export function restoreOffer(point: RecoveryPoint, moved: readonly RefSnapshot[]): Message {
  const first = moved[0];
  if (moved.length === 1 && first) {
    return message('{0} finished. Restore returns {1} to {2}.',
      point.action, short(first.ref), first.sha.slice(0, 8));
  }
  return message('{0} finished. Restore returns {1} branches to where they were.',
    point.action, moved.length);
}

/**
 * Why a restore was refused.
 *
 * Named rather than swallowed: a Restore that silently does nothing is worse than one that
 * refuses, because the user believes their work is back.
 */
export function restoreRefused(ref: string, expected: string, actual: string): Message {
  return message('{0} has moved since {1} was recorded — it is now at {2}. Restoring would'
    + ' discard that. Nothing was changed.',
    short(ref), expected.slice(0, 8), actual.slice(0, 8));
}

const short = (ref: string) => ref.replace(/^refs\/heads\//, '');
