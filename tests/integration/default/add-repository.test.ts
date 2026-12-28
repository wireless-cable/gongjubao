import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, root, waitFor } from '../support/harness';

/**
 * Adding a repository the walk cannot reach.
 *
 * @covers REQ-GIT-002
 *
 * **`RepositoryManager.add` existed since WP-0.2 and nothing called it**, so REQ-GIT-002's
 * *"Users MUST be able to … add one discovery missed"* was unmet twice over: no command
 * asked for it, and `rescan` filtered the live set from the *discovered* list, so a manual
 * entry survived in the registry and never became a repository. The one case the feature
 * exists for was the one it could not serve.
 *
 * The requirement: a repository can be added by hand from the Repositories view in the Git
 * tool window.
 *
 * The command takes a path here rather than opening its folder picker. That is why it takes
 * one: a command whose only input is a modal dialog cannot be exercised at all, and
 * REQ-TST-054 is the rule that such a command is the one most likely to be broken.
 */
describe('IT-GIT-003 — a repository added by hand is used', function () {
  this.timeout(60_000);

  /**
   * Inside a dot-directory, which discovery now refuses to walk into — and **a fresh path per
   * test**.
   *
   * The registry outlives the run: a manual entry is kept across rescans by design and
   * persists in the extension's storage, so a fixed path meant the *second* run of this suite
   * started with the repository already added. The control below caught exactly that, which
   * is what it is for.
   */
  let target = '';

  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  };

  beforeEach(async () => {
    await reset();
    rmSync(join(root(), '.vendored'), { recursive: true, force: true });
    target = join(root(), '.vendored', `sdk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  });

  afterEach(async () => {
    // **Take the registry entry out before the directory goes.** A manual entry is kept
    // across rescans by design, so one left pointing at a path a later suite's `git clean`
    // removes makes the manager refresh a repository that is no longer there — observed as
    // an unhandled `spawn git ENOENT` in a suite that had nothing to do with it.
    const extension = await api();
    // Only what is actually live: the command resolves its argument against the current
    // repositories, so asking it to remove one that was never added just raises a warning.
    const mine = extension.repositories.all
      .filter((repository) => repository.root.startsWith(join(root(), '.vendored')));
    for (const repository of mine) {
      await vscode.commands.executeCommand('gongjubao.removeRepository', { root: repository.root });
    }
    rmSync(join(root(), '.vendored'), { recursive: true, force: true });
    await extension.repositories.rescan();
  });

  it('finds nothing there on its own, then uses it once added', async () => {
    const extension = await api();
    mkdirSync(target, { recursive: true });
    git(target, 'init', '-q');

    // The control: without it, an assertion that the repository is present after adding
    // would pass just as well if discovery had found it by itself.
    await extension.repositories.rescan();
    assert.ok(!extension.repositories.all.some((repository) => repository.root === target),
      'discovery reached into a dot-directory, so this proves nothing about adding');

    await vscode.commands.executeCommand('gongjubao.addRepository', target);

    await waitFor(() => extension.repositories.all.some((repository) => repository.root === target),
      'the added repository to become live');
  });

  it('survives a rescan, because discovery will never see it', async () => {
    const extension = await api();
    mkdirSync(target, { recursive: true });
    git(target, 'init', '-q');
    await vscode.commands.executeCommand('gongjubao.addRepository', target);
    await waitFor(() => extension.repositories.all.some((r) => r.root === target), 'the add to take');

    // `reconcile` keeps a manual entry that discovery no longer sees; the bug was that
    // keeping it in the registry was all it did.
    await extension.repositories.rescan();
    assert.ok(extension.repositories.all.some((repository) => repository.root === target),
      'the rescan dropped a repository that was added by hand');
  });

  it('removes one on request, and Add Repository puts it back', async () => {
    const extension = await api();
    mkdirSync(target, { recursive: true });
    git(target, 'init', '-q');
    await vscode.commands.executeCommand('gongjubao.addRepository', target);
    await waitFor(() => extension.repositories.all.some((r) => r.root === target), 'the add to take');

    await vscode.commands.executeCommand('gongjubao.removeRepository', { root: target });
    await waitFor(() => !extension.repositories.all.some((r) => r.root === target),
      'the repository to be removed');

    // The way back, and the reason removal disables rather than deletes: `addManual`
    // re-enables an entry it already has instead of adding a second one.
    await vscode.commands.executeCommand('gongjubao.addRepository', target);
    await waitFor(() => extension.repositories.all.some((r) => r.root === target),
      'Add Repository to bring back a removed repository');
  });

  it('leaves one row when a repository that discovery found is added in another spelling', async () => {
    const { repositories } = await api();
    const before = repositories.all.map((repository) => repository.root);
    assert.ok(before.includes(root()), 'the control: discovery found it');
    await (repositories as unknown as { add(path: string): Promise<void> }).add(`${root()}/`);
    assert.deepEqual(repositories.all.map((repository) => repository.root), before);
  });

  it('refuses a directory that is not a repository, and adds nothing', async () => {
    const extension = await api();
    const plain = join(target, '..', 'not-a-repo');
    mkdirSync(plain, { recursive: true });

    await vscode.commands.executeCommand('gongjubao.addRepository', plain);
    await extension.repositories.rescan();
    assert.ok(!extension.repositories.all.some((repository) => repository.root === plain),
      'a directory with no .git was accepted');
  });
});
