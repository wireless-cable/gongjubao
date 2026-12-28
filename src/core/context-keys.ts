/**
 * The context keys menu visibility is driven by (REQ-CMD-003).
 *
 * Pure: no `vscode` import, so the catalogue can be unit-tested under plain Node and
 * shared with the manifest checker (REQ-ARC-020). Setting the keys is the adapter's job.
 */

import type { HunkActionKey } from './diff/hunk-direction';

/** Operations git can be part-way through, as reported by the repository state. */
export const OPERATION_KINDS = [
  'none',
  'merge',
  'rebase',
  'cherry-pick',
  'revert',
  'bisect',
] as const;

export type OperationKind = (typeof OPERATION_KINDS)[number];

export interface ContextKeyValues {
  /** At least one enabled repository was discovered. */
  'gongjubao.hasRepository': boolean;
  /**
   * Repositories are still being looked for (`RepositoryManager.scanning`). True until the first
   * discovery walk ends, so the empty Changes view says it is looking rather than that there is
   * no repository.
   */
  'gongjubao.scanning': boolean;
  /** Every repository is left alone until the user trusts it (`RepositoryManager.withheldNotice`). */
  'gongjubao.withheld': boolean;
  /** How many enabled repositories the workspace holds. */
  'gongjubao.repositoryCount': number;
  /** Which operation, if any, the repository in scope is part-way through. */
  'gongjubao.operationInProgress': OperationKind;
  /** The current branch matches `gongjubao.protectedBranches`. */
  'gongjubao.branchProtected': boolean;
  /** How many commits are selected in the log. */
  'gongjubao.logSelectionSize': number;
  /** The repository in scope has unresolved conflicted files. */
  'gongjubao.hasConflicts': boolean;
  /** The repository in scope is a shallow clone, so its history is incomplete. */
  'gongjubao.repositoryShallow': boolean;
  /**
   * Some repository in the workspace has a remote (REQ-EDT-051/052): Open on Remote and
   * Copy Link to Remote are offered only then, rather than warning after the click.
   */
  'gongjubao.hasRemote': boolean;
  /** REQ-EDT-058: a remote of an open repository is on a host whose pages are known. */
  'gongjubao.remoteLinkable': boolean;
  /**
   * The active editor holds a file git is not tracking.
   *
   * REQ-EDT-031: the ignore actions are unavailable on a tracked file, and a menu can
   * only be told that through a key. It follows the active editor rather than a
   * selection because that is the resource the editor menus act on.
   */
  'gongjubao.activeFileUntracked': boolean;
  /**
   * Whether this extension's blame annotations are showing in the active editor
   * (REQ-BLM-020, REQ-BLM-024).
   *
   * The line-number menu needs it twice over: to offer *Annotate* or *Hide Annotations* —
   * a toggle that names the state it moves to, rather than one entry whose effect the user
   * has to remember — and to gate the copy actions, which act on the annotated line and mean
   * nothing when there is no annotation on it.
   */
  'gongjubao.blameVisible': boolean;
  /**
   * Which hunk action the active comparison should offer (REQ-DIF-045).
   *
   * A `when` clause cannot see a hunk, so the direction has to reach the menu as a key. It
   * follows the active diff rather than the cursor deliberately: the answer depends on the
   * comparison's right-hand side and not on which hunk is under the caret, so it is one
   * `merge-base` per comparison instead of one per cursor movement.
   *
   * `none` where the right-hand side is the working tree or the index and there is no commit
   * to ask about — the menu then offers both.
   */
  'gongjubao.hunkAction': HunkActionKey;
  /** `scalar` answered `scalar version` (REQ-GIT-060): Clone with Scalar is offered. */
  'gongjubao.scalarAvailable': boolean;
  /**
   * The states of the toggle commands (DESIGN.md D12): each toggle is two commands, and the
   * menus show the one whose title leads out of the current state by `when` on these keys
   * (VS Code ignores `toggled` in an extension's manifest). Ignored files shown and the tree flat in Changes;
   * a sign-off line and amend in the commit message; every branch in History.
   */
  'gongjubao.changesShowIgnored': boolean;
  'gongjubao.changesFlat': boolean;
  'gongjubao.messageSignedOff': boolean;
  'gongjubao.messageAmending': boolean;
  /** REQ-RWR-005: a Modify Commit waits for Amend. */
  'gongjubao.messageModifying': boolean;
  'gongjubao.historyAllBranches': boolean;
  /** REQ-DIF-114: a comparison is open, so the Compare view shows; and its own tree/list toggle (DESIGN.md D12). */
  'gongjubao.comparing': boolean;
  'gongjubao.compareFlat': boolean;
  /** REQ-CMT-082: a repository has a hidden list, so Hidden Changes is in the Changes title bar. */
  'gongjubao.hasHiddenChanges': boolean;
  /** REQ-CMT-106, REQ-CNF-005: the Changes view shows a part of the files, so Stash All is named Stash All (Filtered). */
  'gongjubao.changesFiltered': boolean;
  /** REQ-DIF-106: chat is there to take a selection (`workbench.action.chat.open` exists): Add Selection to Chat shows. */
  'gongjubao.chatAvailable': boolean;
  /** REQ-DIF-121: a column of the side-by-side diff is a working-tree file that exists: Open File shows in its title bar. */
  'gongjubao.diffWorkingFile': boolean;
  /** REQ-CMD-031: the id of the view whose page has the keyboard focus, '' for none; the view's keys name it. */
  'gongjubao.focusedPage': string;
  /** REQ-SHV-009: the open tab of the Changes view, `changes` or `stashes`: its title bar icons and keys follow it. */
  'gongjubao.changesTab': string;
}

export type ContextKey = keyof ContextKeyValues;

export const CONTEXT_KEYS: readonly ContextKey[] = [
  'gongjubao.hasRepository',
  'gongjubao.scanning',
  'gongjubao.withheld',
  'gongjubao.repositoryCount',
  'gongjubao.operationInProgress',
  'gongjubao.branchProtected',
  'gongjubao.logSelectionSize',
  'gongjubao.hasConflicts',
  'gongjubao.repositoryShallow',
  'gongjubao.hasRemote',
  'gongjubao.remoteLinkable',
  'gongjubao.activeFileUntracked',
  'gongjubao.blameVisible',
  'gongjubao.hunkAction',
  'gongjubao.scalarAvailable',
  'gongjubao.changesShowIgnored',
  'gongjubao.changesFlat',
  'gongjubao.hasHiddenChanges',
  'gongjubao.changesFiltered',
  'gongjubao.messageSignedOff',
  'gongjubao.messageAmending',
  'gongjubao.messageModifying',
  'gongjubao.historyAllBranches',
  'gongjubao.chatAvailable',
  'gongjubao.diffWorkingFile',
  'gongjubao.focusedPage',
  'gongjubao.changesTab',
  'gongjubao.comparing',
  'gongjubao.compareFlat',
];

export const DEFAULT_CONTEXT: ContextKeyValues = {
  'gongjubao.hasRepository': false,
  'gongjubao.scanning': true,
  'gongjubao.withheld': false,
  'gongjubao.repositoryCount': 0,
  'gongjubao.operationInProgress': 'none',
  'gongjubao.branchProtected': false,
  'gongjubao.logSelectionSize': 0,
  'gongjubao.hasConflicts': false,
  'gongjubao.repositoryShallow': false,
  'gongjubao.hasRemote': false,
  'gongjubao.remoteLinkable': false,
  'gongjubao.activeFileUntracked': false,
  'gongjubao.blameVisible': false,
  'gongjubao.hunkAction': 'none',
  'gongjubao.scalarAvailable': false,
  'gongjubao.changesShowIgnored': false,
  'gongjubao.changesFlat': false,
  'gongjubao.hasHiddenChanges': false,
  'gongjubao.changesFiltered': false,
  'gongjubao.messageSignedOff': false,
  'gongjubao.messageAmending': false,
  'gongjubao.messageModifying': false,
  'gongjubao.historyAllBranches': false,
  'gongjubao.chatAvailable': false,
  'gongjubao.diffWorkingFile': false,
  'gongjubao.focusedPage': '',
  'gongjubao.changesTab': 'changes',
  'gongjubao.comparing': false,
  'gongjubao.compareFlat': false,
};

/**
 * Reduce a desired state to the keys that actually changed.
 *
 * `setContext` is a command round-trip, so re-publishing unchanged keys on every
 * repository refresh is pure overhead.
 */
export function changedKeys(
  previous: ContextKeyValues,
  next: ContextKeyValues,
): Array<{ key: ContextKey; value: ContextKeyValues[ContextKey] }> {
  const changes: Array<{ key: ContextKey; value: ContextKeyValues[ContextKey] }> = [];
  for (const key of CONTEXT_KEYS) {
    if (previous[key] !== next[key]) changes.push({ key, value: next[key] });
  }
  return changes;
}
