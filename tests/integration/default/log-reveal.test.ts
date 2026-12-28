import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-LOG-080 — a commit from outside the Log is selected, or honestly reported as filtered out.
 *
 * @covers REQ-LOG-080
 *
 * *Show Commit Details* on a blame annotation always answered "<hash> doesn't match
 * the filters". The reveal took "not in the pages loaded so far" for "filtered out", and the Log
 * pages its history, so any commit further down, and every commit when the Log had not been
 * opened, got REQ-LOG-080's answer for a filter that was not even on. The page size is 2 here,
 * so a commit seven back is pages away.
 */
describe('IT-LOG-080 — revealing a commit pages to it, and only a filter says "doesn\'t match"', function () {
  after(giveBackViews);
  this.timeout(120_000);

  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');
  const said: string[] = [];
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.showWarningMessage;
  let target = '';

  before(async () => {
    await reset();
    for (let step = 1; step <= 8; step++) {
      write(`reveal-${step}.txt`, `${step}\n`);
      git('add', '-A');
      git('-c', 'user.name=Reveal Tester', '-c', 'user.email=reveal@example.invalid',
        'commit', '-q', '--no-gpg-sign', '-m', `reveal fixture ${step}`);
    }
    target = git('rev-parse', 'HEAD~6').trim();
    await configuration().update('initialPageSize', 2, vscode.ConfigurationTarget.Global);
    // A live page of its own, as the page's `ready` makes one. The reveal waits for a live
    // page (`pendingReveal`), and a suite that resolved the Log against its stub (IT-LOG-009,
    // IT-LOG-115) leaves the provider on that stub with no page live; the real view, still shown,
    // never posts `ready` again, so the reveal waited for good and both cases timed out.
    const extension = await api();
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: () => Promise.resolve(true),
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    });
    await extension.graph.receive({ kind: 'ready' });
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
  });

  after(async () => {
    window.showWarningMessage = saved;
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    await configuration().update('initialPageSize', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  it('selects a commit beyond the first page when no filter is on (the #48 control)', async () => {
    const extension = await api();
    said.length = 0;
    await vscode.commands.executeCommand('gongjubao.showCommitDetails', target);
    await waitFor(() => extension.graph.selectedHash === target || said.length > 0,
      'the Log to select the commit, or to say something');
    assert.deepEqual(said, [], 'nothing is said about filters when there are none');
    assert.equal(extension.graph.selectedHash, target);
    assert.ok(extension.graph.loaded > 2, `paged past the first page (loaded ${extension.graph.loaded})`);
  });

  it('offers the reset when a filter excludes the commit, and pages nothing for it', async () => {
    const extension = await api();
    await vscode.commands.executeCommand('gongjubao.filterByUser', ['nobody@example.invalid']);
    await waitFor(() => extension.graph.shown === 0, 'the author filter to empty the Log');
    said.length = 0;
    await vscode.commands.executeCommand('gongjubao.selectInLog', target);
    await waitFor(() => said.length > 0, 'the reset offer');
    assert.deepEqual(said, [`${target.slice(0, 8)} doesn't match the filters`]);
  });
});
