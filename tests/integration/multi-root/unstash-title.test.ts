import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-SHV-004 — with several repositories, the unstash dialog says which one it acts on.
 *
 * @covers REQ-SHV-004
 *
 * The reference implementation's "Unstash Changes in {0}"; `unstashTitleFor` existed and nothing called it, so the
 * dialog read "Unstash Changes" in a workspace of three repositories.
 */
describe('IT-SHV-004 — the unstash dialog names its repository when there are several', function () {
  this.timeout(60_000);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  let root = '';

  afterEach(() => {
    try {
      git(root, 'stash', 'drop', '-q');
    } catch {
      // Nothing was stashed.
    }
  });

  it('titles the dialog "Unstash Changes in <repository>"', async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    const repository = repositories.all[1] as unknown as { root: string; identity: { label: string } };
    root = repository.root;
    const file = git(root, 'ls-files').split('\n').filter(Boolean)[0] as string;
    writeFileSync(join(root, file), 'a stashed change\n');
    git(root, 'stash', 'push', '-q', '-m', 'it-shv-004');

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showQuickPick;
    const titles: string[] = [];
    window.showQuickPick = async (items: unknown[], options?: { title?: string }) => {
      titles.push(options?.title ?? '');
      // The stash list first, then the dialog: pick the entry, then dismiss.
      return titles.length === 1 ? (items as unknown[])[0] : undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.showStash', repository);
    } finally {
      window.showQuickPick = saved;
    }
    assert.equal(titles[1], `Unstash Changes in ${repository.identity.label} — stash@{0}`, JSON.stringify(titles));
  });
});
