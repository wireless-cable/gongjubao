import { relative, isAbsolute } from 'node:path';
import * as vscode from 'vscode';
import { SCHEME, WORKING, decodeQuery, type DocumentRef, type Revision } from '../core/diff/revision';
import { safeWindow } from '../notify/messages';
import { mergeResult } from './everywhere';

/**
 * REQ-DIF-104: the title-bar button that switches this tab between
 * VS Code's diff or merge editor and this extension's view. The settings keep their values; the side-by-side and
 * merge-view halves (`requestHandover`, `handOver`) are in their own classes, which hold the unsaved work.
 */
export function viewSwitchCommands(
  sideBySide: {
    requestHandover(): void;
    requestOpenFile(): void;
    show(comparison: { repositoryRoot: string; path: string; leftPath: string; left: Revision; right: Revision }): Promise<boolean>;
    showDocuments(left: vscode.Uri, right: vscode.Uri, title: string): Promise<boolean>;
  },
  mergeView: { handOver(): Promise<vscode.Uri | undefined> },
  ownNative: Set<string>,
  /** A conflict row of Changes as its file, for Open in VS Code's Merge Editor. */
  rowFile: (row: unknown) => vscode.Uri | undefined = () => undefined,
): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('gongjubao.diff.switchToNative', () => sideBySide.requestHandover()),
    // REQ-DIF-121: Open File, the button beside this one.
    vscode.commands.registerCommand('gongjubao.diff.openFile', () => sideBySide.requestOpenFile()),
    vscode.commands.registerCommand('gongjubao.diff.switchToSideBySide', async () => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      const input = tab?.input;
      if (!tab || !(input instanceof vscode.TabInputTextDiff)) return;
      // A diff of a repository's file is shown as REQ-DIF-070 shows it, block arrows and all; the editor's
      // unsaved text stays in its document, and the view shows it.
      // Closing the last editor of a document with unsaved text would drop the text (IT-DIF-104 saw it reverted):
      // it stays open in a tab of its own, opened first so the view comes in front of it, and the view shows it.
      const modified = vscode.workspace.textDocuments.find((each) => each.uri.toString() === input.modified.toString());
      if (modified?.isDirty) await vscode.window.showTextDocument(modified, { viewColumn: tab.group.viewColumn, preview: false });
      const comparison = repositoryComparison(input.original, input.modified);
      const shown = comparison ? await sideBySide.show(comparison) : await sideBySide.showDocuments(input.original, input.modified, tab.label);
      if (shown) await vscode.window.tabGroups.close(tab, true);
    }),
    vscode.commands.registerCommand('gongjubao.merge.switchToNative', async () => {
      // The button is always there; with the built-in Git off it says why, before the view is left.
      if (!(await nativeMergeEditorReady())) return;
      const file = await mergeView.handOver();
      if (!file) return;
      // `_open.mergeEditor` is ruled out (REQ-ARC-012); the built-in Git extension's command is not. IT-DIF-104
      // goes red if VS Code drops or renames it.
      ownNative.add(`merge|${file.toString(true)}`);
      await vscode.commands.executeCommand('git.openMergeEditor', file);
    }),
    // From a conflict row's menu, the file straight into VS Code's merge editor.
    vscode.commands.registerCommand('gongjubao.merge.openNative', async (row?: unknown) => {
      const file = row instanceof vscode.Uri ? row : rowFile(row);
      if (!file || !(await nativeMergeEditorReady())) return;
      ownNative.add(`merge|${file.toString(true)}`);
      await vscode.commands.executeCommand('git.openMergeEditor', file);
    }),
    vscode.commands.registerCommand('gongjubao.merge.switchToOurs', async () => {
      const file = mergeResult(vscode.window.tabGroups.activeTabGroup.activeTab?.input);
      if (!file) return;
      // The merge editor's result is unsaved, and other than the file, from the moment it opens (IT-DIF-104): no
      // API tells its own starting text from the user's resolution work, so an unsaved result is always asked about.
      const document = vscode.workspace.textDocuments.find((each) => each.uri.toString() === file.toString());
      if (document?.isDirty) {
        const discardAndSwitch = vscode.l10n.t('Discard and Switch');
        const picked = await safeWindow.showWarningMessage(
          vscode.l10n.t('The merge of {0} in VS Code\'s merge editor is not saved. Discard it and switch to GongJuBao\'s merge view?', vscode.workspace.asRelativePath(file)),
          { modal: true }, discardAndSwitch);
        if (picked !== discardAndSwitch) return;
      }
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      await vscode.commands.executeCommand('gongjubao.openMergeEditor', file);
    }),
  ];
}

/**
 * Whether VS Code's merge editor can be opened, which is only through the built-in Git extension's
 * `git.openMergeEditor`. With `git.enabled` off it says so and offers the setting; with the command not there (the
 * extension disabled) it says that. Read from the setting and the command list alone, as REQ-ARC-003 allows.
 */
async function nativeMergeEditorReady(): Promise<boolean> {
  if (!vscode.workspace.getConfiguration('git').get<boolean>('enabled', true)) {
    const open = vscode.l10n.t('Open Setting');
    const picked = await safeWindow.showInformationMessage(
      vscode.l10n.t('VS Code\'s merge editor is opened through the built-in Git extension, which is turned off (git.enabled).'), open);
    if (picked === open) await vscode.commands.executeCommand('workbench.action.openSettings', 'git.enabled');
    return false;
  }
  if (!(await vscode.commands.getCommands(true)).includes('git.openMergeEditor')) {
    void safeWindow.showInformationMessage(vscode.l10n.t('VS Code\'s merge editor is opened through the built-in Git extension, which is not running: enable it in the Extensions view.'));
    return false;
  }
  return true;
}

/** Two revisions of one repository's file, as this extension's documents name them; undefined for anything else. */
function repositoryComparison(left: vscode.Uri, right: vscode.Uri):
  { repositoryRoot: string; path: string; leftPath: string; left: Revision; right: Revision } | undefined {
  if (left.scheme !== SCHEME) return undefined;
  const ref = decodeQuery(left.path, left.query);
  const other: DocumentRef | undefined = right.scheme === SCHEME ? decodeQuery(right.path, right.query)
    : right.scheme === 'file' ? { repositoryRoot: ref.repositoryRoot, path: relative(ref.repositoryRoot, right.fsPath), revision: WORKING } : undefined;
  if (!other || other.repositoryRoot !== ref.repositoryRoot || other.path.startsWith('..') || isAbsolute(other.path)) return undefined;
  return { repositoryRoot: ref.repositoryRoot, path: other.path, leftPath: ref.path, left: ref.revision, right: other.revision };
}
