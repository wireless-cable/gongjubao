import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-HIS-028 — a command given a commit acts on the repository that commit is in.
 *
 * @covers REQ-HIS-028
 *
 * Open at Revision and History Up to Here must not take
 * `manager.all[0]`, or a commit from the second repository opens a file from the first
 * ("nonexistent file") or the first repository's history. Three repositories, and the one
 * used is never the first, so "the right one" is a claim that can fail.
 */
describe('IT-HIS-028 — a commit is looked up in its own repository', function () {
  this.timeout(60_000);

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });

  async function notFirst(): Promise<{ root: string; hash: string; path: string; subject: string }> {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'all three repositories to be discovered');
    const repository = repositories.all[1];
    assert.ok(repository);
    const path = git(repository.root, 'ls-files').split('\n').filter(Boolean)[0] as string;
    // The last commit that touched the file: a file's history lists only those, and another
    // suite in this label adds a commit to this repository that touches nothing of it.
    const hash = git(repository.root, 'log', '-1', '--format=%H', '--', path).trim();
    const subject = git(repository.root, 'log', '-1', '--format=%s', '--', path).trim();
    return { root: repository.root, hash, path, subject };
  }

  it('Open at Revision shows the file from the commit\'s repository', async () => {
    const { root, hash, path } = await notFirst();
    await vscode.commands.executeCommand('gongjubao.openAtRevision', hash, path);
    await waitFor(() => vscode.window.activeTextEditor !== undefined, 'an editor to open');
    assert.equal(vscode.window.activeTextEditor?.document.getText(), git(root, 'show', `${hash}:${path}`));
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('History Up to Here shows the commit\'s repository\'s history', async () => {
    const { hash, path, subject } = await notFirst();
    const { history } = await api();
    await vscode.commands.executeCommand('gongjubao.historyUpToHere', hash, path);
    await waitFor(() => history.rows().some((row) => row.hash.startsWith(hash.slice(0, 7))),
      `the History view to show ${subject} (${hash.slice(0, 7)}); it shows ${JSON.stringify(history.rows().slice(0, 3))}`);
  });
});
