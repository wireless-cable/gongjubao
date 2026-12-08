import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, waitFor, editorFor } from '../support/harness';
import { annotationActionLinks } from '../../../src/core/blame/blame';

/**
 * IT-BLM-010 — the annotation's actions, run the way the hover's links run them.
 *
 * @covers REQ-BLM-010
 *
 * `ANNOTATION_ACTIONS` named the seven and nothing offered them. The hover now carries
 * them as command links; this runs each link's command with that link's own arguments, which
 * is what clicking it does, on a file annotated for real.
 */
describe('IT-BLM-010 — an annotation offers its actions, for its own line', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  /** A file with two commits, annotated, and the links of its line 2. */
  async function annotated(): Promise<{ uri: vscode.Uri; second: string; first: string; run: (id: string) => Thenable<unknown> }> {
    write('actions.txt', 'one\ntwo\n');
    git('add', '--', 'actions.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'first');
    const first = git('rev-parse', 'HEAD').trim();
    write('actions.txt', 'one\nTWO\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'second');
    const second = git('rev-parse', 'HEAD').trim();
    const extension = await api();
    await extension.repositories.rescan();
    const uri = vscode.Uri.file(join(root(), 'actions.txt'));
    const editor = await vscode.window.showTextDocument(uri);
    await extension.blame.annotate(editor);
    await waitFor(() => extension.blame.commitAt(uri, 2) === second, 'line 2 to be annotated with the second commit');
    const links = annotationActionLinks(second, uri.toString(), 2);
    const run = (id: string) => {
      const link = links.find((each) => each.id === id);
      assert.ok(link, id);
      const args = JSON.parse(decodeURIComponent(link.href.split('?')[1] as string)) as unknown[];
      return vscode.commands.executeCommand(id, ...args);
    };
    return { uri, second, first, run };
  }

  it('shows the diff that commit made to this file, not the working tree against the index', async () => {
    const { run, second, first } = await annotated();
    await run('gongjubao.showCommitDiffForFile');
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff,
      'a diff tab');
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff;
    const sides = `${input.original.toString()} ${input.modified.toString()}`;
    assert.ok(sides.includes(first) && sides.includes(second), sides);
  });

  /** The read-only tab `<file> @ <short hash>` an annotate command opened, if any. */
  const revisionTab = (hash: string) => vscode.window.visibleTextEditors.find((editor) =>
    editor.document.uri.scheme === 'gongjubao-git' && editor.document.uri.path.endsWith(` @ ${hash.slice(0, 8)}`));
  const header = async (uri: vscode.Uri): Promise<string[]> =>
    ((await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri)) ?? [])
      .map((lens) => lens.command?.title ?? '').filter((title) => title !== '');

  it('annotates the file as it was before that commit, in a tab beside, leaving this one as it was', async () => {
    const { run, uri, first, second } = await annotated();
    await run('gongjubao.annotatePreviousRevision');
    const { blame } = await api();
    await waitFor(() => revisionTab(first) !== undefined, `a tab "actions.txt @ ${first.slice(0, 8)}"`);
    const tab = revisionTab(first) as vscode.TextEditor;
    await waitFor(() => blame.commitAt(tab.document.uri, 2) === first, 'the tab annotated as of the commit before');
    assert.equal(tab.document.getText(), 'one\ntwo\n', 'the tab holds the file as it was at that commit');
    // The control: the editor the command ran in keeps its annotation.
    assert.equal(blame.commitAt(uri, 2), second, 'the current editor\'s annotation is untouched');
    assert.ok(blame.isAnnotated(uri));
    assert.deepEqual(await header(tab.document.uri), [`Previous of ${second.slice(0, 8)}`]);
  });

  it('annotates the revision in a tab of its own, its header naming it, and the working tree says so too', async () => {
    const { run, uri, second } = await annotated();
    await run('gongjubao.annotateRevision');
    const { blame } = await api();
    await waitFor(() => revisionTab(second) !== undefined, `a tab "actions.txt @ ${second.slice(0, 8)}"`);
    const tab = revisionTab(second) as vscode.TextEditor;
    await waitFor(() => blame.commitAt(tab.document.uri, 2) === second, 'the tab annotated as of the revision');
    const date = git('show', '-s', '--format=%as', second).trim();
    assert.deepEqual(await header(tab.document.uri), [`Blame as of ${second.slice(0, 8)} · ${date}`]);
    assert.deepEqual(await header(uri), ['Working tree']);
    assert.equal(blame.commitAt(uri, 2), second, 'the current editor\'s annotation is untouched');
  });

  /**
   * Without the fix, Annotate Previous Revision from the hover's
   * link, on a file whose line count changed since that commit, said
   * "Number of lines annotated … is not equal" and the annotation was gone — the old command
   * re-blamed the editor's own document at the parent. Here through the link's own arguments,
   * which is what a click on the hover runs, on a file that grew from two lines to five.
   */
  it('from the hover link, on a file that grew since, opens the parent beside and keeps the annotation', async () => {
    write('grown.txt', 'one\ntwo\n');
    git('add', '--', 'grown.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two lines');
    const parent = git('rev-parse', 'HEAD').trim();
    write('grown.txt', 'ONE\ntwo\nthree\nfour\nfive\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'five lines');
    const grown = git('rev-parse', 'HEAD').trim();
    const extension = await api();
    await extension.repositories.rescan();
    const uri = vscode.Uri.file(join(root(), 'grown.txt'));
    const editor = await vscode.window.showTextDocument(uri);
    await extension.blame.annotate(editor);
    await waitFor(() => extension.blame.commitAt(uri, 4) === grown, 'line 4 annotated with the commit that grew the file');
    const said: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      const link = annotationActionLinks(grown, uri.toString(), 4).find((each) => each.id === 'gongjubao.annotatePreviousRevision');
      assert.ok(link, 'the hover offers Blame Previous Revision');
      const args = JSON.parse(decodeURIComponent(link.href.split('?')[1] as string)) as unknown[];
      await vscode.commands.executeCommand(link.id, ...args);
      await waitFor(() => revisionTab(parent) !== undefined, `a tab "grown.txt @ ${parent.slice(0, 8)}"`);
      const tab = revisionTab(parent) as vscode.TextEditor;
      await waitFor(() => extension.blame.commitAt(tab.document.uri, 1) === parent, 'the tab annotated as of the parent');
      assert.equal(tab.document.lineCount - 1, 2, 'the tab holds the two lines the file had there');
      assert.deepEqual(said, [], 'no line-count warning');
      assert.equal(extension.blame.commitAt(uri, 4), grown, 'the editor keeps its annotation');
      assert.ok(extension.blame.isAnnotated(uri));
    } finally {
      window.showWarningMessage = saved;
    }
  });

  it('says so and opens nothing for a line whose commit has no previous revision', async () => {
    const { uri } = await annotated();
    const { blame } = await api();
    const said: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      const root = blame.commitAt(uri, 1) as string;
      await vscode.commands.executeCommand('gongjubao.annotatePreviousRevision', uri.toString(), root);
      assert.equal(said.length, 1, JSON.stringify(said));
      assert.match(said[0] as string, /has no previous revision of this file to blame\.$/);
      assert.equal(revisionTab(root), undefined, 'no tab was opened');
      assert.ok(blame.isAnnotated(uri), 'and nothing was hidden or cleared');
    } finally {
      window.showInformationMessage = saved;
    }
  });

  it('opens the history of exactly that line', async () => {
    const { run, uri } = await annotated();
    const editor = await editorFor(uri);
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await run('gongjubao.showHistoryForSelection');
    assert.equal(editor.selection.start.line, 1, 'the caret moved to the annotated line, not left where it was');
  });
});

/**
 * IT-BLM-013 — a line-count mismatch keeps the lines that still agree.
 *
 * @covers REQ-BLM-013
 *
 * Blame reads the file on disk; the editor holds an unsaved edit that changes line 2 and adds a
 * line. Before #49 the annotation was cleared. Now line 1, whose number and text agree, keeps its
 * commit; line 2 is blank; and the header gives the counts.
 */
describe('IT-BLM-013 — a mismatch keeps the agreeing lines and says why', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'));

  it('keeps line 1, blanks the changed line, and the header names the counts', async () => {
    write('mismatch.txt', 'one\ntwo\n');
    git('add', '--', 'mismatch.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'mismatch');
    const hash = git('rev-parse', 'HEAD').trim();
    const extension = await api();
    await extension.repositories.rescan();
    const uri = vscode.Uri.file(join(root(), 'mismatch.txt'));
    const editor = await vscode.window.showTextDocument(uri);
    await editor.edit((edit) => edit.replace(new vscode.Range(1, 0, 2, 0), 'TWO\nthree\n'));
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    window.showWarningMessage = async () => undefined;
    try {
      await extension.blame.annotate(editor);
    } finally {
      window.showWarningMessage = saved;
    }
    assert.ok(extension.blame.isAnnotated(uri), 'the annotation is kept, not cleared');
    assert.equal(extension.blame.commitAt(uri, 1), hash, 'line 1 agrees and keeps its commit');
    assert.notEqual(extension.blame.commitAt(uri, 2), hash, 'line 2 changed and is blank');
    const lenses = (await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri)) ?? [];
    const title = lenses.map((lens) => lens.command?.title ?? '').join();
    assert.match(title, /^Working tree — 2 lines blamed, 3 in the file/);
  });
});
