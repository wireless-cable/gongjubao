/**
 * Extract and drop selected changes (REQ-RWR-050, REQ-RWR-051).
 *
 * Both take one commit apart and put it back, using the same detach-rebuild-replay shape as
 * reword and squash. The pivot is `git reset --soft <commit>^`, which stages everything the
 * commit did; `git reset -- <paths>` then removes the chosen files from that staged set,
 * leaving them in the working tree to be committed separately or discarded.
 *
 * Measured on git 2.55, on a commit that both **modified** one file and **added** another,
 * because the added file is where the obvious implementation breaks:
 *
 * - after `reset --soft` then `reset -- new.txt`, `git status` is `M  keep.txt` and
 *   `?? new.txt` — the added file is *untracked*, not merely unstaged;
 * - so `git checkout -- new.txt` is
 *   `error: pathspec 'new.txt' did not match any file(s) known to git`, and only
 *   `git clean -f -- new.txt` removes it;
 * - and `git add` refuses `--end-of-options` before `--`, with
 *   `fatal: pathspec '--' did not match any files`, while `reset`, `checkout` and `clean`
 *   accept it. `git rm` behaves like `add` — for the commands whose primary operand *is* a
 *   pathspec, the terminator ends option parsing completely.
 *
 * Discarding therefore takes both commands, each given only its own files: `clean` the ones the
 * commit added, `checkout` the others. Verified against REQ-RWR-050's acceptance directly:
 * extracting one of two changes produced two commits whose combined tree hash equalled the
 * original's exactly.
 */

import { replayArgs, type RewritePlan, type Step } from './reword';
import { pivotCleanup, pivotRecovery, pivotRestore, pivotSteps, type Pivot } from './pivot';

interface PartialContext {
  readonly commit: string;
  readonly branch: string;
  /** Paths to act on, relative to the repository root. */
  readonly paths: readonly string[];
  /**
   * A root commit has no `<commit>^` to reset to (`fatal: ambiguous argument`): the plan starts on this new orphan
   * branch instead, at the root's index with HEAD unborn, and deletes it at the end. Measured on git 2.56: the
   * steps after the pivot then make the kept commit a root, and the rebase replays the rest onto it.
   */
  readonly orphan?: string | undefined;
  /** Of `paths`, the ones the commit added (Drop Selected Changes removes them rather than restoring them). */
  readonly added?: readonly string[];
  /**
   * Of `paths`, the ones the commit has no entry for (it deleted them, or a selected path it never had): what Drop
   * Selected Changes restored there goes again if the commit is put back (`RewritePlan.restore`).
   */
  readonly missing?: readonly string[];
}

const pivotOf = (context: PartialContext): Pivot => ({ at: context.commit, oldest: context.commit, orphan: context.orphan });

/** REQ-RWR-050's verified label. */
export const EXTRACT_TITLE = 'Extract Selected Changes to Separate Commit';
/** REQ-RWR-051's verified label. */
export const DROP_SELECTED_TITLE = 'Drop Selected Changes';

export const NOTHING_SELECTED = 'Select the files whose changes should be moved.';
export const ALL_SELECTED =
  'Extracting every file would leave the original commit empty. Use Drop Commits to remove it instead.';

/**
 * REQ-RWR-050: the selected files become a new commit placed immediately after the original.
 *
 * The kept part is committed first so the extracted commit sits *after* it, which is what
 * "immediately after the original" means in history order.
 */
export function extractPlan(
  context: PartialContext,
  keptMessage: string,
  extractedMessage: string,
  updateRefsKnown = false,
): RewritePlan {
  return {
    steps: [
      ...pivotSteps(pivotOf(context)),
      // Unstage the selection, leaving it in the working tree.
      { args: ['reset', '--', ...context.paths] },
      { args: ['commit', '--file=-', '--cleanup=verbatim'], stdin: keptMessage },
      // No `--end-of-options` here. Measured on 2.55, `git add --end-of-options -- <path>`
      // is `fatal: pathspec '--' did not match any files`, while `clean` accepts it in exactly
      // that position and behaves correctly — checked by confirming the staged set afterwards,
      // not by trusting the exit code (`reset` and `checkout` do too on 2.44.4 and later, but
      // not on 2.25 to 2.29, so they go without it: `notOptions`). `git rm` is the
      // other one that refuses: for commands whose primary operand *is* a pathspec, the
      // terminator ends option parsing completely. The `--` still separates the paths, which
      // is the protection that matters for a path.
      { args: ['add', '--', ...context.paths] },
      { args: ['commit', '--file=-', '--cleanup=verbatim'], stdin: extractedMessage },
      { args: replayArgs(context.commit, context.branch, updateRefsKnown) },
      ...pivotCleanup(pivotOf(context)),
    ],
    recovery: pivotRecovery(pivotOf(context), context.branch),
    restore: pivotRestore(pivotOf(context), context.branch, context.paths),
    returnTo: context.branch,
  };
}

/**
 * REQ-RWR-051: the selected files' changes leave the commit entirely.
 *
 * `checkout` restores a *tracked* file the commit modified or deleted; `clean` removes one the
 * commit added, which `checkout` cannot see. Each gets only its own files and neither failure is
 * tolerated: one `checkout` of a mixed selection failed as a whole on the added path (`pathspec
 * did not match`) and restored nothing, so the modified file kept the commit's content unstaged
 * into the replay (stopped detached, or with `rebase.autoStash` finished
 * with the dropped change back in the working tree).
 */
export function dropSelectedPlan(context: PartialContext, message: string, updateRefsKnown = false): RewritePlan {
  const added = new Set(context.added ?? []);
  const missing = new Set(context.missing ?? []);
  const tracked = context.paths.filter((path) => !added.has(path));
  const created = context.paths.filter((path) => added.has(path));
  return {
    steps: [
      ...pivotSteps(pivotOf(context)),
      { args: ['reset', '--', ...context.paths] },
      ...(tracked.length > 0 ? [{ args: ['checkout', '--', ...tracked] }] : []),
      ...(created.length > 0 ? [{ args: ['clean', '-f', '--end-of-options', '--', ...created] }] : []),
      { args: ['commit', '--file=-', '--cleanup=verbatim'], stdin: message },
      { args: replayArgs(context.commit, context.branch, updateRefsKnown) },
      ...pivotCleanup(pivotOf(context)),
    ],
    recovery: pivotRecovery(pivotOf(context), context.branch),
    // Only the plan's own paths go back to the commit: what it restored where the commit has no file is removed
    // again, the rest checked out as the commit has it.
    restore: pivotRestore(pivotOf(context), context.branch, context.paths, {
      present: context.paths.filter((path) => !missing.has(path)),
      absent: context.paths.filter((path) => missing.has(path)),
    }),
    returnTo: context.branch,
  };
}

/**
 * The selection with every file the commit changed under a selected path. `reset -- p` is a
 * pathspec, so it also resets `p/q`, a file the commit deleted where it added the file `p`; with `p/q` left out of the
 * `checkout`, the replay met it deleted and unstaged and refused ("cannot rebase: You have unstaged changes"). Dropping
 * `p` drops the deletion that made room for it, as selecting both always did. A selected path the commit did not change
 * stays, as before.
 */
export function withChangesBelow(changed: readonly string[], selection: readonly string[]): string[] {
  const below = changed.filter((path) => !selection.includes(path) && selection.some((each) => path.startsWith(`${each}/`)));
  return [...selection, ...below];
}

/** `a/b/c` → `a`, `a/b`. */
export const leadingDirectories = (path: string): string[] =>
  path.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'));

/**
 * The untracked and ignored files the plan would
 * destroy, from two `git ls-files --others --directory -z` read before anything runs, one of the plan's paths
 * (`atPaths`) and one of the directories its `checkout` needs (`atDirectories`, of `leadingDirectories`).
 * `checkout -- <path>` replaces whatever is at the path and under it, and an untracked file or symlink where it needs a
 * directory (`checkout -- p/q` over a file `p`); `clean -f -- <path>` deletes untracked files at and under it. No commit,
 * stash or blob keeps them. Measured on git 2.56 and 2.25: the listing of `g` is `g` (a file), `g/x.log` (ignored, in a
 * tracked directory), `g/` (an untracked directory) or `g/inner/` (a repository); of `p/q` inside an untracked `p`, it
 * is `p/q`; of a path with nothing there, nothing. Of a directory, `p/` is an untracked directory, which the checkout
 * writes into and so is not in the way; only `p` itself, a file or a symlink, is.
 */
export function inTheWay(atPaths: readonly string[], atDirectories: readonly string[], directories: readonly string[]): string[] {
  // A directory keeps its `/`, so it is named as one (item 6).
  return [...new Set([...atPaths, ...atDirectories.filter((entry) => directories.includes(entry))])];
}

/**
 * Of `git ls-files -v -z` entries (`<tag> <path>`), the paths whose local edit git hides:
 * a lower-case tag is `--assume-unchanged`, `S` (`s` with both) is `--skip-worktree`, which a sparse checkout sets on
 * every path outside its cone.
 */
export const hiddenEdits = (entries: readonly string[]): string[] =>
  entries.filter((entry) => /^([a-z]|S) /.test(entry)).map((entry) => entry.slice(2));

/** The default message for the extracted commit — the original's, marked. */
export function extractedMessage(original: string, paths: readonly string[]): string {
  const subject = original.split('\n')[0] ?? '';
  return paths.length === 1 ? `${subject} (${paths[0]})` : `${subject} (${paths.length} files)`;
}

export type { Step };
