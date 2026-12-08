import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, waitFor, write } from '../support/harness';
import { ALL_REPOSITORIES, scopeOf } from '../../../src/core/workspace/scope';

/**
 * IT-TW-033 — a filtered view says so.
 *
 * @covers REQ-TW-033
 *
 * The Changes and Branches pages are sent the filter state in words with their rows (`filtered`): the page tints its
 * header strip with it and gives it to a screen reader. Filter by Conflicted File and a repository scope that leaves a
 * repository out are filters; a scope over every repository is not. The Repositories view is a native tree, which
 * cannot be tinted: its search shows as the tree's message.
 */
describe('IT-TW-033 — a filtered view says so', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  it('sends the Changes page its filter in words while Filter by Conflicted File is on, and nothing after', async () => {
    const { changesPage } = await api();
    const filtered = () => changesPage.posted.at(-1)?.filtered ?? null;
    assert.equal(filtered(), null, 'unfiltered, the page is told no filter');
    await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    try {
      await waitFor(() => filtered() === 'Filtered: conflicted files only', () => `the filter in words: ${JSON.stringify(filtered())}`);
    } finally {
      await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    }
    await waitFor(() => filtered() === null, () => `no filter after it is off: ${JSON.stringify(filtered())}`);
  });

  it('says on the empty Changes page that the filter hides changes, and offers to show them', async () => {
    const { changesPage } = await api();
    write('hidden-by-filter.txt', 'changed\n');
    await waitFor(() => (changesPage.posted.at(-1)?.rows.length ?? 0) > 0, 'the change to be listed');
    await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    try {
      const empty = () => changesPage.posted.at(-1)?.empty ?? null;
      await waitFor(() => empty()?.text === 'No conflicted files. The filter hides 1 changed file.', () => `the empty page: ${JSON.stringify(empty())}`);
      assert.deepEqual(empty()?.links.map((link) => link.command), ['gongjubao.filterByConflicted']);
    } finally {
      await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    }
  });

  it('counts a scope over every repository as no filter, on Changes and Branches', async () => {
    const { changesPage, branchListTree, scope, repositories } = await api();
    scope.set(scopeOf(repositories.all.map((repository) => repository.workspacePath)));
    try {
      await waitFor(() => changesPage.posted.at(-1) !== undefined && branchListTree.posted.at(-1) !== undefined, 'both pages drawn');
      assert.deepEqual([changesPage.posted.at(-1)?.filtered, branchListTree.posted.at(-1)?.filtered], [null, null]);
    } finally {
      scope.set(ALL_REPOSITORIES);
    }
  });

  it('shows the Repositories search as the tree\'s message', async () => {
    const { repositoriesView } = await api();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInputBox;
    try {
      window.showInputBox = async () => 'zz-no-such-repository';
      await repositoriesView.search();
      assert.equal(repositoriesView.filtered(), 'Filtered: name contains zz-no-such-repository');
      window.showInputBox = async () => '';
      await repositoriesView.search();
      assert.equal(repositoriesView.filtered(), null);
    } finally {
      window.showInputBox = saved;
    }
  });
});
