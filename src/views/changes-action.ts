import * as vscode from 'vscode';
import { join } from 'node:path';
import { repositoryPathOf, type ChangeEntry, type TreeNode } from '../core/changes/tree';
import { actionRow } from '../core/conflicts/framing';
import { conflictedEntries } from '../core/repository/status';
import { localise } from '../l10n';
import { operationHeader, type HeaderInfo } from '../core/conflicts/header';
import type { Repository } from '../repository/manager';
import { operationIcon } from '../core/changes/rows';

/**
 * The Changes tree's first row (REQ-CNF-032, REQ-CNF-033): Resolve Conflicts while a
 * file is conflicted, the operation's Continue once none is left. One per repository that has
 * one; `path` is the repository's workspace path.
 */
export function actionRows(repositories: readonly Repository[], modifyWaiting?: (repository: Repository) => boolean): TreeNode[] {
  return repositories.flatMap((repository): TreeNode[] => {
    const row = actionRow(repository.state.operation, conflictedEntries(repository.state.status).length);
    // REQ-RWR-005: a Modify waiting for Amend is a rebase git stopped on purpose; Amend goes on with it, not Continue.
    if (row === null || (row.kind === 'continue' && modifyWaiting?.(repository))) return [];
    return [{
      kind: 'action', action: row.kind, id: `action:${row.kind}:${repository.root}`, path: repository.workspacePath,
      label: row.kind === 'resolve' ? localise(row.label) : row.label, children: [],
    }];
  });
}

/**
 * REQ-CNF-032: a repository's conflicted files the merge view may open, in the tree's order. Only
 * `UU` and `AA` have both sides to merge; a deleted side or an `AU`/`UA` is refused by the view
 * (REQ-CNF-002). The walk of REQ-CNF-033 takes its files from here. `repository` is the
 * workspace path.
 */
export function mergeableConflicts(roots: readonly TreeNode[], repository: string): ChangeEntry[] {
  const walk = (nodes: readonly TreeNode[]): ChangeEntry[] => nodes.flatMap((node) =>
    node.kind === 'file' && node.section !== 'compared' ? (node.entry ? [node.entry] : []) : walk(node.children));
  return walk(roots).filter((entry) => entry.status === 'conflicted' && entry.repository === repository
    && ['UU', 'AA'].includes(entry.conflict?.toUpperCase() ?? ''));
}

/**
 * The row as an action (a native tree draws no button): a coloured codicon, the label
 * highlighted, a screen-reader name that says what it does, no checkbox.
 */
export function actionItem(node: TreeNode, item: vscode.TreeItem, repositories: readonly Repository[], roots: readonly TreeNode[]): vscode.TreeItem {
  const repository = repositories.find((each) => each.workspacePath === node.path);
  item.label = { label: node.label, highlights: [[0, node.label.length]] };
  item.contextValue = `action.${node.action ?? 'resolve'}`;
  const named = repositories.length > 1 && repository ? repository.identity.label : undefined;
  let tooltip: string;
  let description: string | undefined;
  if (node.action === 'continue') {
    item.iconPath = new vscode.ThemeIcon('debug-continue', new vscode.ThemeColor('gitDecoration.addedResourceForeground'));
    item.command = { command: 'gongjubao.continueOperation', title: node.label, arguments: [repository?.root] };
    tooltip = vscode.l10n.t('Every conflict is resolved and staged: {0} goes on with the operation.', node.label);
  } else {
    const [first] = mergeableConflicts(roots, node.path);
    item.iconPath = new vscode.ThemeIcon('git-merge', new vscode.ThemeColor('gitDecoration.conflictingResourceForeground'));
    // The constraint: a file the merge view refuses is not a stop. With only those left, the
    // row says why and opens the conflicts list, which offers that file's own actions.
    item.command = first && repository
      ? { command: 'gongjubao.openMergeEditor', title: node.label, arguments: [vscode.Uri.file(join(repository.root, repositoryPathOf(first))), 'walk'] }
      : { command: 'gongjubao.resolveConflicts', title: node.label, arguments: [repository?.root] };
    tooltip = first
      ? vscode.l10n.t('Opens {0} in the merge view; Save and Stage opens the next conflicted file.', first.path)
      : vscode.l10n.t('The merge view cannot open these files: choose which side to keep.');
    if (!first) description = vscode.l10n.t('choose a side');
  }
  item.tooltip = tooltip;
  if (description) item.description = description;
  // The page draws the repository's name before the label, in its colour (REQ-CMT-103).
  item.accessibilityInformation = { label: [named, node.label, tooltip].filter(Boolean).join(', '), role: 'button' };
  return item;
}

/**
 * REQ-CNF-035: the operation header, one row per repository in a merge, rebase, cherry-pick or
 * revert whose header has been read, above the Resolve Conflicts row. `path` is the repository's workspace path.
 */
export function operationRows(repositories: readonly Repository[], headers: ReadonlyMap<string, HeaderInfo>): TreeNode[] {
  return repositories.flatMap((repository): TreeNode[] => {
    const info = headers.get(repository.root);
    if (!info || repository.state.operation === 'none' || repository.state.operation === 'bisect') return [];
    const header = operationHeader(info);
    return [{
      kind: 'operation', id: `operation:${repository.root}`, path: repository.workspacePath, children: [],
      label: localise(header.label), ...(header.description ? { description: localise(header.description) } : {}),
      ...(info.rewrite ? { rewrite: info.rewrite.kind } : {}),
    }];
  });
}

/** The header as a row: what is in progress, how far, and Abort (a row action that is always shown); Enter opens the operation's actions. */
export function operationItem(node: TreeNode, item: vscode.TreeItem, repositories: readonly Repository[]): vscode.TreeItem {
  const repository = repositories.find((each) => each.workspacePath === node.path);
  item.contextValue = 'operation';
  item.iconPath = new vscode.ThemeIcon(operationIcon(node.rewrite));
  const named = repositories.length > 1 && repository ? repository.identity.label : undefined;
  if (node.description) item.description = node.description;
  item.tooltip = [named, node.label, node.description].filter(Boolean).join('\n');
  item.command = { command: 'gongjubao.showOperationActions', title: node.label, arguments: [repository?.root] };
  // The page draws the repository's name before the label, in its colour (REQ-CMT-103).
  item.accessibilityInformation = { label: [named, node.label, node.description].filter(Boolean).join(', ') };
  return item;
}

