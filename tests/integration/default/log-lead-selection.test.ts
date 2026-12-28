import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, giveBackViews, openLog, reset } from '../support/harness';

/**
 * IT-LOG-081 — the commit clicked in the Log is the one its commands act on.
 *
 * @covers REQ-LOG-081
 *
 * Without the fix a row click set the view's selection
 * list but not its lead commit, which only navigation set. So Go To Parent did nothing after
 * a click, and every command that falls back to "the Log's selection" read none or a stale
 * one. Each case posts exactly what a click posts and reads the answer from the clipboard.
 */
describe('IT-LOG-081 — the commit clicked in the Log is the one its commands act on', function () {
  this.timeout(30_000);
  before(openLog);
  after(giveBackViews);
  beforeEach(async () => reset());

  const three = (): string[] => {
    for (const subject of ['log selection: one', 'log selection: two', 'log selection: three']) {
      git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', subject);
    }
    return git('rev-list', '-3', 'HEAD').trim().split('\n');
  };

  it('copies the clicked commit', async () => {
    const extension = await api();
    const [, middle] = three();
    await extension.repositories.rescan();
    await extension.graph.receive({ kind: 'select', hashes: [middle] });
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber');
    assert.equal(await vscode.env.clipboard.readText(), middle);
  });

  it('goes to the parent of the clicked commit', async () => {
    const extension = await api();
    const [, middle, oldest] = three();
    await extension.repositories.rescan();
    await extension.graph.reload();
    await extension.graph.receive({ kind: 'select', hashes: [middle] });
    await vscode.commands.executeCommand('gongjubao.goToParent');
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber');
    assert.equal(await vscode.env.clipboard.readText(), oldest);
  });
});
