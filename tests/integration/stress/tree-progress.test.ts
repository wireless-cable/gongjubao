import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-LOG-130 — each tree view's load past 300 ms shows that view's progress bar (DESIGN §8.1).
 *
 * @covers REQ-LOG-130
 *
 * On the stress workspace, where all three loads can take past 300 ms (a rescan of 61
 * repositories 2.8 s, one repository's state 677 ms, the worktree lists 532 ms): every
 * `withProgress` call during each load is recorded, and the view ids it was for are read.
 *
 * The worktree lists are not slow there: as the Worktrees view runs `git worktree list` only for top-level
 * repositories, the stress workspace is one list of its 61 repositories, 21 ms.
 * That case holds each `git worktree list` 600 ms, past the 300 ms clock, as IT-LOG-130's quiet test holds `status`.
 */
describe('IT-LOG-130 — a tree view\'s load past 300 ms shows its progress bar', function () {
  this.timeout(300_000);
  const window = vscode.window as unknown as { withProgress: typeof vscode.window.withProgress };
  let saved: typeof vscode.window.withProgress;
  const seen: string[] = [];

  beforeEach(() => {
    saved = window.withProgress;
    seen.length = 0;
    window.withProgress = ((options: vscode.ProgressOptions, task: Parameters<typeof vscode.window.withProgress>[1]) => {
      const location = options.location as { viewId?: string };
      if (typeof location === 'object' && location.viewId) seen.push(location.viewId);
      return saved(options, task);
    }) as typeof vscode.window.withProgress;
  });
  afterEach(() => { window.withProgress = saved; });

  it('a rescan: the Repositories and Changes views', async () => {
    const { repositories } = await api() as unknown as { repositories: { rescan(): Promise<void> } };
    await repositories.rescan();
    // The Worktrees view may reload on the same publish (worktreesCouldHaveChanged), with its own bar.
    for (const view of ['gongjubao.repositories', 'gongjubao.changes']) assert.ok(seen.includes(view), `${view} in ${JSON.stringify(seen)}`);
  });

  it('one repository\'s state: the Repositories and Changes views', async () => {
    const { repositories } = await api() as unknown as { repositories: { all: readonly { root: string }[]; refresh(root: string): Promise<void> } };
    // The largest repository: the enclosing one, with 91 573 directories in its tree.
    await repositories.refresh(repositories.all.map((each) => each.root).sort((a, b) => a.length - b.length)[0] as string);
    // The Worktrees view may reload on the same publish (worktreesCouldHaveChanged), with its own bar.
    for (const view of ['gongjubao.repositories', 'gongjubao.changes']) assert.ok(seen.includes(view), `${view} in ${JSON.stringify(seen)}`);
  });

  it('the worktree lists: the Worktrees view', async () => {
    const { worktrees, repositories } = await api() as unknown as { worktrees: { refresh(): Promise<void> }; repositories: { git: unknown } };
    type Call = (args: readonly string[], ...rest: unknown[]) => Promise<unknown>;
    const executor = repositories.git as { text: Call };
    const { text } = executor;
    executor.text = async (args, ...rest) => {
      if (args.includes('worktree')) {
        const from = performance.now();
        await waitFor(() => performance.now() - from > 600, 'a slow git worktree list', 5_000);
      }
      return text.call(executor, args, ...rest);
    };
    try {
      await worktrees.refresh();
    } finally {
      executor.text = text;
    }
    assert.ok(seen.includes('gongjubao.worktrees'), JSON.stringify(seen));
  });
});
