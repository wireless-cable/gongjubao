import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, gitWithEnv, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-LOG-138 — a filter removed keeps the selected commit selected, paged to when it is further down.
 *
 * @covers REQ-LOG-138
 *
 * Filter, select a commit, remove the filter, and the Log showed its first page with the selection
 * nowhere in view. The page size is 2 and the commit is seven back, so the unfiltered Log has to page to it. Each way a
 * filter goes away is a case: the text field emptied, the chip closed, Reset, the author picker left with nothing, one
 * of two date bounds removed. What is read is what the host posts to a stub page: after the reload, a `selection` of
 * the commit, marked `keep`.
 */
describe('IT-LOG-138 — a filter removed keeps the selected commit', function () {
  after(giveBackViews);
  this.timeout(120_000);

  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');
  const sent: Array<{ kind: string; hash?: string | null; keep?: boolean }> = [];
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.showWarningMessage;
  const said: string[] = [];
  let target = '';

  before(async () => {
    await reset();
    for (let step = 1; step <= 8; step++) {
      write(`keep-${step}.txt`, `${step}\n`);
      git('add', '-A');
      // A day each in January 2020, so a date range can pick out the target (step 2) alone.
      const date = `2020-01-0${step}T12:00:00Z`;
      gitWithEnv({ GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, '-c', 'user.name=Keep Tester', '-c', `user.email=keep${step === 2 ? '-target' : ''}@example.invalid`,
        'commit', '-q', '--no-gpg-sign', '-m', step === 2 ? 'keep fixture target' : `keep fixture ${step}`);
    }
    target = git('rev-parse', 'HEAD~6').trim();
    await configuration().update('initialPageSize', 2, vscode.ConfigurationTarget.Global);
    const extension = await api();
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: { kind: string }) => { sent.push(message); return Promise.resolve(true); },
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

  /** Filter to the target by its subject, select it, then run `remove`; the selections posted after it. */
  async function filterSelectRemove(remove: () => Thenable<unknown>, filter?: () => Thenable<unknown>): Promise<typeof sent> {
    const extension = await api();
    await (filter ?? (() => extension.graph.receive({ kind: 'setFilterText', text: 'keep fixture target', regex: false, matchCase: false })))();
    await waitFor(() => extension.graph.shown === 1, 'the filter to leave one commit');
    await extension.graph.receive({ kind: 'select', hashes: [target] });
    assert.equal(extension.graph.selectedHash, target);
    sent.length = 0;
    said.length = 0;
    await remove();
    await waitFor(() => sent.some((message) => message.kind === 'selection'), 'a selection after the filter went');
    assert.ok(extension.graph.loaded > 2, `paged past the first page (loaded ${extension.graph.loaded})`);
    assert.deepEqual(said, [], 'nothing is said');
    return sent.filter((message) => message.kind === 'selection');
  }

  const kept = (selections: typeof sent) => assert.deepEqual(selections, [{ kind: 'selection', hash: target, keep: true }]);

  it('keeps it when the text field is emptied', async () => {
    const extension = await api();
    kept(await filterSelectRemove(() => extension.graph.receive({ kind: 'setFilterText', text: '', regex: false, matchCase: false })));
  });

  it('keeps it when the text filter\'s chip is closed', async () => {
    const extension = await api();
    kept(await filterSelectRemove(() => extension.graph.receive({ kind: 'removeFilter', dimension: 'text' })));
  });

  it('keeps it when the filters are reset', async () => {
    const extension = await api();
    kept(await filterSelectRemove(() => extension.graph.receive({ kind: 'resetFilters' })));
  });

  it('keeps it when the author filter is turned off', async () => {
    kept(await filterSelectRemove(
      () => vscode.commands.executeCommand('gongjubao.filterByUser', []),
      () => vscode.commands.executeCommand('gongjubao.filterByUser', ['keep-target@example.invalid'])));
  });

  it('keeps it when one of two date bounds is removed', async () => {
    // Since 2 January stays: the target is the oldest of the commits it lists, past the first page.
    kept(await filterSelectRemove(
      () => vscode.commands.executeCommand('gongjubao.filterByDate', { since: '2020-01-02T00:00:00Z' }),
      () => vscode.commands.executeCommand('gongjubao.filterByDate', { since: '2020-01-02T00:00:00Z', until: '2020-01-02T23:59:59Z' })));
  });

  it('a filter added that leaves the commit out pages nothing and says nothing (the control)', async () => {
    const extension = await api();
    await extension.graph.receive({ kind: 'select', hashes: [target] });
    sent.length = 0;
    said.length = 0;
    await vscode.commands.executeCommand('gongjubao.filterByUser', ['nobody@example.invalid']);
    await waitFor(() => extension.graph.shown === 0, 'the author filter to empty the Log');
    assert.deepEqual(sent.filter((message) => message.kind === 'selection'), []);
    assert.deepEqual(said, []);
    await extension.graph.receive({ kind: 'resetFilters' });
  });
});
