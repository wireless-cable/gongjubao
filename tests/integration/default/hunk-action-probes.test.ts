import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { SCHEME, encodeQuery } from '../../../src/core/diff/revision';
import { api, git, reset, root, waitFor, write } from '../support/harness';

/**
 * Switching tabs asks git about a comparison once, not once per event.
 *
 * @covers REQ-PERF-013
 *
 * The hunk menu's direction (REQ-DIF-045) comes from `git merge-base --is-ancestor` on the
 * active comparison. It was asked on `onDidChangeActiveTextEditor`, `onDidChangeTabs` and
 * `onDidChangeTabGroups`, which arrive together for one switch, and `onDidChangeTabs` fires
 * for a tab's own state too: each was a git process. Asserted as a count, REQ-PERF-013's rule.
 * HEAD is part of what was asked about, so a commit with the diff open must ask again.
 */
describe('IT-PERF-115 — the hunk menu asks git once per switch, not once per event', function () {
  this.timeout(60_000);

  const uri = (rev: string) => vscode.Uri.from({
    scheme: SCHEME, path: '/probe.txt',
    query: encodeQuery({ repositoryRoot: root(), path: 'probe.txt', revision: { kind: 'commit', rev } }),
  });

  before(async () => {
    await reset();
    for (const text of ['one\n', 'two\n']) {
      write('probe.txt', text);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `probe ${text.trim()}`);
    }
    await (await api()).repositories.rescan();
  });

  after(async () => {
    // Pinned editors survive Close All, and a comparison left open broke IT-HIS-027 and the
    // comparison suites after this one.
    await vscode.commands.executeCommand('workbench.action.unpinEditor');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('probes once per switch to a comparison, not per event, and not for pinning it', async () => {
    const extension = await api();
    const probes: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      if (record.args.includes('--is-ancestor')) probes.push([...record.args]);
    });
    try {
      const [older, newer] = [git('rev-parse', 'HEAD~1').trim(), git('rev-parse', 'HEAD').trim()];
      await vscode.commands.executeCommand('vscode.diff', uri(older), uri(newer), 'probe');
      await waitFor(() => probes.length >= 1, 'the hunk menu to ask git about the comparison');
      // Let every event of that one switch arrive before counting.
      const plain = await vscode.workspace.openTextDocument(join(root(), 'probe.txt'));
      await vscode.window.showTextDocument(plain, { preview: false });
      assert.equal(probes.length, 1, `${probes.length} probes for opening one comparison`);

      // A tab's own state changing (pinned) is `onDidChangeTabs` alone: nothing to ask.
      await vscode.commands.executeCommand('workbench.action.previousEditor');
      await waitFor(() => probes.length === 2, 'returning to the comparison asks once (the plain file published none)');
      await vscode.commands.executeCommand('workbench.action.pinEditor');
      await vscode.commands.executeCommand('workbench.action.unpinEditor');
      await vscode.window.showTextDocument(plain, { preview: false });
      await vscode.commands.executeCommand('workbench.action.previousEditor');
      await waitFor(() => probes.length === 3, 'one probe for the next switch');
      assert.equal(probes.length, 3, 'pinning the comparison asked git');

      // HEAD moves with the diff still active, and only a tab-state event follows: the verdict
      // is about HEAD's ancestry, so it must ask again (the pin above asked nothing).
      write('probe.txt', 'three\n');
      git('commit', '-q', '--no-gpg-sign', '-am', 'probe three');
      await extension.repositories.rescan();
      await vscode.commands.executeCommand('workbench.action.pinEditor');
      await waitFor(() => probes.length === 4, `a probe after HEAD moved (have ${probes.length})`);
      await vscode.commands.executeCommand('workbench.action.unpinEditor');
    } finally {
      watching.dispose();
    }
  });
});
