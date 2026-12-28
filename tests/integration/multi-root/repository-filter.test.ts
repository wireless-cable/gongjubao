import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor, fileRows } from '../support/harness';

/**
 * IT-TW-004 — Filter by Repository… narrows the other surfaces, as a row selection does.
 *
 * @covers REQ-TW-004, REQ-LOG-106
 *
 * Picking a repository in Filter by Repository… must scope more than the
 * Repositories list's own field, or the Log and Changes go on showing
 * every repository. Read from the Changes view, which follows the same scope as the Log.
 */
describe('IT-TW-004 — Filter by Repository narrows Changes to the picked repository', function () {
  this.timeout(60_000);
  const written: string[] = [];

  after(async () => {
    for (const path of written) rmSync(path, { force: true });
    const { scope, repositories } = await api();
    scope.clear();
    await repositories.rescan();
  });

  it('Stage from the Explorer stages a file of a repository that the filter leaves out, and asks for its conflict markers', async () => {
    const { repositories, scope } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'all three repositories to be discovered');
    const [first, second] = repositories.all as unknown as [{ root: string }, { workspacePath: string }];
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args], {
      cwd: first.root, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    const start = git('rev-parse', 'HEAD').trim();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage };
    const said: string[] = [];
    window.showWarningMessage = window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    const stage = (name: string) => {
      const uri = vscode.Uri.file(join(first.root, name));
      return vscode.commands.executeCommand('gongjubao.stage', uri, [uri]);
    };
    try {
      const commit = (text: string) => { writeFileSync(join(first.root, 'scoped.txt'), text); git('add', '--', 'scoped.txt'); git('commit', '-q', '--no-gpg-sign', '-m', text.trim()); };
      commit('base\n');
      git('checkout', '-q', '-b', 'scoped');
      commit('theirs\n');
      git('checkout', '-q', '-');
      commit('mine\n');
      assert.throws(() => git('merge', '--no-gpg-sign', 'scoped'));
      writeFileSync(join(first.root, 'scoped-new.txt'), 'new\n');
      await repositories.rescan();
      scope.set({ kind: 'repositories', roots: [second.workspacePath] });
      await stage('scoped-new.txt');
      assert.deepEqual(said.splice(0), []);
      assert.equal(git('diff', '--cached', '--name-only', '--', 'scoped-new.txt').trim(), 'scoped-new.txt');
      await stage('scoped.txt');
      assert.match(said.splice(0).join(), /scoped\.txt still has 1 conflict\. Stage it anyway\?$/);
      assert.notEqual(git('ls-files', '-u', '--', 'scoped.txt').trim(), '');
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info });
      scope.clear();
      git('reset', '-q', '--hard', start);
      git('branch', '-D', 'scoped');
      rmSync(join(first.root, 'scoped-new.txt'), { force: true });
      await repositories.rescan();
    }
  });

  it('shows only the picked repository\'s changes, and all of them again after All', async () => {
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'all three repositories to be discovered');
    const [first, second] = repositories.all;
    assert.ok(first && second);
    for (const [repository, name] of [[first, 'filter-first.txt'], [second, 'filter-second.txt']] as const) {
      const path = join(repository.root, name);
      writeFileSync(path, 'new\n');
      written.push(path);
    }
    await repositories.rescan();
    const names = () => fileRows(changes).map((row) => row.path.split('/').at(-1));
    await waitFor(() => names().includes('filter-first.txt') && names().includes('filter-second.txt'),
      'the control: both new files listed while unfiltered');

    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const choose = async (root: string | null) => {
      window.showQuickPick = async (items: ReadonlyArray<{ root: string | null }>) =>
        items.find((item) => item.root === root);
      try {
        await vscode.commands.executeCommand('gongjubao.setRepositoryScope');
      } finally {
        window.showQuickPick = pick;
      }
    };

    await choose(second.workspacePath);
    await waitFor(() => !names().includes('filter-first.txt') && names().includes('filter-second.txt'),
      'Changes to show only the picked repository');

    await choose(null);
    await waitFor(() => names().includes('filter-first.txt') && names().includes('filter-second.txt'),
      'Changes to show every repository again');
  });
});
