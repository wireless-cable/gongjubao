import * as assert from 'node:assert/strict';
import { basename } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor } from '../support/harness';

/**
 * IT-BRN-088 — Branches and Worktrees as pages that draw their own choice. The page's messages are
 * sent as the page sends them (`receive`), since tier 2 cannot click inside a webview; what the page was told is read
 * from `posted`.
 *
 * @covers REQ-BRN-088, REQ-LOG-135
 */
type Row = { id: string; label: string; choosable: boolean; viewItem?: string };
type Page = {
  readonly selection: readonly unknown[];
  reveal(element: unknown, options: { select?: boolean; focus?: boolean }): Thenable<void>;
  receive(message: { type: 'select'; ids: string[]; focus: string | null }): Promise<void>;
  readonly posted: readonly { rows: readonly Row[]; mode: string }[];
};

describe('IT-BRN-088 — Branches and Worktrees choose and unchoose', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    (await api()).scope.clear();
  });
  afterEach(async () => {
    for (const name of ['it-088-a', 'it-088-b']) try { git('branch', '-D', name); } catch { /* not made */ }
    const extension = await api();
    await extension.branchList.refresh();
    extension.scope.clear();
  });

  /** The Branches page's row labelled `label`, once the page has drawn it. */
  async function branchRow(label: string): Promise<{ page: Page; row: Row }> {
    const extension = await api();
    const page = extension.branchListTree as unknown as Page;
    let row: Row | undefined;
    await waitFor(() => (row = page.posted.at(-1)?.rows.find((each) => each.label === label)) !== undefined, `the page to draw ${label}`);
    return { page, row: row! };
  }

  it('IT-BRN-088 — a click chooses a branch, a second click unchooses it, Ctrl+click adds; the Log follows', async () => {
    git('branch', 'it-088-a');
    git('branch', 'it-088-b');
    const extension = await api();
    await extension.branchList.refresh();
    const graph = extension.graph as unknown as { filterByBranch(refs?: readonly string[]): Promise<void> };
    const original = graph.filterByBranch;
    const set: (readonly string[] | undefined)[] = [];
    graph.filterByBranch = async (refs) => { set.push(refs); };
    try {
      const { page, row: a } = await branchRow('it-088-a');
      const { row: b } = await branchRow('it-088-b');
      assert.equal(page.posted.at(-1)?.mode, 'choose');
      assert.ok(a.choosable, 'a branch row can be chosen');
      assert.ok(!page.posted.at(-1)?.rows.find((each) => each.label === 'Local')?.choosable, 'the control: a section cannot');
      await page.receive({ type: 'select', ids: [a.id], focus: a.id });
      await waitFor(() => set.length === 1, 'the choice to reach the Log');
      await page.receive({ type: 'select', ids: [a.id, b.id], focus: b.id });
      await waitFor(() => set.length === 2, 'the added row to reach the Log');
      await page.receive({ type: 'select', ids: [b.id], focus: a.id });
      await waitFor(() => set.length === 3, 'the unchosen row to reach the Log');
      await page.receive({ type: 'select', ids: [], focus: b.id });
      await waitFor(() => set.length === 4, 'the emptied choice to reach the Log');
      assert.deepEqual(set, [['refs/heads/it-088-a'], ['refs/heads/it-088-a', 'refs/heads/it-088-b'], ['refs/heads/it-088-b'], []]);
      assert.equal(page.selection.length, 0);
    } finally {
      graph.filterByBranch = original;
    }
  });

  it('IT-BRN-088 — a command from a row\'s menu gets the row (Copy Branch Name), and the chosen rows when it is one of them', async () => {
    git('branch', 'it-088-a');
    git('branch', 'it-088-b');
    const extension = await api();
    await extension.branchList.refresh();
    const { page, row: a } = await branchRow('it-088-a');
    const { row: b } = await branchRow('it-088-b');
    const context = (row: Row) => ({ webviewSection: 'row', rowId: row.id, viewItem: 'branchListLocalBranch', webview: 'gongjubao.branches' });
    await vscode.env.clipboard.writeText('the control');
    await vscode.commands.executeCommand('gongjubao.branchList.copyName', context(a));
    assert.equal(await vscode.env.clipboard.readText(), 'it-088-a');
    await page.receive({ type: 'select', ids: [a.id, b.id], focus: b.id });
    await vscode.commands.executeCommand('gongjubao.branchList.copyName', context(b));
    assert.equal(await vscode.env.clipboard.readText(), 'it-088-a\nit-088-b');
    await page.receive({ type: 'select', ids: [], focus: null });
  });

  it('IT-LOG-135 — a chosen worktree scopes the window and the Log\'s header names it; unchosen, both go', async () => {
    const extension = await api();
    await extension.worktrees.refresh();
    const page = extension.worktreesTree as unknown as Page;
    const graph = extension.graph as unknown as { scopeName(): string };
    const rows = extension.worktrees.getChildren() as { path: string }[];
    const main = rows.find((each) => each.path === root());
    assert.ok(main, `the control: the main worktree is listed in ${JSON.stringify(rows.map((each) => each.path))}`);
    // An earlier suite's choice would make this reveal no change, as a tree's would be.
    await page.receive({ type: 'select', ids: [], focus: null });
    assert.equal(graph.scopeName(), '', 'the control: nothing chosen, nothing named');
    await page.reveal(main, { select: true, focus: false });
    await waitFor(() => extension.scope.current.kind === 'repositories', 'the choice to scope the window');
    assert.equal(graph.scopeName(), basename(root()));
    assert.equal(page.posted.at(-1)?.mode, 'single');
    const id = page.posted.at(-1)?.rows.find((each) => each.label === basename(root()))?.id;
    assert.ok(id, 'the control: the page drew the row');
    // A second click on the chosen row unchooses it.
    await page.receive({ type: 'select', ids: [], focus: id });
    await waitFor(() => extension.scope.current.kind !== 'repositories', 'the unchosen row to clear the scope');
    assert.equal(graph.scopeName(), '');
  });
});
