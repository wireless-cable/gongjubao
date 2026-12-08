import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, quiesce, waitFor } from '../support/harness';

/**
 * IT-CMT-072 — a commit across several repositories says so before anything is written.
 *
 * @covers REQ-CMT-071
 *
 * The acceptance: the commit button or its adjacent summary reads as a multi-repository
 * action and names the repositories. The summary named them; the button read "Commit", and
 * `commitLabel` — "Commit to N Repositories" — had no caller. Declining
 * writes nothing.
 */
describe('IT-CMT-072 — a commit to several repositories is named as one, on its button too', function () {
  this.timeout(60_000);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  const staged: Array<{ root: string; path: string }> = [];

  afterEach(async () => {
    for (const { root, path } of staged) {
      git(root, 'reset', '-q', '--', path);
      git(root, 'checkout', '--', path);
    }
    staged.length = 0;
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('asks "Commit to 2 Repositories", naming both, and writes nothing when declined', async () => {
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => extension.repositories.all.length === 3, 'three repositories');
    const two = extension.repositories.all.slice(0, 2);
    const heads = two.map((repository) => git(repository.root, 'rev-parse', 'HEAD').trim());
    for (const repository of two) {
      const path = git(repository.root, 'ls-files').split('\n').filter(Boolean)[0] as string;
      appendFileSync(join(repository.root, path), 'a change for IT-CMT-072\n');
      git(repository.root, 'add', '--', path);
      staged.push({ root: repository.root, path });
    }
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'across two repositories'));

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    let asked: { text: string; buttons: string[] } | undefined;
    window.showWarningMessage = async (text: string, _options: unknown, ...buttons: string[]) => {
      asked = { text, buttons };
      return undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      window.showWarningMessage = saved;
    }

    assert.ok(asked, 'nothing asked before committing to two repositories');
    assert.deepEqual(asked.buttons, ['Commit to 2 Repositories']);
    assert.match(asked.text, /2 repositories/i, asked.text);
    two.forEach((repository, index) => assert.equal(git(repository.root, 'rev-parse', 'HEAD').trim(), heads[index], 'declined, so nothing was committed'));
  });
});
