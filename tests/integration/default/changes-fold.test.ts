import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, fileRows } from '../support/harness';

/**
 * IT-CMT-085 — the Changes tree opens expanded; a folder of more than 100 changes starts folded with its count.
 *
 * @covers REQ-CMT-080
 *
 * *"Commit, Changes should be expanded by default; only if one folder has more than 100 changes
 * inside it should fold and have a (192) for example right next to it."* The expansion the user then chooses
 * is VS Code's own, kept per row id; the case checks the id a refresh hands back.
 */
describe('IT-CMT-085 — the Changes tree opens expanded, a folder of more than 100 changes folded with its count', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());
  after(async () => reset());

  type Row = Parameters<Awaited<ReturnType<typeof api>>['changes']['getTreeItem']>[0];
  const folders = (changes: Awaited<ReturnType<typeof api>>['changes'], node?: Row): Row[] =>
    changes.getChildren(node).flatMap((child) => child.kind === 'file' ? [] : [...(child.kind === 'directory' ? [child] : []), ...folders(changes, child)]);

  it('shows every section and folder of 12 changes in three folders expanded', async () => {
    const { changes } = await api();
    for (const folder of ['fold-a', 'fold-b', 'fold-c']) for (let i = 0; i < 4; i++) write(`${folder}/f${i}.txt`, `${i}\n`);
    await waitFor(() => fileRows(changes).length === 12, 'the 12 files in the tree');
    const shown = folders(changes).map((row) => [row.path, changes.getTreeItem(row).collapsibleState]);
    assert.deepEqual(shown, [['fold-a', vscode.TreeItemCollapsibleState.Expanded], ['fold-b', vscode.TreeItemCollapsibleState.Expanded],
      ['fold-c', vscode.TreeItemCollapsibleState.Expanded]]);
    assert.ok(changes.getChildren().every((section) => changes.getTreeItem(section).collapsibleState === vscode.TreeItemCollapsibleState.Expanded));
  });

  it('folds a folder of 192 changes, reads (192), and keeps its id across a refresh', async () => {
    const { changes } = await api();
    for (let i = 0; i < 192; i++) write(`fold-big/f${i}.txt`, `${i}\n`);
    write('fold-small/one.txt', '1\n');
    await waitFor(() => fileRows(changes).length === 193, 'the 193 files in the tree');
    const big = () => folders(changes).find((row) => row.path === 'fold-big') as Row;
    const item = changes.getTreeItem(big());
    assert.equal(item.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
    assert.equal(item.description, '(192)');
    const small = changes.getTreeItem(folders(changes).find((row) => row.path === 'fold-small') as Row);
    assert.deepEqual([small.collapsibleState, small.description], [vscode.TreeItemCollapsibleState.Expanded, undefined]);
    // A change elsewhere refreshes the tree; the folded folder comes back under the same id, so the
    // expansion the user gave it in VS Code is kept.
    write('fold-small/two.txt', '2\n');
    await waitFor(() => fileRows(changes).length === 194, 'the refresh');
    assert.equal(changes.getTreeItem(big()).id, item.id);
  });
});
