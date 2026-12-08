/**
 * Which way a hunk goes, and what to say when it is already there
 * (REQ-DIF-045, REQ-DIF-046).
 *
 * Pure, because the two decisions this file makes are the whole of the feature and both are
 * worth testing without a window: which of *Apply* / *Revert* a comparison should offer, and
 * how to read the pair of `git apply --check` results that follow.
 */

import { message, type Message } from '../l10n/message';
import { END_OF_OPTIONS } from './revision';

/** The two directions a hunk can travel. */
type HunkAction = 'apply' | 'revert';

/**
 * What the context key carries, `none` included.
 *
 * `none` is not an error state. A comparison whose right-hand side is the working tree or the
 * index has no commit to test ancestry against, and guessing there would be worse than saying
 * nothing — so the menu falls back to offering both, which is what it did before REQ-DIF-045.
 */
export type HunkActionKey = HunkAction | 'none';

/**
 * Is this revision already in `HEAD`'s history?
 *
 * Exit 0 means yes. `--end-of-options` because a ref can be named like a flag, and this is a
 * ref that came out of a diff URI rather than out of a menu — verified against git 2.55, which
 * accepts it here and reports 0 and 1 as documented.
 */
export function ancestryArgs(rev: string, of = 'HEAD'): string[] {
  return ['merge-base', '--is-ancestor', END_OF_OPTIONS, rev, of];
}

/**
 * Put the older of two revisions on the **left**, so the right-hand side is the newer one.
 *
 * REQ-DIF-045's rule reads the right-hand side as the side the green lines come from and asks
 * whether it is already in `HEAD`'s history. That question only means what the requirement
 * says when the pair runs oldest → newest. Every surface that builds a comparison from history
 * already orders it that way — the log sends `comparePair`'s log order, a commit diffs against
 * its own parent — except the two places that take a pair from a person, which had the order
 * they were clicked in.
 *
 * `bIsAncestorOfA` is `ancestryArgs(b, a)` exiting 0. The given order stands unless `b` is
 * positively known to be the older: two tips of diverged branches are neither one's ancestor,
 * there is no older one to find, and keeping what was asked for beats inventing an order.
 */
export function olderFirst<T>(a: T, b: T, bIsAncestorOfA: boolean): [T, T] {
  return bIsAncestorOfA ? [b, a] : [a, b];
}

/**
 * The action a comparison offers (REQ-DIF-045).
 *
 * The deciding revision is the comparison's **right-hand side** — the one the green lines come
 * from — and not "the commit", because a hunk between two trees has no single source commit.
 * If that revision is an ancestor of `HEAD` its changes are already on this branch, so the
 * useful action is to take one back out; if it is not, they are not here yet and the useful
 * action is to bring one in.
 */
export function actionFor(rightRev: string | null, rightInHistory: boolean): HunkActionKey {
  if (rightRev === null || rightRev === '') return 'none';
  return rightInHistory ? 'revert' : 'apply';
}

/** What the two `git apply --check` runs mean together. */
type HunkVerdict = 'proceed' | 'already' | 'refused';

/**
 * Read the pair of checks (REQ-DIF-046).
 *
 * `forwardOk` is the invoked direction's `git apply --check`; `reverseOk` is the opposite
 * direction's. The forward check succeeding is the only thing that authorises a write.
 *
 * The **reverse check is what separates the two failures**, and it is the whole point of
 * running a second one. A patch that will not apply forwards but applies cleanly backwards is
 * a patch whose result the tree already holds — already applied, or already reverted. A patch
 * that fits in neither direction is a file that has moved on for some other reason, and that
 * case keeps git's own words, which name the file and the line a paraphrase would lose.
 */
export function hunkVerdict(forwardOk: boolean, reverseOk: boolean): HunkVerdict {
  if (forwardOk) return 'proceed';
  return reverseOk ? 'already' : 'refused';
}

/** REQ-DIF-046's wording, whole sentences so a translator receives one (REQ-A11Y-020). */
export function alreadyMessage(action: HunkAction): Message {
  return action === 'apply'
    ? message('This change is already applied.')
    : message('This change is already reverted.');
}
