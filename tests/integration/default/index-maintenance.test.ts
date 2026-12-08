import * as assert from 'node:assert/strict';
import { api, reset, write, git, quiesce, subcommandOf } from '../support/harness';

/**
 * Keeping the commit index current, without asking git on every save (REQ-PERF-008).
 *
 * @covers REQ-PERF-008
 *
 * **Measured by the stress pass, and reported as something else.** On 61 repositories, one
 * `onDidChange` cost **296 ms** of extension host — the whole of that event's fan-out, six
 * times the requirement's budget, and the thing that was being blamed on the log, whose own
 * page costs 12 ms. The cost was index maintenance: `build` returns early for a repository
 * whose saved header is current, but it finds that out by asking git for the refs, and `spawn`
 * is synchronous work on the calling thread. Sixty-one of them, in one tick, on every event.
 *
 * Most change events are a working-tree difference — a save — and cannot have moved a commit,
 * so there is nothing for an index to be stale against. That is what this asserts, and it
 * asserts it as a *comparison* rather than an absolute: `for-each-ref` is a command several
 * surfaces run, so "none at all" would be a claim about all of them rather than about this one.
 */
describe('IT-PERF-008 — a save does not re-ask git whether every index is stale', function () {
  this.timeout(120_000);

  /** How many `for-each-ref` invocations happen while `work` runs and for a moment after. */
  const refQueriesDuring = async (work: () => Promise<void>): Promise<number> => {
    const extension = await api();
    let count = 0;
    const watching = extension.repositories.git.observe((record) => {
      if (subcommandOf(record.args) === 'for-each-ref') count += 1;
    });
    try {
      await work();
      await extension.repositories.rescan();
      // **Waited out, not sampled.** Index maintenance runs through the pool now, so its
      // commands start after the tick the rescan resolved in; counting straight away would
      // count a window that closed before the work began.
      await quiesce(extension.repositories);
      return count;
    } finally {
      watching.dispose();
    }
  };

  before(async () => {
    await reset();
    // One maintenance pass before anything is counted, so the index headers are current and
    // both measurements below start from the same place.
    const extension = await api();
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
  });

  it('asks about the refs when a commit has moved HEAD, and not when a file was saved', async () => {
    const afterSave = await refQueriesDuring(async () => {
      write('index-maintenance.txt', `saved at ${Date.now()}\n`);
    });

    const afterCommit = await refQueriesDuring(async () => {
      write('index-maintenance.txt', 'committed\n');
      git('add', 'index-maintenance.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'index maintenance: move HEAD');
    });

    // The control first: a commit *must* make something ask, or the comparison below is two
    // zeroes agreeing.
    assert.ok(afterCommit > 0,
      'moving HEAD asked git about no refs at all, so index maintenance is not running');
    assert.ok(afterSave < afterCommit,
      `a save asked about refs ${afterSave} time(s) and a commit ${afterCommit} — a working-tree `
      + 'change cannot move a commit, so it should ask for less');
  });
});
