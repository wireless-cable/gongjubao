import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * IT-DIF-128 — the current change's tag and status, the host's half.
 *
 * @covers REQ-DIF-128
 *
 * The page draws the frame and the tag (E2E-DIF-128); the host sends what the tag says, translated, and the index that
 * the state comes from. The staging view sends the words in both modes, with the index for the boxes in the view of
 * all changes and without it in *Unstaged Changes Only*. A comparison where Space does nothing (HEAD ↔ Staged) sends
 * no words, so the page shows no tag.
 */
describe('IT-DIF-128 — the current change\'s tag and status', function () {
  this.timeout(60_000);

  const file = (name: string) => vscode.Uri.file(join(root(), name));
  const SPACE = {
    notStaged: 'Not staged',
    staged: 'Staged',
    linesStaged: '{0} of {1} lines staged',
    differently: 'Staged differently',
    stage: 'Stage, then next change',
    unstage: 'Unstage',
    stageRest: 'Stage the rest, then next change',
    line: 'Ctrl+Space stages or unstages one line',
    change: 'Change {0} of {1}',
    says: 'Space: {0}',
    saveFirst: 'Save first',
    wait: 'Wait',
  };

  beforeEach(async () => {
    await reset();
    write('cur.txt', 'one\ntwo\nthree\n');
    git('add', 'cur.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'current change');
    // One change staged, one not.
    write('cur.txt', 'one\nTWO\nthree\n');
    git('add', 'cur.txt');
    write('cur.txt', 'one\nTWO\nthree\nfour\n');
  });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('sends the tag\'s words in both modes of the staging view, with the index the state comes from', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.showDiff', file('cur.txt'));
      await waitFor(() => extension.sideBySide.shownData?.panes[1].title === 'cur.txt — Local' && extension.sideBySide.shownData.stage !== undefined,
        'the staging view of cur.txt with its boxes');
      const all = extension.sideBySide.shownData;
      assert.equal(all?.stageMode?.unstaged, false);
      assert.deepEqual(all?.stageMode?.text.space, SPACE);
      assert.equal(all?.stage?.index, 'one\nTWO\nthree\n', 'the index: the first change staged, the second not');
      assert.equal(all?.chunks.length, 2);

      await extension.sideBySide.receive({ kind: 'stageMode', unstaged: true });
      await waitFor(() => extension.sideBySide.shownData?.stageMode?.unstaged === true, 'Unstaged Changes Only');
      const unstaged = extension.sideBySide.shownData;
      assert.deepEqual(unstaged?.stageMode?.text.space, SPACE, 'Space stages there too');
      assert.equal(unstaged?.stage, undefined, 'no boxes: the tag has no glyph');
      assert.equal(unstaged?.chunks.length, 1, 'only the change not staged');

      // A closed tab keeps nothing for a test to read as if it were shown.
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor(() => extension.sideBySide.shownData === undefined, 'the data to go with the tab');
    });
  });

  it('sends no words where Space does nothing', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareStagedWithHead', file('cur.txt'));
      await waitFor(() => extension.sideBySide.shownData?.panes[1].title === 'cur.txt — Staged', 'HEAD ↔ Staged of cur.txt');
      assert.equal(extension.sideBySide.shownData?.stageMode, undefined);
      assert.equal(extension.sideBySide.shownData?.chunks.length, 1, 'the control: the comparison has a change');
    });
  });
});
