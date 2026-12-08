/**
 * The one predicate that decides whether a commit may be rewritten
 * (REQ-RWR-060, REQ-RWR-061, REQ-RWR-062).
 *
 * REQ-RWR-060 is emphatic: *"Every rewriting command MUST consult it. No command may
 * implement its own check."* That is why this takes a description of the action rather
 * than a name it switches on — a caller cannot get a different answer by being a different
 * command, only by being a genuinely different kind of operation.
 *
 * The acceptance is the test of whether that held: adding a branch to the protected list
 * must disable Drop, Undo, Reword, Squash, Fixup, Reset and Interactive Rebase **in one
 * change**. If any of them had its own check, one change would not be enough.
 */

import type { OperationKind } from '../repository/operation';
import { isProtected } from '../commit/amend';
import { message, type Message, type MessageArg } from '../l10n/message';

/** What the caller wants to do. Not which command it is. */
interface RewriteAction {
  /** The action's own title, for the message. The specification's phrasings name it. */
  readonly title: string;
  /** Rewrites published history, so a protected branch refuses it. */
  readonly rewritesHistory: boolean;
  /** Needs the commit to be reachable from the branch being rewritten. */
  readonly needsCurrentBranch?: boolean;
  /** Meaningless on a commit with more than one parent. */
  readonly refusesMerges?: boolean;
  /**
   * Replays the commits above the target with a plain rebase, which leaves merges out:
   * refused while one is there rather than flattening it.
   */
  readonly replaysDescendants?: boolean;
  /** Cannot run with uncommitted changes (REQ-RWR-062). */
  readonly needsCleanTree?: boolean;
  /**
   * git runs it as a rebase, whose clean-tree check leaves submodules out, so the dirty probe does too, except a staged
   * pointer or a typechange, which it refuses (`rebaseDirt`). Set only where the change
   * really is a rebase.
   */
  readonly viaRebase?: boolean;
  /**
   * A commit already on the upstream is allowed after a warning instead of refused. Set only on
   * Modify and Drop; every other rewrite still refuses. A protected branch is checked first and still refuses.
   */
  readonly warnsWhenPushed?: boolean;
}

interface RewriteContext {
  /** Abbreviated, because every message that names a commit shows it abbreviated. */
  readonly abbreviated: string;
  readonly branch: string | null;
  readonly parents: number;
  readonly onCurrentBranch: boolean;
  /** The commit is already on the upstream. */
  readonly pushed: boolean;
  readonly protectedPatterns: readonly string[];
  readonly operation: OperationKind;
  readonly dirty: boolean;
  /** Merge commits a replay would carry, when known; the menu does not count them. */
  readonly mergesAbove?: number;
}

/**
 * A refusal, and what the user can do about it.
 *
 * `remedy: 'stash'` is the only one the extension can offer to perform, and REQ-RWR-062
 * requires that it does: "MUST check first and offer to stash, rather than starting and
 * failing halfway". The rest are states the user has to leave themselves.
 */
type Verdict =
  /** `pushed`: allowed only after the pushed warning (`warnsWhenPushed`). */
  | { readonly allowed: true; readonly pushed?: true }
  | { readonly allowed: false; readonly reason: Message; readonly remedy: 'stash' | null };

const ALLOWED: Verdict = { allowed: true };

/**
 * The specification's verified phrasings, shared with REQ-LOG-091's menu so the two cannot differ.
 *
 * The command title and the operation are arguments rather than parts of the sentence.
 * The title is one string the manifest already localises through `package.nls.json`, and
 * the operation is git's own word for what is in progress (REQ-A11Y-022) — a translated
 * `rebase` is a state nobody can search for.
 */
export const cannotDuring = (title: string, operation: Exclude<OperationKind, 'none'>): Message =>
  message('Cannot {0} during {1}', title, operation);
export const notInCurrentBranch = (abbreviated: string): Message =>
  message('Commit {0} is not in the current branch', abbreviated);

/**
 * Whether a commit is on the current branch, asked of git at the command, not left to the
 * Log menu (the palette, a keybinding and `invoke` skip it). Exit 0: it is an ancestor of HEAD (or HEAD itself).
 */
export const onHeadArgs = (hash: string): string[] => ['merge-base', '--is-ancestor', '--end-of-options', hash, 'HEAD'];
export const hasParents = (abbreviated: string, parents: number): Message =>
  message('Commit {0} has {1} parents', abbreviated, parents);
export const branchIsProtected = (title: string, branch: MessageArg): Message =>
  message('Cannot {0}: {1} is protected', title, branch);
export const alreadyPushed = (title: string, abbreviated: string): Message =>
  message('Cannot {0}: {1} is already on the upstream, and rewriting it would force others'
    + ' to recover', title, abbreviated);
export const mergeAbove = (title: string, abbreviated: string): Message =>
  message('Cannot {0}: the commits after {1} include a merge, and replaying them would flatten it', title, abbreviated);
export const treeIsDirty = (title: string): Message =>
  message('{0} needs a clean working tree.', title);

/**
 * A staged submodule pointer, or a submodule replaced by a file (`rebaseDirt`'s
 * `pointers`), which git's rebase starts over and then stops on, and which a stash cannot set aside.
 */
export const submodulePointerStaged = (title: string, paths: readonly string[]): Message =>
  message('{0} was not started: {1} {2,choice,1#is a submodule|2#are submodules} whose pointer is staged or which a file replaced. A rebase would stop on {2,choice,1#it|2#them}, and a stash cannot set {2,choice,1#it|2#them} aside. Commit or unstage the submodule pointer first.',
    title, paths.join(', '), paths.length);

/**
 * The warning before a Modify or Drop of a commit already on `upstream`, in the amend warning's words
 * (`amendWarning`); `later` is the commits after it, which are rewritten too.
 */
export const pushedWarning = (kind: 'modify' | 'drop', abbreviated: string, upstream: string, later: number): { text: Message; detail: Message } => ({
  // The modal's bold title, then its detail (as Modify's unstaged-files modal).
  text: message('{0} is already on {1}.', abbreviated, upstream),
  detail: message('{0} publishing the result needs a force push to {1}, which overwrites what the remote has and breaks anyone who has already pulled it.',
    kind === 'modify'
      ? (later === 0 ? message('Modifying it rewrites it;') : message('Modifying it rewrites it and the {0} {0,choice,1#commit|2#commits} after it;', later))
      : (later === 0 ? message('Dropping it rewrites the branch;') : message('Dropping it rewrites the {0} {0,choice,1#commit|2#commits} after it;', later)),
    upstream),
});

/**
 * May this action run?
 *
 * **The order of the checks is the order of usefulness, not of severity.** A user
 * mid-rebase who is also on a protected branch can do something about the rebase now; the
 * protection is not something they can act on at all. Reporting the least specific reason
 * first sends people to fix the wrong thing — which is why `bisect` is deliberately *not*
 * a refusal: REQ-RWR-061 names merge, rebase, cherry-pick and revert, and a bisect does not
 * hold a half-applied commit the way those four do.
 */
export function mayRewrite(action: RewriteAction, context: RewriteContext): Verdict {
  // REQ-RWR-061, and note what it actually says: *"No **rewriting** operation may start
  // while a merge, rebase, cherry-pick or revert is in progress."* The gate is on the
  // action, not on the repository alone.
  //
  // An earlier version tested only the operation, and the menu — which routes every item
  // through here — greyed out `Copy Revision Number` mid-rebase with "Cannot Copy Revision
  // Number during rebase". Copying a hash is safe at any time, and a refusal that is
  // obviously wrong teaches the user to stop reading the reasons.
  if (action.rewritesHistory && context.operation !== 'none' && context.operation !== 'bisect') {
    return { allowed: false, reason: cannotDuring(action.title, context.operation), remedy: null };
  }

  // REQ-RWR-062: checked *before* starting, and the one refusal we can offer to clear.
  //
  // Whatever `rebase.autoStash` says: git's autostash brings the changes
  // back all unstaged (measured, git 2.56), and Stash and Continue pops with `--index`, so
  // the staging survives. The rebases run `--no-autostash`, so git never stashes in its place.
  if (action.needsCleanTree && context.dirty) {
    return { allowed: false, reason: treeIsDirty(action.title), remedy: 'stash' };
  }

  if (action.rewritesHistory && isProtected(context.branch, context.protectedPatterns)) {
    return {
      allowed: false,
      // A nested message, not a literal fallback: "this branch" is prose, and splicing an
      // English one into a translated sentence is the concatenation this seam exists to end.
      reason: branchIsProtected(action.title, context.branch ?? message('this branch')),
      remedy: null,
    };
  }

  // Published history is the reason the protected list exists; a commit already on the
  // upstream is the same hazard whether or not anyone remembered to list the branch.
  const warnPushed = action.rewritesHistory && context.pushed && action.warnsWhenPushed === true;
  if (action.rewritesHistory && context.pushed && !warnPushed) {
    return { allowed: false, reason: alreadyPushed(action.title, context.abbreviated), remedy: null };
  }

  if (action.needsCurrentBranch && !context.onCurrentBranch) {
    return { allowed: false, reason: notInCurrentBranch(context.abbreviated), remedy: null };
  }

  if (action.replaysDescendants && (context.mergesAbove ?? 0) > 0) {
    return { allowed: false, reason: mergeAbove(action.title, context.abbreviated), remedy: null };
  }

  if (action.refusesMerges && context.parents > 1) {
    return { allowed: false, reason: hasParents(context.abbreviated, context.parents), remedy: null };
  }

  return warnPushed ? { allowed: true, pushed: true } : ALLOWED;
}

/**
 * The rewriting actions REQ-RWR-060's acceptance names, described once.
 *
 * Held here rather than at each call site precisely because the acceptance is "in one
 * change": a command that described itself would be a command that could describe itself
 * wrongly.
 */
export const REWRITE_ACTIONS = {
  drop: { title: 'Drop Commits', rewritesHistory: true, replaysDescendants: true, needsCurrentBranch: true, needsCleanTree: true, viaRebase: true, warnsWhenPushed: true },
  // REQ-RWR-005: `rebase -i <c>^` with its first row `edit`, so Drop's flags; a merge commit has no one
  // change to stage. Its rebase runs `--no-autostash`, like Drop's and Interactive Rebase's.
  modify: { title: 'Modify Commit', rewritesHistory: true, replaysDescendants: true, needsCurrentBranch: true, refusesMerges: true, needsCleanTree: true, viaRebase: true, warnsWhenPushed: true },
  undo: { title: 'Undo Commit…', rewritesHistory: true, needsCurrentBranch: true, needsCleanTree: true },
  // An older commit is reworded by detaching at it,
  // amending and replaying, and a failure there is recovered by a checkout, so
  // the tree must be clean. Rewording HEAD is `commit --amend --only` and touches nothing else.
  rewordHead: { title: 'Edit Commit Message…', rewritesHistory: true, needsCurrentBranch: true },
  reword: { title: 'Edit Commit Message…', rewritesHistory: true, replaysDescendants: true, needsCurrentBranch: true, needsCleanTree: true },
  // Extract and Drop Selected Changes: the same detach, reset and replay.
  partial: { title: 'Extract or Drop Selected Changes', rewritesHistory: true, replaysDescendants: true, needsCurrentBranch: true, needsCleanTree: true },
  // The fold starts with `checkout --detach` and `reset --soft`, and the user's staged changes
  // would be folded in.
  squash: { title: 'Squash Commits…', rewritesHistory: true, replaysDescendants: true, needsCurrentBranch: true, needsCleanTree: true },
  fixup: { title: 'Fixup…', rewritesHistory: true, replaysDescendants: true, refusesMerges: true, needsCleanTree: true },
  reset: { title: 'Reset Current Branch to Here…', rewritesHistory: true, needsCleanTree: true },
  interactiveRebase: {
    title: 'Interactively Rebase from Here…',
    rewritesHistory: true,
    replaysDescendants: true,
    needsCurrentBranch: true,
    needsCleanTree: true,
    viaRebase: true,
  },
} as const satisfies Record<string, RewriteAction>;
