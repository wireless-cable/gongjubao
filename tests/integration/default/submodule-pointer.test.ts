import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, hideChanges, fileRows, git, quiesce, reset, root, waitFor } from '../support/harness';

/**
 * IT-GIT-032 — a submodule bump is one row in its host, labelled as a pointer.
 *
 * @covers REQ-GIT-032
 *
 * The status parser records the submodule field, and the host's row must stay once the nested
 * repository is discovered, although its path is that repository's root. UT-GIT-032 holds the
 * rule, this the real tree.
 */
describe('IT-GIT-032 — a submodule bump is one row in its host, labelled as a pointer', function () {
  this.timeout(60_000);
  const nested = () => join(root(), 'vendor', 'lib');
  const inNested = (...args: string[]) => execFileSync('git', args, {
    cwd: nested(), encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' },
  });

  beforeEach(async () => {
    await hideChanges();
    await reset();
  });
  afterEach(async () => {
    rmSync(join(root(), 'vendor'), { recursive: true, force: true });
    await reset();
    await (await api()).repositories.rescan();
  });

  it('shows vendor/lib as "submodule (new commits)" with the submodule icon, and nothing inside it', async () => {
    mkdirSync(nested(), { recursive: true });
    inNested('init', '-q', '-b', 'main');
    writeFileSync(join(nested(), 'inner.txt'), 'one\n');
    inNested('add', '-A');
    inNested('commit', '-q', '--no-gpg-sign', '-m', 'one');
    git('add', 'vendor/lib');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add the gitlink');
    writeFileSync(join(nested(), 'inner.txt'), 'two\n');
    inNested('commit', '-q', '--no-gpg-sign', '-am', 'two');
    assert.match(git('status', '--porcelain=v2'), /SC\.\. 160000/, 'the control: git reports a changed pointer');

    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => extension.repositories.all.some((repository) => repository.workspacePath === 'vendor/lib'),
      'the nested repository to be discovered');
    await waitFor(() => fileRows(extension.changes).some((row) => row.path === 'vendor/lib'), 'the pointer row');
    const rows = fileRows(extension.changes).filter((row) => row.path === 'vendor/lib' || row.path.startsWith('vendor/lib/'));
    assert.deepEqual(rows.map((row) => row.path), ['vendor/lib'], 'one row, the pointer, and nothing inside it');
    const item = extension.changes.getTreeItem(rows[0]!);
    assert.match(String(item.description), /submodule \(new commits\)/);
    assert.equal((item.iconPath as vscode.ThemeIcon | undefined)?.id, 'file-submodule');

    // The requirement's acceptance: an edit inside the nested repository is one row, the
    // nested repository's, and the host says only that its pointer now has modified content.
    writeFileSync(join(nested(), 'inner.txt'), 'three\n');
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).some((row) => row.path === 'vendor/lib/inner.txt'), 'the edit inside');
    const inside = fileRows(extension.changes).filter((row) => row.path === 'vendor/lib/inner.txt');
    assert.equal(inside.length, 1);
    assert.equal(inside[0]?.entry?.repository, 'vendor/lib', 'attributed to the nested repository');
    const pointer = fileRows(extension.changes).find((row) => row.path === 'vendor/lib')!;
    assert.match(String(extension.changes.getTreeItem(pointer).description), /new commits.*modified content/);
  });

  it('reads the host again after an action in the submodule, so its row is not old', async () => {
    mkdirSync(nested(), { recursive: true });
    inNested('init', '-q', '-b', 'main');
    writeFileSync(join(nested(), 'inner.txt'), 'one\n');
    inNested('add', '-A');
    inNested('commit', '-q', '--no-gpg-sign', '-m', 'one');
    git('add', 'vendor/lib');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add the gitlink');
    writeFileSync(join(nested(), 'inner.txt'), 'two\n');
    const { changes, repositories } = await api();
    await repositories.rescan();
    const paths = () => fileRows(changes).map((row) => row.path).filter((path) => path.startsWith('vendor/lib')).sort();
    await waitFor(() => paths().join() === 'vendor/lib,vendor/lib/inner.txt', 'the row in the submodule and the pointer row of the host');
    const saved = vscode.window.showWarningMessage;
    vscode.window.showWarningMessage = (async () => 'Rollback') as unknown as typeof saved;
    // No watcher event reads the host in place of the command.
    await quiesce(repositories);
    const manager = repositories as unknown as { onWorkingTreeChange?: unknown };
    manager.onWorkingTreeChange = () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.rollback', fileRows(changes).find((row) => row.path === 'vendor/lib/inner.txt'));
      assert.equal(git('status', '--porcelain', '--', 'vendor/lib').trim(), '', 'the control: git lists no change of the submodule');
      await waitFor(() => paths().length === 0, 'the pointer row to go');
    } finally {
      delete manager.onWorkingTreeChange;
      vscode.window.showWarningMessage = saved;
    }
  });

  /**
   * The pointer row's path is the submodule's root, so Rollback and
   * Stage asked the submodule. Rollback ran `restore --staged --worktree -- vendor/lib` *inside*
   * it, which wipes the submodule's own `vendor/lib/` work; Stage ran `add -- ''` there and failed.
   * The pointer is the host's entry, and both now run in the host.
   */
  it('rolls back and stages the pointer in the host, never inside the submodule', async () => {
    mkdirSync(join(nested(), 'vendor', 'lib'), { recursive: true });
    inNested('init', '-q', '-b', 'main');
    writeFileSync(join(nested(), 'inner.txt'), 'one\n');
    // A path inside the submodule with the same name as the submodule's own path in the host.
    writeFileSync(join(nested(), 'vendor', 'lib', 'w.txt'), 'committed\n');
    inNested('add', '-A');
    inNested('commit', '-q', '--no-gpg-sign', '-m', 'one');
    git('add', 'vendor/lib');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add the gitlink');
    writeFileSync(join(nested(), 'inner.txt'), 'two\n');
    inNested('commit', '-q', '--no-gpg-sign', '-am', 'two');
    writeFileSync(join(nested(), 'vendor', 'lib', 'w.txt'), 'uncommitted work\n');

    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).some((row) => row.path === 'vendor/lib'), 'the pointer row');
    const pointer = () => fileRows(extension.changes).find((row) => row.path === 'vendor/lib')!;

    const saved = vscode.window.showWarningMessage;
    vscode.window.showWarningMessage = (async () => 'Rollback') as unknown as typeof saved;
    try {
      await vscode.commands.executeCommand('gongjubao.rollback', pointer());
    } finally {
      vscode.window.showWarningMessage = saved;
    }
    assert.equal(readFileSync(join(nested(), 'vendor', 'lib', 'w.txt'), 'utf8'), 'uncommitted work\n',
      'the submodule\'s uncommitted work was wiped');

    await vscode.commands.executeCommand('gongjubao.stage', pointer());
    await waitFor(() => git('diff', '--cached', '--name-only').split('\n').includes('vendor/lib'),
      'the pointer to be staged in the host');
  });

  /**
   * Rollback of a pointer resets the commit the host records, not the
   * submodule's checkout; the confirmation says so, and a staged pointer's index returns to HEAD's.
   */
  it('resets a staged pointer to HEAD\'s commit, and says the submodule\'s checkout is not changed', async () => {
    mkdirSync(nested(), { recursive: true });
    inNested('init', '-q', '-b', 'main');
    writeFileSync(join(nested(), 'inner.txt'), 'one\n');
    inNested('add', '-A');
    inNested('commit', '-q', '--no-gpg-sign', '-m', 'one');
    git('add', 'vendor/lib');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add the gitlink');
    writeFileSync(join(nested(), 'inner.txt'), 'two\n');
    inNested('commit', '-q', '--no-gpg-sign', '-am', 'two');
    git('add', 'vendor/lib');
    const recorded = git('rev-parse', 'HEAD:vendor/lib').trim();
    assert.notEqual(git('ls-files', '-s', '--', 'vendor/lib').split(' ')[1], recorded, 'the control: the staged pointer differs from HEAD\'s');

    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).some((row) => row.path === 'vendor/lib' && row.section === 'staged'), 'the staged pointer row');
    const staged = fileRows(extension.changes).find((row) => row.path === 'vendor/lib' && row.section === 'staged')!;
    const details: string[] = [];
    const saved = vscode.window.showWarningMessage;
    vscode.window.showWarningMessage = (async (_text: string, options?: { detail?: string }) => {
      details.push(options?.detail ?? '');
      return 'Rollback';
    }) as unknown as typeof saved;
    try {
      await vscode.commands.executeCommand('gongjubao.rollback', staged);
    } finally {
      vscode.window.showWarningMessage = saved;
    }
    assert.equal(git('ls-files', '-s', '--', 'vendor/lib').split(' ')[1], recorded, 'the index gitlink is not HEAD\'s');
    assert.match(details.join('\n'), /checkout and its changes are not changed/);
    assert.equal(inNested('rev-parse', 'HEAD').trim() !== recorded, true, 'the submodule\'s checkout moved');
  });
});
