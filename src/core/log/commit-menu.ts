/**
 * The commit and ref-chip context menus (REQ-LOG-090, REQ-LOG-091, REQ-LOG-092).
 *
 * The composition is transcribed from the specification's verified table
 * rather than invented: `Vcs.Log.ContextMenu` + `Git.Log.ContextMenu.CheckoutBrowse` +
 * `Git.Log.ContextMenu`, in seven groups.
 *
 * Every item carries its own rule, so a refusal is always a decision with a stated cause. The
 * menu is VS Code's, which hides what its `when` clauses can see cannot run; what they cannot
 * see is refused when the item is clicked, and REQ-LOG-091 makes the refusal say *which* state.
 */

import type { RefKind } from './protocol';
import type { OperationKind } from '../repository/operation';
import { mayRewrite, cannotDuring, notInCurrentBranch, hasParents } from '../rewrite/guard';
import { message, type Message } from '../l10n/message';
import { nothingToPush } from '../sync/publish';

export const MENU_GROUPS = ['Inspect', 'Apply', 'Browse', 'Rewrite', 'Publish', 'Create', 'Navigate', 'Open'] as const;
type MenuGroup = (typeof MENU_GROUPS)[number];

/**
 * The repository states that disable a rewrite (REQ-LOG-091).
 *
 * `OperationKind` rather than a list of its own: this had its own four-value copy, which is
 * two vocabularies for one fact and two places for them to disagree.
 */
export type OperationState = OperationKind;

/**
 * The repository's in-progress operation, in the menu's own vocabulary.
 *
 * WP-0.5's `detectOperation` already names these from the marker files; this maps its
 * names onto REQ-LOG-091's four, and anything else — bisect, a clean tree — disables
 * nothing, because neither is a reason a rewrite cannot run.
 */
export function menuOperation(operation: string | undefined): OperationState {
  switch (operation) {
    case 'rebase': return 'rebase';
    case 'merge': return 'merge';
    // The kind is `cherry-pick`, not `cherryPick`, which matches nothing.
    case 'cherry-pick': return 'cherry-pick';
    case 'revert': return 'revert';
    default: return 'none';
  }
}

interface MenuContext {
  /** How many commits are selected. */
  readonly selectionCount: number;
  /** Parents of the single selected commit; empty when several are selected. */
  readonly parents: readonly string[];
  /** Whether the selected commit is reachable from the current branch. */
  readonly onCurrentBranch: boolean;
  readonly operation: OperationState;
  /** Commands this build actually registers. */
  readonly available: ReadonlySet<string>;
  /** The branch being rewritten, for the protected-branch rule (REQ-RWR-060). */
  readonly branch: string | null;
  /** Whether the commit is already on the upstream. */
  readonly pushed: boolean;
  readonly protectedPatterns: readonly string[];
  /** The abbreviated hash, for the reason strings that name it. */
  readonly abbreviated: string;
  /**
   * REQ-LOG-131: whether the commit is the current branch's newest, and then whether it is on the branch's
   * upstream (`unpublished` when there is none); null or absent for any other commit.
   */
  readonly tip?: 'unpushed' | 'unpublished' | 'pushed' | null;
}

interface MenuItem {
  readonly group: MenuGroup;
  readonly id: string;
  readonly title: string;
  /**
   * Which selection sizes the item accepts.
   *
   * `'one'` needs exactly one commit, `'two'` exactly two, `'any'` any number at all.
   * This is the axis REQ-LOG-090's acceptance tests: three commits must disable
   * `Compare Versions` and `Fixup…` while leaving `Drop Commits` enabled.
   */
  readonly selection: 'one' | 'two' | 'any';
  /** True when the item rewrites history, and so cannot run mid-operation. */
  readonly rewrites?: boolean;
  /** True when the item needs a remote (IT-EDT-052): its menu entry adds `gongjubao.hasRemote`. */
  readonly needsRemote?: boolean;
  /** True when the item needs the commit to be on the current branch. */
  readonly needsCurrentBranch?: boolean;
  /** True when the item is meaningless on a merge commit. */
  readonly refusesMerges?: boolean;
  /**
   * True when the item has nothing to do for a commit already on the upstream.
   *
   * REQ-SYN-038's disabled case, and it is not `mayRewrite`'s `pushed` rule: that one
   * refuses to *rewrite* published history, and this one is a push with nothing to send.
   * Same input, different reason, and a reason is what REQ-LOG-091 asks for.
   */
  readonly needsUnpushed?: boolean;
}

/** REQ-LOG-131: what Push All up to Here… becomes on the newest unpushed commit: the branch's own push. */
export const UNPUSHED_TIP_PUSH = { id: 'gongjubao.push', title: 'Push' } as const;

/** REQ-LOG-090's table, in its order and grouping. */
export const COMMIT_MENU: readonly MenuItem[] = [
  { group: 'Inspect', id: 'gongjubao.copyRevisionNumber', title: 'Copy Revision Number', selection: 'any' },
  // The Log has no single file, so Copy Diff and Save Patch… cover the whole commit.
  { group: 'Inspect', id: 'gongjubao.copyCommitPatch', title: 'Copy Diff', selection: 'one' },
  // One commit, as `git format-patch`, with the apply commands on the item.
  { group: 'Inspect', id: 'gongjubao.saveCommitPatch', title: 'Save Patch…', selection: 'one' },
  { group: 'Inspect', id: 'gongjubao.compareVersions', title: 'Compare Versions', selection: 'two' },
  { group: 'Inspect', id: 'gongjubao.compareWithLocal', title: 'Compare with Local', selection: 'one' },
  // The commit stays listed; blame attributes its lines to the commit before it.
  { group: 'Inspect', id: 'gongjubao.addToIgnoreRevsFile', title: 'Ignore in Blame: Add to Ignore-Revs File', selection: 'any' },
  { group: 'Inspect', id: 'gongjubao.ignoreRevisionForSession', title: 'Ignore in Blame for This Session', selection: 'any' },

  // REQ-APL-020: the Log row is where Cherry-Pick is reached.
  { group: 'Apply', id: 'gongjubao.cherryPick', title: 'Cherry-Pick', selection: 'any' },

  { group: 'Browse', id: 'gongjubao.checkoutRevision', title: 'Checkout Revision', selection: 'one' },
  { group: 'Browse', id: 'gongjubao.showRepositoryAtRevision', title: 'Open This Commit in New Window', selection: 'one' },

  { group: 'Rewrite', id: 'gongjubao.resetToHere', title: 'Reset Current Branch to Here…', selection: 'one', rewrites: true },
  { group: 'Rewrite', id: 'gongjubao.revertCommit', title: 'Revert Commit', selection: 'any' },
  { group: 'Rewrite', id: 'gongjubao.undoCommit', title: 'Undo Commit…', selection: 'one', rewrites: true, needsCurrentBranch: true },
  { group: 'Rewrite', id: 'gongjubao.editCommitMessage', title: 'Edit Commit Message…', selection: 'one', rewrites: true, needsCurrentBranch: true },
  // REQ-RWR-005: the commit's changes staged, to change and Amend.
  { group: 'Rewrite', id: 'gongjubao.modifyCommit', title: 'Modify Commit…', selection: 'one', rewrites: true, needsCurrentBranch: true, refusesMerges: true },
  { group: 'Rewrite', id: 'gongjubao.fixupTo', title: 'Fixup…', selection: 'one', rewrites: true, refusesMerges: true },
  { group: 'Rewrite', id: 'gongjubao.squashInto', title: 'Squash Into…', selection: 'one', rewrites: true, refusesMerges: true },
  { group: 'Rewrite', id: 'gongjubao.dropCommits', title: 'Drop Commits', selection: 'any', rewrites: true, needsCurrentBranch: true },
  { group: 'Rewrite', id: 'gongjubao.squashCommits', title: 'Squash Commits…', selection: 'any', rewrites: true, needsCurrentBranch: true },
  { group: 'Rewrite', id: 'gongjubao.interactiveRebase', title: 'Interactively Rebase from Here…', selection: 'one', rewrites: true, needsCurrentBranch: true },

  // REQ-SYN-038: disabled when there is nothing to send, and when the commit is not on the
  // current branch — where the push would be a different branch's history under this name.
  { group: 'Publish', id: 'gongjubao.pushUpToCommit', title: 'Push All up to Here…', selection: 'one', needsCurrentBranch: true, needsUnpushed: true },
  { group: 'Publish', id: 'gongjubao.addCommitsToRemoteBranch', title: 'Add Commits to Remote Branch…', selection: 'any' },

  { group: 'Create', id: 'gongjubao.createBranch', title: 'New Branch…', selection: 'one' },
  { group: 'Create', id: 'gongjubao.createTag', title: 'New Tag…', selection: 'one' },

  { group: 'Navigate', id: 'gongjubao.goToParent', title: 'Go to Parent Commit', selection: 'one' },
  { group: 'Navigate', id: 'gongjubao.goToChild', title: 'Go to Child Commit', selection: 'one' },

  // REQ-EDT-056: the commit's page, not the active editor's file.
  { group: 'Open', id: 'gongjubao.openCommitOnRemote', title: 'Open Commit on Remote', selection: 'one', needsRemote: true },
  { group: 'Open', id: 'gongjubao.copyCommitLink', title: 'Copy Commit Link', selection: 'one', needsRemote: true },
  // REQ-EDT-057: the pull request the commit came from.
  { group: 'Open', id: 'gongjubao.openPullRequest', title: 'Open Pull Request', selection: 'one', needsRemote: true },
];

/**
 * The specification's verified reason phrasings (REQ-LOG-091), re-exported from the guard.
 *
 * They live there because the guard is what produces them, and a menu that phrased its own
 * refusals could disagree with the refusal the user gets when they click anyway.
 */
export { cannotDuring, notInCurrentBranch, hasParents };

interface MenuEntry extends MenuItem {
  readonly enabled: boolean;
  /** Why it is disabled, or `null` when it is enabled. */
  readonly reason: Message | null;
}

/**
 * Resolve the menu for a context.
 *
 * The order of the checks is deliberate. Repository state comes first, because "you are
 * mid-rebase" is the most actionable thing to tell someone; selection size next; then the
 * commit's own shape. Reporting the least specific reason first would leave the user
 * fixing the wrong thing.
 */
export function resolveCommitMenu(context: MenuContext): MenuEntry[] {
  return COMMIT_MENU.map((each) => {
    // REQ-LOG-131: on the newest unpushed commit Push All up to Here… reads Push, and is the push.
    // Without an upstream it reads Push…, since the push asks where to.
    const item = each.id !== 'gongjubao.pushUpToCommit' ? each
      : context.tip === 'unpushed' ? { ...each, ...UNPUSHED_TIP_PUSH }
      : context.tip === 'unpublished' ? { ...each, ...UNPUSHED_TIP_PUSH, title: 'Push…' } : each;
    const reason = disabledReason(item, context);
    return { ...item, enabled: reason === null, reason };
  });
}

function disabledReason(item: MenuItem, context: MenuContext): Message | null {
  // Not built yet is not a repository state, and must not be dressed as one. Saying
  // "Cannot Fixup… during rebase" when the truth is "this build has no Fixup" would send
  // the user to abort a rebase that was never the problem.
  if (!context.available.has(item.id)) {
    return message('{0} is not available yet', item.title);
  }

  // Repository state first, and the ordering is the original decision rather than an
  // accident: mid-rebase *and* three commits selected, the rebase is the thing the user is
  // in the middle of. Reporting "needs exactly one commit selected" there sends them to
  // change the selection and hit the same wall.
  //
  // The answer comes from the guard (REQ-RWR-060: "No command may implement its own
  // check"). This menu had its own copy of the in-progress, current-branch and merge rules
  // — a second answer to a question with one — and the acceptance is that protecting a
  // branch disables all seven rewrites *in one change*, which cannot hold while the menu
  // decides for itself.
  const refused = mayRewriteHere(item, context);
  if (refused) return refused;

  // REQ-SYN-038: nothing to send is not a repository state and not a rewrite refusal, so it
  // is its own rule with its own sentence.
  if (item.needsUnpushed === true && context.pushed) {
    return nothingToPush(context.abbreviated);
  }

  // Selection size is the menu's own business: it is about what is highlighted, not about
  // whether the repository will accept the operation.
  if (item.selection === 'one' && context.selectionCount !== 1) {
    return message('{0} needs exactly one commit selected', item.title);
  }
  if (item.selection === 'two' && context.selectionCount !== 2) {
    return message('{0} needs exactly two commits selected', item.title);
  }
  return null;
}

function mayRewriteHere(item: MenuItem, context: MenuContext): Message | null {
  const verdict = mayRewrite(
    {
      title: item.title,
      rewritesHistory: item.rewrites === true,
      ...(item.needsCurrentBranch ? { needsCurrentBranch: true } : {}),
      ...(item.refusesMerges ? { refusesMerges: true } : {}),
    },
    {
      abbreviated: context.abbreviated,
      branch: context.branch,
      parents: context.parents.length,
      onCurrentBranch: context.onCurrentBranch,
      pushed: context.pushed,
      protectedPatterns: context.protectedPatterns,
      operation: context.operation,
      // The menu never refuses for a dirty tree: REQ-RWR-062's answer is an *offer to
      // stash* at the point of use, and an item greyed out for a condition the user can
      // clear in one click would be worse than one that asks.
      dirty: false,
    },
  );
  return verdict.allowed ? null : verdict.reason;
}

/**
 * Why `command` refuses to run on the commit the menu was opened on, or null.
 *
 * VS Code draws the menu, and its `when` clauses hide what cannot run in the state they can see. What they cannot see
 * (the commit off the current branch, a protected branch, a state that changed while the menu was open) is answered
 * here when the item is clicked, in the same reference phrasing the tooltip had (REQ-LOG-091).
 */
export function commitMenuRefusal(command: string, context: MenuContext): Message | null {
  return resolveCommitMenu(context).find((entry) => entry.id === command)?.reason ?? null;
}

// --- VS Code's own menu ----------------------------------------------------

/**
 * The `webviewSection` of a commit row's `data-vscode-context`, and of a ref chip's. The `webview/context` entries
 * of `package.json` are the tables above, in their order and groups, with `when` clauses that hide what cannot run:
 * a selection of the wrong size, a rewrite while an operation is in progress
 * (`gongjubao.operationInProgress`), a merge commit for what refuses one, and on the branch's unpushed tip the push
 * where Push All up to Here… stands (REQ-LOG-131). UT-LOG-090 and UT-LOG-092 hold the manifest to the tables.
 */
export const COMMIT_SECTION = 'logCommit';
export const REF_SECTION = 'logRef';

/**
 * REQ-LOG-131: the tip of each repository's branch, and whether its upstream has it, from the state the last
 * `git status` left (`ahead`, `upstream`, `branch.oid`): no git call of its own. Detached and unborn have none.
 */
export function menuTips(repositories: readonly {
  readonly state: { readonly branch: string | null; readonly upstream: string | null; readonly ahead: number;
    readonly status: { readonly branch: { readonly oid: string | null } } };
}[]): [string, 'unpushed' | 'unpublished' | 'pushed'][] {
  return repositories.flatMap(({ state }) => state.branch === null || !state.status.branch.oid ? []
    : [[state.status.branch.oid, state.upstream === null ? 'unpublished' : state.ahead > 0 ? 'unpushed' : 'pushed']]);
}

// --- The ref chip menu (REQ-LOG-092) ---------------------------------------------------

/**
 * Right-clicking a ref chip offers that ref's actions, not the commit's.
 *
 * The requirement is explicit about the distinction, and the acceptance names both cases:
 * the `origin/main` chip offers remote-branch actions, a tag chip offers Checkout, Delete
 * Tag and Push Tag. Falling through to the commit menu would be the easy mistake, and it
 * would put "Reset Current Branch to Here…" under a tag.
 */
/** A ref chip's row; `needsLinkableRemote` adds `gongjubao.remoteLinkable` to its menu's `when`. */
export interface RefAction { readonly id: string; readonly title: string; readonly needsLinkableRemote?: boolean }

export const LOCAL_BRANCH_ACTIONS: readonly RefAction[] = [
  { id: 'gongjubao.checkoutBranch', title: 'Checkout' },
  { id: 'gongjubao.createBranch', title: 'New Branch From…' },
  { id: 'gongjubao.checkoutAndRebase', title: 'Checkout and Rebase onto Current' },
  { id: 'gongjubao.compareWithCurrent', title: 'Compare with Current' },
  { id: 'gongjubao.showDiffWithWorkingTree', title: 'Show Diff with Working Tree' },
  { id: 'gongjubao.rebaseOnto', title: 'Rebase Current onto Selected' },
  { id: 'gongjubao.mergeIntoCurrent', title: 'Merge into Current' },
  { id: 'gongjubao.pull', title: 'Pull into Current Using Merge' },
  { id: 'gongjubao.update', title: 'Update' },
  { id: 'gongjubao.push', title: 'Push' },
  { id: 'gongjubao.renameBranch', title: 'Rename' },
  { id: 'gongjubao.deleteBranch', title: 'Delete' },  // REQ-BRN-087.
  { id: 'gongjubao.copyBranchName', title: 'Copy Branch Name' },
  // REQ-EDT-058: shown when a remote of an open repository is on a host whose pages are known.
  { id: 'gongjubao.openBranchOnRemote', title: 'Open Branch on Remote', needsLinkableRemote: true },
  { id: 'gongjubao.openPullRequestForBranch', title: 'Open or Create Pull Request', needsLinkableRemote: true },
];

export const REMOTE_BRANCH_ACTIONS: readonly RefAction[] = [
  { id: 'gongjubao.checkoutBranch', title: 'Checkout' },
  { id: 'gongjubao.createBranch', title: 'New Branch From…' },
  { id: 'gongjubao.compareWithCurrent', title: 'Compare with Current' },
  { id: 'gongjubao.showDiffWithWorkingTree', title: 'Show Diff with Working Tree' },
  { id: 'gongjubao.mergeIntoCurrent', title: 'Merge into Current' },
  { id: 'gongjubao.pull', title: 'Pull into Current Using Merge' },
  // No Rename, and no plain Delete: a remote-tracking ref is not ours to rename, and
  // deleting it means deleting on the remote, which is a different and louder action.
  { id: 'gongjubao.deleteRemoteBranch', title: 'Delete on Remote…' },  // REQ-BRN-087.
  { id: 'gongjubao.copyBranchName', title: 'Copy Branch Name' },
  { id: 'gongjubao.openBranchOnRemote', title: 'Open Branch on Remote', needsLinkableRemote: true },
  { id: 'gongjubao.openPullRequestForBranch', title: 'Open or Create Pull Request', needsLinkableRemote: true },
];

export const TAG_ACTIONS: readonly RefAction[] = [
  { id: 'gongjubao.checkoutRevision', title: 'Checkout' },
  { id: 'gongjubao.deleteTag', title: 'Delete Tag' },
  { id: 'gongjubao.pushTag', title: 'Push Tag' },
];

/**
 * Which `BranchPopup` action each ref-chip row runs (REQ-LOG-121).
 *
 * **The two surfaces reach one implementation.** The branches popup already does every one
 * of these against a `BranchRef`; the chip rows named commands nobody registered, so they
 * were greyed out — and a second copy of *Delete* that did not offer REQ-BRN-031's restore
 * is exactly what the requirement forbids. This table is the routing and nothing else.
 *
 * `deleteRemoteBranch` is the one row with no popup action behind it: REQ-BRN-031 offers
 * remote deletion only after a local delete, so a remote branch with no local counterpart
 * could not be deleted at all. REQ-BRN-033 is its own implementation, which is why it maps
 * to `null` here rather than to an action that does not exist.
 */
export const REF_CHIP_ACTIONS: Readonly<Record<string, string | null>> = {
  'gongjubao.checkoutAndRebase': 'checkoutAndRebase',
  // Its own id: `gongjubao.compareWithBranch`
  // compares one *file* with a branch and then asks which, so the chip and the popup would run
  // two different things under one label. REQ-LOG-121 says the two surfaces reach one
  // implementation, and this is that, routed like the other ten.
  'gongjubao.compareWithCurrent': 'compareWithCurrent',
  'gongjubao.showDiffWithWorkingTree': 'diffWithWorkingTree',
  'gongjubao.rebaseOnto': 'rebaseCurrentOnto',
  'gongjubao.mergeIntoCurrent': 'mergeIntoCurrent',
  'gongjubao.update': 'update',
  'gongjubao.renameBranch': 'rename',
  'gongjubao.deleteBranch': 'delete',
  'gongjubao.deleteRemoteBranch': null,
  'gongjubao.deleteTag': null,
  'gongjubao.pushTag': null,
};

/**
 * The full ref a chip stands for, from what the webview knows about it.
 *
 * The webview holds a display name and a kind; `BranchRef.ref` is the unabbreviated ref, and
 * it is what says whether `main` is a head, a remote-tracking branch or a tag. Deriving it
 * here rather than in the view keeps the one place that knows the mapping testable.
 */
export function fullRefFor(name: string, kind: RefKind): string {
  switch (kind) {
    case 'tag': return `refs/tags/${name}`;
    case 'remoteBranch': return `refs/remotes/${name}`;
    case 'head':
    case 'localBranch': return `refs/heads/${name}`;
  }
}

/**
 * The ref name in whatever a chip row's command was handed (REQ-LOG-121).
 *
 * **Six of the chip rows name commands that were already registered, and they take a
 * *string*.** `checkoutBranch` reads `typeof ref === 'string'`, `createBranch` reads its
 * `startPoint` the same way, and `compareWithBranch` parses an invocation — so handing them
 * the `{name, kind}` descriptor the chip menu sends made every one of them fall through to
 * its own picker. The command ran, which is REQ-LOG-121's first requirement, and then asked
 * which branch was meant, which is what its second requirement forbids by name.
 *
 * One helper at those registrations rather than a second argument shape, because the ten
 * commands WP-5.40 added read the descriptor and need the kind.
 */
export function refNameOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return undefined;
  const name = (value as { name?: unknown }).name;
  return typeof name === 'string' && name !== '' ? name : undefined;
}

/**
 * A ref name the log may send back (REQ-ARC-031).
 *
 * The chip menu's actions act on a *ref*, not on a hash, and the `invoke` guard checked for
 * a hash — so every one of these was refused before it reached a command. This is the guard
 * the other shape needs: git's own `check-ref-format` rules, narrowed to what a chip can
 * hold. No leading `-`, so a name cannot be read as an option even before
 * `--end-of-options`; no `..`, no `@{`, no ASCII control characters, and none of the
 * characters a revision expression gives meaning to.
 */
export function isRefName(value: unknown): value is string {
  if (typeof value !== 'string' || value === '' || value.length > 255) return false;
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/')) return false;
  if (value.includes('..') || value.includes('@{') || value.endsWith('.lock')) return false;
  return !/[\u0000-\u0020\u007f~^:?*[\\]/.test(value);
}

export function refChipMenu(kind: RefKind): readonly RefAction[] {
  switch (kind) {
    case 'tag': return TAG_ACTIONS;
    case 'remoteBranch': return REMOTE_BRANCH_ACTIONS;
    // HEAD is a local branch that happens to be checked out; its chip offers the same set.
    case 'head':
    case 'localBranch': return LOCAL_BRANCH_ACTIONS;
  }
}

