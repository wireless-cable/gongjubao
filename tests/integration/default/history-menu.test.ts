import * as assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, hideChanges, reset, write, git, root, waitFor } from '../support/harness';

const read = (path: string): string => readFileSync(join(root(), path), 'utf8');
import { HISTORY_NATIVE_MENU, historyContext } from '../../../src/core/history/protocol';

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

  it('applies the row\'s change to the file from VS Code\'s menu (Apply This File\'s Changes)', async () => {
    const { newer } = await followed();
    write('menu.txt', 'one\n');
    assert.equal(read('menu.txt'), 'one\n', 'the control: the change is not in the file before');
    // The question then comes in the popup, which the stub answers.
    await hideChanges();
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

  it('shows the whole history when an earlier load of it ends after the next one started', async () => {
    const { uri, older, newer } = await followed();
    const extension = await api();
    const executor = extension.repositories.git;
    const run = executor.run.bind(executor);
    let walks = 0;
    let release: () => void = () => undefined;
    const firstEnds = new Promise<void>((resolve) => { release = resolve; });
    executor.run = async (args, options) => {
      if (args[0] !== 'log' || !args.includes('--follow')) return run(args, options);
      walks += 1;
      if (walks === 1) {
        await firstEnds;
        return { exitCode: 130, cancelled: true, commandLine: '', stderr: '', durationMs: 0 };
      }
      const result = await run(args, options);
      release();
      await first;
      return result;
    };
    const first = extension.history.show(uri);
    try {
      await waitFor(() => walks === 1, 'the first load');
      await extension.history.show(uri);
    } finally {
      release();
      executor.run = run;
    }
    assert.equal(walks, 2, 'the control: both loads ran');
    assert.deepEqual(extension.history.rows().map((row) => row.hash), [newer, older]);
  });

  it('keeps no revision that git was still printing when the history was cancelled', async () => {
    const { uri, newer } = await followed();
    const extension = await api();
    const executor = extension.repositories.git;
    const run = executor.run.bind(executor);
    // The real output, cut in the last revision's file name, as a cancelled git leaves it.
    executor.run = async (args, options) => {
      if (args[0] !== 'log' || !args.includes('--follow')) return run(args, options);
      let printed = '';
      const result = await run(args, { ...options, onStdout: (chunk) => { printed += chunk; } });
      await options.onStdout?.(printed.slice(0, -3));
      return { ...result, exitCode: 130, cancelled: true };
    };
    try {
      await extension.history.show(uri);
    } finally {
      executor.run = run;
    }
    assert.deepEqual(extension.history.rows().map((row) => row.hash), [newer], 'the whole revision only');
    await extension.history.show(uri);
    assert.equal(extension.history.rows().length, 2, 'the control: both, when git ends');
  });
});

/**
 * IT-HIS-006 — every file of a commit, not only the one whose history is open.
 *
 * @covers REQ-HIS-005
 */
describe('IT-HIS-006 — Show All Affected Files lists every path a commit touched', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  /** What Show All Affected Files lists for a commit. */
  async function affected(hash: string): Promise<readonly string[]> {
    let listed: readonly string[] = [];
    await withStubs({
      showQuickPick: async (items: readonly string[]) => { listed = items; return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.showAllAffected', hash));
    return listed;
  }

  it('lists each file of a commit, also those that the history on view does not follow', async () => {
    const { uri } = await followed();
    write('menu.txt', 'three\n');
    write('other.txt', 'three\n');
    git('add', '--', 'menu.txt', 'other.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files');
    const both = git('rev-parse', 'HEAD').trim();
    const extension = await api();
    await extension.history.show(uri);
    await waitFor(() => extension.history.rows().some((row) => row.hash === both), 'the commit in History');
    assert.deepEqual(await affected(both), ['menu.txt', 'other.txt']);
  });

  it('lists the files of a merge with conflicts, one of them renamed on one side', async () => {
    const lines = (fifth: string) => Array.from({ length: 40 }, (_, line) => (line === 5 ? fifth : `line ${line}`)).join('\n');
    write('old.txt', lines('base'));
    write('same.txt', 'base\n');
    git('add', '--', 'old.txt', 'same.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    const base = git('rev-parse', 'HEAD').trim();
    git('mv', 'old.txt', 'new.txt');
    write('new.txt', lines('ours'));
    write('same.txt', 'ours\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    const ours = git('rev-parse', 'HEAD').trim();
    git('reset', '-q', '--hard', base);
    write('old.txt', lines('theirs'));
    write('same.txt', 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    const theirs = git('rev-parse', 'HEAD').trim();
    // The merge as its resolution leaves it: neither side's content in either file.
    git('reset', '-q', '--hard', ours);
    write('new.txt', lines('both'));
    write('same.txt', 'both\n');
    git('add', '--', 'new.txt', 'same.txt');
    const merge = git('commit-tree', git('write-tree').trim(), '-p', theirs, '-p', ours, '-m', 'the merge').trim();
    git('reset', '-q', '--hard', merge);
    assert.match(git('show', '--name-status', '--format=', merge), /^RM\tnew\.txt\nMM\tsame\.txt/, 'the control: git prints a combined diff');
    assert.deepEqual(await affected(merge), ['new.txt', 'same.txt']);
  });
});
