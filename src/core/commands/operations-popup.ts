/**
 * The one popup that lists what makes sense right now (REQ-CMD-020).
 *
 * The specification's `Vcs.QuickListPopupAction`, on `` Alt+` `` and `Ctrl+V` on macOS. The point of it
 * is not that it is a menu — VS Code has plenty — but that its *contents* change: the
 * acceptance is stated in terms of what is absent as much as what is present, *"With a clean
 * tree, commit-related entries are absent; with a paused rebase, continue/abort/skip appear at
 * the top."*
 *
 * Pure, because "which entries belong here" is the whole requirement and a list that adapts
 * is exactly the kind of thing that quietly stops adapting.
 */

import type { OperationKind } from '../repository/operation';

interface PopupContext {
  /** What the repository is part-way through, if anything. */
  readonly operation: OperationKind;
  /** Any uncommitted change at all. */
  readonly dirty: boolean;
  /** Unresolved conflicts remain. */
  readonly conflicted: boolean;
  /** A file is selected somewhere — the editor, or a tree. */
  readonly hasFile: boolean;
  /** The repository has at least one commit, so history exists to show. */
  readonly hasCommits: boolean;
  /** An upstream is configured, so pushing and updating mean something. */
  readonly hasUpstream: boolean;
}

interface PopupEntry {
  readonly command: string;
  readonly label: string;
  /** Entries are grouped, and the group order is the list order. */
  readonly group: 'operation' | 'changes' | 'file' | 'history' | 'remote';
}

/**
 * The entries, in the order they are shown.
 *
 * An in-progress operation comes first and unconditionally: someone who opened this popup
 * mid-rebase is looking for a way out of the rebase, and putting Commit above it would be
 * offering the one thing git will refuse.
 */
export function operationsPopup(context: PopupContext): PopupEntry[] {
  const entries: PopupEntry[] = [];

  if (context.operation !== 'none' && context.operation !== 'bisect') {
    const titled = title(context.operation);
    entries.push({ command: 'gongjubao.continueOperation', label: `Continue ${titled}`, group: 'operation' });
    // Skip and Abort go through the one command that already offers exactly the actions git
    // will accept for the operation in progress (REQ-GIT-013). Registering separate `skip`
    // and `abort` commands here would be a second list of what is legal, and the two would
    // eventually disagree.
    entries.push({
      command: 'gongjubao.showOperationActions',
      label: `Skip or Abort ${titled}`,
      group: 'operation',
    });
  }

  if (context.conflicted) {
    entries.push({ command: 'gongjubao.resolveConflicts', label: 'Resolve Conflicts…', group: 'operation' });
  }

  // The acceptance's first half: with a clean tree there is nothing to commit, nothing to
  // roll back and nothing to stash, so none of them appear.
  if (context.dirty) {
    entries.push(
      { command: 'gongjubao.commit', label: 'Commit…', group: 'changes' },
      { command: 'gongjubao.rollback', label: 'Rollback', group: 'changes' },
      { command: 'gongjubao.stashChanges', label: 'Stash Changes…', group: 'changes' },
      { command: 'gongjubao.createPatch', label: 'Create Patch…', group: 'changes' },
    );
  }

  if (context.hasFile) {
    entries.push(
      { command: 'gongjubao.showDiff', label: 'Show Diff', group: 'file' },
      { command: 'gongjubao.annotate', label: 'Blame', group: 'file' },
      { command: 'gongjubao.showHistory', label: 'Show History', group: 'file' },
    );
  }

  if (context.hasCommits) {
    entries.push(
      { command: 'gongjubao.showGitPanel', label: 'Show Git Log', group: 'history' },
      { command: 'gongjubao.showBranches', label: 'Branches', group: 'history' },
    );
  }

  // Update and Push are about a remote. Without an upstream they are not disabled entries to
  // click and be told about — they are simply not operations that exist yet.
  if (context.hasUpstream) {
    entries.push(
      { command: 'gongjubao.updateProject', label: 'Update Project', group: 'remote' },
      { command: 'gongjubao.push', label: 'Push…', group: 'remote' },
    );
  }

  return entries;
}

function title(operation: OperationKind): string {
  return operation === 'cherry-pick'
    ? 'Cherry-Pick'
    : operation.charAt(0).toUpperCase() + operation.slice(1);
}

export const POPUP_TITLE = 'VCS Operations';
