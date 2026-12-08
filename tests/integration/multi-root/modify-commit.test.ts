import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-RWR-005 — Modify Commit in a repository that is not the first: Amend finds the repository by
 * the Modify, not `all[0]`, and the first repository is not committed to.
 *
 * @covers REQ-RWR-005
 */
describe('IT-RWR-005 — Modify Commit in the second of three repositories', function () {
  this.timeout(60_000);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, info: window.showInformationMessage };
  const rebasing = (cwd: string) => existsSync(join(cwd, git(cwd, 'rev-parse', '--git-path', 'rebase-merge').trim()));
  let second = '';
  let first = '';
  let start = '';
  let firstHead = '';

  beforeEach(async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    first = repositories.all[0]!.root;
    second = repositories.all[1]!.root;
    firstHead = git(first, 'rev-parse', 'HEAD').trim();
    start = git(second, 'rev-parse', 'HEAD').trim();
    git(second, 'checkout', '-q', '-B', 'work');
    for (const name of ['x', 'y']) {
      writeFileSync(join(second, `${name}.txt`), `${name}\n`);
      git(second, 'add', '--', `${name}.txt`);
      git(second, '-c', 'user.name=T', '-c', 'user.email=t@x', 'commit', '-q', '--no-gpg-sign', '-m', name.toUpperCase());
    }
    await repositories.rescan();
    window.showQuickPick = async (items: readonly { description?: string }[]) => items.find((item) => item.description === second);
    window.showWarningMessage = async () => undefined;
    window.showInformationMessage = async () => undefined;
  });
  afterEach(async () => {
    Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showInformationMessage: saved.info });
    try {
      git(second, 'rebase', '--abort');
    } catch {
      // None.
    }
    git(second, 'checkout', '-q', '--force', 'main');
    git(second, 'branch', '-D', 'work');
    git(second, 'reset', '-q', '--hard', start);
    await (await api()).repositories.rescan();
  });

  it('amends in the second repository and leaves the first alone', async () => {
    const x = git(second, 'rev-parse', 'HEAD~1').trim();
    await vscode.commands.executeCommand('gongjubao.modifyCommit', x);
    await (await api()).repositories.rescan();
    assert.equal(rebasing(second), true, 'the Modify started in the second repository');
    writeFileSync(join(second, 'x.txt'), 'x changed\n');
    git(second, 'add', '--', 'x.txt');
    await ((await api()) as unknown as { messageView: { receive(message: unknown): Promise<void> } }).messageView.receive({ type: 'edit', text: 'X changed' });
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => !rebasing(second), 'the replay');
    assert.equal(git(second, 'log', '--format=%s', '-2').trim(), 'Y\nX changed');
    assert.equal(git(second, 'show', 'HEAD~1:x.txt'), 'x changed\n');
    assert.equal(git(first, 'rev-parse', 'HEAD').trim(), firstHead, 'the first repository was not committed to');
  });
});
