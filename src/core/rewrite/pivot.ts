/**
 * The pivot of a rewrite that folds commits into one new commit: the commits' changes staged over the parent of the
 * oldest, or, when the oldest is a root commit, over nothing.
 *
 * A root has no `<oldest>^` to reset to (`fatal: ambiguous argument`). Measured on git 2.56 in a scratch repository:
 * `checkout --orphan <branch> <at>` leaves HEAD unborn with `<at>`'s index, so the next commit is a root, and the
 * plan's `rebase --onto HEAD` replays the rest onto it; the orphan branch is deleted at the end.
 */
import type { Step } from './reword';
import { notOptions } from '../git/invocation';

export interface Pivot {
  /** The commit whose tree is staged. */
  readonly at: string;
  /** The oldest commit folded: the reset goes to its parent. */
  readonly oldest: string;
  /** Set when `oldest` is a root commit: the orphan branch to start on, a name no branch has. */
  readonly orphan?: string | undefined;
}

export const pivotSteps = (pivot: Pivot): Step[] => (pivot.orphan
  // `--no-overwrite-ignore`, as the detached pivot: without it `--orphan` overwrote an ignored file `at` tracks, exit 0
  // (git 2.56), and the replay could then delete it.
  ? [{ args: ['checkout', '--no-overwrite-ignore', '--orphan', ...notOptions(pivot.orphan, pivot.at), '--'] }]
  : [
    { args: ['checkout', '--no-overwrite-ignore', '--detach', ...notOptions(pivot.at), '--'] },
    { args: ['reset', '--soft', ...notOptions(`${pivot.oldest}^`), '--'] },
  ]);

/**
 * Back onto a branch after a rewrite. The trailing `--` makes a name that is only a path "invalid reference"
 * instead of `checkout <path>`, which overwrote that file's local changes with exit 0 (measured on
 * 2.25, 2.29, 2.44.4 and 2.56); `--no-guess` keeps `<name> --` from creating a branch from `origin/<name>`.
 */
export const backArgs = (branch: string): string[] => ['checkout', '--no-guess', ...notOptions(branch), '--'];

/** The last step: the orphan branch goes once the rebase has moved the branch. */
export const pivotCleanup = (pivot: Pivot): Step[] =>
  (pivot.orphan ? [{ args: ['branch', '-D', '--end-of-options', pivot.orphan] }] : []);

/**
 * A failure leaves the orphan branch checked out: back to the branch first, then the orphan goes. That checkout
 * has no `--no-overwrite-ignore`, for the reason `RewriteOperations.execute` gives for its own way back.
 */
export const pivotRecovery = (pivot: Pivot, branch: string): string[][] => [
  ['rebase', '--abort'],
  ...(pivot.orphan ? [backArgs(branch), ['branch', '-D', '--end-of-options', pivot.orphan]] : []),
];

/**
 * `RewritePlan.restore` for a pivot: the commit back, touching only the plan's own
 * `paths`, then, on the orphan branch, the way back and its deletion. A mixed reset to the commit (`--no-quiet`: on git
 * 2.25 to 2.29 `-q`, or `reset.quiet`, skipped the index refresh, and the checkout then rewrote files that were already
 * the commit's, failing in a read-only directory); then, of `written` (what Drop Selected Changes wrote), `clean` of the
 * paths the commit lacks, which the plan had restored, and `checkout --no-recurse-submodules <commit> --` of the others
 * (with `submodule.recurse` on, the checkout moved a submodule's HEAD and dropped an edit in it; measured on 2.25,
 * 2.29 and 2.56 that the option keeps it). Never `reset --hard`: it
 * overwrote every tracked file that differed from the commit, a file the user saved while a slow hook ran, an
 * `--assume-unchanged` file's edit, a hook's own edit, and no object kept them. `own` is what `execute` checks first
 * (`RewriteOperations.restoreBlocked`): with the index changed outside `paths`, none of it runs; when the restore
 * `writes` them and a file outside `paths` changed, something not the plan's is at or under them, or one of them is on
 * disk neither as the commit nor as its parent has it, only the mixed reset runs (it writes no file). The steps run in
 * order and stop at the first that fails. Extract writes no file, so its restore is the mixed reset alone.
 */
export interface Restore {
  readonly steps: readonly string[][];
  readonly orphan?: string | undefined;
  readonly own: { readonly commit: string; readonly parent: string | null; readonly paths: readonly string[]; readonly writes: boolean };
}

export const pivotRestore = (
  pivot: Pivot, branch: string, paths: readonly string[], written?: { readonly present: readonly string[]; readonly absent: readonly string[] },
): Restore => ({
  steps: [
    ['reset', '--no-quiet', ...notOptions(pivot.at), '--'],
    ...(written && written.absent.length > 0 ? [['clean', '-f', '-q', '--end-of-options', '--', ...written.absent]] : []),
    ...(written && written.present.length > 0 ? [['checkout', '--no-recurse-submodules', ...notOptions(pivot.at), '--', ...written.present]] : []),
    ...(pivot.orphan ? [backArgs(branch), ['branch', '-D', '--end-of-options', pivot.orphan]] : []),
  ],
  orphan: pivot.orphan,
  own: { commit: pivot.at, parent: pivot.orphan ? null : `${pivot.oldest}^`, paths, writes: written !== undefined },
});
