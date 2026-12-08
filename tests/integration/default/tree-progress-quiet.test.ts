import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, write, fileRows } from '../support/harness';

/**
 * IT-LOG-130 — a refresh nobody asked for shows no progress bar; one the user started does.
 *
 * @covers REQ-LOG-130
 *
 * The rule: progress shows only for work the user started. The working tree's watcher refreshes
 * the state unasked, so the Repositories and Changes views' bars stay off; a refresh the user waits on (an operation's
 * own) and a branch switch keep them. Every git `status`, and the switch, is held 600 ms here, past the
 * 300 ms clock, so a bar would show if it were asked for; `withProgress` is recorded.
 */
describe('IT-LOG-130 — background refreshes show no progress bar', function () {
  this.timeout(60_000);
  const window = vscode.window as unknown as { withProgress: typeof vscode.window.withProgress };
  const STATE = ['gongjubao.repositories', 'gongjubao.changes'];
  let saved: typeof vscode.window.withProgress;
  let restoreGit: (() => void) | undefined;
  const seen: string[] = [];

  beforeEach(async () => {
    await reset();
    const { repositories } = await api();
    // The real executor: every `status`, and the switch itself, waits 600 ms first.
    type Call = (args: readonly string[], ...rest: unknown[]) => Promise<unknown>;
    const executor = repositories.git as unknown as { records: Call; run: Call };
    const { records, run } = executor;
    const slow = async (args: readonly string[], words: readonly string[]) => {
      if (!words.some((word) => args.includes(word))) return;
      const from = performance.now();
      await waitFor(() => performance.now() - from > 600, 'a slow git', 5_000);
    };
    executor.records = async (args, ...rest) => { await slow(args, ['status']); return records.call(executor, args, ...rest); };
    executor.run = async (args, ...rest) => { await slow(args, ['switch', 'checkout']); return run.call(executor, args, ...rest); };
    restoreGit = () => { executor.records = records; executor.run = run; };
    saved = window.withProgress;
    seen.length = 0;
    window.withProgress = ((options: vscode.ProgressOptions, task: Parameters<typeof vscode.window.withProgress>[1]) => {
      const location = options.location as { viewId?: string };
      if (typeof location === 'object' && location.viewId) seen.push(location.viewId);
      return saved(options, task);
    }) as typeof vscode.window.withProgress;
  });
  afterEach(async () => {
    window.withProgress = saved;
    restoreGit?.();
    restoreGit = undefined;
    await reset();
  });

  it('the watcher\'s refresh after an edit outside VS Code: no bar', async () => {
    const extension = await api();
    write('quiet-refresh.txt', 'changed outside\n');
    await waitFor(() => fileRows(extension.changes).some((row) => row.path?.endsWith('quiet-refresh.txt')), 'the watcher\'s refresh', 30_000);
    assert.deepEqual(seen.filter((view) => STATE.includes(view)), [], 'a bar for a refresh nobody asked for');
  });

  it('a refresh the user waits on, and a branch switch: both views\' bars', async () => {
    const { repositories } = await api() as unknown as { repositories: { refresh(path: string): Promise<void> } };
    await repositories.refresh(root());
    for (const view of STATE) assert.ok(seen.includes(view), `${view} after a user's refresh: ${JSON.stringify(seen)}`);
    seen.length = 0;
    const home = git('branch', '--show-current').trim();
    git('branch', 'it-log-130-quiet');
    try {
      await vscode.commands.executeCommand('gongjubao.checkoutBranch', { name: 'it-log-130-quiet', kind: 'localBranch' });
      await waitFor(() => git('branch', '--show-current').trim() === 'it-log-130-quiet', 'the switch');
      for (const view of STATE) assert.ok(seen.includes(view), `${view} during the switch: ${JSON.stringify(seen)}`);
    } finally {
      git('checkout', '-q', home);
      git('branch', '-D', 'it-log-130-quiet');
    }
  });
});
