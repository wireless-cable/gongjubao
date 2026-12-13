import * as vscode from 'vscode';
import { TreePage } from '../views/tree-page';
import { isListedBranch, type BranchListNode, type BranchListView } from './branch-list';
import type { WorktreeRow, WorktreesView } from './worktrees';
import type { WorktreeGroup } from '../core/branches/manage';

/**
 * The Branches view as a page on the shared tree page, its rows `BranchListView`'s. A click,
 * Space or Enter chooses a branch or unchooses it, several with Ctrl; what is chosen is the Log's branch filter
 * (REQ-BRN-082). A section or a folder opens and closes instead; a failed remote's row retries.
 */
export class BranchesPage extends TreePage<BranchListNode> {
  static readonly viewId = 'gongjubao.branches';

  constructor(extensionUri: vscode.Uri, private readonly list: BranchListView) {
    super(extensionUri, list, { viewId: BranchesPage.viewId, page: 'branches', script: 'tree', title: vscode.l10n.t('Branches'), mode: 'choose' });
  }

  protected override choosable(node: BranchListNode): boolean {
    return isListedBranch(node);
  }

  /** A closed Remote section is not read: reading it asks the server (REQ-BRN-081). */
  protected override readsClosed(node: BranchListNode): boolean {
    return !(node.kind === 'section' && node.section === 'server');
  }

  /** REQ-BRN-085: *gone* in the warning colour, as the tree's file decoration drew it. */
  protected override decorationOf(uri: vscode.Uri): vscode.FileDecoration | undefined {
    return this.list.provideFileDecoration(uri) ?? super.decorationOf(uri);
  }
}

/** The Worktrees view as a page; one worktree (or repository) chosen scopes the window (REQ-LOG-106). */
export class WorktreesPage extends TreePage<WorktreeGroup | WorktreeRow> {
  static readonly viewId = 'gongjubao.worktrees';

  constructor(extensionUri: vscode.Uri, list: WorktreesView) {
    super(extensionUri, list, { viewId: WorktreesPage.viewId, page: 'worktrees', script: 'tree', title: vscode.l10n.t('Worktrees'), mode: 'single' });
  }
}
