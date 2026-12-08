/**
 * One revision open at a time, with its diff beneath it (REQ-HIS-032).
 *
 * The behaviour asked for is a state machine and nothing else: *"clicking on the history
 * element again, this diff shall close again. clicking on a different history element, the
 * selected one shrinks back again and the other one expands with it's diff view"*. That is the
 * whole rule, it is three lines, and it belongs where a test can drive it — the webview that
 * renders the result cannot be loaded by tier 1.
 */

import { PATCH_SOURCE_OPTIONS } from '../patch/apply';

/** Which revision's diff is open, or `null` for none. */
export type Expansion = string | null;

/**
 * Fold an activation into the expansion.
 *
 * At most one row is ever open, which is what makes this an accordion rather than a set of
 * toggles: activating a different row closes the one that was open without a separate step.
 */
export function toggleExpansion(open: Expansion, activated: string): Expansion {
  return open === activated ? null : activated;
}

/**
 * Drop an expansion whose revision is no longer listed.
 *
 * The history re-runs when the file changes, when the scope changes and when a tab is
 * selected. An expansion left pointing at a commit the new list does not contain would render
 * a diff under no row at all.
 */
export function reconcileExpansion(open: Expansion, hashes: readonly string[]): Expansion {
  return open !== null && hashes.includes(open) ? open : null;
}

/**
 * What the two actions in the expanded diff's menu do (REQ-HIS-032, REQ-DIF-043).
 *
 * `cherry-pick` applies the commit's change to this file into the working tree; `revert`
 * applies it backwards. Both are the same `git apply` that REQ-DIF-043 describes, and the
 * requirement is explicit that this must reuse it rather than grow a second implementation —
 * so the only thing decided here is the direction.
 */
type ChangeAction = 'cherry-pick' | 'revert';

export const REVERSES: Readonly<Record<ChangeAction, boolean>> = {
  'cherry-pick': false,
  revert: true,
};

/**
 * The `git diff` arguments for one commit's change to one file.
 *
 * A commit against its first parent, which is what "the change this commit made" means. Merge
 * commits are the case worth stating: `<hash>^1..<hash>` reads the merge as the branch that
 * came in, which is the diff a person expects to see under a merge row — `git show` on a merge
 * shows nothing at all by default, which would render an empty accordion and look broken.
 */
export function changeArgs(hash: string, path: string): string[] {
  return ['diff', ...PATCH_SOURCE_OPTIONS, '--end-of-options', `${hash}^1`, hash, '--', path];
}

