import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { api, hideChanges, reset, write, git, root, waitFor, quiesce, fileRows, shownTitles } from '../support/harness';

/**
 * The Commit window's title-bar commands, and the Git console's.
 *
 * @covers REQ-CMT-021, REQ-CMT-015, REQ-TW-010, REQ-TST-054
 *
 * **Written because `REQ-TST-054`'s gate said so.** It reported 48 of the 102 commands a user
 * can reach as named by no test in any tier — more than half of what a user can click had
 * never been invoked by anything but a user. These are the ones with an effect a test can see
 * without answering a dialog; the pickers are a separate problem and are named in DELIVERY.
 *
 * Each case drives the **command**, not the method behind it. A test that called
 * `changesView.stageAll()` would pass against a manifest entry wired to nothing, which is
 * exactly the class of defect the gate exists to find.
 */
describe('IT-CMT-015 — the Commit window title bar', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
  });

  /** Every row the tree offers, as paths, at whatever depth they sit. */
  const paths = async (): Promise<string[]> =>
    fileRows((await api()).changes).map((row) => row.entry?.path ?? '').sort();

  /** The top level of the tree, which is what flattening changes. */
  const topLevel = async (): Promise<string[]> => {
    const changes = (await api()).changes;
    // REQ-CMT-102: the rows under each section's repository root.
    return changes.getChildren().flatMap((node) => changes.getChildren(node))
      .flatMap((node) => (node.kind === 'repository' ? changes.getChildren(node) : [node]))
      .map((node) => (node.kind === 'file' ? `file:${node.entry?.path}` : `dir:${node.label}`))
      .sort();
  };

  it('rolls back all five selected files, and only the clicked one when nothing else is selected', async () => {
    // REQ-CMT-015's acceptance. VS Code calls a tree command on a multi-selection with the
    // clicked row and every selected one; the second was ignored, so a test — or any caller but
    // the view's own menu — could reach one file only.
    const files = ['r1.txt', 'r2.txt', 'r3.txt', 'r4.txt', 'r5.txt', 'r6.txt'];
    for (const file of files) write(file, 'committed\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'six files');
    for (const file of files) write(file, 'edited\n');
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).filter((row) => files.includes(row.path)).length === 6, 'six changed rows');
    const rows = fileRows(extension.changes).filter((row) => files.includes(row.path))
      .sort((a, b) => a.path.localeCompare(b.path));
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Rollback');
    try {
      await hideChanges();
      await vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows.slice(0, 5));
      await waitFor(() => files.slice(0, 5).every((file) => readFileSync(join(root(), file), 'utf8') === 'committed\n'),
        'the five selected to be rolled back');
      assert.equal(readFileSync(join(root(), 'r6.txt'), 'utf8'), 'edited\n', 'the sixth, not selected, is left');
      await vscode.commands.executeCommand('gongjubao.rollback', rows[5]);
      await waitFor(() => readFileSync(join(root(), 'r6.txt'), 'utf8') === 'committed\n', 'the clicked one alone');
    } finally {
      window.showWarningMessage = saved;
    }
  });

  it('stages everything, including a file git has never seen', async () => {
    const extension = await api();
    write('nested/deep/tracked.txt', 'edited\n');
    write('brand-new.txt', 'new\n');
    await waitFor(async () => (await paths()).length >= 2, 'both files in the tree');

    await vscode.commands.executeCommand('gongjubao.stageAll');
    await waitFor(
      async () => fileRows(extension.changes).every((row) => row.entry?.side === 'staged'),
      'everything staged');

    // The control that it reached git rather than only the tree: `--cached` is the index.
    const staged = git('diff', '--cached', '--name-only').trim().split('\n').sort();
    assert.deepEqual(staged, ['brand-new.txt', 'nested/deep/tracked.txt']);
  });

  it('stages only what git already tracks, and leaves the rest alone', async () => {
    const extension = await api();
    write('README.md', 'edited\n');
    write('untracked.txt', 'new\n');
    await waitFor(async () => (await paths()).length >= 2, 'both files in the tree');

    await vscode.commands.executeCommand('gongjubao.stageAllTracked');
    await waitFor(
      () => fileRows(extension.changes).some((row) => row.entry?.side === 'staged'),
      'something staged');

    // **The distinction is the whole command.** Staging an untracked file here would add
    // build output and secrets to a commit the user thought was about their edits.
    assert.deepEqual(git('diff', '--cached', '--name-only').trim().split('\n'), ['README.md']);
    assert.equal(git('status', '--porcelain', 'untracked.txt').trim(), '?? untracked.txt');
  });

  it('unstages a file, putting it back where it came from', async () => {
    const extension = await api();
    write('README.md', 'edited\n');
    await waitFor(async () => (await paths()).length > 0, 'the change');
    await vscode.commands.executeCommand('gongjubao.stageAll');
    await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.side === 'staged'),
      'staged');

    const staged = fileRows(extension.changes).find((row) => row.entry?.side === 'staged');
    await vscode.commands.executeCommand('gongjubao.unstage', staged);
    await waitFor(() => fileRows(extension.changes).every((row) => row.entry?.side !== 'staged'),
      'nothing staged');
    assert.equal(git('diff', '--cached', '--name-only').trim(), '');
  });

  it('flattens the tree into paths, and folds it back into directories', async () => {
    write('nested/deep/one.txt', 'one\n');
    await waitFor(async () => (await paths()).includes('nested/deep/one.txt'), 'the nested file');

    const asTree = await topLevel();
    assert.ok(asTree.some((entry) => entry.startsWith('dir:')),
      `the control: a nested file must produce a directory node, got ${JSON.stringify(asTree)}`);

    // The menu shows the way out of the current state, one title at a time.
    const shown = async () => shownTitles('view/title', 'gongjubao.changes', ['gongjubao.toggleFlattenTree', 'gongjubao.viewAsTree']);
    assert.deepEqual(await shown(), ['View as List'], 'a tree by default, so the menu offers the list');
    await vscode.commands.executeCommand('gongjubao.toggleFlattenTree');
    await waitFor(async () => JSON.stringify(await shown()) === '["View as Tree"]', 'View as Tree once flat');
    const flat = await topLevel();
    assert.ok(!flat.some((entry) => entry.startsWith('dir:')),
      `flattened, but directories remain: ${JSON.stringify(flat)}`);

    // Back again, by the title shown now: a toggle that only goes one way is a button that works once.
    await vscode.commands.executeCommand('gongjubao.viewAsTree');
    assert.deepEqual(await topLevel(), asTree);
    assert.deepEqual(await shown(), ['View as List']);
  });

  it('shows ignored files on request, and hides them again', async () => {
    // **Cleaned up by hand, because `reset()` cannot.** It runs `git clean -fd`, and `-d`
    // without `-x` deliberately leaves ignored files alone — that is git's contract, not an
    // oversight. So `ignored.txt` survives the reset, and once its `.gitignore` is cleaned
    // away it is no longer ignored but merely untracked: the next suite then finds a tree
    // that is not empty and fails in its `beforeEach`, naming a file it has never heard of.
    // Which is exactly what happened on this test's first full run.
    try {
      await showsIgnored();
    } finally {
      rmSync(join(root(), 'ignored.txt'), { force: true });
    }
  });

  const showsIgnored = async (): Promise<void> => {
    write('.gitignore', 'ignored.txt\n');
    write('ignored.txt', 'invisible\n');
    await waitFor(async () => (await paths()).includes('.gitignore'), 'the ignore file');

    assert.ok(!(await paths()).includes('ignored.txt'),
      'the control: an ignored file is not in the tree by default');

    // Show while hidden, Hide while shown.
    const shown = async () => shownTitles('view/title', 'gongjubao.changes', ['gongjubao.toggleIgnoredFiles', 'gongjubao.hideIgnoredFiles']);
    assert.deepEqual(await shown(), ['Show Ignored Files'], 'the control: hidden, so Show is offered');
    await vscode.commands.executeCommand('gongjubao.toggleIgnoredFiles');
    await waitFor(async () => (await paths()).includes('ignored.txt'), 'the ignored file to appear');
    assert.deepEqual(await shown(), ['Hide Ignored Files'], 'shown, so Hide is offered');

    await vscode.commands.executeCommand('gongjubao.hideIgnoredFiles');
    assert.deepEqual(await shown(), ['Show Ignored Files']);
    await waitFor(async () => !(await paths()).includes('ignored.txt'), 'it to go again');
  };
});

/** @covers REQ-TW-010, REQ-TST-054 */
describe('IT-TW-010 — the Git console can be copied and cleared', function () {
  this.timeout(60_000);

  it('copies what it recorded, and clearing it leaves nothing to copy', async () => {
    const extension = await api();
    // Something to record. `rescan` runs `git status` per repository, so the console has a
    // line about a command that really ran rather than one this test wrote.
    await extension.repositories.rescan();
    await quiesce(extension.repositories);

    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyConsole');
    const copied = await vscode.env.clipboard.readText();
    assert.ok(copied.length > 0, 'the console had nothing in it to copy');
    // REQ-TW-010: the console records the argument list, so a copy of it names a git command.
    assert.match(copied, /git|status|rev-parse|for-each-ref/);

    await vscode.commands.executeCommand('gongjubao.clearConsole');
    await vscode.env.clipboard.writeText('sentinel');
    await vscode.commands.executeCommand('gongjubao.copyConsole');
    const afterClear = await vscode.env.clipboard.readText();

    // Emptier than before is the assertion, not "empty": the copy itself is a command and
    // the console may record the act of copying, which is honest behaviour rather than a bug.
    assert.ok(afterClear.length < copied.length,
      `clearing left ${afterClear.length} characters against ${copied.length} before`);
  });
});
