import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, write, git, root, waitFor, withWorkspaceSettings } from '../support/harness';

/**
 * IT-APL-021 — the cherry-picked-from line, by default only for a commit already pushed to a
 * protected branch.
 *
 * @covers REQ-APL-021
 *
 * The setting defaulted to `true`, so every pick carried the line, and the condition it was
 * meant to have looked at the branch being picked onto. The pushed case pushes to a
 * branch only this test protects, so the remote's `main` is never touched.
 */
describe('IT-APL-021 — the cherry-picked-from line, by default only for a pushed protected commit', function () {
  this.timeout(60_000);
  const configuration = () => vscode.workspace.getConfiguration('gongjubao');
  let base = '';

  beforeEach(async () => {
    await reset();
    base = git('rev-parse', 'HEAD').trim();
    await configuration().update('protectedBranches', ['picked-*'], vscode.ConfigurationTarget.Global);
  });
  afterEach(async () => {
    await configuration().update('protectedBranches', undefined, vscode.ConfigurationTarget.Global);
    await configuration().update('cherryPick.addSuffix', undefined, vscode.ConfigurationTarget.Global);
    git('checkout', '-q', '--force', 'main');
    git('reset', '-q', '--hard', base);
    for (const args of [['branch', '-D', 'side'], ['push', '-q', 'origin', '--delete', 'picked-from'],
      ['branch', '-dr', 'origin/picked-from']]) {
      try {
        git(...args);
      } catch {
        // Not made in this case.
      }
    }
  });

  /** A commit on `side`, pushed to `picked-from` when asked, then picked onto `main`. */
  async function pick(pushed: boolean): Promise<string> {
    git('checkout', '-q', '-b', 'side');
    write('picked.txt', 'picked\n');
    git('add', '--', 'picked.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'the picked change');
    const commit = git('rev-parse', 'HEAD').trim();
    if (pushed) git('push', '-q', 'origin', 'side:refs/heads/picked-from');
    git('checkout', '-q', 'main');
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.cherryPick', commit);
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== base, 'the pick to land');
    return git('log', '-1', '--format=%B');
  }

  it('adds the line for a commit on a protected branch of the remote', async () => {
    assert.match(await pick(true), /\(cherry picked from commit (?:[0-9a-f]{64}|[0-9a-f]{40})\)/);
  });

  it('leaves it out for a commit that is only local (the control)', async () => {
    assert.doesNotMatch(await pick(false), /cherry picked from/);
  });

  it('adds it anyway when the setting says always', async () => {
    await configuration().update('cherryPick.addSuffix', 'always', vscode.ConfigurationTarget.Global);
    assert.match(await pick(false), /\(cherry picked from commit/);
  });
});

/**
 * IT-APL-022 — a pick whose change the branch already has is left out, whatever a settings file says (the
 * `cherryPick.onEmpty` setting is gone).
 *
 * @covers REQ-APL-022
 */
describe('IT-APL-022 — an empty cherry-pick is always skipped', function () {
  this.timeout(60_000);
  let base = '';

  beforeEach(async () => {
    await reset();
    base = git('rev-parse', 'HEAD').trim();
  });
  afterEach(() => {
    try { git('cherry-pick', '--abort'); } catch { /* not picking */ }
    git('checkout', '-q', '--force', 'main');
    git('reset', '-q', '--hard', base);
    try { git('branch', '-D', 'side'); } catch { /* not made */ }
  });

  it('leaves out a pick main already has, also with a leftover cherryPick.onEmpty: createEmpty', async () => {
    git('checkout', '-q', '-b', 'side');
    write('same.txt', 'same\n');
    git('add', '--', 'same.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'the change main has too');
    const commit = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    write('same.txt', 'same\n');
    git('add', '--', 'same.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'the same change on main');
    const head = git('rev-parse', 'HEAD').trim();
    await (await api()).repositories.rescan();
    await withWorkspaceSettings({ 'gongjubao.cherryPick.onEmpty': 'createEmpty' }, async () => {
      await vscode.commands.executeCommand('gongjubao.cherryPick', commit);
    });
    assert.equal(existsSync(join(root(), '.git', 'CHERRY_PICK_HEAD')), false, 'the pick stopped on the empty commit instead of leaving it out');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'a commit was made');
  });
});
