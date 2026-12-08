import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset } from '../support/harness';

/**
 * IT-LOG-134 — the compact graph's setting, command and toolbar toggle, in the extension host.
 *
 * @covers REQ-LOG-134
 *
 * What the graph draws is UT-LOG-134's and E2E-LOG-134's; this is the plumbing a user reaches it by: the setting on by
 * default, Log: Toggle Compact Graph flipping it and telling the page, and the page's own toggle writing it.
 */
describe('IT-LOG-134 — Log: Toggle Compact Graph and the Compact toggle write gongjubao.log.compactGraph', function () {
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
    extension.graph.resolveWebviewView(stub.view);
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
