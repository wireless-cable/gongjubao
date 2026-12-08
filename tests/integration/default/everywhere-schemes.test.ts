import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor, withSideBySideStyle } from '../support/harness';

/**
 * N5 probe: a diff of two documents that are not `file:` — what Compare Selected opens in a
 * remote window as the UI sees it — is taken over by the side-by-side view, as a `file:` diff is.
 *
 * @covers REQ-DIF-090
 */
describe('IT-DIF-093 — a diff of two non-file documents opens side-by-side', function () {
  this.timeout(60_000);
  // The untitled documents hold text, and a dirty one outlives Close All Editors. They are reverted and closed,
  // so no later file finds them, and no tab is left.
  afterEach(async () => {
    for (const document of vscode.workspace.textDocuments.filter((each) => each.isUntitled)) {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.deepEqual(vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label)), [], 'a tab is left open');
  });

  it('takes over vscode.diff of two untitled documents', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      const left = await vscode.workspace.openTextDocument({ content: 'one\ntwo\n' });
      const right = await vscode.workspace.openTextDocument({ content: 'one\nTWO\n' });
      assert.notEqual(left.uri.scheme, 'file', 'the control: neither side is a file');
      await vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, 'probe');
      await waitFor(() => extension.sideBySide.texts.length === 2 && extension.sideBySide.texts[1] === 'one\nTWO\n',
        'the side-by-side view to show the two documents');
      // The takeover ends with the native diff closed (`Everywhere`, after the side-by-side view shows): waited for here, so no
      // step of it runs on after the case, among the next file's tabs.
      await waitFor(() => !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff)),
        'the native diff to close');
    });
  });

  it('does not open an untitled document again after it closed, when the page asks for its colours late', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      const left = await vscode.workspace.openTextDocument({ content: 'one\ntwo\n' });
      const right = await vscode.workspace.openTextDocument({ content: 'one\nTWO\n' });
      await vscode.commands.executeCommand('vscode.diff', left.uri, right.uri, 'probe');
      await waitFor(() => extension.sideBySide.texts[1] === 'one\nTWO\n', 'the side-by-side view to show the two documents');
      await waitFor(() => !vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff)),
        'the native diff to close');
      const generation = extension.sideBySide.shownGeneration;
      const uris = [left.uri.toString(), right.uri.toString()];
      for (const document of [left, right]) {
        await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      }
      await waitFor(() => !vscode.workspace.textDocuments.some((each) => uris.includes(each.uri.toString())), 'the two documents to close');
      // The page's request, as it comes after the documents closed (otherwise IT-DIF-114 can find them in two tabs).
      await extension.sideBySide.receive({ kind: 'requestTokens', pane: 1, from: 0, to: 2, generation });
      assert.deepEqual(vscode.workspace.textDocuments.filter((each) => uris.includes(each.uri.toString())).map((each) => each.uri.toString()), [],
        'a closed untitled document is open again');
    });
  });
});
