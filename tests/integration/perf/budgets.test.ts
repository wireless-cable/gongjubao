import * as assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { api, git, withEventLoopLag } from '../support/harness';

/**
 * The budgets stated against the `medium` reference repository.
 *
 * @covers REQ-PERF-004, REQ-PERF-005
 *
 * These run under their own runner label, on a workspace that *is* `perf.medium` — 20 000
 * commits, 200 refs, 5 000 files. That is the whole reason the label exists: a budget stated
 * against a repository of a stated size, measured on a three-file scratch workspace, is a
 * number about nothing. Both tests assert the size before they assert the budget, because a
 * control that cannot fail proves nothing.
 */
describe('IT-PERF-004 — activation on the medium reference repository', function () {
  this.timeout(60_000);

  it('opens the medium repository, so the budget is measured against something', async () => {
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), '20000');
    assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/heads').trim().split('\n').length, 200);
  });

  it('completes within 200 ms', async () => {
    const { activationMs } = await api();
    // What this does *not* measure, said plainly: the module load before `activate` runs.
    // VS Code's own figure — `code --status` — includes it and is not reachable from inside
    // the host, so this is a lower bound. A failure here is real; a pass is a pass on the
    // body of `activate` alone.
    assert.ok(
      activationMs < 200,
      `activation took ${activationMs.toFixed(0)} ms of a 200 ms budget (REQ-PERF-004)`,
    );
  });
});

/**
 * REQ-PERF-005: *"no task runs on the UI thread for longer than 50 ms."*
 *
 * **A task, not a turn of the event loop**. The lag probe below times a turn — timer to
 * timer — and a turn holds several tasks, some not this extension's: measured on medium's cold
 * refresh, turns of 32–65 ms were made of discovery chunks (≤ 15 ms; the walk yields every
 * 10 ms), spawns (~7 ms each), GC pauses (≤ 14 ms) and other extensions' callbacks, while the
 * longest single task was 18–24 ms. So each task is timed on its own: `async_hooks` sees every
 * callback the host runs (a promise reaction, a timer, an I/O completion), before and after.
 */
const TASK_BOUND_MS = 50;

async function withLongestTask<T>(work: () => Promise<T>): Promise<{ result: T; longestTaskMs: number }> {
  const started = new Map<number, number>();
  let longest = 0;
  const hook = createHook({
    before(id) { started.set(id, performance.now()); },
    after(id) {
      const at = started.get(id);
      if (at !== undefined) longest = Math.max(longest, performance.now() - at);
      started.delete(id);
    },
  });
  hook.enable();
  try {
    // Start the work in a task of its own: the one running now began before the hook could see
    // its start, and a block planted here would otherwise go untimed.
    await Promise.resolve();
    return { result: await work(), longestTaskMs: longest };
  } finally {
    hook.disable();
  }
}

/** A synchronous loop of `ms`, standing in for a refresh that blocks (the control only). */
const block = (ms: number): void => {
  const until = performance.now() + ms;
  while (performance.now() < until) { /* hold the thread */ }
};

describe('IT-PERF-005 — a working-tree status refresh on medium', function () {
  this.timeout(60_000);

  it('completes within 500 ms without blocking the host', async () => {
    const { repositories } = await api();
    // Deliberately a superset of what the requirement bounds: `rescan` is discovery, the
    // registry write *and* the status refresh. If the whole cycle fits the budget, the
    // refresh inside it does — and the reverse is not something a private method could tell
    // us without reaching past the API a user's UI actually goes through.
    const { result: { elapsedMs, maxLagMs, maxGcMs, gcPauses }, longestTaskMs } =
      await withLongestTask(() => withEventLoopLag(() => repositories.rescan()));

    assert.ok(
      elapsedMs < 500,
      `the refresh cycle took ${elapsedMs.toFixed(0)} ms of a 500 ms budget (REQ-PERF-005)`,
    );
    console.log(`IT-PERF-005 refresh: ${elapsedMs.toFixed(0)} ms; longest task ${longestTaskMs.toFixed(0)} ms; `
      + `longest turn ${maxLagMs.toFixed(0)} ms; longest GC ${maxGcMs.toFixed(0)} ms (${gcPauses} pauses)`);
    // 50 ms: no single task longer than that during the refresh.
    assert.ok(longestTaskMs < TASK_BOUND_MS,
      `a task ran for ${longestTaskMs.toFixed(0)} ms of a ${TASK_BOUND_MS} ms bound (REQ-PERF-005)`);
    // "The host is not blocked": no turn of the event loop longer than six frames. A turn is
    // shared with GC and other extensions, so this is the looser bound (see above).
    assert.ok(maxLagMs < 100, `the event loop stalled for ${maxLagMs.toFixed(0)} ms during the refresh (REQ-PERF-005)`);
  });

  it('fails the 50 ms bound when the refresh blocks for 60 ms — the control', async () => {
    const { repositories } = await api();
    // The same probe and check around the same refresh, with a 60 ms synchronous loop planted
    // in front of it: if this passed, the bound could not tell a blocked host from a free one.
    const { longestTaskMs } = await withLongestTask(async () => {
      block(60);
      await repositories.rescan();
    });
    console.log(`IT-PERF-005 control: a planted 60 ms block measured as a ${longestTaskMs.toFixed(0)} ms task`);
    assert.ok(longestTaskMs >= TASK_BOUND_MS, `a 60 ms block measured as a ${longestTaskMs.toFixed(0)} ms task — the bound cannot see it`);
  });
});
