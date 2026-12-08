import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reset, write, git, gitWithEnv, root } from '../support/harness';
import { mayRewrite, REWRITE_ACTIONS } from '../../../src/core/rewrite/guard';
import { rebaseArgs } from '../../../src/core/rewrite/todo';
import { dropRangeArgs } from '../../../src/core/rewrite/drop';
import { rebaseArgs as dialogRebaseArgs } from '../../../src/core/apply/rebase';

/**
 * The dirty-tree guard, checked against what git actually does.
 *
 * @covers REQ-RWR-062
 *
 * REQ-RWR-062 governs operations *requiring* a clean tree. With `rebase.autoStash` on, git runs an
 * interactive rebase on a dirty tree and brings the changes back afterwards, but all unstaged: what
 * was staged is lost (measured, git 2.56). So Interactive Rebase and Drop
 * run `--no-autostash` and the guard offers Stash and Continue, whose pop keeps the staging, under
 * either setting. This asserts both halves against git itself: git's autostash really loses the
 * staging, and the rebases the extension runs really refuse a dirty tree instead.
 */
describe('IT-RWR-062 — the guard and the rebase it runs agree with git about a dirty tree', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    write('d.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'one');
    write('d.txt', 'two\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two');
    // The dirty tree every case here is about.
    write('d.txt', 'three\n');
  });

  afterEach(() => {
    // Both of these fail when there is nothing to undo — `--unset` on an absent key exits 5,
    // `--abort` with no rebase in progress is `fatal: no rebase in progress`. A throwing
    // hook fails every remaining test in the describe, which is how one tolerable cleanup
    // turns into four red tests that were never run.
    quietly('config', '--unset', 'rebase.autoStash');
    quietly('rebase', '--abort');
  });

  const quietly = (...args: string[]): void => {
    try {
      git(...args);
    } catch {
      // Nothing to clean up.
    }
  };

  /** `git rebase -i`, non-interactively, reporting whether git accepted it. */
  const rebaseAccepted = (): boolean => {
    try {
      gitWithEnv({ GIT_SEQUENCE_EDITOR: 'true' }, 'rebase', '-i', 'HEAD~1');
      return true;
    } catch {
      return false;
    }
  };

  it('refuses when git refuses', () => {
    git('config', 'rebase.autoStash', 'false');
    assert.equal(rebaseAccepted(), false,
      'the control: with autostash off, git rejects a rebase on a dirty tree');
    const verdict = mayRewrite(REWRITE_ACTIONS.interactiveRebase, context());
    assert.equal(verdict.allowed, false, 'so the guard refuses too');
    assert.equal(verdict.allowed === false && verdict.remedy, 'stash',
      'and REQ-RWR-062 requires that the refusal offers to stash');
  });

  it('offers to stash with autostash on, where git would lose the staging', () => {
    git('config', 'rebase.autoStash', 'true');
    write('d.txt', 'two\nstaged\n');
    git('add', 'd.txt');
    write('d.txt', 'two\nstaged\nunstaged\n');
    assert.equal(git('status', '--porcelain', '--', 'd.txt'), 'MM d.txt\n');

    // The rebases the extension runs refuse the dirty tree, whatever the setting says: Interactive Rebase, Drop, and
    // the Rebase dialog's (16A).
    for (const args of [rebaseArgs('HEAD~1'), dropRangeArgs({ oldest: 'HEAD', newest: 'HEAD' }), dialogRebaseArgs({ upstream: 'HEAD~1', options: ['root'] })]) {
      assert.throws(() => gitWithEnv({ GIT_SEQUENCE_EDITOR: 'true' }, ...args), /cannot rebase/, args.join(' '));
      assert.equal(git('status', '--porcelain', '--', 'd.txt'), 'MM d.txt\n', `${args.join(' ')} touched the tree`);
    }

    // The control, and the reason: git's own autostash runs, and brings the change back unstaged.
    assert.equal(rebaseAccepted(), true, 'with autostash on, git stashes, rebases and reapplies');
    assert.equal(git('status', '--porcelain', '--', 'd.txt'), ' M d.txt\n', 'git\'s autostash kept the staging after all');
    assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'two\nstaged\nunstaged\n');

    const verdict = mayRewrite(REWRITE_ACTIONS.interactiveRebase, context());
    assert.equal(verdict.allowed === false && verdict.remedy, 'stash', 'so the guard offers Stash and Continue instead');
    assert.equal(mayRewrite(REWRITE_ACTIONS.drop, context()).allowed === false, true, 'and for Drop Commits');
  });

  const context = () => ({
    abbreviated: git('rev-parse', '--short', 'HEAD').trim(),
    branch: 'main',
    parents: 1,
    onCurrentBranch: true,
    pushed: false,
    protectedPatterns: [] as string[],
    operation: 'none' as const,
    dirty: true,
  });
});
