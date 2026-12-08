import * as assert from 'node:assert/strict';
import { api, git, reset, quiesce, waitFor, write, root, subcommandOf } from '../support/harness';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

/**
 * The views that reloaded when nothing had changed.
 *
 * @covers REQ-GIT-037, REQ-TW-014
 *
 * Without the fix, Repositories, Worktrees and the commit view showed a loading
 * indicator constantly. One cause: `RepositoryManager` fired its change event after every
 * refresh without comparing the result with what it had already published, and it watches
 * the whole workspace, so any save anywhere repainted every subscriber.
 *
 * Counted rather than observed. "The view flickers" is not assertable from here; the number
 * of events the manager emits is, and it is the thing that actually drives the flicker.
 */
describe('IT-GIT-037 — a change event means something changed', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
  });

  /** Count the events emitted while `work` runs and for a quiet period after it. */
  const eventsDuring = async (work: () => Promise<void> | void): Promise<number> => {
    const { repositories } = await api();
    let count = 0;
    const subscription = repositories.onDidChange(() => { count += 1; });
    try {
      await work();
      await quiesce(repositories);
      return count;
    } finally {
      subscription.dispose();
    }
  };

  it('emits nothing when a rescan finds the same state it last published', async () => {
    const { repositories } = await api();
    // Two rescans back to back. The state cannot differ between them, so the second must be
    // silent — before the fix each one fired unconditionally.
    const count = await eventsDuring(async () => {
      await repositories.rescan();
      await repositories.rescan();
    });
    assert.equal(count, 0, `two identical rescans emitted ${count} events`);
  });

  it('still emits when the working tree actually changes', async () => {
    // The control, and the one that matters: a gate that suppressed everything would look
    // exactly like a fixed bug until a real change went unreported.
    const count = await eventsDuring(async () => {
      write('newly-added.txt', 'content\n');
      await waitFor(async () => {
        const { repositories } = await api();
        await repositories.rescan();
        return git('status', '--porcelain', '--', 'newly-added.txt').trim() !== '';
      }, 'the new file to reach git');
    });
    assert.ok(count > 0, 'a new untracked file emitted no event');
  });

  it('still emits when HEAD moves', async () => {
    const count = await eventsDuring(async () => {
      git('checkout', '-q', '-b', 'req-git-037');
      const { repositories } = await api();
      await repositories.rescan();
    });
    git('checkout', '-q', '-');
    git('branch', '-q', '-D', 'req-git-037');
    assert.ok(count > 0, 'a branch checkout emitted no event');
  });
});

describe('IT-TW-014 — the worktree list is read only when it could have changed', function () {
  this.timeout(60_000);

  const worktreePath = () => join(root(), '..', 'req-tw-014-worktree');

  afterEach(() => {
    if (git('worktree', 'list').includes('req-tw-014-worktree')) {
      git('worktree', 'remove', '--force', worktreePath());
    }
    rmSync(worktreePath(), { recursive: true, force: true });
    git('worktree', 'prune');
  });

  it('records a worktree in the repository state, which is what makes one visible', async () => {
    // REQ-TW-014's mechanism, asserted directly. `git worktree add` writes only under
    // `.git/worktrees/<name>` — it moves neither HEAD nor the index — so before this the
    // state had nothing that could differ, and once REQ-GIT-037 stops the constant firing a
    // worktree added in a terminal would never be announced at all.
    const { repositories } = await api();
    await repositories.rescan();
    const before = repositories.all[0]?.state.worktrees ?? [];

    git('worktree', 'add', '-q', '--detach', worktreePath());
    await repositories.rescan();
    const after = repositories.all[0]?.state.worktrees ?? [];

    assert.equal(before.length, 0, 'the repository started with a linked worktree');
    assert.equal(after.length, 1, `state recorded ${after.length} worktrees after adding one`);
    assert.ok(
      after[0]?.startsWith('req-tw-014-worktree:'),
      `the fingerprint does not name the worktree: ${String(after[0])}`,
    );
  });

  it('spawns no git worktree process when a file is saved', async () => {
    // REQ-TW-014's acceptance, asserted against the thing it is actually about: a process.
    // The view used to call `git worktree list` on every repository change event, and the
    // manager watches the whole workspace — so writing a file cost a git process for a list
    // that cannot have changed. Observing the executor is how `GitConsole` sees invocations
    // (REQ-TW-010), so this counts exactly what a user would see in the console.
    const { repositories } = await api();
    await repositories.rescan();
    await quiesce(repositories);

    const invocations: string[][] = [];
    const subscription = repositories.git.observe((record) => invocations.push([...record.args]));
    try {
      write('req-tw-014-save.txt', 'content\n');
      await waitFor(
        () => git('status', '--porcelain', '--', 'req-tw-014-save.txt').trim() !== '',
        'the saved file to reach git',
      );
      await quiesce(repositories);
    } finally {
      subscription.dispose();
    }

    // The control on the control: if nothing ran at all, "no worktree call" would be
    // vacuously true and this test would pass against a dead extension.
    assert.ok(invocations.length > 0, 'the save triggered no git activity at all, so this proves nothing');
    // `subcommandOf`, not `args[0]`: every invocation begins with the `-c key=value` pairs
    // `baseArgs` pins, so the original `args[0] === 'worktree'` matched nothing and this
    // assertion could not fail. Found while writing IT-TW-016, which made the same mistake
    // and was caught only because its own "did anything run at all" control fired.
    const worktreeCalls = invocations.filter((args) => subcommandOf(args) === 'worktree');
    assert.deepEqual(
      worktreeCalls, [],
      `saving a file ran ${worktreeCalls.length} git worktree command(s): ${JSON.stringify(worktreeCalls)}`,
    );
  });

  it('watches the directory git actually writes, which nothing did before', async () => {
    // The control on the watcher list rather than on the state: `worktrees` had to be added
    // to WATCHED_TREES, and a fingerprint nothing watches is a fingerprint nobody reads.
    const { watchPatterns } = await import('../../../src/core/repository/watch.js');
    assert.ok(
      watchPatterns().includes('worktrees/**'),
      `the git directory watcher does not cover worktrees: ${watchPatterns().join(', ')}`,
    );
  });
});
