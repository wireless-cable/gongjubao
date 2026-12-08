import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * The side-by-side view's columns ask for their syntax colours and get the tokeniser's answer.
 *
 * @covers REQ-DIF-058
 *
 * The test plays the page: it sends `requestTokens` as the page would and reads what the host
 * posted back. The oracle is the tokeniser itself, asked directly about the same document. The
 * page's own half (checking the spans, painting them) is UT-DIF-058's and E2E-DIF-058's.
 */
describe('IT-DIF-058 — the side-by-side view asks each column\'s colours of the tokeniser', function () {
  this.timeout(60_000);
  const file = () => vscode.Uri.file(join(root(), 'colours.ts'));

  before(async () => {
    await reset();
    write('colours.ts', '// a note\nconst x = 1;\n');
    git('add', 'colours.ts');
    git('commit', '-q', '--no-gpg-sign', '-m', 'colours');
    write('colours.ts', '// a note\nconst x = 2;\n');
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('answers the working column with the document\'s own spans, and nothing for another comparison', async () => {
    const extension = await api();
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file());
      await waitFor(() => extension.sideBySide.texts.length === 2, 'the side-by-side view');
      const generation = extension.sideBySide.shownGeneration;

      const answered = await extension.sideBySide.receive({ kind: 'requestTokens', pane: 1, from: 0, to: 2, generation });
      assert.ok(answered && answered.pane === 1, 'no colours were posted for the working column');
      const direct = await extension.tokens.tokens(await vscode.workspace.openTextDocument(file()), (await vscode.workspace.openTextDocument(file())).version, 0, 2);
      assert.deepEqual(answered.answer.lines, direct?.lines, 'the column got other spans than the tokeniser gives the file');
      assert.ok(answered.answer.lines.some((line) => line.line === 0), 'the comment line is not coloured (the control)');

      // The index column is a git document, coloured by the same grammar: its language comes
      // from the path, as the editor's would.
      const index = await extension.sideBySide.receive({ kind: 'requestTokens', pane: 0, from: 0, to: 2, generation });
      assert.equal(index?.pane, 0);
      assert.ok(index.answer.lines.some((line) => line.line === 0), 'the index column is not coloured');

      // Another comparison's request, a third column and a non-number get nothing.
      for (const message of [{ pane: 1, generation: generation - 1 }, { pane: 2, generation }, { pane: '1', generation }]) {
        assert.equal(await extension.sideBySide.receive({ kind: 'requestTokens', from: 0, to: 2, ...message }), undefined,
          `a request the page could not have made was answered: ${JSON.stringify(message)}`);
      }
    });
  });
});

describe('IT-DIF-058 — the three-pane view asks each pane\'s colours of the tokeniser', function () {
  this.timeout(60_000);

  before(async () => {
    await reset();
    write('three.ts', '// head\nconst x = 1;\n');
    git('add', 'three.ts');
    git('commit', '-q', '--no-gpg-sign', '-m', 'three');
    write('three.ts', '// staged\nconst x = 2;\n');
    git('add', 'three.ts');
    write('three.ts', '// local\nconst x = 3;\n');
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('colours HEAD, the staged blob and the file, each as its own document, and refuses a fourth pane', async () => {
    const extension = await api();
    await extension.threeWay.show('three.ts', { ours: 'HEAD', base: ':0', theirs: null }, {}, { root: root() });
    await waitFor(() => extension.threeWay.texts.length === 3, 'the three-pane view');
    const generation = extension.threeWay.shownGeneration;
    for (const pane of [0, 1, 2]) {
      const answered = await extension.threeWay.receive({ type: 'requestTokens', pane, from: 0, to: 2, generation });
      assert.equal(answered?.pane, pane, `no colours for pane ${pane}`);
      // Every pane's first line is a comment: coloured, whichever blob it came from.
      assert.ok(answered.answer.lines.some((line) => line.line === 0), `pane ${pane}'s comment is not coloured`);
    }
    for (const message of [{ pane: 3, generation }, { pane: 1, generation: generation + 1 }]) {
      assert.equal(await extension.threeWay.receive({ type: 'requestTokens', from: 0, to: 2, ...message }), undefined,
        `a request the page could not have made was answered: ${JSON.stringify(message)}`);
    }
  });
});
