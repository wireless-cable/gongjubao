import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-SET-011 — a Log setting changed in the Settings editor reaches the open Log.
 *
 * @covers REQ-SET-011
 *
 * The Log sent its settings only when it reloaded, so a change waited for Refresh Log. A setting the page draws from
 * (`showTagNames`, REQ-SET-011's acceptance) is sent at once; one the host lays the rows out by (`collapseLinearBranches`) reloads.
 */
describe('IT-SET-011 — a change to gongjubao.log.* reaches the open Log without a reload', function () {
  after(giveBackViews);
  this.timeout(60_000);
  type Posted = Record<string, unknown> & { kind: string };
  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');
  const posted: Posted[] = [];
  const sent = <T>(name: string): T[] => posted.filter((message) => message.kind === 'settings')
    .map((message) => (message.settings as Record<string, T>)[name] as T);

  before(async () => {
    await reset();
    const extension = await api();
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
  });
  after(async () => {
    await configuration().update('showTagNames', undefined, vscode.ConfigurationTarget.Global);
    await configuration().update('collapseLinearBranches', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  it('sends Tag Names turned off to the page', async () => {
    assert.equal(sent<boolean>('showTagNames').at(-1), true, 'the control: on before the change');
    await configuration().update('showTagNames', false, vscode.ConfigurationTarget.Global);
    await waitFor(() => sent<boolean>('showTagNames').at(-1) === false, 'the page was not told showTagNames is off');
  });

  it('lays the rows out again when Collapse Linear Branches changes', async () => {
    const pages = posted.filter((message) => message.kind === 'graph').length;
    await configuration().update('collapseLinearBranches', true, vscode.ConfigurationTarget.Global);
    await waitFor(() => sent<boolean>('collapseLinearBranches').at(-1) === true, 'the page was not told collapseLinearBranches is on');
    await waitFor(() => posted.filter((message) => message.kind === 'graph').length > pages, 'no new page after collapseLinearBranches');
  });
});

/**
 * IT-TW-005 — with one repository the Log names none. The multi-root half is in `multi-root/`.
 *
 * @covers REQ-TW-005
 */
describe('IT-TW-005 — one repository: the Log\'s rows carry no repository name', function () {
  after(giveBackViews);
  this.timeout(60_000);
  before(reset);

  it('sends no repositories and no row a root', async () => {
    const extension = await api();
    assert.equal(extension.repositories.all.length, 1, 'the control: this label has one repository');
    const posted: Array<Record<string, unknown>> = [];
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
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the first page');
    const settings = posted.filter((message) => message.kind === 'settings').at(-1)!.settings as { repositories: unknown[] };
    assert.deepEqual(settings.repositories, []);
    const rows = posted.filter((message) => message.kind === 'graph').flatMap((message) => message.rows as Array<{ root?: number }>);
    assert.ok(rows.length > 0, 'the control: no rows');
    assert.ok(rows.every((row) => row.root === undefined), 'a row carries a repository');
  });
});
