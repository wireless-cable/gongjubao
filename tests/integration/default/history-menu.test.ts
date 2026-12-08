import * as assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, waitFor } from '../support/harness';

const read = (path: string): string => readFileSync(join(root(), path), 'utf8');
import { HISTORY_NATIVE_MENU, historyContext } from '../../../src/core/history/protocol';

/**
 * IT-HIS-005 — a History row's menu runs the specification's commands on that row.
 *
 * @covers REQ-HIS-004
 *
 * The verified 14-row table existed and the menu offered three actions; three of the rows
 * named the wrong command besides. This sends the message the menu sends
 * and reads the effect from the clipboard, the tab and the annotations.
 */
describe('IT-HIS-005 — the History row menu runs its commands for that row', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  /** A file with two commits, shown in History; the hash of the older one. */
  async function followed(): Promise<{ uri: vscode.Uri; older: string; newer: string }> {
    write('menu.txt', 'one\n');
    git('add', '--', 'menu.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'menu one');
    const older = git('rev-parse', 'HEAD').trim();
    write('menu.txt', 'two\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'menu two');
    const newer = git('rev-parse', 'HEAD').trim();
    const extension = await api();
    await extension.repositories.rescan();
    const uri = vscode.Uri.file(join(root(), 'menu.txt'));
    await extension.history.show(uri);
    await waitFor(() => extension.history.rows().some((row) => row.hash === older), 'the older commit in History');
    return { uri, older, newer };
  }

  it('copies the row\'s revision, not the newest one', async () => {
    const { older } = await followed();
    await vscode.env.clipboard.writeText('');
    await (await api()).history.receive({ kind: 'command', command: 'gongjubao.copyRevisionNumber', hash: older });
    await waitFor(async () => (await vscode.env.clipboard.readText()) === older, 'the row\'s hash on the clipboard');
  });

  it('shows the row\'s change to this file as a diff', async () => {
    const { older } = await followed();
    await (await api()).history.receive({ kind: 'command', command: 'gongjubao.showCommitDiffForFile', hash: older });
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, 'a diff tab');
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff;
    assert.ok(input.modified.toString().includes(older), input.modified.toString());
  });

  it('annotates the file as of the row\'s commit', async () => {
    const { uri, older } = await followed();
    const extension = await api();
    await extension.history.receive({ kind: 'command', command: 'gongjubao.annotateRevision', hash: older });
    // In a read-only tab `<file> @ <short hash>` beside the file, not in place.
    const tab = () => vscode.window.visibleTextEditors.find((editor) =>
      editor.document.uri.scheme === 'gongjubao-git' && editor.document.uri.path.endsWith(` @ ${older.slice(0, 8)}`));
    await waitFor(() => tab() !== undefined && extension.blame.commitAt((tab() as vscode.TextEditor).document.uri, 1) === older,
      'a tab at the older commit, annotated as of it');
    assert.notEqual(extension.blame.commitAt(uri, 1), older, 'the file itself is not re-blamed at the revision');
  });

  it('runs nothing the menu does not offer', async () => {
    const { older } = await followed();
    await vscode.env.clipboard.writeText('untouched');
    await (await api()).history.receive({ kind: 'command', command: 'workbench.action.closeAllEditors', hash: older });
    assert.equal(await vscode.env.clipboard.readText(), 'untouched');
  });

  // The menu is VS Code's own. Driven as VS Code drives it: `executeCommand(id,
  // context)` with the context the page writes on the right-clicked row.
  const fromRow = (hash: string) => ({ ...historyContext({ hash }), webview: 'gongjubao.history' });

  it('registers every command its native menu contributes', async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = HISTORY_NATIVE_MENU.map((entry) => entry.command).filter((id) => !registered.has(id));
    assert.deepEqual(missing, []);
  });

  it('copies the right-clicked row\'s revision from VS Code\'s menu', async () => {
    const { older } = await followed();
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber', fromRow(older));
    await waitFor(async () => (await vscode.env.clipboard.readText()) === older, 'the row\'s hash on the clipboard');
  });

  it('keeps the file-only and the whole-commit Copy Diff apart', async () => {
    await followed();
    write('other.txt', 'other\n');
    write('menu.txt', 'three\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'menu three');
    const both = git('rev-parse', 'HEAD').trim();
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.historyCopyFilePatch', fromRow(both));
    await waitFor(async () => (await vscode.env.clipboard.readText()).includes('menu.txt'), 'the file\'s patch');
    assert.doesNotMatch(await vscode.env.clipboard.readText(), /other\.txt/, 'the file-only Copy Diff copied the whole commit');
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyCommitPatch', fromRow(both));
    await waitFor(async () => /other\.txt/.test(await vscode.env.clipboard.readText()), 'the whole commit\'s patch');
  });

  it('blames the row\'s revision from VS Code\'s menu, with no text editor in front', async () => {
    const { older } = await followed();
    const extension = await api();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('gongjubao.historyBlameRevision', fromRow(older));
    const tab = () => vscode.window.visibleTextEditors.find((editor) =>
      editor.document.uri.scheme === 'gongjubao-git' && editor.document.uri.path.endsWith(` @ ${older.slice(0, 8)}`));
    await waitFor(() => tab() !== undefined && extension.blame.commitAt((tab() as vscode.TextEditor).document.uri, 1) === older,
      'a tab at the older commit, annotated as of it');
  });

  it('runs nothing from a context the page could have forged', async () => {
    const { older } = await followed();
    await vscode.env.clipboard.writeText('untouched');
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber', { ...fromRow(older), hash: 'HEAD~1' });
    await vscode.commands.executeCommand('gongjubao.historyCompareVersions', fromRow(older));
    // `executeCommand` resolves when the item has run or been refused: no timer (REQ-TST-023).
    assert.equal(await vscode.env.clipboard.readText(), 'untouched');
    assert.equal(vscode.window.tabGroups.all.flatMap((group) => group.tabs).length, 0, 'Compare ran with no second revision');
  });

  /** Replace `vscode.window` functions for the length of `body`, then put them back. */
  async function withStubs<T>(stubs: Record<string, unknown>, body: () => Thenable<T>): Promise<T> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = Object.fromEntries(Object.keys(stubs).map((name) => [name, window[name]]));
    Object.assign(window, stubs);
    try {
      return await body();
    } finally {
      Object.assign(window, saved);
    }
  }

  it('applies the row\'s change to the file from VS Code\'s menu (Apply This File\'s Changes)', async () => {
    const { newer } = await followed();
    write('menu.txt', 'one\n');
    assert.equal(read('menu.txt'), 'one\n', 'the control: the change is not in the file before');
    await withStubs({ showWarningMessage: async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Apply') },
      () => vscode.commands.executeCommand('gongjubao.historyCherryPickChange', fromRow(newer)));
    await waitFor(() => read('menu.txt') === 'two\n', 'the newer change in the working tree');
  });

  it('saves the file\'s patch only, from VS Code\'s menu (Save Patch for This File…)', async () => {
    const { older } = await followed();
    const directory = mkdtempSync(join(tmpdir(), 'gongjubao-history-patch-'));
    try {
      await withStubs({
        // The patch's form, then where it goes (as `IT-STS` answers them).
        showQuickPick: async (items: readonly { label: string }[]) => (await items).find((item) => item.label === 'Normal'),
        showSaveDialog: async () => vscode.Uri.file(join(directory, 'saved.patch')),
        showInformationMessage: async () => undefined,
      }, () => vscode.commands.executeCommand('gongjubao.historySaveFilePatch', fromRow(older)));
      const patch = readFileSync(join(directory, 'saved.patch'), 'utf8');
      assert.deepEqual(patch.match(/^diff --git .*$/gm), ['diff --git a/menu.txt b/menu.txt']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('opens the file at the row\'s revision and lists its paths, from VS Code\'s menu', async () => {
    const { older } = await followed();
    await vscode.commands.executeCommand('gongjubao.showFileAtRevision', fromRow(older));
    await waitFor(() => vscode.window.activeTextEditor?.document.getText() === 'one\n', 'the file as of the older commit');
    let listed: readonly string[] = [];
    await withStubs({
      showQuickPick: async (items: readonly string[]) => { listed = items; return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.showAllAffected', fromRow(older)));
    assert.deepEqual(listed, ['menu.txt']);
  });
});
