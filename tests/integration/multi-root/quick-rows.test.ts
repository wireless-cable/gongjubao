import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, rowsFor, waitFor, withGatedGit } from '../support/harness';

/**
 * IT-CMT-096 — a stage in two repositories where git refuses the second one.
 *
 * @covers REQ-CMT-096
 *
 * The first repository keeps its result and the second one's row goes back. The other cases are in
 * `default/quick-rows.test.ts`.
 */
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
const window = vscode.window as unknown as Record<string, unknown>;

describe('IT-CMT-096 — the rows of two repositories while git still works', function () {
  this.timeout(60_000);
  let roots: { root: string; workspacePath: string }[] = [];
  const heads: string[] = [];
  const path = (at: number) => `${roots[at]!.workspacePath}/quick.txt`;
  const sections = async () => {
    const { changes } = await api();
    return [0, 1].map((at) => rowsFor(changes, path(at))[0]?.section ?? null);
  };

  before(async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    roots = repositories.all.slice(0, 2).map(({ root, workspacePath }) => ({ root, workspacePath }));
    for (const { root } of roots) {
      heads.push(git(root, 'rev-parse', 'HEAD').trim());
      writeFileSync(join(root, 'quick.txt'), 'base\n');
      git(root, 'add', 'quick.txt');
      git(root, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'quick base');
      writeFileSync(join(root, 'quick.txt'), 'changed\n');
    }
    await repositories.rescan();
    await waitFor(async () => (await sections()).join() === 'unstaged,unstaged', 'the two rows');
  });
  after(async () => {
    for (const [at, { root }] of roots.entries()) git(root, 'reset', '-q', '--hard', heads[at]!);
    await (await api()).repositories.rescan();
  });

  it('moves both at once, and puts back the one that git refused', async () => {
    const { changes } = await api();
    const second = roots[1]!.root;
    const attributes = join(second, '.git', 'info', 'attributes');
    git(second, 'config', 'filter.refuse.clean', 'false');
    git(second, 'config', 'filter.refuse.required', 'true');
    const error = window.showErrorMessage;
    const failures: string[] = [];
    window.showErrorMessage = async (text: string) => { failures.push(text); return undefined; };
    try {
      await withGatedGit(async (gate) => {
        gate.hold('add');
        const rows = [0, 1].map((at) => rowsFor(changes, path(at))[0]!);
        const stage = vscode.commands.executeCommand('gongjubao.stage', rows[0], rows);
        await waitFor(() => gate.reached('add'), 'git add to be held');
        assert.deepEqual(await sections(), ['staged', 'staged']);
        assert.deepEqual(roots.map(({ root }) => git(root, 'status', '--porcelain', '--', 'quick.txt')), [' M quick.txt\n', ' M quick.txt\n'], 'the control: git has staged nothing');
        writeFileSync(attributes, 'quick.txt filter=refuse\n');
        gate.release('add');
        await stage;
      });
      assert.deepEqual(await sections(), ['staged', 'unstaged']);
      assert.equal(failures.length, 1, JSON.stringify(failures));
    } finally {
      window.showErrorMessage = error;
      rmSync(attributes, { force: true });
      git(second, 'config', '--remove-section', 'filter.refuse');
    }
  });
});
