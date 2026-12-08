import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor } from '../support/harness';

/**
 * An annotated document keeps its annotations through the editors it is shown in
 * (REQ-BLM-029).
 *
 * @covers REQ-BLM-029
 *
 * Annotate a file, open another file (not annotated), close that one: the first file was
 * without its annotation, and VS Code offered only to disable the annotations.
 *
 * **Nothing is disposed, and that is what makes it a different defect from REQ-BLM-027.**
 * `setDecorations` binds ranges to a *(decoration type, editor instance)* pair rather than to
 * a document, and VS Code hands out a **new `TextEditor`** for a file once the tab layout
 * changes around it — measured in this host: after the three steps above,
 * `sameEditorObject=false` while the types were alive, the blame was cached and the context key
 * still said annotated. Only the association was gone.
 *
 * So what is asserted is the association, through `decorates`, which is the only way to tell an
 * annotated document whose editor carries nothing from one whose editor does: no VS Code API
 * reports what is decorating an editor.
 */
describe('IT-BLM-029 — annotations survive the editor being replaced', function () {
  this.timeout(120_000);

  const FIRST = 'editors-first.txt';
  const SECOND = 'editors-second.txt';

  const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).map((tab) => tab.label);

  const open = async (name: string): Promise<vscode.TextEditor> => {
    const root = (await api()).repositories.all[0]?.root ?? '';
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(`${root}/${name}`));
    // `preview: false`, or the second file **replaces** the first's tab instead of joining it,
    // and closing it leaves nothing — which is not the flow the report describes. Measured:
    // the first attempt at this test was doing exactly that.
    return vscode.window.showTextDocument(document, { preview: false });
  };

  /** The next change of the visible editors, after every listener registered earlier has run. */
  const visibleChange = (): Promise<void> => new Promise((resolve) => {
    const once = vscode.window.onDidChangeVisibleTextEditors(() => { once.dispose(); resolve(); });
  });

  const editorFor = (name: string): vscode.TextEditor | undefined =>
    vscode.window.visibleTextEditors.find((editor) => editor.document.uri.path.endsWith(name));

  before(async () => {
    await reset();
    for (const name of [FIRST, SECOND]) {
      write(name, `${Array.from({ length: 12 }, (_, at) => `line ${at + 1}`).join('\n')}\n`);
      git('add', name);
      git('-c', 'user.name=Ada Lovelace', '-c', 'user.email=ada@gongjubao.invalid',
        'commit', '-q', '--no-gpg-sign', '-m', `editors: ${name}`);
    }
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('redraws when a closing sibling leaves a new editor behind', async () => {
    const extension = await api();
    const annotated = await open(FIRST);
    await extension.blame.annotate(annotated);

    // Two controls, because each of them would make the assertion below pass for the wrong
    // reason: blame has to have landed, and it has to have been drawn on *this* editor.
    assert.ok(extension.blame.commitAt(annotated.document.uri, 1), 'blame did not attribute line 1');
    assert.equal(extension.blame.decorates(annotated), true,
      'the annotations were never drawn on the editor that asked for them');

    await open(SECOND);
    await waitFor(() => tabs().some((label) => label.includes(SECOND)), 'the second tab to open');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await waitFor(() => !tabs().some((label) => label.includes(SECOND)), 'the second tab to close');
    // Closing a tab and the next one becoming active are two events, and the second lags.
    await waitFor(() => editorFor(FIRST) !== undefined, 'the first file to be visible again');

    const current = editorFor(FIRST);
    assert.ok(current, 'the first file is no longer open');

    // The state the report describes, and the reason it is confusing: the context key is
    // right, so VS Code offers only *Hide Blame* for a file showing none.
    assert.equal(extension.blame.isAnnotated(current.document.uri), true,
      'the document stopped counting as annotated, which is a different bug');

    assert.equal(extension.blame.decorates(current), true,
      'the editor left behind by the closing tab carries no annotations');
  });

  it('keeps an annotation made in a diff out of the plain editor of the same file', async () => {
    // Blame added in a diff, the diff closed and the file opened again: the diff's blame must not
    // annotate the file's own editor.
    const extension = await api();
    const config = vscode.workspace.getConfiguration('gongjubao');
    const everywhere = config.inspect('diff.everywhere')?.globalValue;
    // VS Code's own diff editor, not the side-by-side page that would take `vscode.diff` over.
    await config.update('diff.everywhere', false, vscode.ConfigurationTarget.Global);
    try {
      const root = extension.repositories.all[0]?.root ?? '';
      const file = vscode.Uri.file(`${root}/${FIRST}`);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(`${root}/${SECOND}`), file, 'blame in a diff');
      await waitFor(() => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTextDiff)),
        'the diff tab to open');
      await waitFor(() => editorFor(FIRST) !== undefined, 'the diff\'s modified side to be visible');
      const modified = editorFor(FIRST) as vscode.TextEditor;
      await extension.blame.annotate(modified);
      // The control: the diff side itself is annotated.
      assert.equal(extension.blame.decorates(modified), true, 'the diff side that asked carries nothing');

      // While the diff is open, the same file in a plain editor beside it carries nothing.
      // The extension re-applies on the visible-editors event, through a listener registered at
      // activation, so it has run once this test's own listener sees the event with the new editor.
      const shown = visibleChange();
      const beside = await vscode.window.showTextDocument(modified.document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
      await shown;
      assert.equal(extension.blame.decorates(beside), false, 'the plain editor beside the diff shows the diff\'s annotation');

      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor(() => vscode.window.tabGroups.all.every((group) => group.tabs.length === 0), 'every tab to close');
      const reopened = visibleChange();
      const plain = await open(FIRST);
      await reopened;
      assert.equal(extension.blame.isAnnotated(plain.document.uri), false, 'the diff\'s annotation outlived the diff');
      assert.equal(extension.blame.decorates(plain), false, 'the reopened file carries the diff\'s annotation');
    } finally {
      await config.update('diff.everywhere', everywhere, vscode.ConfigurationTarget.Global);
    }
  });

  it('treats a row of the review window as a diff too', async () => {
    // The multi-file review window (REQ-DIF-042) is not a `TabInputTextDiff`; read by shape.
    const extension = await api();
    const root = extension.repositories.all[0]?.root ?? '';
    const file = vscode.Uri.file(`${root}/${FIRST}`);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('vscode.changes', 'blame in a multi-file diff', [[file, vscode.Uri.file(`${root}/${SECOND}`), file]]);
    await waitFor(() => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) =>
      Array.isArray((tab.input as { textDiffs?: unknown } | undefined)?.textDiffs))), 'the review window to open');
    await waitFor(() => editorFor(FIRST) !== undefined, 'the review window\'s row to be visible');
    const row = editorFor(FIRST) as vscode.TextEditor;
    // Measured, not assumed: a row's editor has no view column, as a diff side has none.
    assert.equal(row.viewColumn, undefined, `the review window's row editor has viewColumn ${String(row.viewColumn)}`);
    await extension.blame.annotate(row);
    assert.equal(extension.blame.decorates(row), true, 'the row that asked carries nothing');

    const shown = visibleChange();
    const beside = await vscode.window.showTextDocument(row.document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
    await shown;
    assert.equal(extension.blame.decorates(beside), false, 'the plain editor beside the review window shows the row\'s annotation');

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitFor(() => vscode.window.tabGroups.all.every((group) => group.tabs.length === 0), 'every tab to close');
    assert.equal(extension.blame.isAnnotated(file), false, 'the review window\'s annotation outlived it');
  });

  it('draws both panes when the same file is open twice', async () => {
    // The trap in the fix rather than in the defect: `render` disposes this document's types
    // and builds new ones, so decorating only the editor that asked would strip the other —
    // REQ-BLM-027's mistake one level down.
    const extension = await api();
    const left = await open(FIRST);
    const right = await vscode.window.showTextDocument(left.document, {
      viewColumn: vscode.ViewColumn.Beside,
      preview: false,
    });
    assert.notEqual(left, right, 'the file did not open in a second editor, so there is no split');

    await extension.blame.annotate(right);

    assert.equal(extension.blame.decorates(right), true, 'the pane that asked carries nothing');
    assert.equal(extension.blame.decorates(left), true,
      'annotating one pane took the annotations off the other');
  });
});
