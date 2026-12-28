import * as assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, root, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-LOG-106 — on `large`: selecting a worktree, first and second time, blanks nothing and reloads nothing.
 *
 * @covers REQ-LOG-106
 *
 * Measured on the 250 000-commit reference repository. Before the
 * fix each selection emptied the Changes for as long as the row stayed selected and had the Log
 * re-read its first 1 000 rows of the same history: page at +2 198 ms (first), +1 451 ms (second),
 * +1 428 ms (the main worktree's row), the rows dimmed meanwhile. The timings are printed, not
 * bounded: the assertion is that nothing blanks and nothing reloads, which is a fact about the code.
 */
describe('IT-LOG-106 — selecting a worktree on large, first and second time', function () {
  after(giveBackViews);
  this.timeout(300_000);
  let away = '';
  // Hidden at the end, so the Log is not left drawing into a stub (see the default label's case).
  let resolved: { visible: boolean } | undefined;
  before(() => {
    away = mkdtempSync(join(tmpdir(), 'it-log-106-large-'));
    writeFileSync(join(root(), 'it-log-106.txt'), 'probe\n');
    git('worktree', 'add', '-q', '--detach', join(away, 'linked'), 'HEAD');
  });
  after(async () => {
    if (resolved) resolved.visible = false;
    (await api()).scope.clear();
    try { git('worktree', 'remove', '--force', join(away, 'linked')); } catch { /* gone */ }
    git('worktree', 'prune');
    rmSync(join(root(), 'it-log-106.txt'), { force: true });
    rmSync(away, { recursive: true, force: true });
  });

  it('keeps the Changes listed and the Log as drawn, and says how long each selection took', async () => {
    const extension = await api();
    await extension.repositories.rescan();
    const posted: { at: number; kind: string; rows: number | undefined }[] = [];
    const view = {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: { kind: string; rows?: unknown[] }) => {
          posted.push({ at: performance.now(), kind: message.kind, rows: Array.isArray(message.rows) ? message.rows.length : undefined });
          return Promise.resolve(true);
        },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    resolved = view;
    showStub(extension.graph, view);
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((each) => each.kind === 'graph' && (each.rows ?? 0) > 0), 'the first page', 120_000);
    await extension.worktrees.refresh();
    const rows = extension.worktrees.getChildren() as { path: string }[];
    const linked = rows.find((row) => row.path.includes('it-log-106-large-'));
    const main = rows.find((row) => row !== linked);
    assert.ok(linked && main, `the two worktrees' rows: ${JSON.stringify(rows.map((row) => row.path))}`);
    const files = (nodes: readonly unknown[]): number => (nodes as { kind?: string; children?: unknown[] }[])
      .reduce((sum, node) => sum + (node.kind === 'file' ? 1 : files(node.children ?? [])), 0);
    // The control: the probe is listed, so an emptied Changes would show as a zero.
    assert.ok(files(extension.changes.getChildren()) > 0, 'nothing listed in the Changes to lose');

    const timings: string[] = [];
    for (const [label, row] of [['first', linked], ['main', main], ['second', linked]] as const) {
      const from = posted.length;
      const listed: number[] = [files(extension.changes.getChildren())];
      const redraws = extension.changes.onDidChangeTreeData(() => listed.push(files(extension.changes.getChildren())));
      const t0 = performance.now();
      try {
        await extension.worktreesTree.reveal(row, { select: true, focus: false });
        await waitFor(() => (extension.worktreesTree.selection[0] as { path?: string } | undefined)?.path === row.path
          && extension.scope.current.kind === 'repositories', 'the selection to set the scope');
        timings.push(`${label} ${(performance.now() - t0).toFixed(0)} ms to the scope`);
        const selected = performance.now();
        await waitFor(() => performance.now() - selected > 1_500, 'the selection to stand', 5_000);
      } finally {
        redraws.dispose();
      }
      assert.ok(listed.every((count) => count > 0), `${label}: the Changes emptied: ${JSON.stringify(listed.slice(0, 30))}`);
      const reloads = posted.slice(from).filter((each) => ['busy', 'graph', 'settings'].includes(each.kind));
      assert.deepEqual(reloads.map((each) => each.kind), [], `${label}: the Log reloaded what it showed`);
    }
    console.log(`IT-LOG-106 on large: ${timings.join(', ')}; no Log reload, the Changes never empty`);
  });
});
