import * as assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, git, reset, root, waitFor } from '../support/harness';

/**
 * IT-GIT-041 — a git status that never answers is said within the deadline, and recovers.
 *
 * @covers REQ-GIT-040
 *
 * A window can stay empty with every repository unknown. Measured: with `core.fsmonitor`
 * pointing at a hook that never returns, `git status` waits for ever while `log` answers. That is
 * the control here: without the deadline the repository never says anything; with it it says "git
 * status did not answer in N s" and names core.fsmonitor and its file within the deadline, and once
 * the hook is gone a refresh shows its branch again.
 *
 * The deadline is shortened to 2 s for the first case (the test host's `setGitDeadline`), so
 * the run does not wait out the product's 30 s; UT-GIT-040 holds that the product's value is 30 s.
 */
describe('IT-GIT-041 — a stalled git status is said, and the next refresh recovers', function () {
  this.timeout(120_000);
  after(async () => reset());

  it('says so within the deadline, naming core.fsmonitor, and recovers when the hook is removed', async () => {
    await reset();
    const extension = await api();
    const setDeadline = extension.setGitDeadline;
    assert.ok(setDeadline, 'the test host can shorten the deadline');
    const DEADLINE_MS = 2_000;
    const hook = join(root(), '.git', 'stuck-fsmonitor.sh');
    // The hook records its pid and becomes the sleep, so the test can end it: it outlived the run
    // by ten minutes otherwise, an orphan `sleep 600` under the fixture.
    const pids = join(root(), '.git', 'stuck-fsmonitor.pids');
    writeFileSync(hook, `#!/bin/sh\necho $$ >> '${pids}'\nexec sleep 600\n`);
    chmodSync(hook, 0o755);
    git('config', 'core.fsmonitor', hook);
    const repository = () => extension.repositories.all.find((each) => each.root === root());
    setDeadline(DEADLINE_MS);
    const started = Date.now();
    try {
      await extension.repositories.rescan();
      await waitFor(() => repository()?.stalled !== undefined, 'the stalled status to be said', DEADLINE_MS + 10_000);
      const took = Date.now() - started;
      // Not before the deadline: a message that came sooner would not be the deadline's.
      assert.ok(took >= DEADLINE_MS && took <= DEADLINE_MS + 5_000, `said after ${took} ms`);
      assert.match(repository()?.stalled ?? '', /^git status did not answer in 2 s \(core\.fsmonitor is .*stuck-fsmonitor\.sh, set in .*config\)$/);
    } finally {
      setDeadline();
      git('config', '--unset', 'core.fsmonitor');
      for (const pid of existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean) : []) {
        try { process.kill(Number(pid)); } catch { /* already gone */ }
      }
      rmSync(pids, { force: true });
      rmSync(hook, { force: true });
    }
    await extension.repositories.rescan();
    await waitFor(() => repository()?.stalled === undefined && repository()?.state.branch === 'main',
      'a refresh without the hook to clear the message and show the branch', 35_000);
  });

  /**
   * The other way the Log stayed busy and empty for good: a page that
   * throws. `load` set busy, threw before clearing it, and the work chain swallowed the
   * rejection. Here the executor's `text` throws once, on the first page's ref read; the
   * control is main, where busy stays true and nothing says why.
   */
  it('clears busy and says why when a Log page throws, and the next reload fills the rows', async () => {
    await reset();
    const extension = await api();
    const executor = extension.repositories.git as unknown as Record<string, unknown>;
    const text = executor.text as (args: readonly string[], options: unknown) => Promise<string>;
    let thrown = false;
    executor.text = (args: readonly string[], options: unknown) => {
      if (!thrown && args.includes('for-each-ref')) {
        thrown = true;
        return Promise.reject(new Error('spawn git EAGAIN (planted)'));
      }
      return text.call(extension.repositories.git, args, options);
    };
    const log = () => extension.diagnostics().log as { busy: boolean; failed: string | null };
    try {
      await extension.graph.reload();
      assert.ok(thrown, 'the planted failure was reached');
      assert.equal(log().busy, false, 'the Log is not left busy');
      assert.match(log().failed ?? '', /^the Log could not load: spawn git EAGAIN \(planted\)/);
    } finally {
      executor.text = text;
    }
    await extension.graph.reload();
    await waitFor(() => extension.graph.loaded > 0 && log().failed === null, 'the next reload to fill the rows and clear the message');
  });
});
