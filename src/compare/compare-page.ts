import * as vscode from 'vscode';
import { decorate } from '../core/changes/decoration';
import type { EmptyText, RowAction, TreeRow } from '../core/tree-page';
import { TreePage } from '../views/tree-page';
import type { CompareNode, Comparisons } from './comparisons';

/**
 * The Compare view (REQ-DIF-114, DESIGN §11.6) on the shared tree page, drawn by the Changes page's rules:
 * a file's name in its status colour and its letter at the right, D struck through, no boxes. A root carries
 * Change Ref… and Close on hover, as a Changes row carries its actions.
 */
export class ComparePage extends TreePage<CompareNode> {
  static readonly viewId = 'gongjubao.compare';

  constructor(extensionUri: vscode.Uri, comparisons: Comparisons) {
    super(extensionUri, comparisons, { viewId: ComparePage.viewId, page: 'compare', script: 'tree', title: vscode.l10n.t('Compare'), mode: 'select' });
  }

  /** DESIGN §11.6: a comparison pushed is the only root open; the others close. */
  showOnly(rootId: string): void {
    for (const root of this.source.getChildren()) this.opened.set(root.id, root.id === rootId);
  }

  /**
   * The view is always there (DESIGN §11.6): a view shown by a `when` made VS Code share the Commit container out
   * evenly when it went, which more than doubled the Message view (E2E-CMT-084, 120 → 249 px).
   */
  protected override empty(): EmptyText {
    return { text: vscode.l10n.t('No comparisons'), links: [] };
  }

  protected override idOf(node: CompareNode): string {
    return node.id;
  }

  /** Change Ref… and Close on a comparison's root. */
  protected override actionsFor(viewItem: string): RowAction[] {
    if (!viewItem.startsWith('compareRoot')) return [];
    const close = { command: 'gongjubao.closeComparison', icon: 'close', title: vscode.l10n.t('Close Comparison') };
    // A worktree's root (REQ-DIF-125) has no ref to change.
    return viewItem.startsWith('compareRoot.worktree') ? [close]
      : [{ command: 'gongjubao.compare.changeRef', icon: 'branch', title: vscode.l10n.t('Change Ref…') }, close];
  }

  protected override rowFor(node: CompareNode, place: { level: number; position: number; siblings: number; expanded: boolean | null }, item: vscode.TreeItem, id: string): TreeRow {
    const row = super.rowFor(node, place, item, id);
    if (node.kind === 'root') {
      return { ...row, icon: 'diff' };
    }
    if (node.node.kind !== 'file' || !node.node.entry) return { ...row, icon: 'folder' };
    const status = decorate(node.node.entry.status);
    return {
      ...row, icon: 'file', name: [row.label, status.label, row.description].filter(Boolean).join(', '),
      status: { badge: status.badge, colour: status.colour, label: status.label, struck: node.node.entry.status === 'deleted' },
    };
  }
}
