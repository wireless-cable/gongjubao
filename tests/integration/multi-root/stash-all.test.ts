import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-CMT-083, its multi-root acceptance: Stash All stashes each repository with changes, and
 * none other. The single-repository cases are in `default/stash-rows.test.ts`.
 *
 * @covers REQ-CMT-083
 */
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
const window = vscode.window as unknown as Record<string, unknown>;

describe('IT-CMT-083 — Stash All in a multi-root workspace', function () {
  this.timeout(60_000);
  let roots: string[] = [];
  const stashes = (root: string) => git(root, 'stash', 'list', '--format=%s').split('\n').filter(Boolean);

  before(async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    roots = repositories.all.map((repository) => repository.root);
    for (const root of roots) {
      writeFileSync(join(root, 'stash-all.txt'), 'base\n');
      git(root, 'add', 'stash-all.txt');
      git(root, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'stash all base');
    }
  });
  after(async () => {
    for (const root of roots) {
      try { git(root, 'stash', 'clear'); git(root, 'reset', '-q', '--hard', 'HEAD~1'); } catch { /* as it was */ }
    }
    await (await api()).repositories.rescan();
  });

  it('stashes the two repositories that changed, and not the third', async () => {
    const [first, second, third] = roots as [string, string, string];
    writeFileSync(join(first, 'stash-all.txt'), 'changed\n');
    writeFileSync(join(second, 'stash-all.txt'), 'changed\n');
    assert.equal(git(third, 'status', '--porcelain').trim(), '', 'the control: the third repository has no changes');
    const before = stashes(third).length;
    await (await api()).repositories.rescan();
    const saved = { input: window.showInputBox, pick: window.showQuickPick, info: window.showInformationMessage };
    window.showInputBox = async () => 'it-cmt-083';
    window.showQuickPick = async (items: unknown) =>
      ((await (items as Promise<unknown[]>)) as { description: string }[]).find((item) => item.description === '');
    window.showInformationMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.stashAll');
    } finally {
      Object.assign(window, { showInputBox: saved.input, showQuickPick: saved.pick, showInformationMessage: saved.info });
    }
    for (const root of [first, second]) {
      assert.equal(stashes(root)[0], 'On main: it-cmt-083'.replace('main', git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()), `no stash in ${root}`);
      assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no').trim(), '', `${root} still changed`);
    }
    assert.equal(stashes(third).length, before, 'the unchanged repository got a stash');
  });
});
