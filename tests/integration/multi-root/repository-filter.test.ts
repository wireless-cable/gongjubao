import * as assert from 'node:assert/strict';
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
