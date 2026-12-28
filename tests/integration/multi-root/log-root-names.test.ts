import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import { api, waitFor, giveBackViews, showStub } from '../support/harness';

/** Whether the repository at `root` has the commit. */
const has = (root: string, hash: string): boolean => {
  try {
    execFileSync('git', ['cat-file', '-e', `${hash}^{commit}`], { cwd: root, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
    return true;
  } catch {
    return false;
  }
};

/**
 * IT-TW-005 — with more than one repository, every Log row names its repository.
 *
 * @covers REQ-TW-005
 *
 * `log.showRootNames` is gone: the names are there whenever the workspace has more than one repository. The host sends
 * the repositories once, with the Repositories view's labels and colour slots, and each row the index of its own; git
 * is asked which repository holds each row's commit.
 */
describe('IT-TW-005 — three repositories: each Log row carries its repository', function () {
  after(giveBackViews);
  this.timeout(60_000);

  it('sends the three repositories, named and in three colours, and each row its own', async () => {
    const extension = await api();
    extension.scope.clear();
    await waitFor(() => extension.repositories.all.length === 3, 'three repositories');
    type Posted = Record<string, unknown> & { kind: string };
    const posted: Posted[] = [];
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Posted) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    });
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the first page');

    const { repositories } = posted.filter((message) => message.kind === 'settings').at(-1)!.settings as
      { repositories: Array<{ root: string; label: string; slot: number }> };
    assert.deepEqual(repositories.map(({ root }) => root), extension.repositories.all.map(({ root }) => root));
    // Each folder is a repository of its own name (app, sdk, docs), so the shortest label is that name.
    assert.deepEqual(repositories.map(({ label }) => label), repositories.map(({ root }) => root.split('/').at(-1)));
    assert.equal(new Set(repositories.map((repository) => repository.slot)).size, 3, 'two repositories share a colour');

    const rows = posted.filter((message) => message.kind === 'graph').at(-1)!.rows as Array<{ hash: string; root?: number }>;
    assert.ok(rows.length > 0, 'the control: no rows');
    const named = new Set<number>();
    for (const row of rows) {
      assert.ok(row.root !== undefined, `${row.hash.slice(0, 8)} carries no repository`);
      named.add(row.root);
      // The commit is in the repository named, and in no other one.
      const holders = repositories.filter(({ root }) => has(root, row.hash)).map(({ root }) => root);
      assert.deepEqual(holders, [repositories[row.root]!.root], `${row.hash.slice(0, 8)} named as ${repositories[row.root]!.label}`);
    }
    assert.equal(named.size, 3, `rows from ${named.size} repositories, not three`);
  });
});
