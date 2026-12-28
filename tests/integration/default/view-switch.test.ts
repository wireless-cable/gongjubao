import * as assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { rowContext } from '../../../src/core/tree-page';
import { api, askInPopup, closedDocument, git, reset, root, waitFor, whileUntrusted, withSideBySideStyle, write, dropBackupRefs } from '../support/harness';

/**
 * IT-DIF-104 — the title-bar button switches a diff or a merge between VS Code's editor and this extension's
 * view. The commands are what the buttons run; the test stands
 * in for the side-by-side page through `sideBySide.receive`, as IT-DIF-070 does.
 *
 * @covers REQ-DIF-104
 */
const tabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs);
const webviews = (type: string): vscode.Tab[] => tabs()
  .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith(type));
const nativeDiffs = (): vscode.Tab[] => tabs().filter((tab) => tab.input instanceof vscode.TabInputTextDiff);
const mergeEditors = (): vscode.Tab[] => tabs()
  .filter((tab) => typeof tab.input === 'object' && tab.input !== null && 'result' in tab.input && 'input1' in tab.input);
const file = (name: string) => vscode.Uri.file(join(root(), name));
const window = vscode.window as unknown as Record<string, unknown>;
const [major = 0, minor = 0] = vscode.version.split('.').map(Number);
/** sha256 objects before VS Code 1.148: VS Code's merge editor never loads its result (see the case that reaches it). */
const noResult = process.env.GIT_DEFAULT_HASH === 'sha256' && major === 1 && minor < 148;
/** VS Code's merge editor has loaded its result, which is unsaved from the start. */
const resultLoaded = (result: vscode.Uri) => waitFor(() => vscode.workspace.textDocuments
  .some((each) => each.uri.fsPath === result.fsPath && each.isDirty), 'the merge editor\'s unsaved result');

/** Until the tabs have not changed for a second: a takeover by `diff.everywhere` / `merge.everywhere` changes them. */
async function tabsQuiet(): Promise<void> {
  let last = Date.now();
  const subscription = vscode.window.tabGroups.onDidChangeTabs(() => { last = Date.now(); });
  try {
    await waitFor(() => Date.now() - last > 1000, 'the tabs to stay as they are', 15_000);
  } finally {
    subscription.dispose();
  }
}

describe('IT-DIF-104 — switching a diff or a merge between VS Code\'s editor and this extension\'s view', function () {
  this.timeout(60_000);
  const saved = { warn: window.showWarningMessage };
  let asked: string[] = [];
  let answer: string | undefined;

  beforeEach(async () => {
    await reset();
    asked = [];
    answer = undefined;
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      asked.push(text);
      return answer ?? (rest.find((each) => typeof each === 'string') === 'Exit' ? 'Exit' : undefined);
    };
  });
  afterEach(async () => {
    // Closed while it still loads, VS Code's merge editor makes its result after the revert: a document of m.txt left
    // unsaved ("base") for the later suites, where IT-DIF-122 showed it as the working tree (sha256Reftable, 3022988a).
    if (!noResult) for (const tab of mergeEditors()) await resultLoaded((tab.input as { result: vscode.Uri }).result);
    while (mergeEditors().some((tab) => tab.isActive)) await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    answer = 'Exit';
    // Typed text the cases left unsaved, reverted so closing asks nothing.
    for (const document of vscode.workspace.textDocuments.filter((each) => each.isDirty && each.uri.scheme === 'file')) {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    window.showWarningMessage = saved.warn;
    dropBackupRefs();
    try { git('merge', '--abort'); } catch { /* none */ }
    try { git('branch', '-D', 'switch-other'); } catch { /* none */ }
    await reset();
  });

  /** A committed file changed in the working tree, shown side-by-side (Staged ↔ Local). */
  async function sideBySideOn(name: string): Promise<void> {
    write(name, 'one\ntwo\nthree\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', name);
    write(name, 'one\nTWO\nthree\n');
    await vscode.commands.executeCommand('gongjubao.showDiff', file(name));
    await waitFor(() => webviews('gongjubao.sideBySideDiff').length === 1, 'the side-by-side tab');
  }

  it('switches the side-by-side diff to VS Code\'s, in the same group, and back again', async () => {
    await withSideBySideStyle(async () => {
      await sideBySideOn('s.txt');
      const group = vscode.window.tabGroups.activeTabGroup.viewColumn;
      const extension = await api();
      // The page answers the command's request itself (its `handover`), so the round trip is the real one.
      await vscode.commands.executeCommand('gongjubao.diff.switchToNative');
      await waitFor(() => nativeDiffs().length === 1 && webviews('gongjubao.sideBySideDiff').length === 0, 'VS Code\'s diff in place of the side-by-side tab');
      const input = nativeDiffs()[0]?.input as vscode.TabInputTextDiff;
      assert.equal(input.modified.fsPath, file('s.txt').fsPath, 'the working tree on the right');
      assert.notEqual(input.original.scheme, 'file', 'the index on the left');
      assert.equal(nativeDiffs()[0]?.group.viewColumn, group, 'in the same group');
      // 3: diff.everywhere is on and the viewer is side-by-side, and the switched tab stays VS Code's.
      await tabsQuiet();
      assert.equal(nativeDiffs().length, 1, 'not taken back by diff.everywhere');

      await vscode.commands.executeCommand('gongjubao.diff.switchToSideBySide');
      await waitFor(() => webviews('gongjubao.sideBySideDiff').length === 1 && nativeDiffs().length === 0, 'the side-by-side tab again');
      assert.deepEqual(extension.sideBySide.texts, ['one\ntwo\nthree\n', 'one\nTWO\nthree\n'], 'the same comparison, the index and the file');
    });
  });

  it('carries the unsaved text of the side-by-side view into VS Code\'s diff, unsaved', async () => {
    await withSideBySideStyle(async () => {
      await sideBySideOn('u.txt');
      const extension = await api();
      // The test is the page here: it answers the switch with typed text, as the page does when its column is dirty.
      await extension.sideBySide.receive({ kind: 'dirty', dirty: true });
      await extension.sideBySide.receive({ kind: 'handover', text: 'one\ntyped\nthree\n', line: 1 });
      await waitFor(() => nativeDiffs().length === 1, 'VS Code\'s diff');
      const document = vscode.workspace.textDocuments.find((each) => each.uri.fsPath === file('u.txt').fsPath);
      assert.ok(document?.isDirty, 'the text arrives unsaved');
      assert.equal(document?.getText(), 'one\ntyped\nthree\n');
      assert.equal(readFileSync(file('u.txt').fsPath, 'utf8'), 'one\nTWO\nthree\n', 'nothing was written to disk');
      assert.deepEqual(asked, [], 'nothing was asked');
    });
  });

  it('keeps typed text in the side-by-side view in an untrusted workspace, and still switches without it', async () => {
    await withSideBySideStyle(async () => {
      await sideBySideOn('w.txt');
      const extension = await api();
      await whileUntrusted(async () => {
        await extension.sideBySide.receive({ kind: 'dirty', dirty: true });
        await extension.sideBySide.receive({ kind: 'handover', text: 'one\ntyped\nthree\n', line: 1 });
        assert.equal(asked.length, 1, JSON.stringify(asked));
        assert.ok(asked[0]?.includes('does not run in an untrusted workspace'), asked[0]);
        assert.deepEqual([webviews('gongjubao.sideBySideDiff').length, nativeDiffs().length], [1, 0], 'the view with the text stays');
        assert.ok(!vscode.workspace.textDocuments.some((each) => each.isDirty && each.uri.fsPath === file('w.txt').fsPath), 'the document is as it was');
        await extension.sideBySide.receive({ kind: 'dirty', dirty: false });
        await extension.sideBySide.receive({ kind: 'handover', text: null, line: 1 });
        await waitFor(() => nativeDiffs().length === 1, 'VS Code\'s diff');
      });
      assert.equal(asked.length, 1);
    });
  });

  // A document VS Code closed (`closedDocument`) keeps its old text and line count. The handover puts the page's text
  // into the open document; by the closed one's line count it replaced only the first lines, and the file's other
  // lines stayed after the text.
  it('carries the page\'s text into the open document when the one it is handed has closed', async () => {
    await withSideBySideStyle(async () => {
      await sideBySideOn('h.txt');
      const extension = await api();
      const closed = await closedDocument(file('h.txt'));
      write('h.txt', 'one\nTWO\nthree\nfour\nfive\n');
      const seams = extension.sideBySide.documents as { open(uri: vscode.Uri): Thenable<vscode.TextDocument> };
      const open = seams.open;
      seams.open = async (uri: vscode.Uri) => (uri.fsPath === file('h.txt').fsPath ? closed : open(uri));
      try {
        await extension.sideBySide.receive({ kind: 'dirty', dirty: true });
        await extension.sideBySide.receive({ kind: 'handover', text: 'one\ntyped\nthree\nfour\nfive\n', line: 1 });
      } finally {
        seams.open = open;
      }
      await waitFor(() => nativeDiffs().length === 1, 'VS Code\'s diff');
      const document = vscode.workspace.textDocuments.find((each) => each.uri.fsPath === file('h.txt').fsPath);
      assert.equal(document?.getText(), 'one\ntyped\nthree\nfour\nfive\n', 'the file\'s last lines stayed after the text');
      assert.equal(readFileSync(file('h.txt').fsPath, 'utf8'), 'one\nTWO\nthree\nfour\nfive\n', 'nothing was written to disk');
    });
  });

  it('shows the unsaved text of VS Code\'s diff in the side-by-side view, kept unsaved by its document', async () => {
    await withSideBySideStyle(async () => {
      await sideBySideOn('n.txt');
      await vscode.commands.executeCommand('gongjubao.diff.switchToNative');
      await waitFor(() => nativeDiffs().length === 1, 'VS Code\'s diff');
      // The tab is there before its editors are, so the editor is waited for too.
      const editorOf = () => vscode.window.visibleTextEditors.find((each) => each.document.uri.fsPath === file('n.txt').fsPath);
      await waitFor(() => editorOf() !== undefined, 'the right side as an editor');
      const editor = editorOf()!;
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'typed '));
      await vscode.commands.executeCommand('gongjubao.diff.switchToSideBySide');
      await waitFor(() => webviews('gongjubao.sideBySideDiff').length === 1 && nativeDiffs().length === 0, 'the side-by-side tab');
      const extension = await api();
      assert.equal(extension.sideBySide.texts[1], 'typed one\nTWO\nthree\n', 'the typed text is shown');
      assert.deepEqual(asked, [], 'nothing was asked');
      assert.ok(editor.document.isDirty, 'and kept, unsaved, by the document');
      assert.ok(tabs().some((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath === file('n.txt').fsPath), 'in a tab of its own');
      assert.equal(readFileSync(file('n.txt').fsPath, 'utf8'), 'one\nTWO\nthree\n', 'nothing was written to disk');
    });
  });

  async function conflict(): Promise<void> {
    write('m.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'switch-other');
    write('m.txt', 'other\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'other');
    git('checkout', '-q', 'main');
    write('m.txt', 'mine\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'mine');
    try { git('merge', 'switch-other'); } catch { /* the conflict is the point */ }
    await (await api()).repositories.rescan();
  }

  it('reaches VS Code\'s merge editor through the built-in Git extension\'s command (fails if VS Code changes it)', async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes('git.openMergeEditor'), 'the built-in Git extension still has git.openMergeEditor');
    await conflict();
    await vscode.commands.executeCommand('gongjubao.openMergeEditor', file('m.txt'));
    await waitFor(() => webviews('gongjubao.mergeEditor').length === 1, 'the merge view');
    await vscode.commands.executeCommand('gongjubao.merge.switchToNative');
    await waitFor(() => mergeEditors().length === 1 && webviews('gongjubao.mergeEditor').length === 0, 'VS Code\'s merge editor in place of the merge view');
    const input = mergeEditors()[0]?.input as { result: vscode.Uri };
    assert.equal(input.result.fsPath, file('m.txt').fsPath, 'on the same file');
    await tabsQuiet();
    assert.equal(mergeEditors().length, 1, 'not taken back by merge.everywhere');

    // VS Code's merge editor holds an unsaved result from the start, so going back always asks. Not on sha256
    // objects before VS Code 1.148: the built-in Git extension asked for the stages by a 40-digit ref
    // (`git:…m.txt?{"ref":"d2c4…a11"}`, "Unable to resolve nonexistent file", measured with 1.144.0 and 1.147.0 in
    // the sha256Reftable label), so the result never loaded, nothing was unsaved, and switching back asked nothing.
    // 1.148.0 loads it (asked once in 3 of 3 runs on 1.148.0, nothing on 1.147.0).
    answer = 'Discard and Switch';
    if (!noResult) await resultLoaded(file('m.txt'));
    await vscode.commands.executeCommand('gongjubao.merge.switchToOurs');
    assert.equal(asked.length, noResult ? 0 : 1, `asked ${noResult ? 'nothing (sha256, VS Code before 1.148)' : 'once'}: ${asked.join(' | ')}`);
    await waitFor(() => webviews('gongjubao.mergeEditor').length === 1 && mergeEditors().length === 0, 'the merge view again');
  });

  it('with the built-in Git off, says why and offers the setting, and stays in the merge view', async () => {
    await conflict();
    await vscode.commands.executeCommand('gongjubao.openMergeEditor', file('m.txt'));
    await waitFor(() => webviews('gongjubao.mergeEditor').length === 1, 'the merge view');
    const config = vscode.workspace.getConfiguration('git');
    const info = window.showInformationMessage;
    const told: Array<{ text: string; items: unknown[] }> = [];
    window.showInformationMessage = async (text: string, ...items: unknown[]) => { told.push({ text, items }); return undefined; };
    await config.update('enabled', false, vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('gongjubao.merge.switchToNative');
      await vscode.commands.executeCommand('gongjubao.merge.openNative', file('m.txt'));
    } finally {
      window.showInformationMessage = info;
      await config.update('enabled', undefined, vscode.ConfigurationTarget.Global);
    }
    assert.deepEqual(told.map((each) => [each.text, each.items]), [0, 1].map(() =>
      ['VS Code\'s merge editor is opened through the built-in Git extension, which is turned off (git.enabled).', ['Open Setting']]));
    assert.equal(webviews('gongjubao.mergeEditor').length, 1, 'still the merge view');
    assert.equal(mergeEditors().length, 0, 'and no merge editor');
  });

  it('opens a conflicted file from its Changes row in VS Code\'s merge editor', async () => {
    await conflict();
    const { changesPage } = await api();
    await changesPage.receive({ type: 'ready' });
    await waitFor(() => changesPage.posted.at(-1)?.rows.some((row) => row.label === 'm.txt' && row.viewItem === 'file.conflicted') === true, 'the conflict row');
    const row = changesPage.posted.at(-1)!.rows.find((each) => each.label === 'm.txt')!;
    await vscode.commands.executeCommand('gongjubao.merge.openNative', rowContext(row.id, row.viewItem));
    await waitFor(() => mergeEditors().length === 1, 'VS Code\'s merge editor');
    assert.equal((mergeEditors()[0]?.input as { result: vscode.Uri }).result.fsPath, file('m.txt').fsPath);
  });

  it('asks before leaving merge work unsaved (2 B): Cancel keeps it, Discard and Switch switches', async () => {
    await conflict();
    const extension = await api();
    // The real page loads beside the test that stands in for it, and its own reports say "not edited": the text before
    // the colours, then the counter's report 200 ms after its `ready`. One that came after the edit below made the
    // second switch ask nothing (sha256Reftable, 3022988a). The edit is sent after the page's last one.
    const host = extension.mergeEditor as unknown as { handle(raw: unknown): Promise<void> };
    const handle = host.handle.bind(host);
    const page: string[] = [];
    host.handle = async (raw) => { page.push((raw as { type: string }).type); await handle(raw); };
    try {
      await vscode.commands.executeCommand('gongjubao.openMergeEditor', file('m.txt'));
      await waitFor(() => webviews('gongjubao.mergeEditor').length === 1, 'the merge view');
      await waitFor(() => page.includes('ready') && page.slice(page.indexOf('ready')).includes('edit'), 'the page\'s last report of its load');
    } finally {
      delete (host as Partial<typeof host>).handle;
    }
    await askInPopup('mergeEditor');
    await extension.mergeEditor.receive({ type: 'edit', path: 'm.txt', text: 'resolved\n', edited: true, generation: (extension.mergeEditor as unknown as { generation: number }).generation });
    await vscode.commands.executeCommand('gongjubao.merge.switchToNative');
    assert.equal(asked.length, 1, 'asked');
    assert.equal(webviews('gongjubao.mergeEditor').length, 1, 'Cancel: still the merge view');
    answer = 'Discard and Switch';
    await vscode.commands.executeCommand('gongjubao.merge.switchToNative');
    await waitFor(() => mergeEditors().length === 1 && webviews('gongjubao.mergeEditor').length === 0, 'VS Code\'s merge editor');
    assert.equal(asked.length, 2, 'asked again, and not once more as the view closed');
  });
});

/**
 * IT-DIF-121 — Open File in the side-by-side diff's title bar.
 *
 * @covers REQ-DIF-121
 *
 * A button in the top right corner of a file's diff, next to the switch to VS Code's diff, opens the file.
 * The button shows by `gongjubao.diffWorkingFile` (read here from the published keys): set while a column
 * is a working-tree file that exists. Its command asks the page for the top line it shows; the test stands in for the
 * page through `sideBySide.receive` as IT-DIF-104 does, and one case lets the real page answer.
 */
describe('IT-DIF-121 — Open File in the side-by-side diff', function () {
  this.timeout(60_000);
  const LINES = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);
  const key = async () => (await api()).contextKeys()['gongjubao.diffWorkingFile'];

  beforeEach(async () => {
    await reset();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    // These cases read whether the cursor's line is in view, so the editor needs its height: a panel an earlier suite left
    // open can take nearly all of it in the whole `default` label (one visible line).
    await vscode.commands.executeCommand('workbench.action.closePanel');
  });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  /** A committed 100-line file with one line added at the top in the working tree, shown side-by-side (HEAD ↔ Local). */
  async function sideBySideOn(name: string): Promise<void> {
    write(name, `${LINES.join('\n')}\n`);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', name);
    write(name, `added\n${LINES.join('\n')}\n`);
    await vscode.commands.executeCommand('gongjubao.showDiff', file(name));
    await waitFor(() => webviews('gongjubao.sideBySideDiff').length === 1, 'the side-by-side tab');
  }
  const inView = (editor: vscode.TextEditor, line: number) => editor.visibleRanges.some((range) => range.start.line <= line && line <= range.end.line);
  const editorOn = (name: string) => vscode.window.activeTextEditor?.document.uri.fsPath === file(name).fsPath ? vscode.window.activeTextEditor : undefined;

  it('is shown while a column is a working-tree file that exists, and not for two commits or a deleted file', async () => {
    await withSideBySideStyle(async () => {
      await sideBySideOn('w.txt');
      await waitFor(async () => (await key()) === true, 'the key set for a working-tree column');
      const extension = await api();
      const first = git('rev-list', '--max-parents=0', 'HEAD').trim();
      assert.equal(await extension.sideBySide.show({ repositoryRoot: root(), path: 'w.txt', leftPath: 'w.txt', left: { kind: 'commit', rev: first }, right: { kind: 'commit', rev: 'HEAD' } }), true);
      await waitFor(async () => (await key()) === false, 'the key cleared for two commits');
      await extension.sideBySide.show({ repositoryRoot: root(), path: 'w.txt', leftPath: 'w.txt', left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } });
      await waitFor(async () => (await key()) === true, 'the control: set again for the working tree');
      rmSync(file('w.txt').fsPath);
      await extension.sideBySide.show({ repositoryRoot: root(), path: 'w.txt', leftPath: 'w.txt', left: { kind: 'commit', rev: 'HEAD' }, right: { kind: 'working' } });
      await waitFor(async () => (await key()) === false, 'the key cleared for a deleted working file');
    });
  });

  it('opens the file at the cursor\'s line, moved from the other column, in view', async () => {
    await withSideBySideStyle(async () => {
      // VS Code holds c.txt from before it was written (as other suites leave one in the window): its reload came after
      // the open and put the cursor at the end, line 102 (red before the open waited for it).
      write('c.txt', 'stale\n');
      await vscode.workspace.openTextDocument(file('c.txt'));
      await sideBySideOn('c.txt');
      const extension = await api();
      // The cursor on HEAD's line 41 (0-based 40), which is the working tree's 0-based 41: one line was added above.
      // Both sent in one turn, so no selection the real page posts when it takes the focus comes between them.
      void extension.sideBySide.receive({ kind: 'selection', pane: 0, from: 40, to: 40 });
      await extension.sideBySide.receive({ kind: 'openFile', line: 31 });
      await waitFor(() => editorOn('c.txt') !== undefined, 'c.txt in a text editor');
      const editor = editorOn('c.txt')!;
      assert.equal(editor.document.uri.scheme, 'file');
      const shown = () => (editor.visibleRanges[0]?.end.line ?? 0) - (editor.visibleRanges[0]?.start.line ?? 0);
      await waitFor(() => shown() >= 15, `the control: the editor shows 15 lines or more: ${JSON.stringify(editor.visibleRanges)}`);
      // Waited for: the editor's first selection, as the extension host first hears of it, can be the view state the
      // file had before (line 102 or 2 in the whole `default` label, where other suites leave a c.txt).
      await waitFor(() => editor.selection.active.line === 41, () => `the cursor's line, in the working tree: ${editor.selection.active.line}`);
      await waitFor(() => inView(editor, 41), () => `line 42 in view: ${JSON.stringify(editor.visibleRanges)}`);
      assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab?.isPreview, false, 'a normal tab, not a preview');
      assert.equal(webviews('gongjubao.sideBySideDiff').length, 1, 'the diff stays open');
    });
  });

  it('opens it on the page\'s top line with no cursor, and through the real page by the command', async () => {
    await withSideBySideStyle(async () => {
      // Opened without the focus (a placement keeps it where it is), so the page's editor posts no selection of its own.
      const extension = await api();
      extension.sideBySide.placement = vscode.ViewColumn.Active;
      await sideBySideOn('t.txt');
      await extension.sideBySide.receive({ kind: 'openFile', line: 21 });
      await waitFor(() => editorOn('t.txt') !== undefined, 't.txt in a text editor');
      await waitFor(() => editorOn('t.txt')?.selection.active.line === 20, () => `the cursor on line 21: ${editorOn('t.txt')?.selection.active.line}`);
      await waitFor(() => inView(editorOn('t.txt')!, 20), () => `line 21 in view: ${JSON.stringify(editorOn('t.txt')?.visibleRanges)}`);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await waitFor(() => extension.sideBySide.activeFile !== undefined, 'the diff active again (its panel, which the command asks)');
      assert.equal(editorOn('t.txt'), undefined, 'the control: the file is not in front');
      // The page answers the command's request itself, from the top of the column.
      await vscode.commands.executeCommand('gongjubao.diff.openFile');
      await waitFor(() => editorOn('t.txt') !== undefined, 't.txt opened by the command');
    });
  });
});
