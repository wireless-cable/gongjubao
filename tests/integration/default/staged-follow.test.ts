import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-092 — a staged file's comparison follows the file.
 *
 * @covers REQ-DIF-092
 *
 * Editing a file that is already staged updates its open
 * comparison, so the edit shows. The editor is opened beside the comparison,
 * so the comparison's tab stays in view, and the edits are not saved: the columns follow what is
 * typed, as VS Code's own diff does.
 */
describe('IT-DIF-092 — a staged file\'s comparison follows the file', function () {
  this.timeout(60_000);
  const tabs = (viewType: string): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(viewType));
  const file = () => vscode.Uri.file(join(root(), 'f.txt'));

  beforeEach(async () => reset());
  afterEach(async () => {
    for (const editor of vscode.window.visibleTextEditors) {
      await vscode.window.showTextDocument(editor.document);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  /** Replace the open document's whole text, unsaved. */
  async function type(document: vscode.TextDocument, text: string): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
    assert.ok(await vscode.workspace.applyEdit(edit));
  }

  /** f.txt committed as `one`, then changed to `one staged` and staged: nothing unstaged. */
  function stagedFile(): void {
    write('f.txt', 'one\n');
    git('add', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    write('f.txt', 'one staged\n');
    git('add', 'f.txt');
  }

  it('shows what is typed in Compare with Staged Version\'s working tree column, before it is saved', async () => {
    const extension = await api();
    stagedFile();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file());
      await waitFor(() => tabs('gongjubao.sideBySideDiff').length === 1, 'the side-by-side tab');
      assert.equal(tabs('gongjubao.sideBySideDiff')[0]?.label, 'f.txt (Staged ↔ Local)');
      assert.deepEqual(extension.sideBySide.texts, ['one staged\n', 'one staged\n'], 'nothing unstaged yet (the control)');

      const document = await vscode.workspace.openTextDocument(file());
      await vscode.window.showTextDocument(document, vscode.ViewColumn.Beside);
      await type(document, 'one staged\ntyped\n');
      await waitFor(() => extension.sideBySide.texts[1] === 'one staged\ntyped\n', 'the working tree column to show the unsaved edit');
      assert.equal(extension.sideBySide.texts[0], 'one staged\n');
      // Once more, the page long loaded: the first edit can also be read by the redraw the page
      // asks for when it loads, which is not following the typing (the control found it).
      await type(document, 'one staged\ntyped\nmore\n');
      await waitFor(() => extension.sideBySide.texts[1] === 'one staged\ntyped\nmore\n', 'the column to follow the typing');
    });
  });

  it('grows HEAD ↔ Staged to HEAD | Staged | Local as the file is edited, follows the typing, and goes back', async () => {
    const extension = await api();
    stagedFile();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareStagedWithHead', file());
      await waitFor(() => tabs('gongjubao.sideBySideDiff').length === 1, 'the side-by-side tab');
      assert.equal(tabs('gongjubao.sideBySideDiff')[0]?.label, 'f.txt (HEAD ↔ Staged)');
      await extension.stagedFollow.settled();
      assert.equal(tabs('gongjubao.threeWay').length, 0, 'two columns while the file matches what is staged (the control)');

      const document = await vscode.workspace.openTextDocument(file());
      await vscode.window.showTextDocument(document, vscode.ViewColumn.Beside);
      await type(document, 'one staged\ntyped\n');
      await extension.stagedFollow.settled();
      await waitFor(() => tabs('gongjubao.threeWay').length === 1 && tabs('gongjubao.sideBySideDiff').length === 0,
        'three columns in place of two');
      assert.deepEqual(extension.threeWay.texts, ['one\n', 'one staged\n', 'one staged\ntyped\n'],
        'HEAD, Staged, and Local with the unsaved edit');

      await type(document, 'one staged\ntyped\nmore\n');
      await extension.stagedFollow.settled();
      await waitFor(() => extension.threeWay.texts[2] === 'one staged\ntyped\nmore\n', 'Local to follow the typing');

      await type(document, 'one staged\n');
      await extension.stagedFollow.settled();
      await waitFor(() => tabs('gongjubao.sideBySideDiff').length === 1 && tabs('gongjubao.threeWay').length === 0,
        'two columns again once the edit is gone');
      assert.equal(tabs('gongjubao.sideBySideDiff')[0]?.label, 'f.txt (HEAD ↔ Staged)');
    });
  });

  // Staging more of a file staged and changed again leaves its status letters as they were (MM), and the
  // Staged column follows it all the same.
  it('follows the index in HEAD | Staged | Local when the status letters stay as they were', async () => {
    const extension = await api();
    stagedFile();
    const blob = (text: string) => { write('.git/blob.tmp', text); return git('hash-object', '-w', '.git/blob.tmp').trim(); };
    const stageText = (text: string) => git('update-index', '--cacheinfo', `100644,${blob(text)},f.txt`);
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareStagedWithHead', file());
      await waitFor(() => tabs('gongjubao.sideBySideDiff').length === 1, 'the side-by-side tab');
      // Changed once the comparison is open: it opens as asked, and only a change after that gives it three columns.
      write('f.txt', 'one staged\nlocal\n');
      await waitFor(() => tabs('gongjubao.threeWay').length === 1, 'three columns: the file differs from what is staged');
      await waitFor(() => extension.threeWay.texts[1] === 'one staged\n', 'Staged (the control)');
      stageText('one staged\nmore\n');
      await waitFor(async () => { await extension.stagedFollow.settled(); return extension.threeWay.texts[1] === 'one staged\nmore\n'; },
        () => `Staged after the index moved, MM before and after: ${JSON.stringify(extension.threeWay.texts[1])}`, 15_000);
      assert.equal(git('status', '--porcelain', '--', 'f.txt').trim(), 'MM f.txt');
    });
  });
});
