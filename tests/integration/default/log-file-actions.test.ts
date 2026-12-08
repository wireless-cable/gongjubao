import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, write, waitFor, root } from '../support/harness';
import { fileContext } from '../../../src/core/log/files';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

/** Blame Revision's read-only tab, `<file> @ <short hash>`. */
const revisionTab = (hash: string): vscode.TextEditor | undefined => vscode.window.visibleTextEditors.find((editor) =>
  editor.document.uri.scheme === 'gongjubao-git' && editor.document.uri.path.endsWith(` @ ${hash.slice(0, 8)}`));

/**
 * IT-LOG-061 — the changed-files pane's actions reach their commands with what they take.
 *
 * @covers REQ-LOG-061
 *
 * Without the fix the pane posted every action as `(hash, path)`, and
 * Show History takes a file's Uri, so it threw `TypeError … startsWith` in `pathOf` and
 * opened nothing; Blame acts on the active text editor, which from the Log is none.
 * Each case posts exactly what the webview posts and reads the outcome from the view or
 * the editor it lands in.
 */
describe('IT-LOG-061 — the changed-files pane\'s actions reach their commands', function () {
  this.timeout(60_000);

  const build = (): string => {
    write('alpha.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'alpha first');
    write('alpha.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'alpha second');
    return git('rev-parse', 'HEAD').trim();
  };

  beforeEach(async () => reset());

  it('Show History opens the history of that file', async () => {
    const extension = await api();
    const head = build();
    await extension.repositories.rescan();
    await extension.graph.receive({ kind: 'fileAction', action: 'showHistory', hash: head, path: 'alpha.txt' });
    await waitFor(() => extension.history.rows().some((row) => row.subject.includes('alpha second')),
      'the History view to show alpha.txt');
    assert.ok(extension.history.rows().some((row) => row.subject.includes('alpha first')));
  });

  // The History's Blame Revision, the file as of that commit in a tab beside it, not the working copy.
  it('Blame Revision opens the file as of that commit, blamed as of it', async () => {
    const extension = await api();
    build();
    const parent = git('rev-parse', 'HEAD~1').trim();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await extension.graph.receive({ kind: 'fileAction', action: 'annotate', hash: parent, path: 'alpha.txt' });
    await waitFor(() => revisionTab(parent) !== undefined && extension.blame.commitAt((revisionTab(parent) as vscode.TextEditor).document.uri, 1) === parent,
      'a tab of alpha.txt as of the older commit, annotated as of it');
    assert.equal(revisionTab(parent)?.document.getText(), 'one\n');
  });
});

/**
 * IT-LOG-061: the menu is VS Code's own, so VS Code runs each item's command with the right-clicked file's
 * `data-vscode-context` as its argument; the Log the menu belongs to runs it as the drawn menu's message did.
 */
describe('IT-LOG-061 — the changed-files menu is VS Code\'s own and runs its items on the right-clicked file', function () {
  this.timeout(60_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.showWarningMessage;
  let warned: string[] = [];

  /** Two commits to alpha.txt, and the Log's view resolved: VS Code's menu runs on a Log that is open. */
  async function opened(): Promise<{ head: string; parent: string }> {
    write('alpha.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'alpha first');
    const parent = git('rev-parse', 'HEAD').trim();
    write('alpha.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'alpha second');
    const extension = await api();
    await extension.repositories.rescan();
    extension.graph.resolveWebviewView({
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: unknown) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }), postMessage: () => Promise.resolve(true),
      },
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      onDidDispose: () => ({ dispose: () => undefined }),
      show: () => undefined,
    });
    return { head: git('rev-parse', 'HEAD').trim(), parent };
  }

  beforeEach(async () => {
    await reset();
    warned = [];
    window.showWarningMessage = async (text: string) => { warned.push(text); return undefined; };
  });
  afterEach(async () => {
    window.showWarningMessage = saved;
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('Show Diff for This Commit, Show History, Blame Revision and Copy Path each act on that file at that commit', async () => {
    const extension = await api();
    const { head, parent } = await opened();
    const context = fileContext({ hash: head, path: 'alpha.txt', status: 'M' });
    await vscode.commands.executeCommand('gongjubao.showCommitDiffForFile', context);
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, 'a diff tab');
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff;
    assert.ok(input.original.query.includes(`rev=${parent}`), `the commit against its parent: ${input.original.query}`);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    await vscode.commands.executeCommand('gongjubao.showHistory', context);
    await waitFor(() => extension.history.rows().some((row) => row.subject.includes('alpha first')), 'the History of alpha.txt');

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.equal(revisionTab(head), undefined, 'the control: no revision tab before');
    await vscode.commands.executeCommand('gongjubao.historyBlameRevision', context);
    await waitFor(() => revisionTab(head) !== undefined && extension.blame.commitAt((revisionTab(head) as vscode.TextEditor).document.uri, 1) === head,
      'a tab of alpha.txt as of the commit, annotated as of it');

    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyPath', context);
    assert.equal(await vscode.env.clipboard.readText(), 'alpha.txt');
    assert.deepEqual(warned, []);
  });

  it('refuses Compare with Local at the click, with the reason, when the file has left the working tree', async () => {
    const { head } = await opened();
    rmSync(join(root(), 'alpha.txt'));
    await vscode.commands.executeCommand('gongjubao.compareWithLocal', fileContext({ hash: head, path: 'alpha.txt', status: 'M' }));
    assert.deepEqual(warned, ['Compare with Local was not started: alpha.txt is not in the working tree.']);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, undefined, 'nothing opened');
    // The control: with the file back, the same click opens the comparison.
    git('checkout', '--', 'alpha.txt');
    await vscode.commands.executeCommand('gongjubao.compareWithLocal', fileContext({ hash: head, path: 'alpha.txt', status: 'M' }));
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab !== undefined, 'the comparison');
    assert.equal(warned.length, 1);
  });

  // Blame Revision needs the file in the working tree to open beside, as Compare does.
  it('refuses Blame Revision at the click, with the reason, when the file has left the working tree', async () => {
    const { head } = await opened();
    rmSync(join(root(), 'alpha.txt'));
    await vscode.commands.executeCommand('gongjubao.historyBlameRevision', fileContext({ hash: head, path: 'alpha.txt', status: 'M' }));
    assert.deepEqual(warned, ['Blame Revision was not started: alpha.txt is not in the working tree.']);
    assert.equal(revisionTab(head), undefined, 'nothing opened');
    git('checkout', '--', 'alpha.txt');
  });

  // Create Patch… makes the file's patch: without the fix it made the whole commit's, the path dropped.
  it('saves that file\'s patch only, as the History\'s Save Patch for This File… does', async () => {
    write('beta.txt', 'beta\n');
    const { head } = await opened();
    write('alpha.txt', 'three\n');
    write('beta.txt', 'beta two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'alpha and beta');
    const both = git('rev-parse', 'HEAD').trim();
    assert.notEqual(both, head);
    await (await api()).repositories.rescan();
    const directory = mkdtempSync(join(tmpdir(), 'gongjubao-log-patch-'));
    const stubs: Record<string, unknown> = {
      showQuickPick: async (items: readonly { label: string }[]) => (await items).find((item) => item.label === 'Normal'),
      showSaveDialog: async () => vscode.Uri.file(join(directory, 'saved.patch')),
      showInformationMessage: async () => undefined,
    };
    const saved = Object.fromEntries(Object.keys(stubs).map((name) => [name, window[name]]));
    Object.assign(window, stubs);
    try {
      await vscode.commands.executeCommand('gongjubao.historySaveFilePatch', fileContext({ hash: both, path: 'alpha.txt', status: 'M' }));
      const patch = readFileSync(join(directory, 'saved.patch'), 'utf8');
      assert.deepEqual(patch.match(/^diff --git .*$/gm), ['diff --git a/alpha.txt b/alpha.txt']);
    } finally {
      Object.assign(window, saved);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('runs nothing for a context the page could have forged (REQ-ARC-031)', async () => {
    const { head } = await opened();
    await vscode.env.clipboard.writeText('sentinel');
    await vscode.commands.executeCommand('gongjubao.copyPath', { ...fileContext({ hash: head, path: 'alpha.txt', status: 'M' }), hash: 'HEAD~1' });
    await vscode.commands.executeCommand('gongjubao.copyPath', fileContext({ hash: head, path: '../outside.txt', status: 'M' }));
    assert.equal(await vscode.env.clipboard.readText(), 'sentinel');
  });
});
