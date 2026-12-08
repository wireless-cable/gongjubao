import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor } from '../support/harness';

/**
 * Blame in a pane beside the file (REQ-BLM-025).
 *
 * @covers REQ-BLM-025
 *
 * Annotations go in a column beside the code, as a blame pane does, not inline with it. Neither
 * cheaper route delivers it — a `before` attachment is part of the text flow whoever writes
 * it, and the glyph margin is a row of squares one line-height wide — so the annotations go
 * into a second editor, and the file's own editor is left untouched.
 *
 * **This is where the substance of that is asserted, rather than at tier 3.** The acceptance
 * is a rendered position, and the tier-3 window cannot be relied on to render: measured, the
 * DOM held the editor, the right tab and the right title with *zero* `.view-line` elements
 * while the failure screenshot showed the file plainly on screen, and reading the document
 * through the clipboard instead hung for six minutes. A document opened in the extension host
 * needs no frame, which is what makes everything below deterministic.
 *
 * The position itself was measured in a running window and is:
 * **x=418 with blame off, x=676 in the column mode, x=418 with the pane**.
 */
describe('IT-BLM-025 — the annotations go into a pane, one line per line', function () {
  this.timeout(120_000);

  const FILE = 'pane-annotations.txt';
  const LINES = 40;
  const configuration = () => vscode.workspace.getConfiguration('gongjubao.blame');

  /**
   * This file's pane: `BlamePane` puts the source uri in the query, and a pane document from another
   * suite outlives its tab (IT-BLM-026's reason). The first one open read another file's 20 lines
   * when the `default` label ran in two halves.
   */
  const paneDocument = () => vscode.workspace.textDocuments.find(
    (document) => document.uri.scheme === 'gongjubao-blame' && document.uri.query.endsWith(`/${FILE}`));

  before(async () => {
    await reset();
    // Two authors, so the pane has two names in it and the run collapsing has a boundary to
    // find. The second commit appends, so the first author keeps the top half.
    const filler = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, at) => `line ${from + at}`).join('\n');
    write(FILE, `${filler(1, LINES / 2)}\n`);
    git('add', FILE);
    git('-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'pane: first author');
    write(FILE, `${filler(1, LINES)}\n`);
    git('add', FILE);
    git('-c', 'user.name=Grace Hopper', '-c', 'user.email=grace@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'pane: second author');

    await configuration().update('presentation', 'pane', vscode.ConfigurationTarget.Global);
  });

  after(async () => {
    await configuration().update('presentation', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('opens a pane whose lines match the file line for line', async () => {
    const extension = await api();
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(`${extension.repositories.all[0]?.root ?? ''}/${FILE}`));
    const editor = await vscode.window.showTextDocument(document);

    await extension.blame.annotate(editor);
    // The control: blame landed at all. Without it every assertion below would be satisfied
    // by a pane that was never filled in.
    assert.ok(extension.blame.commitAt(document.uri, 1), 'blame did not attribute line 1');

    // Waited for rather than read straight away: the pane is opened without blocking the
    // annotation — drawing the column never waited for anything either, and a blame that
    // waited on an editor opening would be slower for the mode that does not use one.
    await waitFor(() => paneDocument() !== undefined, 'the blame pane to open');
    const pane = paneDocument();
    assert.ok(pane, 'annotating in the pane mode opened no pane document');

    // **The alignment, and it is what the scroll sync spends.** The two editors are kept in
    // step by scrolling both to the same top line, so a pane one line short would misattribute
    // every line below the gap.
    assert.equal(pane.lineCount, document.lineCount - 1,
      `the pane has ${pane.lineCount} lines against the file's ${document.lineCount - 1} of text`);

    const text = pane.getText();
    assert.match(text, /Ada Lovelace/, 'the pane does not name the author of the first half');
    assert.match(text, /Grace Hopper/, 'the pane does not name the author of the second half');

    // REQ-BLM-021 reaches the pane too: one annotation per run, continuation marks under it.
    assert.match(pane.lineAt(1).text, /[│╵]/,
      'the second line carries its own annotation rather than a continuation mark');
  });

  it('closes the pane when the annotations are cleared', async () => {
    const extension = await api();
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(`${extension.repositories.all[0]?.root ?? ''}/${FILE}`));
    const editor = await vscode.window.showTextDocument(document);
    await extension.blame.annotate(editor);
    assert.ok(paneDocument(), 'the pane was not open to begin with');

    // The same toggle a user has. A pane left behind after blame is off is a second editor
    // describing a state the file no longer has.
    const paneTabOpen = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).some(
      (tab) => tab.input instanceof vscode.TabInputText
        && tab.input.uri.scheme === 'gongjubao-blame');

    await vscode.commands.executeCommand('gongjubao.annotate');
    // Closing a tab is asynchronous, so this waits on the state rather than on the clock.
    await waitFor(() => !paneTabOpen(), 'the blame pane to close');
    assert.equal(paneTabOpen(), false,
      'the blame pane is still open after the annotations were cleared');
  });
});
