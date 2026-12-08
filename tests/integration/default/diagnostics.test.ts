import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, root, waitFor } from '../support/harness';

/**
 * IT-ARC-044 — Dump Diagnostics shows what the extension waits on.
 *
 * @covers REQ-ARC-044
 *
 * A window that stops refreshing after some use, with no reproduction, is diagnosed from what the command
 * captures of the stuck state. The control is the suspected shape: a git run whose output's
 * consumer never finishes. Git exits, the run does not, and nothing else says so. The snapshot
 * must show it as running, with git already exited.
 */
describe('IT-ARC-044 — Dump Diagnostics shows what the extension waits on', function () {
  this.timeout(60_000);
  before(async () => reset());

  it('writes every part\'s report, and a run stuck on its consumer shows as exited but running', async () => {
    const extension = await api();
    await vscode.commands.executeCommand('gongjubao.dumpDiagnostics');
    const snapshot = extension.diagnostics();
    for (const part of ['git', 'log', 'history', 'sideBySide', 'blame', 'repositories']) {
      assert.ok(part in snapshot, `the snapshot has no "${part}" report: ${Object.keys(snapshot).join(', ')}`);
    }

    let release!: () => void;
    const consumer = new Promise<void>((resolve) => { release = resolve; });
    const stuck = extension.repositories.git.run(['rev-parse', 'HEAD'], {
      cwd: root(),
      onStdout: () => consumer,
    });
    try {
      const running = () => (extension.diagnostics().git as { running: Array<{ argv: string[]; exitedMsAgo: number | null }> })
        .running.find((each) => each.argv.includes('rev-parse'));
      await waitFor(() => running()?.exitedMsAgo != null, 'git to exit while its consumer still holds the run');
      const seen = running();
      assert.ok(seen, 'the stuck run is not in the snapshot');
      assert.notEqual(seen.exitedMsAgo, null, 'git exited, and the snapshot says so while the run waits on its consumer');
    } finally {
      release();
      await stuck;
    }
    const after = (extension.diagnostics().git as { running: Array<{ argv: string[] }> }).running;
    assert.ok(!after.some((each) => each.argv.includes('rev-parse')), 'the run is gone once its consumer finishes');
  });
});
