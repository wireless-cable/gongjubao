import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-LOG-122 — incoming commits are marked, redrawn by a fetch, and filled once pulled.
 *
 * @covers REQ-LOG-122
 *
 * `incoming-demo` is pushed with one commit more than the local branch keeps, so its upstream
 * has one commit it lacks. The remote then gains another behind the local repository's back,
 * which only a fetch can bring — the acceptance's "after a fetch".
 */
describe('IT-LOG-122 — commits the upstream has and the branch has not are drawn as incoming', function () {
  after(giveBackViews);
  this.timeout(60_000);
  const BRANCH = 'incoming-demo';
  const remote = (...args: string[]) => git('--git-dir', `${root()}-remote.git`, ...args);
  type Posted = Record<string, unknown> & { kind: string };
  type Row = { hash: string; incoming?: string };

  beforeEach(async () => reset());
  afterEach(async () => {
    git('checkout', '-q', '--force', 'main');
    for (const run of [() => git('branch', '-D', BRANCH), () => remote('branch', '-D', BRANCH), () => remote('update-ref', '-d', 'refs/heads/tmp-incoming'),
      () => git('update-ref', '-d', `refs/remotes/origin/${BRANCH}`)]) {
      try {
        run();
      } catch {
        // Not there.
      }
    }
    await reset();
  });

  it('marks the upstream-only commit, adds the one a fetch brings, and fills both after the pull', async () => {
    git('checkout', '-q', '-b', BRANCH);
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'incoming base');
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'incoming ahead');
    git('push', '-q', '-u', 'origin', BRANCH);
    const ahead = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    git('branch', '-f', BRANCH, `${BRANCH}~1`);
    const base = git('rev-parse', BRANCH).trim();

    const extension = await api();
    await extension.repositories.rescan();
    const posted: Posted[] = [];
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: unknown) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Posted) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      onDidDispose: () => ({ dispose: () => undefined }),
      show: () => undefined,
    });
    await extension.graph.receive({ kind: 'ready' });
    const rows = (): Row[] => (posted.filter((message) => message.kind === 'graph').at(-1) as unknown as { rows: Row[] } | undefined)?.rows ?? [];
    const row = (hash: string) => rows().find((each) => each.hash === hash);

    await waitFor(() => row(ahead)?.incoming === `origin/${BRANCH}`, 'the upstream-only commit to be marked incoming');
    assert.equal(row(base)?.incoming, undefined, 'the control: a commit the branch has is not incoming');

    // The remote moves on without this repository knowing: an object sent under another name,
    // then the branch pointed at it there.
    const second = git('commit-tree', `${ahead}^{tree}`, '-p', ahead, '-m', 'incoming after a fetch').trim();
    git('push', '-q', 'origin', `${second}:refs/heads/tmp-incoming`);
    remote('update-ref', `refs/heads/${BRANCH}`, second);
    assert.notEqual(git('rev-parse', `origin/${BRANCH}`).trim(), second, 'the control: nothing local knows yet');

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    window.showInformationMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.fetch');
    } finally {
      window.showInformationMessage = saved;
    }
    await waitFor(() => row(second)?.incoming === `origin/${BRANCH}`, 'the fetched commit to be drawn incoming without a reload');

    git('branch', '-f', BRANCH, `origin/${BRANCH}`);
    await extension.repositories.rescan();
    await waitFor(() => row(second) !== undefined && row(second)?.incoming === undefined && row(ahead)?.incoming === undefined,
      'both to be ordinary commits once the branch has them');
  });
});
