import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, write, giveBackViews, showStub } from '../support/harness';

/**
 * IT-SYN-014 — the Log does not show the snapshot a Pull All Repositories run holds.
 *
 * @covers REQ-SYN-014
 *
 * A pull-with-rebase run keeps the uncommitted changes of each repository as a `git stash create`
 * snapshot held by `refs/gongjubao/run/<ms>-<n>`, while it runs or stays stopped. `--all` walks that ref, so the
 * snapshot and its index commit were rows of the Log. The fixture makes the ref as the run does. The control is git's
 * own `--all`, which lists both commits; the oracle is `--all` with the ref excluded. With
 * `gongjubao.log.showAgentCheckpoints` on, the snapshot stays hidden: it is no agent checkpoint.
 */
describe('IT-SYN-014 — the Log does not show the snapshot a Pull All Repositories run holds', function () {
  after(giveBackViews);
  this.timeout(60_000);

  const RUN_REF = 'refs/gongjubao/run/1700000000000-1';
  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');

  /** A webview that records what the extension posts to it. */
  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    return {
      posted,
      view: {
        visible: true,
        webview: {
          options: {},
          html: '',
          cspSource: 'self',
          asWebviewUri: (uri: vscode.Uri) => uri,
          onDidReceiveMessage: () => ({ dispose: () => undefined }),
          postMessage: (message: Record<string, unknown>) => {
            posted.push(message);
            return Promise.resolve(true);
          },
        },
        onDidChangeVisibility: new vscode.EventEmitter<void>().event,
        onDidDispose: new vscode.EventEmitter<void>().event,
        show: () => undefined,
      },
    };
  };

  /** The hashes of the rows on screen: the last `graph` and the `appendGraph` slices after it. */
  const rowsOf = (posted: readonly Record<string, unknown>[]): string[] => {
    const start = posted.map((message) => message.kind).lastIndexOf('graph');
    if (start < 0) return [];
    return posted.slice(start)
      .filter((message) => message.kind === 'graph' || message.kind === 'appendGraph')
      .flatMap((message) => (message.rows as { hash: string }[]).map((row) => row.hash));
  };
  const log = (...args: string[]) => git('log', '--date-order', '--format=%H', ...args).split('\n').filter(Boolean);

  let snapshot = '';

  beforeEach(async () => {
    await reset();
    const file = git('ls-files').split('\n')[0] as string;
    write(file, 'work in progress\n');
    snapshot = git('stash', 'create').trim();
    git('update-ref', RUN_REF, snapshot);
    git('checkout', '-q', '--', file);
    // The control on the fixture: git's own `--all` walks the snapshot and its index commit.
    const all = log('--all');
    assert.ok(all.includes(snapshot) && all.includes(git('rev-parse', `${snapshot}^2`).trim()), 'the fixture: --all walks the run ref');
  });

  afterEach(async () => {
    await configuration().update('showAgentCheckpoints', undefined, vscode.ConfigurationTarget.Global);
    git('update-ref', '-d', RUN_REF);
    await reset();
  });

  for (const showAgentCheckpoints of [false, true]) {
    it(`leaves out the snapshot and its index commit, with showAgentCheckpoints ${showAgentCheckpoints ? 'on' : 'off'}`, async () => {
      if (showAgentCheckpoints) await configuration().update('showAgentCheckpoints', true, vscode.ConfigurationTarget.Global);
      const extension = await api();
      const stub = stubView();
      showStub(extension.graph, stub.view);
      await extension.graph.reload();
      const expected = log('--exclude=refs/gongjubao/run/*', '--all');
      assert.ok(!expected.includes(snapshot), 'the oracle leaves the snapshot out');
      await waitFor(() => rowsOf(stub.posted).length > 0, 'the Log to draw');
      assert.deepEqual(rowsOf(stub.posted), expected);
    });
  }
});
