import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-TW-013 — Search Repositories and Search Worktrees narrow their views, and clearing restores them.
 *
 * @covers REQ-TW-013
 *
 * Three repositories here rather than the requirement's twenty: what is asserted is that a
 * substring keeps exactly the matching rows and an empty query brings every one back, which
 * three show as well as twenty. The control is a query nothing matches.
 */
describe('IT-TW-013 — searching the Repositories and Worktrees views', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const input = window.showInputBox;
  const search = async (command: string, query: string): Promise<void> => {
    window.showInputBox = async () => query;
    try {
      await vscode.commands.executeCommand(command);
    } finally {
      window.showInputBox = input;
    }
  };
  after(async () => {
    await search('gongjubao.searchRepositories', '');
    await search('gongjubao.searchWorktrees', '');
  });

  it('keeps the matching repository, none for a query nothing matches, and all three when cleared', async () => {
    const extension = await api();
    await waitFor(() => extension.repositories.all.length === 3, 'all three repositories');
    const target = extension.repositories.all[1] as unknown as { root: string; identity: { label: string } };
    const shown = () => (extension.repositoriesView.getChildren() as { root: string }[]).map((each) => each.root);

    await search('gongjubao.searchRepositories', target.identity.label);
    assert.deepEqual(shown(), [target.root]);
    await search('gongjubao.searchRepositories', 'zzz-matches-nothing');
    assert.deepEqual(shown(), []);
    await search('gongjubao.searchRepositories', '');
    assert.equal(shown().length, 3);
  });

  it('keeps the repository whose worktree path matches, none for a query nothing matches, and all when cleared', async () => {
    const extension = await api();
    await extension.worktrees.refresh();
    const target = extension.repositories.all[1] as { root: string };
    const groups = () => (extension.worktrees.getChildren() as { root: string }[]).map((each) => each.root);
    const all = groups().length;
    assert.equal(all, 3, 'one group per repository before searching');

    await search('gongjubao.searchWorktrees', target.root);
    assert.deepEqual(groups(), [target.root]);
    await search('gongjubao.searchWorktrees', 'zzz-matches-nothing');
    assert.deepEqual(groups(), []);
    await search('gongjubao.searchWorktrees', '');
    assert.equal(groups().length, all);
  });
});
