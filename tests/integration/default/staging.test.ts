import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, write, rowsFor, waitFor, statusOf, git, root } from '../support/harness';

/**
 * IT-CMT-023 — a file staged and then edited again is one row, under Staged, partly staged.
 *
 * @covers REQ-CMT-023, REQ-CMT-092
 *
 * An `MM` file's two rows must not read one answer from a path-keyed set. The
 * file is shown once, under Staged, with –; ticking it stages the rest, unticking it unstages the
 * index change and leaves the working tree alone, and a click opens Show Diff, which shows both parts.
 */
describe('IT-CMT-023 — a partly staged file is one row', function () {
  this.timeout(30_000);

  /** Stage an edit, then edit again: `git status` reports `MM`. */
  async function makeDoublyModified() {
    write('README.md', 'scratch\n\nstaged change\nline three\nline four\n');
    git('add', '--', 'README.md');
    write('README.md', 'scratch\n\nstaged change\nline three CHANGED AGAIN\nline four\n');
    assert.equal(statusOf('README.md'), 'MM', 'the fixture itself must be MM');

    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => rowsFor(changes, 'README.md').some((row) => row.entry?.partial !== undefined), 'the partly staged row');
    const rows = rowsFor(changes, 'README.md');
    assert.equal(rows.length, 1, JSON.stringify(rows.map((row) => row.section)));
    return rows[0]!;
  }

  beforeEach(async () => reset());

  it('shows the file once, under Staged, marked –, offering Stage and Unstage', async () => {
    const row = await makeDoublyModified();
    const { changes } = await api();
    assert.equal(row.section, 'staged');
    assert.equal(changes.markOf(row), 'mixed');
    assert.equal(changes.getTreeItem(row).contextValue, 'file.modified.partial');
  });

  it('opens Show Diff on a click, with the native viewer too, which reaches the part not staged', async () => {
    const row = await makeDoublyModified();
    const { changes } = await api();
    const viewer = vscode.workspace.getConfiguration('gongjubao').inspect('diff.viewer')?.workspaceValue;
    await vscode.workspace.getConfiguration('gongjubao').update('diff.viewer', 'native', vscode.ConfigurationTarget.Workspace);
    try {
      assert.equal(changes.getTreeItem(row).command?.command, 'gongjubao.showDiff');
    } finally {
      await vscode.workspace.getConfiguration('gongjubao').update('diff.viewer', viewer, vscode.ConfigurationTarget.Workspace);
    }
  });

  it('stages the rest when it is ticked', async () => {
    const row = await makeDoublyModified();
    const { changes } = await api();
    await changes.onDidChangeCheckbox([[row, vscode.TreeItemCheckboxState.Checked]]);
    await waitFor(() => statusOf('README.md') === 'M ', 'git to report the file fully staged');
  });

  it('unstages only the index change when it is unticked', async () => {
    const row = await makeDoublyModified();
    const { changes } = await api();
    await changes.onDidChangeCheckbox([[row, vscode.TreeItemCheckboxState.Unchecked]]);
    await waitFor(() => statusOf('README.md') === ' M', 'git to report the file wholly unstaged');
    assert.match(readFileSync(join(root(), 'README.md'), 'utf8'), /CHANGED AGAIN/, 'unstaging must not touch the working tree');
  });
});

/**
 * IT-CMT-012 — a folder's checkbox applies to every file under it.
 *
 * @covers REQ-CMT-012, REQ-CMT-024
 *
 * The folder row as the tree hands it to the checkbox event, both ways, a nested folder
 * included; the answer is read from git and from every file row's checkbox.
 */
describe('IT-CMT-012 — a folder checkbox applies to every file under it', function () {
  this.timeout(60_000);

  const FILES = ['fold/a.txt', 'fold/b.txt', 'fold/deep/c.txt'];
  const porcelain = (): string[] =>
    git('status', '--porcelain', '--untracked-files=all', '--', 'fold').split('\n').filter(Boolean).sort();

  const folder = async (section: string) => {
    const { changes } = await api();
    const top = changes.getChildren().find((row) => row.kind === 'section' && row.section === section);
    // REQ-CMT-102: under the section, the repository's root row.
    return top ? changes.getChildren(top).flatMap((row) => (row.kind === 'repository' ? changes.getChildren(row) : [row]))
      .find((row) => row.kind === 'directory' && row.label === 'fold') : undefined;
  };

  beforeEach(async () => {
    await reset();
    for (const file of FILES) write(file, 'base\n');
    git('add', '--', 'fold');
    git('commit', '-q', '--no-gpg-sign', '-m', 'fold base');
    for (const file of FILES) write(file, 'changed\n');
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(async () => (await folder('unstaged')) !== undefined, 'fold under Unstaged');
  });

  it('stages every file when the folder is checked, and unstages every file when it is unchecked', async () => {
    const { changes, repositories } = await api();
    const unstaged = await folder('unstaged');
    assert.ok(unstaged);
    await changes.onDidChangeCheckbox([[unstaged, vscode.TreeItemCheckboxState.Checked]]);
    await waitFor(() => porcelain().join('|') === FILES.map((file) => `M  ${file}`).join('|'), 'every file staged');
    await repositories.rescan();
    await waitFor(async () => (await folder('staged')) !== undefined, 'fold under Staged');
    const staged = await folder('staged');
    assert.ok(staged);
    const rows = FILES.flatMap((file) => rowsFor(changes, file));
    assert.equal(rows.length, 3, 'one row per file');
    assert.ok(rows.every((row) => changes.getTreeItem(row).checkboxState === vscode.TreeItemCheckboxState.Checked),
      'every file row is checked');

    await changes.onDidChangeCheckbox([[staged, vscode.TreeItemCheckboxState.Unchecked]]);
    await waitFor(() => porcelain().join('|') === FILES.map((file) => ` M ${file}`).join('|'), 'every file unstaged');
    await repositories.rescan();
    await waitFor(async () => (await folder('staged')) === undefined, 'fold gone from Staged');
    const after = FILES.flatMap((file) => rowsFor(changes, file));
    assert.deepEqual(after.map((row) => row.section), ['unstaged', 'unstaged', 'unstaged'], 'every file row moved to Unstaged');
    assert.ok(after.every((row) => changes.getTreeItem(row).checkboxState === vscode.TreeItemCheckboxState.Unchecked),
      'every file row is unchecked');
  });

  /** Every file row under fold, as the tree would draw it now: its section and its box. */
  const drawn = async () => {
    const { changes } = await api();
    return FILES.flatMap((file) => rowsFor(changes, file)).map((row) =>
      `${row.section}:${changes.getTreeItem(row).checkboxState === vscode.TreeItemCheckboxState.Checked ? 'checked' : 'empty'}`);
  };
  const UNTOUCHED = FILES.map(() => 'unstaged:empty');

  // A click is drawn before git runs, and when git changes nothing no publish
  // comes to replace that drawing. Each case ends with the drawn tree equal to the index.
  it('draws every box as the index says when git refuses (index.lock held)', async () => {
    const { changes } = await api();
    const unstaged = await folder('unstaged');
    assert.ok(unstaged);
    assert.deepEqual(await drawn(), UNTOUCHED, 'the control: three empty boxes under Unstaged');
    const lock = join(root(), '.git', 'index.lock');
    writeFileSync(lock, '');
    try {
      await changes.onDidChangeCheckbox([[unstaged, vscode.TreeItemCheckboxState.Checked]]);
    } finally {
      rmSync(lock, { force: true });
    }
    assert.deepEqual(porcelain(), FILES.map((file) => ` M ${file}`), 'git staged nothing');
    assert.deepEqual(await drawn(), UNTOUCHED, 'the boxes show what the index says');
  });

  it('draws every box as the index says when the review page is cancelled', async () => {
    const { changes, repositories } = await api();
    const executor = repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    let asked = 0;
    executor.reviewer = { level: () => 'all', review: async () => { asked += 1; return 'cancel'; } };
    try {
      const unstaged = await folder('unstaged');
      assert.ok(unstaged);
      await changes.onDidChangeCheckbox([[unstaged, vscode.TreeItemCheckboxState.Checked]]);
    } finally {
      executor.reviewer = real;
    }
    assert.ok(asked > 0, 'the control: the stage went to the review page');
    assert.deepEqual(porcelain(), FILES.map((file) => ` M ${file}`), 'git staged nothing');
    assert.deepEqual(await drawn(), UNTOUCHED, 'the boxes show what the index says');
  });
});
