/**
 * Which ref "Yours" and "Theirs" actually name (REQ-CNF-004).
 *
 * The requirement calls the ours/theirs inversion during rebase *"the most common source of a
 * user resolving a conflict backwards"*, and forbids passing git's raw labels through.
 *
 * Measured on git 2.55, rebasing `feature` onto `main` with a conflicting file:
 *
 * - `git checkout --ours` produced **main**'s content and `--theirs` produced **feature**'s;
 * - `HEAD` is **detached**, so "the current branch" is not even available to name;
 * - `.git/rebase-merge/head-name` is `refs/heads/feature` — the branch being rebased, which
 *   is the *theirs* side — and `onto` is the commit `main` points at.
 *
 * So the obvious implementation, "Yours is the branch I am on", is wrong in exactly the case
 * that matters. During a merge or a cherry-pick it is right: `HEAD` stays on `main`, ours is
 * `main`, theirs is `MERGE_HEAD` / `CHERRY_PICK_HEAD`.
 */

import type { OperationKind } from '../repository/operation';

interface SideRefs {
  /** What git's `--ours` is, named. */
  readonly yours: string;
  /** What git's `--theirs` is, named. */
  readonly theirs: string;
}

export interface ConflictContext {
  readonly operation: OperationKind;
  /** `HEAD`'s branch, or `null` when detached — which it is throughout a rebase. */
  readonly branch: string | null;
  /** `.git/rebase-merge/head-name`, the branch being rebased. */
  readonly rebaseHeadName: string | null;
  /** The ref or description the rebase is replaying onto. */
  readonly rebaseOnto: string | null;
  /** `MERGE_HEAD`, `CHERRY_PICK_HEAD` or `REVERT_HEAD`, described. */
  readonly incoming: string | null;
}

const shortRef = (ref: string) => ref.replace(/^refs\/heads\//, '');

export function sidesFor(context: ConflictContext): SideRefs {
  if (context.operation === 'rebase') {
    // The inversion, stated once. REQ-CNF-004's acceptance: rebasing `feature` onto `main`,
    // "Yours" names `main` and "Theirs" names `feature`.
    return {
      yours: context.rebaseOnto ?? 'the base branch',
      theirs: shortRef(context.rebaseHeadName ?? 'the branch being rebased'),
    };
  }
  return {
    yours: context.branch ?? 'HEAD',
    theirs: context.incoming ?? 'the incoming change',
  };
}

/** The specification's verified merge-tool column headings, with the ref interpolated. */
export function columnTitles(sides: SideRefs): { yours: string; theirs: string } {
  return { yours: `Yours (${sides.yours})`, theirs: `Theirs (${sides.theirs})` };
}
