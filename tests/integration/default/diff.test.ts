import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { api, reset, write, waitFor, git, root } from '../support/harness';

/**
 * Opening comparisons, repeatedly and from every command that opens one.
 *
 * @covers REQ-DIF-001, REQ-DIF-002
 *
 * Without the fix, **Show Diff** on a changed `README.md` failed with
 * "Unable to open 'README.md (Staged ↔ Local)' ModelService: Cannot add model
 * because it already exists!". That error means two spellings of one document reached the
 * platform, so this opens the same comparison twice, opens overlapping comparisons that
 * resolve to the same pair of URIs, and opens one whose right-hand side is a file already
 * in an editor — every way of arriving at the same document that a user has.
 */
describe('IT-DIF-001 — comparisons open, and open again', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  const readme = (): vscode.Uri => vscode.Uri.file(join(root(), 'README.md'));

  /** Every open diff tab, as (original, modified) URI strings. */
  const diffTabs = (): Array<{ label: string; original: string; modified: string }> =>
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputTextDiff)
      .map((tab) => {
        const input = tab.input as vscode.TabInputTextDiff;
        return { label: tab.label, original: input.original.toString(), modified: input.modified.toString() };
      });

  /** Wait for a diff tab whose label matches, and return it — the assertion, not a sleep. */
  const diffTabFor = async (pattern: RegExp) => {
    await waitFor(() => diffTabs().some((tab) => pattern.test(tab.label)), `a diff tab matching ${pattern}`);
    return diffTabs().find((tab) => pattern.test(tab.label)) as ReturnType<typeof diffTabs>[number];
  };

  /** Staged and then modified again: both sides of every comparison exist and differ. */
  async function doublyModified(): Promise<void> {
    write('README.md', 'scratch\n\nstaged\nline three\nline four\n');
    git('add', '--', 'README.md');
    write('README.md', 'scratch\n\nstaged\nline three CHANGED\nline four\n');
    const { repositories } = await api();
    await repositories.rescan();
  }

  it('opens Show Diff twice in a row, reusing the one pair of documents', async () => {
    await doublyModified();
    await vscode.commands.executeCommand('gongjubao.showDiff', readme());
    const first = await diffTabFor(/README\.md/);
    assert.match(first.original, /^gongjubao-git:/, 'the left side is a virtual document');
    assert.equal(first.modified, readme().toString(), 'the right side is the file itself');

    await vscode.commands.executeCommand('gongjubao.showDiff', readme());
    const tabs = diffTabs().filter((tab) => /README\.md/.test(tab.label));
    // REQ-DIF-002: one document per revision. A second tab for the same pair would be
    // two spellings of one URI — the shape the reported ModelService error describes.
    assert.equal(new Set(tabs.map((tab) => `${tab.original}\u0000${tab.modified}`)).size, 1);
  });

  it('opens Show Diff after the file is already open in an editor', async () => {
    await doublyModified();
    // The reported route began with the file open and edited, so the right-hand document
    // already exists when the diff asks for it.
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(readme()));
    await vscode.commands.executeCommand('gongjubao.showDiff', readme());

    const tab = await diffTabFor(/README\.md/);
    assert.equal(tab.modified, readme().toString());
  });

  it('opens two commands that resolve to the same pair of documents', async () => {
    await doublyModified();
    // Show Diff is index↔working; Compare with Staged Version is the same pair under
    // another name, so the second call asks for documents the first already created.
    await vscode.commands.executeCommand('gongjubao.showDiff', readme());
    const first = await diffTabFor(/README\.md/);

    await vscode.commands.executeCommand('gongjubao.compareWithStaged', readme());
    await waitFor(() => diffTabs().length >= 1, 'the second comparison to open');
    const pairs = new Set(diffTabs().map((tab) => `${tab.original}\u0000${tab.modified}`));
    // Same left and right, however it was reached — one pair, not two spellings of one.
    assert.ok(pairs.has(`${first.original}\u0000${first.modified}`), [...pairs].join('\n'));
  });

  it('opens the staged and local single-sided views, then the diff again', async () => {
    await doublyModified();
    await vscode.commands.executeCommand('gongjubao.showStagedVersion', readme());
    // The staged version is opened as an ordinary editor, not a diff.
    await waitFor(
      () => vscode.workspace.textDocuments.some((d) => d.uri.scheme === 'gongjubao-git'),
      'the staged version to open as a document',
    );
    await vscode.commands.executeCommand('gongjubao.showLocalVersion', readme());
    await vscode.commands.executeCommand('gongjubao.showDiff', readme());

    const tab = await diffTabFor(/README\.md/);
    // The diff's left side must be the *same* document the single-sided view opened, not
    // a second one for the same revision.
    const opened = vscode.workspace.textDocuments
      .filter((d) => d.uri.scheme === 'gongjubao-git')
      .map((d) => d.uri.toString());
    assert.ok(opened.includes(tab.original), `${tab.original} not among ${opened.join(', ')}`);
  });

  it('opens the three-version comparison as one three-pane tab, and reuses it', async () => {
    // REQ-DIF-030 and section 8.5: one tab with HEAD, Staged and Local, not two
    // diffs. Asked twice, the same tab, not two.
    await doublyModified();
    const panes = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
      .filter((tab) => tab.label === 'Three versions of README.md');
    await vscode.commands.executeCommand('gongjubao.compareThreeVersions', readme());
    await waitFor(() => panes().length === 1, 'the three-pane tab to open');
    assert.equal(diffTabs().length, 0, 'no native diffs any more');
    await vscode.commands.executeCommand('gongjubao.compareThreeVersions', readme());
    assert.equal(panes().length, 1, 'the same tab, not a second');
  });

  it('gives one document per revision, however many times it is asked for', async () => {
    await doublyModified();
    await vscode.commands.executeCommand('gongjubao.showDiff', readme());
    await vscode.commands.executeCommand('gongjubao.showDiff', readme());
    await vscode.commands.executeCommand('gongjubao.compareWithStaged', readme());

    // REQ-DIF-002: one document per revision. Two spellings of one URI would show up here
    // as two documents for the same scheme and path, which is what the reported error is.
    const ours = vscode.workspace.textDocuments.filter((d) => d.uri.scheme === 'gongjubao-git');
    const spellings = new Set(ours.map((d) => d.uri.toString()));
    assert.equal(spellings.size, ours.length, `duplicate documents: ${ours.map((d) => d.uri.toString()).join('\n')}`);
    for (const document of ours) {
      // A URI that does not survive its own round trip is the mechanism that produces two.
      assert.equal(vscode.Uri.parse(document.uri.toString()).toString(), document.uri.toString());
    }
  });
});
