import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-LOG-134 — the compact graph's setting, command and toolbar toggle, in the extension host.
 *
 * @covers REQ-LOG-134
 *
 * What the graph draws is UT-LOG-134's and E2E-LOG-134's; this is the plumbing a user reaches it by: the setting on by
 * default, Log: Toggle Compact Graph flipping it and telling the page, and the page's own toggle writing it.
 */
describe('IT-LOG-134 — Log: Toggle Compact Graph and the Compact toggle write gongjubao.log.compactGraph', function () {
  after(giveBackViews);
  this.timeout(60_000);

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
  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');
  const compactSent = (posted: Record<string, unknown>[]) => posted.filter((message) => message.kind === 'settings')
    .map((message) => (message.settings as { compactGraph: boolean }).compactGraph);

  before(reset);
  after(async () => {
    await configuration().update('compactGraph', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  it('is on by default, and the command turns it off and on again, telling the page each time', async () => {
    assert.equal(configuration().inspect<boolean>('compactGraph')?.defaultValue, true);
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);
    await extension.graph.reload();
    assert.equal(await vscode.commands.executeCommand('gongjubao.toggleCompactGraph'), false);
    assert.equal(configuration().get('compactGraph'), false);
    assert.equal(await vscode.commands.executeCommand('gongjubao.toggleCompactGraph'), true);
    assert.equal(configuration().get('compactGraph'), true);
    assert.deepEqual(compactSent(stub.posted).slice(-2), [false, true]);
  });

  it('takes the page\'s Compact toggle, a boolean only', async () => {
    const extension = await api();
    await extension.graph.receive({ kind: 'setSetting', name: 'compactGraph', value: false });
    assert.equal(configuration().get('compactGraph'), false);
    await extension.graph.receive({ kind: 'setSetting', name: 'compactGraph', value: 'off' });
    assert.equal(configuration().get('compactGraph'), false, 'a string was written');
    await extension.graph.receive({ kind: 'setSetting', name: 'compactGraph', value: true });
    assert.equal(configuration().get('compactGraph'), true);
  });
});

/**
 * IT-LOG-139 — *Show N more…* of a bundle's menu: the page's list of commits as a Quick Pick, the chosen one selected.
 *
 * @covers REQ-LOG-139
 *
 * The drawn menu and the bundle are E2E-LOG-139's; this is the host half: only commit hashes from the page are listed,
 * and the one chosen is gone to as an arrow's click goes (`goToRevision`).
 */
describe('IT-LOG-139 — a bundle\'s Show N more… lists its commits in a Quick Pick and goes to the one chosen', function () {
  after(giveBackViews);
  this.timeout(60_000);

  before(reset);
  after(reset);

  it('drops what is not a commit hash, and selects the item chosen', async () => {
    const extension = await api();
    const posted: Record<string, unknown>[] = [];
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Record<string, unknown>) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    });
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'bundle pick first');
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'bundle pick second');
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the rows');
    const graph = posted.filter((message) => message.kind === 'graph').at(-1) as { rows: { hash: string }[] } | undefined;
    const [first, second] = (graph?.rows ?? []).map((row) => row.hash);
    assert.ok(first && second, 'the control: two commits loaded');
    assert.notEqual(git('rev-parse', 'HEAD').trim(), second, 'the control: HEAD is not the item expected');
    // The first entry is a revision expression for the first commit, not a hash: dropped, the first item is `second`.
    const picking = extension.graph.receive({ kind: 'pickRevision', revisions: [
      { hash: 'HEAD', subject: 'not a hash' }, { hash: second, subject: 'second' }, { hash: first, subject: 'first' },
    ] });
    // Accepted once the Quick Pick is open: until then the command has nothing to accept.
    await waitFor(async () => {
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      return posted.some((message) => message.kind === 'selection');
    }, 'nothing was selected from the Quick Pick');
    await picking;
    const selected = posted.filter((message) => message.kind === 'selection').map((message) => message.hash);
    assert.deepEqual(selected, [second]);
  });
});
