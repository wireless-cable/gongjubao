import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, fileRows, waitFor } from '../support/harness';
import type { Plan } from '../../../src/core/review/plan';

/**
 * IT-CNF-003 — Accept Yours over two repositories, its first review page cancelled.
 *
 * @covers REQ-CNF-003
 *
 * Accept Yours fans out per repository, one review page each. Cancel on the first page used to
 * end only that repository's part: the second repository's page opened next.
 */
describe('IT-CNF-003 — accepting one side of a conflict, cancelled on the review page in one of two repositories', function () {
  this.timeout(60_000);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  let roots: string[] = [];
  const start: string[] = [];

  afterEach(async () => {
    roots.forEach((root, index) => {
      git(root, 'merge', '--abort');
      git(root, 'reset', '-q', '--hard', start[index] as string);
      git(root, 'branch', '-D', 'clash');
    });
    await (await api()).repositories.rescan();
  });

  it('asks only the first repository, resolves nothing and says nothing', async () => {
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    roots = repositories.all.slice(0, 2).map((repository) => repository.root);
    start.length = 0;
    for (const root of roots) {
      start.push(git(root, 'rev-parse', 'HEAD').trim());
      const commit = (text: string) => {
        writeFileSync(join(root, 'clash.txt'), text);
        git(root, 'add', '--', 'clash.txt');
        git(root, '-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', text.trim());
      };
      commit('base\n');
      git(root, 'checkout', '-q', '-b', 'clash');
      commit('theirs\n');
      git(root, 'checkout', '-q', '-');
      commit('mine\n');
      try {
        git(root, '-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'merge', '--no-gpg-sign', 'clash');
      } catch {
        // The conflict this case needs.
      }
    }
    await repositories.rescan();
    await waitFor(() => fileRows(changes).filter((row) => row.entry?.status === 'conflicted').length === 2, 'a conflict in each of the two repositories');
    const rows = fileRows(changes).filter((row) => row.entry?.status === 'conflicted');

    // The executor's reviewer swapped for one at level all that cancels every page (a test seam, as IT-RVW-007's).
    const executor = repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    const pages: Plan[] = [];
    executor.reviewer = { level: () => 'all', review: async (plan: Plan) => { pages.push(plan); return 'cancel'; } };
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const said: string[] = [];
    const record = async (text: string) => { said.push(text); return undefined; };
    Object.assign(window, { showWarningMessage: record, showInformationMessage: record, showErrorMessage: record });
    try {
      await vscode.commands.executeCommand('gongjubao.acceptYours', rows[0], rows);
    } finally {
      executor.reviewer = real;
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    assert.equal(pages.length, 1, `one page, the first repository's (saw ${pages.length})`);
    for (const root of roots) assert.equal(git(root, 'diff', '--name-only', '--diff-filter=U').trim(), 'clash.txt', `${root} is still conflicted`);
    assert.deepEqual(said, [], 'a cancel is not an error');
  });
});
