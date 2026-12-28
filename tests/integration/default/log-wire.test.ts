import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { unpackEdges } from '../../../src/core/log/order';
import { api, git, gitWithEnv, reset, giveBackViews, showStub } from '../support/harness';

/**
 * IT-PERF-117 — the Log's page under many open branches is posted without the segments the row above implies.
 *
 * @covers REQ-LOG-001
 *
 * Under N open branches every row of a page carried N pass-through segments, so a show of the Log posted
 * O(rows x branches): 26 MB per page, three pages per show, under the 400 feature branches of the #186 soak. Here 40
 * branches, each one commit newer than main and forked off one of 80 main commits, so their lines pass the main rows.
 */
describe('IT-PERF-117 — a Log page under open branches, without the implied segments', function () {
  after(giveBackViews);
  this.timeout(120_000);

  const BRANCHES = 40;
  const MAIN = 80;
  const names = Array.from({ length: BRANCHES }, (_, b) => `wire186/b${String(b).padStart(2, '0')}`);

  /** A webview that records what the extension posts to it. */
  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    return {
      posted,
      view: {
        visible: true,
        webview: {
          options: {}, html: '', cspSource: 'self',
          asWebviewUri: (uri: vscode.Uri) => uri,
          onDidReceiveMessage: () => ({ dispose: () => undefined }),
          postMessage: (message: Record<string, unknown>) => { posted.push(message); return Promise.resolve(true); },
        },
        onDidChangeVisibility: new vscode.EventEmitter<void>().event,
        onDidDispose: new vscode.EventEmitter<void>().event,
        show: () => undefined,
      },
    };
  };

  before(async () => {
    await reset();
    const tree = git('rev-parse', 'HEAD^{tree}').trim();
    const main: string[] = [];
    for (let i = 0; i < MAIN; i++) {
      const at = `${1767225600 + i * 60} +0000`;
      main.push(gitWithEnv({ GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at },
        'commit-tree', tree, '-p', main[i - 1] ?? 'HEAD', '-m', `wire main ${i}`).trim());
    }
    git('update-ref', 'HEAD', main[MAIN - 1]!);
    names.forEach((name, b) => {
      const at = `${1767225600 + (MAIN + b) * 60} +0000`;
      const tip = gitWithEnv({ GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at },
        'commit-tree', tree, '-p', main[b]!, '-m', `wire branch ${b}`).trim();
      git('update-ref', `refs/heads/${name}`, tip);
    });
    await (await api()).repositories.rescan();
  });

  after(async () => {
    // IT-BRN-030 counts branches: none of these may outlive the suite.
    for (const name of names) git('update-ref', '-d', `refs/heads/${name}`);
    await reset();
  });

  it('posts O(rows) segments, and the page puts back every one', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view as unknown as vscode.WebviewView);
    await extension.graph.reload();

    const graph = stub.posted.filter((message) => message.kind === 'graph').at(-1) as
      { rows: { hash: string; edges: readonly unknown[]; implied?: true }[] } | undefined;
    assert.ok(graph, 'the reload posted no graph');
    const unpacked = unpackEdges(graph.rows as never) as { edges: readonly unknown[] }[];
    const sent = graph.rows.reduce((sum, row) => sum + row.edges.length, 0);
    const drawn = unpacked.reduce((sum, row) => sum + row.edges.length, 0);
    // The control: the page is the shape this is about, the branches' lines passing the main rows.
    assert.ok(graph.rows.length >= MAIN + BRANCHES, `the page has ${graph.rows.length} rows`);
    assert.ok(drawn > 10 * graph.rows.length, `the page draws ${drawn} segments over ${graph.rows.length} rows`);
    // Before #186's fix every one of them was posted.
    assert.ok(sent < 3 * graph.rows.length,
      `the page was posted with ${sent} segments for ${graph.rows.length} rows (${drawn} drawn)`);
  });

  it('paints the cached page on show as it was packed at load, not packed again', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view as unknown as vscode.WebviewView);
    await extension.graph.reload();
    const loaded = stub.posted.filter((message) => message.kind === 'graph').at(-1) as { rows: unknown[] } | undefined;
    // The control: the load posted a packed page, so a second packing would have something to do.
    assert.ok(loaded && (loaded.rows as { implied?: true }[]).some((row) => row.implied), 'the load posted no packed page');
    stub.posted.length = 0;
    // A show: the page's `ready` paints the cached page (REQ-LOG-120), then reloads.
    await extension.graph.receive({ kind: 'ready' });
    const cached = stub.posted.find((message) => message.kind === 'graph') as { rows: unknown[] } | undefined;
    assert.ok(cached, 'the show painted no cached page');
    // The page is kept packed: unpacked, it had to be packed again on every show.
    assert.equal(cached.rows, loaded.rows, 'the cached page was packed again on show');
  });
});
