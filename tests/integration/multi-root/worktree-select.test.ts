import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-LOG-106 — a worktree of another repository: the Changes switch at once, the Log keeps its rows
 * until the other repository's first page.
 *
 * @covers REQ-LOG-106
 *
 * The case the one-repository workspaces cannot show: scoped to `app`, the row of a linked worktree of `sdk` is selected as a click
 * selects it. The scope is a real change of repository, so the Log does reload; what is required
 * is that it shows what it had until the new page is ready, and that the Changes do not blank.
 */
describe('IT-LOG-106 — selecting a worktree of another repository', function () {
  after(giveBackViews);
  this.timeout(60_000);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  let away = '';
  let app = '';
  let sdk = '';
  let resolved: { visible: boolean } | undefined;

  before(async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'all three repositories to be discovered');
    const at = (name: string) => repositories.all.find((repository) => repository.root.endsWith(`/${name}`))!.root;
    app = at('app');
    sdk = at('sdk');
    away = mkdtempSync(join(tmpdir(), 'it-log-106-multi-'));
    git(sdk, 'worktree', 'add', '-q', '--detach', join(away, 'linked'), 'HEAD');
    writeFileSync(join(app, 'it-log-106-app.txt'), 'app\n');
    writeFileSync(join(sdk, 'it-log-106-sdk.txt'), 'sdk\n');
  });
  after(async () => {
    if (resolved) resolved.visible = false;
    (await api()).scope.clear();
    try { git(sdk, 'worktree', 'remove', '--force', join(away, 'linked')); } catch { /* gone */ }
    git(sdk, 'worktree', 'prune');
    rmSync(join(app, 'it-log-106-app.txt'), { force: true });
    rmSync(join(sdk, 'it-log-106-sdk.txt'), { force: true });
    rmSync(away, { recursive: true, force: true });
  });

  it('the Changes show the other repository\'s change from the first redraw, and the Log no page before its own', async () => {
    const extension = await api();
    await extension.repositories.rescan();
    const files = (nodes: readonly unknown[]): string[] => (nodes as { kind?: string; label?: string; children?: unknown[] }[])
      .flatMap((node) => node.kind === 'file' ? [String(node.label)] : files(node.children ?? []));
    await waitFor(() => ['it-log-106-app.txt', 'it-log-106-sdk.txt'].every((name) => files(extension.changes.getChildren()).includes(name)),
      'both changes to be listed');

    const posted: { at: number; kind: string; hashes: string[] }[] = [];
    const view = {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: { kind: string; rows?: { hash?: string }[] }) => {
          posted.push({ at: performance.now(), kind: message.kind, hashes: (message.rows ?? []).map((row) => String(row.hash)) });
          return Promise.resolve(true);
        },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    resolved = view;
    showStub(extension.graph, view);
    await extension.graph.receive({ kind: 'ready' });

    await extension.worktrees.refresh();
    const groups = extension.worktrees.getChildren() as { root: string }[];
    const rowsOf = (root: string) => extension.worktrees.getChildren(groups.find((group) => group.root === root)) as { path: string }[];
    const appMain = rowsOf(app).find((row) => row.path === app);
    const sdkLinked = rowsOf(sdk).find((row) => row.path.includes('it-log-106-multi-'));
    assert.ok(appMain && sdkLinked, `the two rows: ${JSON.stringify(groups.map((group) => [group.root, rowsOf(group.root).map((row) => row.path)]))}`);

    // Scoped to `app`, its page drawn.
    const appHashes = git(app, 'rev-list', '--all').trim().split('\n');
    const sdkHashes = git(sdk, 'rev-list', '--all').trim().split('\n');
    await extension.worktreesTree.reveal(appMain, { select: true, focus: false });
    await waitFor(() => files(extension.changes.getChildren()).join() === 'it-log-106-app.txt', 'the Changes scoped to app');
    await waitFor(() => posted.some((each) => each.kind === 'graph' && each.hashes.length > 0 && each.hashes.every((hash) => appHashes.includes(hash))),
      'app\'s page');

    // Then the worktree of `sdk`.
    const from = posted.length;
    const listed: string[][] = [];
    const redraws = extension.changes.onDidChangeTreeData(() => listed.push(files(extension.changes.getChildren())));
    const t0 = performance.now();
    try {
      await extension.worktreesTree.reveal(sdkLinked, { select: true, focus: false });
      await waitFor(() => posted.slice(from).some((each) => each.kind === 'graph'), 'the Log\'s next page', 20_000);
    } finally {
      redraws.dispose();
    }
    const after = posted.slice(from);
    const page = after.findIndex((each) => each.kind === 'graph');
    // The Changes: a redraw happened, and from the first one on it is sdk's change, never empty.
    assert.ok(listed.length > 0, 'the scope did not redraw the Changes');
    assert.deepEqual(listed, listed.map(() => ['it-log-106-sdk.txt']), `the Changes did not switch at once: ${JSON.stringify(listed)}`);
    // The Log: the first page after the selection is sdk's, whole, and nothing before it replaced the rows.
    assert.ok(after[page]!.hashes.length > 0 && after[page]!.hashes.every((hash) => sdkHashes.includes(hash)),
      `the first page after the selection is not sdk's: ${after[page]!.hashes.length} rows`);
    assert.deepEqual(after.slice(0, page).filter((each) => each.kind === 'appendGraph' || each.kind === 'graph').map((each) => each.kind), [],
      'a page reached the Log before sdk\'s');
    console.log(`IT-LOG-106 another repository: ${after.slice(0, page + 1).map((each) => `+${(each.at - t0).toFixed(0)}ms ${each.kind}${each.kind === 'graph' ? `(${each.hashes.length})` : ''}`).join(', ')}`);
  });
});
