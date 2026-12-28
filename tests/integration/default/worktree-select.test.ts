import * as assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-LOG-106 — selecting a worktree scopes the surfaces to its repository, and blanks neither.
 *
 * @covers REQ-LOG-106
 *
 * *"selecting a worktree item clears all in the git window and
 * on huge repos it takes forever to appear again."* Measured on `large` before the fix: a Worktrees
 * row scoped by its absolute path, which no repository's workspace path is, so the Changes emptied
 * and stayed empty while the row was selected, and the Log fell back to every repository and
 * reloaded the history it was already showing (1.4–2.2 s of a dimmed page for 1 000 rows).
 * Selected here as a click selects (`reveal` with `select`), so the view's own handler runs.
 */
describe('IT-LOG-106 — selecting a worktree keeps the Changes and the Log', function () {
  after(giveBackViews);
  this.timeout(60_000);
  let away = '';
  // The stub the Log was resolved against, hidden at the end: left visible, a later case that hides
  // the Log to keep it quiet (IT-PERF-013) waits for it forever, the panel not being what holds it.
  let resolved: { visible: boolean } | undefined;

  beforeEach(async () => {
    await reset();
    away = mkdtempSync(join(tmpdir(), 'it-log-106-'));
    git('worktree', 'add', '-q', '--detach', join(away, 'linked'), 'HEAD');
  });
  afterEach(async () => {
    if (resolved) resolved.visible = false;
    resolved = undefined;
    const extension = await api();
    extension.scope.clear();
    try { git('worktree', 'remove', '--force', join(away, 'linked')); } catch { /* gone */ }
    git('worktree', 'prune');
    rmSync(join(root(), 'it-log-106.txt'), { force: true });
    rmSync(away, { recursive: true, force: true });
    await reset();
  });

  const stubView = () => {
    const posted: { kind: string; rows: number | undefined }[] = [];
    const view = {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: { kind: string; rows?: unknown[] }) => {
          posted.push({ kind: message.kind, rows: Array.isArray(message.rows) ? message.rows.length : undefined });
          return Promise.resolve(true);
        },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    return { view, posted };
  };

  const files = (nodes: readonly unknown[]): string[] => (nodes as { kind?: string; label?: string; children?: unknown[] }[])
    .flatMap((node) => node.kind === 'file' ? [String(node.label)] : files(node.children ?? []));

  for (const which of ['linked', 'main'] as const) {
    it(`the ${which} worktree's row: its repository's change stays listed, and the Log does not reload what it shows`, async () => {
      const extension = await api();
      writeFileSync(join(root(), 'it-log-106.txt'), 'changed\n');
      await extension.repositories.rescan();
      await waitFor(() => files(extension.changes.getChildren()).includes('it-log-106.txt'), 'the change to be listed');
      // The control: one repository, so every row of this view scopes to the one the Log already shows.
      assert.equal(extension.repositories.all.length, 1, 'this case needs the one repository of the default workspace');

      const { view, posted } = stubView();
      resolved = view;
      showStub(extension.graph, view);
      await extension.graph.receive({ kind: 'ready' });
      await waitFor(() => posted.some((each) => each.kind === 'graph' && (each.rows ?? 0) > 0), 'the Log\'s first page');
      await extension.worktrees.refresh();
      const rows = extension.worktrees.getChildren() as { path: string }[];
      const row = rows.find((each) => (which === 'linked') === each.path.includes('it-log-106-'));
      assert.ok(row, `no ${which} row in ${JSON.stringify(rows.map((each) => each.path))}`);

      const from = posted.length;
      // Read at every redraw of the tree, so an emptied one is seen however briefly it was empty.
      const listed: number[] = [files(extension.changes.getChildren()).length];
      const redraws = extension.changes.onDidChangeTreeData(() => listed.push(files(extension.changes.getChildren()).length));
      try {
        await extension.worktreesTree.reveal(row, { select: true, focus: false });
        await waitFor(() => extension.scope.current.kind === 'repositories', 'the selection to set the scope');
        // A second of the selection: the old reload posted within 20 ms, its page within 200.
        const selected = performance.now();
        await waitFor(() => performance.now() - selected > 1_000, 'a second of the selection', 5_000);
      } finally {
        redraws.dispose();
      }
      assert.ok(listed.length > 1, 'the scope did not redraw the Changes, so an emptied tree could not be seen');
      assert.ok(listed.every((count) => count > 0),
        `the Changes emptied while the row was selected: ${JSON.stringify(listed)}`);
      assert.deepEqual(files(extension.changes.getChildren()), ['it-log-106.txt']);
      const reloads = posted.slice(from).filter((each) => each.kind === 'busy' || each.kind === 'graph' || each.kind === 'settings');
      assert.deepEqual(reloads, [], 'the Log reloaded the history it was already showing');
    });
  }
});
