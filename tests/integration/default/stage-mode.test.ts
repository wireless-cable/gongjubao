import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-122 — the staging view's two modes, the host's half.
 *
 * @covers REQ-DIF-122
 *
 * A partly staged file's diff from the Changes view shows all changes since HEAD (the boxes' view), and
 * its toolbar toggle shows only the changes not staged yet, Staged ↔ Local. The test plays the page's toggle.
 * The mode is the tab's: another file shown in the tab keeps it, a new tab starts with all changes, and a comparison
 * that is not the staging view ignores the toggle.
 */
describe('IT-DIF-122 — the staging view\'s two modes', function () {
  this.timeout(60_000);

  const file = (name: string) => vscode.Uri.file(join(root(), name));
  const label = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .find((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'))?.label;

  beforeEach(async () => {
    await reset();
    write('m.txt', 'one\ntwo\nthree\n');
    write('n.txt', 'n1\nn2\n');
    git('add', 'm.txt', 'n.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'stage mode');
    // Partly staged: TWO staged, four not yet.
    write('m.txt', 'one\nTWO\nthree\n');
    git('add', 'm.txt');
    write('m.txt', 'one\nTWO\nthree\nfour\n');
    write('n.txt', 'n1\nN2\n');
  });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('opens with all changes since HEAD, toggles to the changes not staged yet and back, and keeps the mode in the tab', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiff', file('m.txt'));
      await waitFor(() => label() === 'm.txt (HEAD ↔ Local)', () => `the default, all changes: ${String(label())}`);
      assert.deepEqual(extension.sideBySide.texts, ['one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n']);

      await extension.sideBySide.receive({ kind: 'stageMode', unstaged: true });
      await waitFor(() => label() === 'm.txt (Staged ↔ Local)', () => `only the unstaged changes: ${String(label())}`);
      assert.deepEqual(extension.sideBySide.texts, ['one\nTWO\nthree\n', 'one\nTWO\nthree\nfour\n']);
      assert.equal(extension.sideBySide.stageIndex, undefined, 'no boxes in this mode');

      // Another file in the same tab keeps the mode.
      await vscode.commands.executeCommand('gongjubao.showDiff', file('n.txt'));
      await waitFor(() => label() === 'n.txt (Staged ↔ Local)', () => `the tab's mode kept: ${String(label())}`);

      await extension.sideBySide.receive({ kind: 'stageMode', unstaged: false });
      await waitFor(() => label() === 'n.txt (HEAD ↔ Local)', () => `all changes again: ${String(label())}`);
      assert.equal(extension.sideBySide.stageIndex, 'n1\nn2\n', 'the boxes again');

      // A new tab starts with all changes.
      await extension.sideBySide.receive({ kind: 'stageMode', unstaged: true });
      await waitFor(() => label() === 'n.txt (Staged ↔ Local)', 'the toggle once more');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('gongjubao.showDiff', file('m.txt'));
      await waitFor(() => label() === 'm.txt (HEAD ↔ Local)', () => `a new tab, all changes: ${String(label())}`);
    });
  });

  it('ignores the toggle on a comparison that is not the staging view', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareStagedWithHead', file('m.txt'));
      await waitFor(() => label() === 'm.txt (HEAD ↔ Staged)', () => `HEAD ↔ Staged: ${String(label())}`);
      await extension.sideBySide.receive({ kind: 'stageMode', unstaged: true });
      assert.equal(label(), 'm.txt (HEAD ↔ Staged)');
      assert.deepEqual(extension.sideBySide.texts, ['one\ntwo\nthree\n', 'one\nTWO\nthree\n']);
    });
  });
});
